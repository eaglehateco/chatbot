import crypto from 'node:crypto';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { REDIS_KEY_PREFIX, type Clock } from '@app/shared-types';
import { constantTimeEqual, sha256Hex } from '@app/core-utils';

export const REFRESH_COOKIE_NAME = 'chatbox_rt';
export const REFRESH_TTL_SEC = 24 * 60 * 60; // 24 hours
export const REFRESH_COOKIE_PATH = '/v1/sessions';
/**
 * Two tabs (or a retry after a lost response) can present the same cookie at nearly the same time.
 * Within this window the token retired by the LAST rotation gets the same successor again instead of
 * being treated as theft. Older tokens, or the same one after the window, still revoke the session.
 */
export const REFRESH_REUSE_GRACE_MS = 10_000;
const MAX_RETIRED_HASHES = 10;
const MAX_FALLBACK_RECORDS = 10_000;

interface StoredRefreshRecord {
  activeHash: string;
  retiredHashes: string[];
  /** Random seed of the last rotation; useless without the raw retired token */
  rotationSeed?: string | undefined;
  updatedAtMs: number;
  expiresAtMs: number;
}

export type RefreshRotateOutcome =
  | { status: 'rotated'; newToken: string }
  | { status: 'reused' }
  | { status: 'invalid' }
  | { status: 'unavailable' };

/**
 * Atomic Lua script for refresh token rotation with reuse detection.
 * Returns [status, seed]:
 *   - "ROTATED" when providedHash matches activeHash (replaces with newHash, pushes old to retiredHashes)
 *   - "GRACE" when providedHash was retired by the last rotation within the grace window
 *   - "REUSED" when providedHash otherwise matches any retiredHash (deletes key immediately)
 *   - "INVALID" when key missing or hash does not match
 */
const ROTATE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'INVALID', ''}
end
local rec = cjson.decode(raw)
local provided = ARGV[1]
local nextHash = ARGV[2]
local ttlSec = tonumber(ARGV[3])
local nowMs = tonumber(ARGV[4])
local maxRetired = tonumber(ARGV[5])
local seed = ARGV[6]
local graceMs = tonumber(ARGV[7])

if rec.activeHash == provided then
  local retired = rec.retiredHashes or {}
  table.insert(retired, 1, provided)
  while #retired > maxRetired do
    table.remove(retired)
  end
  rec.activeHash = nextHash
  rec.retiredHashes = retired
  rec.rotationSeed = seed
  rec.updatedAtMs = nowMs
  rec.expiresAtMs = nowMs + (ttlSec * 1000)
  redis.call('SET', KEYS[1], cjson.encode(rec), 'EX', ttlSec)
  return {'ROTATED', seed}
end

local retired = rec.retiredHashes or {}
if retired[1] == provided and rec.rotationSeed and nowMs - rec.updatedAtMs <= graceMs then
  return {'GRACE', rec.rotationSeed}
end
for i = 1, #retired do
  if retired[i] == provided then
    redis.call('DEL', KEYS[1])
    return {'REUSED', ''}
  end
end

return {'INVALID', ''}
`;

export function generateRefreshToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * 256-bit successor derived from the raw token and a random per-rotation seed, so a repeated request
 * can be answered with the same successor while Redis still stores no raw token.
 */
function deriveNextToken(rawToken: string, seed: string): string {
  return crypto.createHmac('sha256', rawToken).update(seed).digest('base64url');
}

/**
 * Cookies are scoped to one session, so two chats open in the same browser never overwrite or clear
 * each other's refresh token.
 */
function refreshCookiePath(sessionId: string): string {
  return `${REFRESH_COOKIE_PATH}/${sessionId.toLowerCase()}`;
}

export function buildRefreshCookieHeader(
  token: string,
  sessionId: string,
  opts: { maxAgeSec?: number; secure?: boolean } = {},
): string {
  const maxAge = opts.maxAgeSec ?? REFRESH_TTL_SEC;
  const parts = [
    `${REFRESH_COOKIE_NAME}=${token}`,
    'HttpOnly',
    ...(opts.secure === false ? [] : ['Secure']),
    'SameSite=None',
    `Path=${refreshCookiePath(sessionId)}`,
    `Max-Age=${maxAge}`,
  ];
  return parts.join('; ');
}

export function buildClearRefreshCookieHeader(
  sessionId: string,
  opts: { secure?: boolean } = {},
): string {
  const parts = [
    `${REFRESH_COOKIE_NAME}=`,
    'HttpOnly',
    ...(opts.secure === false ? [] : ['Secure']),
    'SameSite=None',
    `Path=${refreshCookiePath(sessionId)}`,
    'Max-Age=0',
  ];
  return parts.join('; ');
}

export function parseCookieHeader(
  cookieHeader: string | string[] | undefined,
  cookieName: string = REFRESH_COOKIE_NAME,
): string | null {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === cookieName) {
      const val = part.slice(idx + 1).trim();
      return val.length > 0 ? val : null;
    }
  }
  return null;
}

export interface RefreshTokenStoreOptions {
  redis?: Redis | null | undefined;
  clock?: Clock | undefined;
  logger?: Logger | undefined;
  ttlSec?: number | undefined;
  keyPrefix?: string | undefined;
}

const DEFAULT_CLOCK: Clock = { now: () => new Date() };

export class RefreshTokenStore {
  private readonly redis: Redis | null;
  private readonly clock: Clock;
  private readonly logger: Logger | undefined;
  private readonly ttlSec: number;
  private readonly keyPrefix: string;
  private readonly fallbackMemory = new Map<string, StoredRefreshRecord>();

  constructor(options: RefreshTokenStoreOptions = {}) {
    this.redis = options.redis ?? null;
    this.clock = options.clock ?? DEFAULT_CLOCK;
    this.logger = options.logger;
    this.ttlSec = options.ttlSec ?? REFRESH_TTL_SEC;
    this.keyPrefix = options.keyPrefix ?? `${REDIS_KEY_PREFIX}refresh:`;
  }

  private keyFor(sessionId: string): string {
    return `${this.keyPrefix}${sessionId}`;
  }

  async issue(sessionId: string): Promise<string> {
    const rawToken = generateRefreshToken();
    const hash = sha256Hex(rawToken);
    const nowMs = this.clock.now().getTime();
    const record: StoredRefreshRecord = {
      activeHash: hash,
      retiredHashes: [],
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlSec * 1000,
    };

    const key = this.keyFor(sessionId);
    if (this.redis) {
      try {
        await this.redis.set(key, JSON.stringify(record), 'EX', this.ttlSec);
        return rawToken;
      } catch (err) {
        this.logger?.warn(
          { errName: err instanceof Error ? err.name : 'RedisError' },
          'Redis unavailable while issuing refresh token; degrading to memory store',
        );
      }
    }

    this.fallbackMemory.delete(key);
    this.fallbackMemory.set(key, record);
    if (this.fallbackMemory.size > MAX_FALLBACK_RECORDS) {
      const oldestKey = this.fallbackMemory.keys().next().value;
      if (oldestKey !== undefined) this.fallbackMemory.delete(oldestKey);
    }
    return rawToken;
  }

  async rotate(sessionId: string, providedToken: string): Promise<RefreshRotateOutcome> {
    const providedHash = sha256Hex(providedToken);
    const seed = crypto.randomBytes(32).toString('base64url');
    const nextToken = deriveNextToken(providedToken, seed);
    const nextHash = sha256Hex(nextToken);
    const nowMs = this.clock.now().getTime();
    const key = this.keyFor(sessionId);

    let redisFailed = false;
    if (this.redis) {
      try {
        const res = (await this.redis.eval(
          ROTATE_LUA,
          1,
          key,
          providedHash,
          nextHash,
          String(this.ttlSec),
          String(nowMs),
          String(MAX_RETIRED_HASHES),
          seed,
          String(REFRESH_REUSE_GRACE_MS),
        )) as [string, string];
        const [status, storedSeed] = res;
        if (status === 'ROTATED' || status === 'GRACE') {
          return { status: 'rotated', newToken: deriveNextToken(providedToken, storedSeed) };
        }
        if (status === 'REUSED') {
          return { status: 'reused' };
        }
        // Not in Redis: it may have been issued to memory while Redis was down, so check there too
      } catch (err) {
        redisFailed = true;
        this.logger?.warn(
          { errName: err instanceof Error ? err.name : 'RedisError' },
          'Redis unavailable while rotating refresh token; checking memory store',
        );
      }
    }

    const existing = this.fallbackMemory.get(key);
    if (!existing || existing.expiresAtMs <= nowMs) {
      this.fallbackMemory.delete(key);
      // The session may still be valid in Redis: say "try again", not "logged out"
      return { status: redisFailed ? 'unavailable' : 'invalid' };
    }

    const providedBuf = Buffer.from(providedHash, 'hex');
    const activeBuf = Buffer.from(existing.activeHash, 'hex');
    if (constantTimeEqual(providedBuf, activeBuf)) {
      existing.retiredHashes = [existing.activeHash, ...existing.retiredHashes].slice(
        0,
        MAX_RETIRED_HASHES,
      );
      existing.activeHash = nextHash;
      existing.rotationSeed = seed;
      existing.updatedAtMs = nowMs;
      existing.expiresAtMs = nowMs + this.ttlSec * 1000;
      return { status: 'rotated', newToken: nextToken };
    }

    const lastRetired = existing.retiredHashes[0];
    if (
      lastRetired !== undefined &&
      existing.rotationSeed !== undefined &&
      nowMs - existing.updatedAtMs <= REFRESH_REUSE_GRACE_MS &&
      constantTimeEqual(providedBuf, Buffer.from(lastRetired, 'hex'))
    ) {
      return {
        status: 'rotated',
        newToken: deriveNextToken(providedToken, existing.rotationSeed),
      };
    }

    for (const retired of existing.retiredHashes) {
      if (constantTimeEqual(providedBuf, Buffer.from(retired, 'hex'))) {
        this.fallbackMemory.delete(key);
        return { status: 'reused' };
      }
    }

    return { status: 'invalid' };
  }

  async revoke(sessionId: string): Promise<void> {
    const key = this.keyFor(sessionId);
    this.fallbackMemory.delete(key);
    if (this.redis) {
      await this.redis.del(key).catch(() => undefined);
    }
  }
}
