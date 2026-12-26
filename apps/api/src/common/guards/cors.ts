import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { resolveTraceId, type RequestWithTraceId } from '../trace-id';
import { normalizeOrigin } from './origin';
import type { SiteRepository } from './site.repository';

export const CORS_ALLOWED_HEADERS = 'Authorization, Content-Type, X-Site-Key, X-Trace-Id';
export const CORS_ALLOWED_METHODS = 'GET, POST, OPTIONS';
/** Response headers the widget needs to read (the 429 countdown and the error trace id) */
export const CORS_EXPOSED_HEADERS = 'Retry-After, X-Trace-Id';

/**
 * Sets strict per-origin CORS headers (never `*`). Always includes `Vary: Origin`
 * and `Access-Control-Allow-Credentials: true` for cross-site HttpOnly refresh cookies.
 */
export function applyStrictCorsHeaders(reply: FastifyReply, approvedOrigin: string): void {
  reply.header('Access-Control-Allow-Origin', approvedOrigin);
  reply.header('Vary', 'Origin');
  reply.header('Access-Control-Allow-Credentials', 'true');
  reply.header('Access-Control-Expose-Headers', CORS_EXPOSED_HEADERS);
}

/**
 * Registers a Fastify `onRequest` hook for `/v1/*`:
 * - answers browser `OPTIONS` preflight requests strictly against `sites.allowed_origins`;
 * - on every other request sets the CORS headers up front when the Origin belongs to a known site,
 *   so the widget can also read error responses (`TOKEN_EXPIRED`, `SITE_DISABLED`, 404, 500...).
 *
 * This only decides who may READ a response. Access itself is still decided by SiteGuard / JwtGuard,
 * which check the Origin against the one site being called.
 */
export function registerStrictCorsHook(
  fastify: FastifyInstance,
  siteRepo: SiteRepository | null,
): void {
  fastify.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/v1/')) return;

    reply.header('Vary', 'Origin');
    const isPreflight = req.method === 'OPTIONS';
    const normalized = normalizeOrigin(req.headers['origin']);

    let allowed = false;
    let lookupFailed = false;
    if (normalized && siteRepo) {
      try {
        allowed = await siteRepo.isOriginAllowedForAnySite(normalized);
      } catch {
        // The guard repeats the lookup and reports the failure through the exception filter
        lookupFailed = true;
      }
    }

    if (normalized && allowed) {
      applyStrictCorsHeaders(reply, normalized);
    }
    if (!isPreflight) return;

    const traceId =
      (req as FastifyRequest & RequestWithTraceId).traceId ??
      resolveTraceId(req.headers['x-trace-id']);
    reply.header('x-trace-id', traceId);

    if (!allowed) {
      const error = lookupFailed
        ? { code: 'INTERNAL', message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.' }
        : { code: 'ORIGIN_NOT_ALLOWED', message: 'Nguồn truy cập không được phép.' };
      await reply.status(lookupFailed ? 500 : 403).send({ error: { ...error, trace_id: traceId } });
      return reply;
    }

    reply.header('Access-Control-Allow-Methods', CORS_ALLOWED_METHODS);
    reply.header('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS);
    reply.header('Access-Control-Max-Age', '600');
    await reply.status(204).send();
    return reply;
  });
}
