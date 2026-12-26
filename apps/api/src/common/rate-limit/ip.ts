import net from 'node:net';
import type { FastifyRequest } from 'fastify';

export interface TrustedProxyRule {
  raw: string;
  ip?: string | undefined;
  ipv4Int?: number | undefined;
  mask?: number | undefined;
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  return trimmed;
}

function ipv4ToInt(ip: string): number | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return (
    (((parts[0]! << 24) >>> 0) +
      ((parts[1]! << 16) >>> 0) +
      ((parts[2]! << 8) >>> 0) +
      parts[3]!) >>>
    0
  );
}

export function parseTrustedProxies(raw: string | undefined): TrustedProxyRule[] {
  if (!raw || raw.trim().length === 0) return [];
  const rules: TrustedProxyRule[] = [];
  for (const part of raw.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const slashIdx = token.indexOf('/');
    if (slashIdx > 0) {
      const baseIp = normalizeIp(token.slice(0, slashIdx));
      const bits = Number(token.slice(slashIdx + 1));
      const baseInt = ipv4ToInt(baseIp);
      if (baseInt !== null && Number.isInteger(bits) && bits >= 0 && bits <= 32) {
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        rules.push({ raw: token, ipv4Int: (baseInt & mask) >>> 0, mask });
      }
    } else {
      const ip = normalizeIp(token);
      if (net.isIP(ip) !== 0) {
        rules.push({ raw: token, ip });
      }
    }
  }
  return rules;
}

/** Entries `parseTrustedProxies` cannot use, so a typo stops startup instead of being ignored. */
export function findInvalidTrustedProxies(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && parseTrustedProxies(part).length === 0);
}

export function isTrustedProxy(rawIp: string, rules: readonly TrustedProxyRule[]): boolean {
  if (rules.length === 0) return false;
  const ip = normalizeIp(rawIp);
  const ipInt = ipv4ToInt(ip);
  for (const rule of rules) {
    if (rule.ip !== undefined && rule.ip === ip) {
      return true;
    }
    if (
      ipInt !== null &&
      rule.ipv4Int !== undefined &&
      rule.mask !== undefined &&
      (ipInt & rule.mask) >>> 0 === rule.ipv4Int
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts client IP safely: ONLY trusts `X-Forwarded-For` when the direct peer IP belongs
 * to `trustedProxies` (walking right-to-left skipping trusted hops). Defaults to direct socket IP.
 */
export function extractClientIp(
  req: Pick<FastifyRequest, 'ip' | 'headers' | 'socket'>,
  trustedProxies: readonly TrustedProxyRule[],
): string {
  const peerRaw = req.socket?.remoteAddress || req.ip || '127.0.0.1';
  const peerIp = normalizeIp(peerRaw);

  if (!isTrustedProxy(peerIp, trustedProxies)) {
    return peerIp;
  }

  const xffHeader = req.headers['x-forwarded-for'];
  const xffRaw = Array.isArray(xffHeader) ? xffHeader.join(',') : xffHeader;
  if (!xffRaw) return peerIp;

  const hops = xffRaw
    .split(',')
    .map((h) => normalizeIp(h))
    .filter((h) => net.isIP(h) !== 0);

  if (hops.length === 0) return peerIp;

  // Walk right-to-left and pick the first non-trusted hop
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    const hop = hops[i]!;
    if (!isTrustedProxy(hop, trustedProxies)) {
      return hop;
    }
  }
  return hops[0] ?? peerIp;
}
