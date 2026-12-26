import crypto from 'node:crypto';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { REDIS_KEY_PREFIX, type Clock } from '@app/shared-types';

export interface RateLimitCheckInput {
  bucket: string;
  key: string;
  limit: number;
  windowSec: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  degraded: boolean;
}

/**
 * Atomic sliding-window rate limiter in Redis using a Sorted Set (works on Redis 5+ & 7+).
 * Returns: [allowed (0|1), currentCount, retryAfterMs]
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

local cutoff = nowMs - windowMs
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)

if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = nowMs
  if oldest and #oldest >= 2 then
    oldestScore = tonumber(oldest[2])
  end
  local retryMs = math.max(1000, (oldestScore + windowMs) - nowMs)
  return {0, count, retryMs}
end

redis.call('ZADD', key, nowMs, member)
redis.call('PEXPIRE', key, windowMs + 1000)
return {1, count + 1, 0}
`;

export interface RateLimiterServiceOptions {
  redis?: Redis | null | undefined;
  clock?: Clock | undefined;
  logger?: Logger | undefined;
  keyPrefix?: string | undefined;
  redisTimeoutMs?: number | undefined;
}

const DEFAULT_CLOCK: Clock = { now: () => new Date() };
const DEFAULT_REDIS_TIMEOUT_MS = 800;

/**
 * Distributed sliding-window rate limiter backed by Redis with automatic in-memory fallback
 * when Redis is unreachable or times out (degrades gracefully instead of failing API).
 */
export class RateLimiterService {
  private readonly redis: Redis | null;
  private readonly clock: Clock;
  private readonly logger: Logger | undefined;
  private readonly keyPrefix: string;
  private readonly redisTimeoutMs: number;
  private readonly memoryWindows = new Map<string, number[]>();
  private lastWarnAtMs = 0;

  constructor(options: RateLimiterServiceOptions = {}) {
    this.redis = options.redis ?? null;
    this.clock = options.clock ?? DEFAULT_CLOCK;
    this.logger = options.logger;
    this.keyPrefix = options.keyPrefix ?? `${REDIS_KEY_PREFIX}rl:`;
    this.redisTimeoutMs = options.redisTimeoutMs ?? DEFAULT_REDIS_TIMEOUT_MS;
  }

  private checkInMemory(
    redisKey: string,
    input: RateLimitCheckInput,
    nowMs: number,
  ): RateLimitDecision {
    const windowMs = input.windowSec * 1_000;
    const cutoff = nowMs - windowMs;
    const existing = this.memoryWindows.get(redisKey) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= input.limit) {
      const oldest = active[0] ?? nowMs;
      const retryMs = Math.max(1_000, oldest + windowMs - nowMs);
      this.memoryWindows.set(redisKey, active);
      return {
        allowed: false,
        limit: input.limit,
        remaining: 0,
        retryAfterSec: Math.ceil(retryMs / 1_000),
        degraded: true,
      };
    }

    active.push(nowMs);
    this.memoryWindows.set(redisKey, active);

    // Opportunistic cap to avoid unbounded memory growth under attack
    if (this.memoryWindows.size > 50_000) {
      const oldestKey = this.memoryWindows.keys().next().value;
      if (oldestKey) this.memoryWindows.delete(oldestKey);
    }

    return {
      allowed: true,
      limit: input.limit,
      remaining: Math.max(0, input.limit - active.length),
      retryAfterSec: 0,
      degraded: true,
    };
  }

  private warnDegraded(nowMs: number, err: unknown): void {
    if (nowMs - this.lastWarnAtMs < 10_000) return;
    this.lastWarnAtMs = nowMs;
    this.logger?.warn(
      { errName: err instanceof Error ? err.name : 'RedisError' },
      'Redis unavailable for rate limiting; degraded to in-memory sliding window',
    );
  }

  async consume(input: RateLimitCheckInput): Promise<RateLimitDecision> {
    const nowMs = this.clock.now().getTime();
    const redisKey = `${this.keyPrefix}${input.bucket}:${input.key}`;

    if (!this.redis) {
      return this.checkInMemory(redisKey, input, nowMs);
    }

    const windowMs = input.windowSec * 1_000;
    const member = `${nowMs}:${crypto.randomBytes(6).toString('hex')}`;

    let timer: NodeJS.Timeout | undefined;
    try {
      const evalPromise = this.redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        redisKey,
        String(nowMs),
        String(windowMs),
        String(input.limit),
        member,
      );
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('REDIS_RATE_LIMIT_TIMEOUT')),
          this.redisTimeoutMs,
        );
        timer.unref();
      });

      const raw = (await Promise.race([evalPromise, timeoutPromise])) as [number, number, number];
      const allowed = Number(raw[0]) === 1;
      const count = Number(raw[1]);
      const retryMs = Number(raw[2]);

      return {
        allowed,
        limit: input.limit,
        remaining: allowed ? Math.max(0, input.limit - count) : 0,
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(retryMs / 1_000)),
        degraded: false,
      };
    } catch (err) {
      this.warnDegraded(nowMs, err);
      return this.checkInMemory(redisKey, input, nowMs);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
