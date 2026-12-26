/**
 * Strict Origin normalization and exact matching (scheme + host + port).
 * Rejects paths, query strings, wildcards, and suffix tricks like `https://abc.vn.evil.com`.
 */
export function normalizeOrigin(raw: string | string[] | undefined): string | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed === 'null') return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  // Reject any explicit path component (e.g. "https://abc.vn/foo" or trailing slash)
  if (parsed.pathname !== '/' || trimmed.endsWith('/')) {
    return null;
  }

  // Canonical scheme://hostname[:non-default-port]
  return parsed.origin.toLowerCase();
}

export function isOriginAllowed(
  rawOrigin: string | string[] | undefined,
  allowedOrigins: readonly string[],
): boolean {
  const normalized = normalizeOrigin(rawOrigin);
  if (!normalized) return false;

  for (const allowed of allowedOrigins) {
    const normalizedAllowed = normalizeOrigin(allowed);
    if (normalizedAllowed !== null && normalizedAllowed === normalized) {
      return true;
    }
  }
  return false;
}
