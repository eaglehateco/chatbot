import { sha256Hex } from '@app/core-utils';
import { type EmbeddingProvider, LLMError } from '@app/shared-types';
import { LlmConfigError, PLACEHOLDER_MODEL } from './config';
import { isGeminiAuthFailure } from './gemini-errors';
import { DEFAULT_GEMINI_BASE_URL } from './gemini-provider';
import { type LlmLogger, noopLogger } from './metrics';

export type EmbeddingTaskType = 'RETRIEVAL_QUERY' | 'RETRIEVAL_DOCUMENT';

export interface GeminiEmbeddingOptions {
  apiKey: string;
  model: string;
  dimensions?: number;
  baseUrl?: string;
  /** Số văn bản tối đa mỗi lô gửi lên batchEmbedContents (mặc định 50) */
  batchSize?: number;
  perCallTimeoutMs?: number;
  /** Số lần thử lại tối đa khi gặp 429/5xx/lỗi mạng (mặc định 3) */
  maxRetries?: number;
  /** Chuẩn hóa L2 cho vector đầu ra để tính cosine chính xác (mặc định true) */
  normalizeL2?: boolean;
  /** Gửi kèm taskType cho các model hỗ trợ như gemini-embedding-001 (mặc định true) */
  sendTaskType?: boolean;
  defaultTaskType?: EmbeddingTaskType;
  logger?: LlmLogger;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomFn?: () => number;
}

export interface EmbedCallOptions {
  taskType?: EmbeddingTaskType;
}

/** EmbeddingProvider có phân biệt truy vấn/tài liệu; provider thường vẫn dùng được vì phần thêm là tùy chọn. */
export interface TaskAwareEmbeddingProvider extends EmbeddingProvider {
  readonly defaultTaskType?: EmbeddingTaskType;
  embed(texts: string[], signal?: AbortSignal, opts?: EmbedCallOptions): Promise<number[][]>;
}

export function l2Normalize(vec: readonly number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq === 0) {
    return [...vec];
  }
  const inv = 1 / Math.sqrt(normSq);
  return vec.map((v) => v * inv);
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LLMError('ABORTED', false, 'Yêu cầu embedding bị hủy bởi AbortSignal'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new LLMError('ABORTED', false, 'Yêu cầu embedding bị hủy bởi AbortSignal'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface BatchEmbedResponse {
  embeddings?: Array<{
    values?: number[];
  }>;
}

/**
 * Gemini Embedding Provider qua REST API `v1beta` (`:batchEmbedContents`).
 * - Hỗ trợ chia lô (mặc định 50), giữ đúng thứ tự, kiểm tra đúng `dimensions` (768),
 *   chuẩn hóa L2 và retry 429/5xx tối đa 3 lần kèm backoff + jitter tôn trọng AbortSignal.
 */
export class GeminiEmbeddingProvider implements TaskAwareEmbeddingProvider {
  readonly name = 'gemini';
  readonly model: string;
  readonly dimensions: number;
  readonly defaultTaskType: EmbeddingTaskType;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly batchSize: number;
  private readonly perCallTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly normalizeL2Enabled: boolean;
  private readonly sendTaskType: boolean;
  private readonly logger: LlmLogger;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly randomFn: () => number;

  constructor(opts: GeminiEmbeddingOptions) {
    if (!opts.apiKey || opts.apiKey.trim().length === 0) {
      throw new LlmConfigError('Thiếu GEMINI_API_KEY khi khởi tạo GeminiEmbeddingProvider');
    }
    if (!opts.model || opts.model.trim().length === 0 || opts.model.trim() === PLACEHOLDER_MODEL) {
      throw new LlmConfigError('Chưa cấu hình EMBEDDING_MODEL cho GeminiEmbeddingProvider');
    }

    this.apiKey = opts.apiKey.trim();
    this.model = opts.model.trim();
    this.dimensions = opts.dimensions ?? 768;
    this.baseUrl = (opts.baseUrl?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, '');
    this.batchSize = opts.batchSize ?? 50;
    this.perCallTimeoutMs = opts.perCallTimeoutMs ?? 10_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.normalizeL2Enabled = opts.normalizeL2 ?? true;
    this.sendTaskType = opts.sendTaskType ?? true;
    this.defaultTaskType = opts.defaultTaskType ?? 'RETRIEVAL_DOCUMENT';
    this.logger = opts.logger ?? noopLogger;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sleepFn = opts.sleepFn ?? abortableSleep;
    this.randomFn = opts.randomFn ?? Math.random;
  }

  private async embedBatchWithRetry(
    batch: readonly string[],
    taskType: EmbeddingTaskType,
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const modelResource = this.model.startsWith('models/') ? this.model : `models/${this.model}`;
    const url = `${this.baseUrl}/${modelResource}:batchEmbedContents`;

    const body = {
      requests: batch.map((text) => ({
        model: modelResource,
        content: { parts: [{ text }] },
        outputDimensionality: this.dimensions,
        ...(this.sendTaskType ? { taskType } : {}),
      })),
    };

    let lastError: LLMError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new LLMError('ABORTED', false, 'Yêu cầu embedding đã bị hủy');
      }

      const timeoutSignal = AbortSignal.timeout(this.perCallTimeoutMs);
      const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(body),
          signal: combinedSignal,
        });

        const rawBody = await res.text();

        if (isGeminiAuthFailure(res.status, rawBody)) {
          throw new LlmConfigError(`Lỗi xác thực Gemini Embedding API (HTTP ${res.status})`);
        }

        if (res.status === 429) {
          lastError = new LLMError('RATE_LIMIT', true, 'Gemini Embedding API vượt hạn mức (429)');
        } else if (res.status >= 500) {
          lastError = new LLMError(
            'UPSTREAM',
            true,
            `Gemini Embedding API lỗi máy chủ (HTTP ${res.status})`,
          );
        } else if (res.status < 200 || res.status >= 300) {
          throw new LLMError(
            'UPSTREAM',
            false,
            `Gemini Embedding API từ chối yêu cầu (HTTP ${res.status})`,
          );
        } else {
          let parsed: BatchEmbedResponse;
          try {
            parsed = JSON.parse(rawBody) as BatchEmbedResponse;
          } catch {
            throw new LLMError('BAD_RESPONSE', false, 'Phản hồi Gemini Embedding không phải JSON');
          }

          const embeddings = parsed.embeddings;
          if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
            throw new LLMError(
              'BAD_RESPONSE',
              false,
              `Số lượng vector trả về (${embeddings?.length ?? 0}) không khớp số văn bản (${batch.length})`,
            );
          }

          return embeddings.map((item, idx) => {
            const values = item.values;
            if (!Array.isArray(values) || values.length !== this.dimensions) {
              throw new LLMError(
                'BAD_RESPONSE',
                false,
                `Vector thứ ${idx} có số chiều ${values?.length ?? 0}, kỳ vọng ${this.dimensions}`,
              );
            }
            for (const v of values) {
              if (typeof v !== 'number' || !Number.isFinite(v)) {
                throw new LLMError(
                  'BAD_RESPONSE',
                  false,
                  `Vector thứ ${idx} chứa giá trị không hợp lệ`,
                );
              }
            }
            return this.normalizeL2Enabled ? l2Normalize(values) : values;
          });
        }
      } catch (err: unknown) {
        if (err instanceof LlmConfigError) {
          throw err;
        }
        if (err instanceof LLMError && !err.retryable) {
          throw err;
        }
        if (signal?.aborted) {
          throw new LLMError('ABORTED', false, 'Yêu cầu embedding bị hủy bởi AbortSignal');
        }
        if (timeoutSignal.aborted) {
          lastError = new LLMError('TIMEOUT', true, 'Lời gọi Gemini Embedding quá hạn');
        } else if (err instanceof LLMError) {
          lastError = err;
        } else {
          lastError = new LLMError('UPSTREAM', true, 'Lỗi kết nối tới Gemini Embedding API');
        }
      }

      if (attempt < this.maxRetries) {
        const baseBackoffMs = 200 * Math.pow(2, attempt);
        const jitterMs = Math.floor(this.randomFn() * 150);
        this.logger.warn(
          { provider: this.name, model: this.model, attempt: attempt + 1, batchSize: batch.length },
          'Retrying Gemini embedding batch',
        );
        await this.sleepFn(baseBackoffMs + jitterMs, signal);
      }
    }

    throw lastError ?? new LLMError('UPSTREAM', true, 'Gemini Embedding thất bại sau khi thử lại');
  }

  async embed(texts: string[], signal?: AbortSignal, opts?: EmbedCallOptions): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const taskType = opts?.taskType ?? this.defaultTaskType;
    const allVectors: number[][] = [];

    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      const batchVectors = await this.embedBatchWithRetry(batch, taskType, signal);
      allVectors.push(...batchVectors);
    }

    return allVectors;
  }
}

export interface EmbeddingCacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface CachedEmbeddingOptions {
  ttlSeconds?: number;
  logger?: LlmLogger;
}

const DEFAULT_CACHE_TTL_SEC = 24 * 60 * 60; // 24 giờ

/**
 * Lớp bọc cache (Redis hoặc tương đương) cho EmbeddingProvider.
 * Khóa: `emb:{model}:{sha256(text)}` cho tài liệu, `emb:{model}:query:{sha256(text)}` cho truy vấn
 * (cùng văn bản nhưng khác taskType cho vector khác nhau). TTL mặc định 24 giờ.
 * Lỗi cache suy giảm êm về gọi trực tiếp.
 */
export class CachedEmbeddingProvider implements TaskAwareEmbeddingProvider {
  readonly name: string;
  readonly model: string;
  readonly dimensions: number;
  readonly defaultTaskType: EmbeddingTaskType;

  private readonly inner: TaskAwareEmbeddingProvider;
  private readonly cache: EmbeddingCacheStore;
  private readonly ttlSeconds: number;
  private readonly logger: LlmLogger;

  constructor(
    inner: TaskAwareEmbeddingProvider,
    cache: EmbeddingCacheStore,
    opts: CachedEmbeddingOptions = {},
  ) {
    this.inner = inner;
    this.cache = cache;
    this.name = inner.name;
    this.model = inner.model;
    this.dimensions = inner.dimensions;
    this.defaultTaskType = inner.defaultTaskType ?? 'RETRIEVAL_DOCUMENT';
    this.ttlSeconds = opts.ttlSeconds ?? DEFAULT_CACHE_TTL_SEC;
    this.logger = opts.logger ?? noopLogger;
  }

  private cacheKey(text: string, taskType: EmbeddingTaskType): string {
    const scope = taskType === 'RETRIEVAL_QUERY' ? 'query:' : '';
    return `emb:${this.model}:${scope}${sha256Hex(text)}`;
  }

  async embed(texts: string[], signal?: AbortSignal, opts?: EmbedCallOptions): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    const taskType = opts?.taskType ?? this.defaultTaskType;

    const results = new Array<number[] | undefined>(texts.length);
    const missIndices: number[] = [];
    const missTexts: string[] = [];

    await Promise.all(
      texts.map(async (text, idx) => {
        const key = this.cacheKey(text, taskType);
        try {
          const cached = await this.cache.get(key);
          if (cached) {
            const parsed: unknown = JSON.parse(cached);
            if (Array.isArray(parsed) && parsed.length === this.dimensions) {
              results[idx] = parsed as number[];
              return;
            }
          }
        } catch {
          this.logger.warn({ model: this.model }, 'Embedding cache read failed; bypassing cache');
        }
        missIndices.push(idx);
        missTexts.push(text);
      }),
    );

    if (missTexts.length > 0) {
      // Giữ đúng thứ tự chỉ số khi đọc cache song song hoàn tất
      const orderedMisses = missIndices
        .map((origIdx, pos) => ({ origIdx, text: missTexts[pos] ?? '' }))
        .sort((a, b) => a.origIdx - b.origIdx);

      const computed = await this.inner.embed(
        orderedMisses.map((m) => m.text),
        signal,
        { taskType },
      );

      await Promise.all(
        orderedMisses.map(async (m, i) => {
          const vec = computed[i];
          if (!vec) return;
          results[m.origIdx] = vec;
          try {
            await this.cache.set(
              this.cacheKey(m.text, taskType),
              JSON.stringify(vec),
              this.ttlSeconds,
            );
          } catch {
            this.logger.warn({ model: this.model }, 'Embedding cache write failed');
          }
        }),
      );
    }

    return results.map((vec, idx) => {
      if (!vec) {
        throw new LLMError('BAD_RESPONSE', false, `Thiếu vector embedding ở vị trí ${idx}`);
      }
      return vec;
    });
  }
}
