import crypto from 'node:crypto';
import { AppError, JWT_TTL_SEC, type Clock } from '@app/shared-types';
import { constantTimeEqual } from '@app/core-utils';

export interface JwtClaims {
  sub: string;
  sid: string;
  site: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface SignJwtInput {
  sub: string;
  sid: string;
  site: string;
  ttlSec?: number | undefined;
}

export interface SignedJwtResult {
  token: string;
  expiresIn: number;
  jti: string;
  iat: number;
  exp: number;
}

export interface JwtServiceConfig {
  activeKid: string;
  /** Map of kid -> secret (>= 32 bytes / 256 bits) for signing (activeKid) and key rotation verification */
  keys: Record<string, string | Buffer>;
  defaultTtlSec?: number | undefined;
  clock?: Clock | undefined;
}

const DEFAULT_CLOCK: Clock = { now: () => new Date() };
const MIN_KEY_BYTES = 32;

function toKeyBuffer(raw: string | Buffer, kid: string): Buffer {
  const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
  if (buf.length < MIN_KEY_BYTES) {
    throw new Error(`JWT signing key for kid "${kid}" must be at least ${MIN_KEY_BYTES} bytes`);
  }
  return buf;
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function base64UrlDecodeJson(segment: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const json = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Parses `JWT_VERIFY_KEYS` (`{"<kid>":"<secret>"}`). Errors never quote the input, which holds secrets.
 */
export function parseJwtVerifyKeys(raw: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('JWT_VERIFY_KEYS must be a valid JSON object');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('JWT_VERIFY_KEYS must be a JSON object mapping kid to secret');
  }
  const keys: Record<string, string> = {};
  for (const [kid, secret] of Object.entries(parsed as Record<string, unknown>)) {
    if (!kid.trim()) {
      throw new Error('JWT_VERIFY_KEYS contains an empty kid');
    }
    if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < MIN_KEY_BYTES) {
      throw new Error(`JWT_VERIFY_KEYS: every secret must be at least ${MIN_KEY_BYTES} bytes`);
    }
    keys[kid] = secret;
  }
  return keys;
}

/**
 * HS256 (>= 256-bit HMAC-SHA256) JWT service using Node built-in `node:crypto`.
 * Supports multi-key rotation via `kid` header and strictly rejects `alg: none` or mismatched algorithms.
 */
export class JwtService {
  private readonly activeKid: string;
  private readonly keys: Map<string, Buffer>;
  private readonly defaultTtlSec: number;
  private readonly clock: Clock;

  constructor(config: JwtServiceConfig) {
    const keyEntries = Object.entries(config.keys);
    if (keyEntries.length === 0) {
      throw new Error('JwtService requires at least one signing key');
    }
    this.keys = new Map();
    for (const [kid, rawKey] of keyEntries) {
      if (!kid.trim()) {
        throw new Error('JWT kid must be non-empty');
      }
      this.keys.set(kid, toKeyBuffer(rawKey, kid));
    }
    if (!this.keys.has(config.activeKid)) {
      throw new Error(`Active JWT kid "${config.activeKid}" is not present in keys`);
    }
    this.activeKid = config.activeKid;
    this.defaultTtlSec = config.defaultTtlSec ?? JWT_TTL_SEC;
    this.clock = config.clock ?? DEFAULT_CLOCK;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env, clock?: Clock): JwtService {
    const activeKid = (env['JWT_KID'] ?? 'k1').trim() || 'k1';
    const activeKey = env['JWT_SIGNING_KEY'];
    if (!activeKey || Buffer.byteLength(activeKey, 'utf8') < MIN_KEY_BYTES) {
      throw new Error('JWT_SIGNING_KEY must be at least 32 bytes');
    }
    const keys: Record<string, string> = {};
    const extraRaw = env['JWT_VERIFY_KEYS'];
    if (extraRaw && extraRaw.trim().length > 0) {
      Object.assign(keys, parseJwtVerifyKeys(extraRaw));
    }
    keys[activeKid] = activeKey;
    const ttl = env['JWT_TTL_SEC'] ? Number(env['JWT_TTL_SEC']) : JWT_TTL_SEC;
    return new JwtService({
      activeKid,
      keys,
      defaultTtlSec: Number.isFinite(ttl) && ttl > 0 ? Math.trunc(ttl) : JWT_TTL_SEC,
      clock,
    });
  }

  sign(input: SignJwtInput): SignedJwtResult {
    const nowSec = Math.floor(this.clock.now().getTime() / 1000);
    const expiresIn = input.ttlSec ?? this.defaultTtlSec;
    const exp = nowSec + expiresIn;
    const jti = crypto.randomUUID();

    const headerSeg = base64UrlEncodeJson({
      alg: 'HS256',
      typ: 'JWT',
      kid: this.activeKid,
    });
    const payloadSeg = base64UrlEncodeJson({
      sub: input.sub,
      sid: input.sid,
      site: input.site,
      iat: nowSec,
      exp,
      jti,
    });

    const signingInput = `${headerSeg}.${payloadSeg}`;
    const key = this.keys.get(this.activeKid)!;
    const sigSeg = crypto.createHmac('sha256', key).update(signingInput).digest('base64url');

    return {
      token: `${signingInput}.${sigSeg}`,
      expiresIn,
      jti,
      iat: nowSec,
      exp,
    };
  }

  verify(token: string): JwtClaims {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
    if (!headerSeg || !payloadSeg || !sigSeg) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const header = base64UrlDecodeJson(headerSeg);
    if (!header || header['alg'] !== 'HS256') {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }
    if (header['typ'] !== undefined && header['typ'] !== 'JWT') {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const kid = header['kid'];
    if (typeof kid !== 'string' || !this.keys.has(kid)) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    if (!/^[A-Za-z0-9_-]+$/.test(sigSeg)) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const key = this.keys.get(kid)!;
    const expectedSig = crypto
      .createHmac('sha256', key)
      .update(`${headerSeg}.${payloadSeg}`)
      .digest();
    const providedSig = Buffer.from(sigSeg, 'base64url');

    if (!constantTimeEqual(expectedSig, providedSig)) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const payload = base64UrlDecodeJson(payloadSeg);
    if (!payload) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const { sub, sid, site, iat, exp, jti } = payload;
    if (
      typeof sub !== 'string' ||
      sub.length === 0 ||
      typeof sid !== 'string' ||
      sid.length === 0 ||
      typeof site !== 'string' ||
      site.length === 0 ||
      typeof jti !== 'string' ||
      jti.length === 0 ||
      typeof iat !== 'number' ||
      !Number.isFinite(iat) ||
      typeof exp !== 'number' ||
      !Number.isFinite(exp)
    ) {
      throw new AppError('TOKEN_INVALID', 401, 'Phiên đăng nhập không hợp lệ.');
    }

    const nowSec = Math.floor(this.clock.now().getTime() / 1000);
    if (nowSec >= exp) {
      throw new AppError('TOKEN_EXPIRED', 401, 'Phiên đăng nhập đã hết hạn, vui lòng làm mới.');
    }

    return { sub, sid, site, iat, exp, jti };
  }
}
