import crypto from 'node:crypto';
import { LLMError, type EmbeddingProvider } from '@app/shared-types';

const DIMENSIONS = 768;
const PROJECTIONS_PER_FEATURE = 2;

const VI_STOPWORDS = new Set([
  'co',
  'khong',
  'la',
  'cua',
  'va',
  'trong',
  'cho',
  'nay',
  'kia',
  'toi',
  'minh',
  'anh',
  'chi',
  'em',
  'ban',
  'bao',
  'nhieu',
  'nhu',
  'the',
  'nao',
  'voi',
  'cac',
  'nhung',
  'mot',
  'duoc',
  'tu',
  'den',
  'tai',
  've',
  'de',
  'khi',
  'hay',
  'hoac',
  'ma',
  'thi',
  'da',
  'se',
  'dang',
  'du',
  'an',
  'a',
  'o',
]);

export interface FakeEmbeddingOptions {
  latencyMs?: number | undefined;
  failOn?: ((text: string) => boolean) | undefined;
  failWith?: 'rate_limit' | 'upstream' | undefined;
}

function stripVietnameseAccents(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd');
}

function tokenize(text: string): { token: string; weight: number }[] {
  const clean = stripVietnameseAccents(text.toLowerCase());
  const rawWords = clean.match(/[a-z0-9]+/g) ?? [];
  if (rawWords.length === 0) return [];

  const filtered = rawWords.filter((w) => !VI_STOPWORDS.has(w));
  const words = filtered.length > 0 ? filtered : rawWords;

  const features: { token: string; weight: number }[] = words.map((w) => ({
    token: w,
    weight: 1,
  }));
  for (let i = 0; i + 1 < words.length; i += 1) {
    features.push({ token: `${words[i]}_${words[i + 1]}`, weight: 2 });
  }
  return features;
}

function embedDeterministic(text: string): number[] {
  const vec = new Float64Array(DIMENSIONS);
  const features = tokenize(text);

  if (features.length === 0) {
    // Always produce a deterministic non-zero unit vector (never all zeros -> no cosine NaN)
    vec[0] = 1;
    return Array.from(vec);
  }

  for (const { token, weight } of features) {
    const digest = crypto.createHash('sha256').update(token, 'utf8').digest();
    for (let k = 0; k < PROJECTIONS_PER_FEATURE; k += 1) {
      const offset = k * 4;
      const idx = digest.readUInt16BE(offset) % DIMENSIONS;
      const sign = ((digest[offset + 2] ?? 0) & 1) === 0 ? 1 : -1;
      vec[idx] = (vec[idx] ?? 0) + sign * weight;
    }
  }

  let normSq = 0;
  for (let i = 0; i < DIMENSIONS; i += 1) {
    const val = vec[i] ?? 0;
    normSq += val * val;
  }

  if (normSq === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const norm = Math.sqrt(normSq);
  const out = new Array<number>(DIMENSIONS);
  for (let i = 0; i < DIMENSIONS; i += 1) {
    out[i] = (vec[i] ?? 0) / norm;
  }
  return out;
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new LLMError('ABORTED', false, 'Embedding request aborted'));
    }
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LLMError('ABORTED', false, 'Embedding request aborted'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new LLMError('ABORTED', false, 'Embedding request aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Deterministic 768-dim L2-normalized fake embedding provider using feature hashing.
 * Texts sharing Vietnamese keywords produce significantly higher cosine similarity than unrelated texts.
 * Supports simulated latency, targeted failure injection, call counting, and AbortSignal cancellation.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  public readonly name = 'fake';
  public readonly model = 'fake-embedding-v1';
  public readonly dimensions = DIMENSIONS;

  public calls = 0;
  public lastTexts: string[] = [];

  private readonly latencyMs: number;
  private readonly failOn: ((text: string) => boolean) | undefined;
  private readonly failWith: 'rate_limit' | 'upstream';

  constructor(options: FakeEmbeddingOptions = {}) {
    this.latencyMs = options.latencyMs ?? 0;
    this.failOn = options.failOn;
    this.failWith = options.failWith ?? 'upstream';
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    this.calls += 1;
    this.lastTexts = [...texts];

    if (signal?.aborted) {
      throw new LLMError('ABORTED', false, 'Embedding request aborted');
    }

    if (this.latencyMs > 0) {
      await delayWithAbort(this.latencyMs, signal);
    }

    if (this.failOn) {
      for (const text of texts) {
        if (this.failOn(text)) {
          if (this.failWith === 'rate_limit') {
            throw new LLMError('RATE_LIMIT', true, 'Simulated embedding rate limit (429)');
          }
          throw new LLMError('UPSTREAM', true, 'Simulated embedding upstream error (5xx)');
        }
      }
    }

    return texts.map((text) => embedDeterministic(text));
  }
}

/** Computes cosine similarity between two equal-length vectors (utility for tests). */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) {
    throw new RangeError('Vectors must have identical non-zero length');
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
