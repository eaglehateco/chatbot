import type Redis from 'ioredis';
import { REDIS_KEY_PREFIX } from '@app/shared-types';

const DEFAULT_CACHE_TTL_SEC = 24 * 60 * 60;

export interface EmbeddingCache {
  get(model: string, contentHash: string): Promise<number[] | null>;
  set(model: string, contentHash: string, vector: number[]): Promise<void>;
}

export class NoopEmbeddingCache implements EmbeddingCache {
  async get(_model: string, _contentHash: string): Promise<number[] | null> {
    return null;
  }

  async set(_model: string, _contentHash: string, _vector: number[]): Promise<void> {
    // intentionally no-op
  }
}

/**
 * Redis-backed embedding cache keyed by `chatbox:embed:<model>:<contentHash>`.
 * Degrades gracefully on Redis errors so embedding jobs never fail due to cache unavailability.
 */
export class RedisEmbeddingCache implements EmbeddingCache {
  private readonly ttlSec: number;

  constructor(
    private readonly redis: Redis,
    ttlSec: number = DEFAULT_CACHE_TTL_SEC,
  ) {
    this.ttlSec = ttlSec;
  }

  private buildKey(model: string, contentHash: string): string {
    return `${REDIS_KEY_PREFIX}embed:${model}:${contentHash}`;
  }

  async get(model: string, contentHash: string): Promise<number[] | null> {
    try {
      const raw = await this.redis.get(this.buildKey(model, contentHash));
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (
        !Array.isArray(parsed) ||
        parsed.length === 0 ||
        !parsed.every((v) => typeof v === 'number' && Number.isFinite(v))
      ) {
        return null;
      }
      return parsed as number[];
    } catch {
      return null;
    }
  }

  async set(model: string, contentHash: string, vector: number[]): Promise<void> {
    try {
      await this.redis.set(
        this.buildKey(model, contentHash),
        JSON.stringify(vector),
        'EX',
        this.ttlSec,
      );
    } catch {
      // Cache write failure is non-fatal
    }
  }
}
