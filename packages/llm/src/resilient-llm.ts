import {
  CHAT_DEADLINE_MS,
  type Clock,
  LLMError,
  type LLMProvider,
  type LLMRequest,
  type LLMResult,
} from '@app/shared-types';
import { CircuitBreaker } from './circuit-breaker';
import {
  LlmConfigError,
  type LlmProviderTarget,
  parseSiteLlmConfig,
  type SiteLlmConfig,
} from './config';
import { abortableSleep } from './gemini-embedding';
import type { GeminiLLMResult } from './gemini-provider';
import {
  type LlmLogger,
  type MetricsSink,
  NoopMetricsSink,
  noopLogger,
  summarizePromptForLog,
} from './metrics';
import { LlmRegistry } from './registry';

export const MIN_REMAINING_BUDGET_MS = 1_500;
export const TIMEOUT_SAFETY_MARGIN_MS = 500;
/** Timeout ngắn hơn tỉ lệ này của per_call_timeout_ms là do sắp hết ngân sách, không phải lỗi provider */
const MIN_FAIR_TIMEOUT_RATIO = 0.5;
const RETRY_JITTER_MIN_MS = 200;
const RETRY_JITTER_MAX_MS = 500;

const systemClock: Clock = { now: () => new Date() };

export interface ResilientGenerateOptions {
  /**
   * Mốc hạn chót epoch ms (ví dụ nhận từ OrchestratorInput.deadlineAt). AbortSignal không cho biết còn
   * bao nhiêu thời gian, nên thiếu trường này thì MỖI lời gọi được coi là còn đủ defaultDeadlineMs.
   */
  deadlineAt?: number;
}

export interface ResilientLlmDeps {
  registry: LlmRegistry;
  circuitBreaker: CircuitBreaker;
  clock?: Clock;
  metrics?: MetricsSink;
  logger?: LlmLogger;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomFn?: () => number;
  defaultDeadlineMs?: number;
}

function attachCause(err: Error, causes: readonly unknown[]): Error {
  Object.defineProperty(err, 'cause', {
    value: causes,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  return err;
}

function toLlmError(err: unknown): LLMError {
  if (err instanceof LLMError) {
    return err;
  }
  const msg = err instanceof Error ? err.message : 'Lỗi không xác định từ nhà cung cấp LLM';
  return new LLMError('UPSTREAM', false, msg);
}

/**
 * Bộ gọi LLM bền vững theo cấu hình một site:
 * - Ngân sách thời gian: remaining < 1.500 ms -> ném TIMEOUT ngay, timeout mỗi lần = min(per_call_timeout_ms, remaining - 500 ms).
 * - Retry tối đa 1 lần (200-500 ms jitter) cho lỗi retryable nếu còn đủ thời gian.
 *   Riêng TIMEOUT ở primary khi có fallback: chuyển thẳng sang fallback để còn đủ ngân sách.
 * - Circuit breaker theo `provider:model`, tự chuyển fallback khi mạch mở hoặc hết retry.
 */
export class ResilientLlm implements LLMProvider {
  readonly name = 'resilient';

  private readonly siteConfig: SiteLlmConfig;
  private readonly registry: LlmRegistry;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly clock: Clock;
  private readonly metrics: MetricsSink;
  private readonly logger: LlmLogger;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomFn: () => number;
  private readonly defaultDeadlineMs: number;

  constructor(siteConfig: SiteLlmConfig, deps: ResilientLlmDeps) {
    this.siteConfig = siteConfig;
    this.registry = deps.registry;
    this.circuitBreaker = deps.circuitBreaker;
    this.clock = deps.clock ?? systemClock;
    this.metrics = deps.metrics ?? new NoopMetricsSink();
    this.logger = deps.logger ?? noopLogger;
    this.sleepFn = deps.sleepFn ?? abortableSleep;
    this.randomFn = deps.randomFn ?? Math.random;
    this.defaultDeadlineMs = deps.defaultDeadlineMs ?? CHAT_DEADLINE_MS;
  }

  get config(): SiteLlmConfig {
    return this.siteConfig;
  }

  private remainingMs(deadlineAt: number): number {
    return deadlineAt - this.clock.now().getTime();
  }

  private computeJitterMs(): number {
    const span = RETRY_JITTER_MAX_MS - RETRY_JITTER_MIN_MS + 1;
    return RETRY_JITTER_MIN_MS + Math.floor(this.randomFn() * span);
  }

  private async tryTarget(
    target: LlmProviderTarget,
    isFallback: boolean,
    req: LLMRequest,
    deadlineAt: number,
    encounteredErrors: Error[],
  ): Promise<LLMResult | null> {
    const circuitKey = `${target.provider}:${target.model}`;
    const promptSummary = summarizePromptForLog(req);

    for (let attempt = 0; attempt <= 1; attempt++) {
      if (req.signal.aborted) {
        throw new LLMError('ABORTED', false, 'Yêu cầu LLM đã bị hủy bởi AbortSignal');
      }

      if (!this.circuitBreaker.allowRequest(circuitKey)) {
        this.metrics.recordLlmCall({
          provider: target.provider,
          model: target.model,
          outcome: 'circuit_open',
          latencyMs: 0,
          attempt: attempt + 1,
          isFallback,
        });
        this.logger.warn(
          { provider: target.provider, model: target.model, isFallback, prompt: promptSummary },
          'Skipping LLM provider because circuit breaker is open',
        );
        encounteredErrors.push(
          new LLMError('UPSTREAM', true, `Mạch ngắt đang mở cho ${circuitKey}`),
        );
        return null;
      }

      const remaining = this.remainingMs(deadlineAt);
      if (remaining < MIN_REMAINING_BUDGET_MS) {
        this.circuitBreaker.releaseHalfOpenProbe(circuitKey);
        this.metrics.recordLlmCall({
          provider: target.provider,
          model: target.model,
          outcome: 'timeout_budget',
          errorCode: 'TIMEOUT',
          latencyMs: 0,
          attempt: attempt + 1,
          isFallback,
        });
        const timeoutErr = new LLMError(
          'TIMEOUT',
          false,
          `Không đủ ngân sách thời gian còn lại (${remaining} ms < ${MIN_REMAINING_BUDGET_MS} ms)`,
        );
        encounteredErrors.push(timeoutErr);
        throw attachCause(timeoutErr, encounteredErrors);
      }

      const effectiveTimeoutMs = Math.max(
        100,
        Math.min(this.siteConfig.per_call_timeout_ms, remaining - TIMEOUT_SAFETY_MARGIN_MS),
      );

      const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs);
      const attemptSignal = AbortSignal.any([req.signal, timeoutSignal]);
      const attemptReq: LLMRequest = {
        ...req,
        model: target.model,
        temperature: req.temperature ?? this.siteConfig.temperature,
        maxOutputTokens: req.maxOutputTokens ?? this.siteConfig.max_output_tokens,
        signal: attemptSignal,
      };

      const callStartedAt = this.clock.now().getTime();
      try {
        // Nằm trong try: provider chưa đăng ký / thiếu khóa cũng phải chuyển được sang fallback
        const provider = this.registry.create(target.provider, {
          model: target.model,
          perCallTimeoutMs: effectiveTimeoutMs,
        });
        const result = (await provider.generate(attemptReq)) as GeminiLLMResult;
        const latencyMs = Math.max(0, this.clock.now().getTime() - callStartedAt);
        this.circuitBreaker.recordSuccess(circuitKey);
        this.metrics.recordLlmCall({
          provider: target.provider,
          model: target.model,
          outcome: 'ok',
          latencyMs,
          usage: result.usage,
          usageEstimated: result.usageEstimated,
          attempt: attempt + 1,
          isFallback,
        });
        this.logger.info(
          {
            provider: target.provider,
            model: target.model,
            latencyMs,
            tokensIn: result.usage.tokensIn,
            tokensOut: result.usage.tokensOut,
            usageEstimated: Boolean(result.usageEstimated),
            attempt: attempt + 1,
            isFallback,
          },
          'LLM call succeeded',
        );
        return result;
      } catch (rawErr: unknown) {
        const latencyMs = Math.max(0, this.clock.now().getTime() - callStartedAt);

        // Nếu caller gốc đã abort -> dừng ngay, không retry, không fallback
        if (req.signal.aborted) {
          this.circuitBreaker.releaseHalfOpenProbe(circuitKey);
          const abortedErr = new LLMError('ABORTED', false, 'Yêu cầu LLM bị hủy bởi AbortSignal');
          encounteredErrors.push(abortedErr);
          throw attachCause(abortedErr, encounteredErrors);
        }

        // Lỗi cấu hình/xác thực: không đếm vào circuit breaker, không retry cùng provider
        if (rawErr instanceof LlmConfigError) {
          this.circuitBreaker.releaseHalfOpenProbe(circuitKey);
          encounteredErrors.push(rawErr);
          this.metrics.recordLlmCall({
            provider: target.provider,
            model: target.model,
            outcome: 'error',
            errorCode: 'CONFIG_ERROR',
            latencyMs,
            attempt: attempt + 1,
            isFallback,
          });
          this.logger.error(
            {
              provider: target.provider,
              model: target.model,
              errName: rawErr.name,
              isFallback,
              prompt: promptSummary,
            },
            'LLM configuration/authentication error',
          );
          return null;
        }

        // Provider chỉ thấy signal đã gộp nên báo ABORTED khi hết giờ từng lời gọi. Caller chưa hủy
        // (đã kiểm tra ở trên) nên đây là TIMEOUT: được retry và tính vào ngắt mạch.
        const isPerCallTimeout =
          timeoutSignal.aborted && (!(rawErr instanceof LLMError) || rawErr.code === 'ABORTED');
        const llmErr = isPerCallTimeout
          ? new LLMError('TIMEOUT', true, `Quá hạn lời gọi (${effectiveTimeoutMs} ms)`)
          : toLlmError(rawErr);

        encounteredErrors.push(llmErr);

        this.metrics.recordLlmCall({
          provider: target.provider,
          model: target.model,
          outcome: 'error',
          errorCode: llmErr.code,
          latencyMs,
          attempt: attempt + 1,
          isFallback,
        });

        this.logger.warn(
          {
            provider: target.provider,
            model: target.model,
            errorCode: llmErr.code,
            retryable: llmErr.retryable,
            latencyMs,
            attempt: attempt + 1,
            isFallback,
            prompt: promptSummary,
          },
          'LLM call failed',
        );

        if (llmErr.retryable) {
          const timeoutCutByBudget =
            llmErr.code === 'TIMEOUT' &&
            effectiveTimeoutMs < this.siteConfig.per_call_timeout_ms * MIN_FAIR_TIMEOUT_RATIO;
          if (timeoutCutByBudget) {
            this.circuitBreaker.releaseHalfOpenProbe(circuitKey);
          } else {
            this.circuitBreaker.recordRetryableFailure(circuitKey);
          }
          // Treo hết giờ mà gọi lại chính nó thì không còn ngân sách cho fallback
          const goStraightToFallback =
            llmErr.code === 'TIMEOUT' && !isFallback && Boolean(this.siteConfig.fallback);
          if (attempt === 0 && !goStraightToFallback) {
            const jitterMs = this.computeJitterMs();
            const remainingAfterJitter = this.remainingMs(deadlineAt) - jitterMs;
            if (remainingAfterJitter >= MIN_REMAINING_BUDGET_MS) {
              await this.sleepFn(jitterMs, req.signal);
              continue;
            }
          }
        } else {
          // Lỗi không retryable (4xx, BLOCKED, BAD_RESPONSE): không làm mở circuit breaker
          this.circuitBreaker.releaseHalfOpenProbe(circuitKey);
        }

        return null;
      }
    }

    return null;
  }

  async generate(req: LLMRequest, opts?: ResilientGenerateOptions): Promise<LLMResult> {
    const deadlineAt = opts?.deadlineAt ?? this.clock.now().getTime() + this.defaultDeadlineMs;
    const encounteredErrors: Error[] = [];
    if (opts?.deadlineAt === undefined) {
      this.logger.warn(
        { defaultDeadlineMs: this.defaultDeadlineMs },
        'LLM call without deadlineAt; assuming the full default time budget',
      );
    }

    const primaryRes = await this.tryTarget(
      this.siteConfig.primary,
      false,
      req,
      deadlineAt,
      encounteredErrors,
    );
    if (primaryRes) {
      return primaryRes;
    }

    if (this.siteConfig.fallback) {
      const fallbackRes = await this.tryTarget(
        this.siteConfig.fallback,
        true,
        req,
        deadlineAt,
        encounteredErrors,
      );
      if (fallbackRes) {
        return fallbackRes;
      }
    }

    const lastErr =
      encounteredErrors[encounteredErrors.length - 1] ??
      new LLMError('UPSTREAM', false, 'Mọi nhà cung cấp LLM đều thất bại');

    if (lastErr instanceof LlmConfigError) {
      throw attachCause(lastErr, encounteredErrors);
    }
    throw attachCause(toLlmError(lastErr), encounteredErrors);
  }
}

/**
 * Router đọc `sites.llm_config` và trả về `ResilientLlm` dùng chung `LlmRegistry` và `CircuitBreaker`.
 */
export class LlmRouter {
  private readonly deps: ResilientLlmDeps;

  constructor(deps: ResilientLlmDeps) {
    this.deps = deps;
  }

  forSite(siteConfigRaw: unknown, siteLabel?: string): ResilientLlm {
    const config = parseSiteLlmConfig(siteConfigRaw, siteLabel);
    return new ResilientLlm(config, this.deps);
  }
}
