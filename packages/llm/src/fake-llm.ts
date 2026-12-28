import { randomUUID } from 'node:crypto';
import {
  LLMError,
  type LLMErrorCode,
  type LLMProvider,
  type LLMRequest,
  type LLMResult,
  type Usage,
} from '@app/shared-types';
import { abortableSleep } from './gemini-embedding';

export interface FakeLlmStep {
  text?: string;
  toolCalls?: Array<{ id?: string; name: string; args: unknown }>;
  usage?: Usage;
  delayMs?: number;
  error?: {
    code: LLMErrorCode;
    retryable?: boolean;
    message?: string;
  };
}

export type FakeLlmHandler = (
  req: LLMRequest,
  callIndex: number,
) => FakeLlmStep | Promise<FakeLlmStep>;

export interface FakeLlmProviderOptions {
  name?: string;
  model?: string;
  /** Hàng đợi kịch bản lần lượt theo từng lần gọi */
  script?: FakeLlmStep[];
  /** Hoặc hàm quyết định phản hồi dựa theo nội dung LLMRequest */
  handler?: FakeLlmHandler;
}

const DEFAULT_RETRYABLE: Record<LLMErrorCode, boolean> = {
  TIMEOUT: true,
  RATE_LIMIT: true,
  UPSTREAM: true,
  BLOCKED: false,
  BAD_RESPONSE: false,
  ABORTED: false,
};

/**
 * LLMProvider giả phục vụ test T07, T08, T09, T14, T16 mà không chạm mạng.
 * Ghi lại mọi LLMRequest đã nhận, hỗ trợ kịch bản text/JSON/toolCalls/delay/lỗi và tôn trọng AbortSignal.
 */
export class FakeLlmProvider implements LLMProvider {
  readonly name: string;
  public readonly requests: LLMRequest[] = [];

  private readonly defaultModel: string;
  private readonly queue: FakeLlmStep[];
  private readonly handler: FakeLlmHandler | undefined;

  constructor(opts: FakeLlmProviderOptions = {}) {
    this.name = opts.name ?? 'fake';
    this.defaultModel = opts.model ?? 'fake-llm-v1';
    this.queue = [...(opts.script ?? [])];
    this.handler = opts.handler;
  }

  enqueue(...steps: FakeLlmStep[]): this {
    this.queue.push(...steps);
    return this;
  }

  async generate(req: LLMRequest): Promise<LLMResult> {
    const startedAt = Date.now();
    const callIndex = this.requests.length;
    this.requests.push(req);

    if (req.signal.aborted) {
      throw new LLMError('ABORTED', false, 'FakeLlmProvider: signal đã bị hủy');
    }

    let step: FakeLlmStep | undefined;
    if (this.queue.length > 0) {
      step = this.queue.shift();
    } else if (this.handler) {
      step = await this.handler(req, callIndex);
    } else {
      step = { text: '{}' };
    }

    if (!step) {
      throw new LLMError('BAD_RESPONSE', false, 'FakeLlmProvider: hết kịch bản phản hồi');
    }

    if (step.delayMs && step.delayMs > 0) {
      await abortableSleep(step.delayMs, req.signal);
    }

    if (req.signal.aborted) {
      throw new LLMError('ABORTED', false, 'FakeLlmProvider: signal bị hủy sau độ trễ');
    }

    if (step.error) {
      const retryable = step.error.retryable ?? DEFAULT_RETRYABLE[step.error.code];
      throw new LLMError(
        step.error.code,
        retryable,
        step.error.message ?? `FakeLlmProvider simulated error: ${step.error.code}`,
      );
    }

    const toolCalls = step.toolCalls?.map((tc) => ({
      id: tc.id ?? randomUUID(),
      name: tc.name,
      args: tc.args,
    }));

    return {
      ...(step.text !== undefined ? { text: step.text } : {}),
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      usage: step.usage ?? { tokensIn: 100, tokensOut: 50 },
      model: req.model ?? this.defaultModel,
      provider: this.name,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }
}
