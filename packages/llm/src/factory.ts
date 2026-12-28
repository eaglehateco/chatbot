import type { Clock, EmbeddingProvider } from '@app/shared-types';
import { CircuitBreaker, type CircuitBreakerOptions } from './circuit-breaker';
import { LlmConfigError, PLACEHOLDER_MODEL } from './config';
import {
  CachedEmbeddingProvider,
  type EmbeddingCacheStore,
  type EmbeddingTaskType,
  GeminiEmbeddingProvider,
} from './gemini-embedding';
import { GeminiProvider } from './gemini-provider';
import { type LlmLogger, type MetricsSink, NoopMetricsSink, noopLogger } from './metrics';
import { LlmRegistry } from './registry';
import { LlmRouter } from './resilient-llm';

export interface CreateLlmRouterConfig {
  geminiApiKey?: string | undefined;
  geminiBaseUrl?: string | undefined;
  useStructuredOutput?: boolean | undefined;
  fallbackToPromptJson?: boolean | undefined;
  circuitBreaker?: CircuitBreakerOptions | undefined;
}

export interface CreateLlmRouterDeps {
  registry?: LlmRegistry | undefined;
  circuitBreaker?: CircuitBreaker | undefined;
  clock?: Clock | undefined;
  metrics?: MetricsSink | undefined;
  logger?: LlmLogger | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Factory dùng chung cho cả `apps/api` và `apps/worker` (T04, T09 tóm tắt) mà không import mã của nhau.
 */
export function createLlmRouter(
  config: CreateLlmRouterConfig,
  deps: CreateLlmRouterDeps = {},
): { router: LlmRouter; registry: LlmRegistry; circuitBreaker: CircuitBreaker } {
  const logger = deps.logger ?? noopLogger;
  const metrics = deps.metrics ?? new NoopMetricsSink();
  const registry = deps.registry ?? new LlmRegistry();

  if (config.geminiApiKey && config.geminiApiKey.trim().length > 0) {
    const apiKey = config.geminiApiKey.trim();
    registry.register('gemini', ({ model, perCallTimeoutMs }) => {
      return new GeminiProvider({
        apiKey,
        model,
        perCallTimeoutMs,
        ...(config.geminiBaseUrl !== undefined ? { baseUrl: config.geminiBaseUrl } : {}),
        ...(config.useStructuredOutput !== undefined
          ? { useStructuredOutput: config.useStructuredOutput }
          : {}),
        ...(config.fallbackToPromptJson !== undefined
          ? { fallbackToPromptJson: config.fallbackToPromptJson }
          : {}),
        ...(deps.clock !== undefined ? { clock: deps.clock } : {}),
        logger,
        ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}),
      });
    });
  }

  const circuitBreaker =
    deps.circuitBreaker ??
    new CircuitBreaker({
      ...config.circuitBreaker,
      ...(deps.clock !== undefined ? { clock: deps.clock } : {}),
      metrics,
      logger,
    });

  const router = new LlmRouter({
    registry,
    circuitBreaker,
    ...(deps.clock !== undefined ? { clock: deps.clock } : {}),
    metrics,
    logger,
  });

  return { router, registry, circuitBreaker };
}

export interface CreateEmbeddingProviderConfig {
  provider?: string | undefined;
  geminiApiKey?: string | undefined;
  model?: string | undefined;
  dimensions?: number | undefined;
  baseUrl?: string | undefined;
  batchSize?: number | undefined;
  perCallTimeoutMs?: number | undefined;
  normalizeL2?: boolean | undefined;
  sendTaskType?: boolean | undefined;
  defaultTaskType?: EmbeddingTaskType | undefined;
  cacheTtlSeconds?: number | undefined;
}

export interface CreateEmbeddingProviderDeps {
  cache?: EmbeddingCacheStore | undefined;
  logger?: LlmLogger | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Factory tạo `EmbeddingProvider` (kèm bọc `CachedEmbeddingProvider` nếu có `deps.cache`).
 * Dùng chung cho `apps/api` (T05) và `apps/worker` (T04).
 */
export function createEmbeddingProvider(
  config: CreateEmbeddingProviderConfig,
  deps: CreateEmbeddingProviderDeps = {},
): EmbeddingProvider {
  const providerName = (config.provider ?? 'gemini').trim().toLowerCase();
  if (providerName !== 'gemini') {
    throw new LlmConfigError(`Nhà cung cấp embedding "${config.provider}" chưa được hỗ trợ`);
  }

  if (!config.geminiApiKey || config.geminiApiKey.trim().length === 0) {
    throw new LlmConfigError('Thiếu GEMINI_API_KEY để khởi tạo EmbeddingProvider');
  }

  if (
    !config.model ||
    config.model.trim().length === 0 ||
    config.model.trim() === PLACEHOLDER_MODEL
  ) {
    throw new LlmConfigError('Chưa cấu hình EMBEDDING_MODEL để khởi tạo EmbeddingProvider');
  }

  const logger = deps.logger ?? noopLogger;
  const inner = new GeminiEmbeddingProvider({
    apiKey: config.geminiApiKey.trim(),
    model: config.model.trim(),
    ...(config.dimensions !== undefined ? { dimensions: config.dimensions } : {}),
    ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
    ...(config.batchSize !== undefined ? { batchSize: config.batchSize } : {}),
    ...(config.perCallTimeoutMs !== undefined ? { perCallTimeoutMs: config.perCallTimeoutMs } : {}),
    ...(config.normalizeL2 !== undefined ? { normalizeL2: config.normalizeL2 } : {}),
    ...(config.sendTaskType !== undefined ? { sendTaskType: config.sendTaskType } : {}),
    ...(config.defaultTaskType !== undefined ? { defaultTaskType: config.defaultTaskType } : {}),
    logger,
    ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}),
  });

  if (deps.cache) {
    return new CachedEmbeddingProvider(inner, deps.cache, {
      ...(config.cacheTtlSeconds !== undefined ? { ttlSeconds: config.cacheTtlSeconds } : {}),
      logger,
    });
  }

  return inner;
}
