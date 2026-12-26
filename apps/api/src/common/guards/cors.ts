import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { resolveTraceId, type RequestWithTraceId } from '../trace-id';
import { normalizeOrigin } from './origin';
import type { SiteRepository } from './site.repository';

export const CORS_ALLOWED_HEADERS = 'Authorization, Content-Type, X-Site-Key, X-Trace-Id';
export const CORS_ALLOWED_METHODS = 'GET, POST, OPTIONS';

/**
 * Sets strict per-origin CORS headers (never `*`). Always includes `Vary: Origin`
 * and `Access-Control-Allow-Credentials: true` for cross-site HttpOnly refresh cookies.
 */
export function applyStrictCorsHeaders(reply: FastifyReply, approvedOrigin: string): void {
  reply.header('Access-Control-Allow-Origin', approvedOrigin);
  reply.header('Vary', 'Origin');
  reply.header('Access-Control-Allow-Credentials', 'true');
}

/**
 * Registers a Fastify `onRequest` hook to handle browser CORS `OPTIONS` preflight requests
 * for `/v1/*` endpoints strictly against active sites' `allowed_origins`.
 */
export function registerStrictCorsPreflightHook(
  fastify: FastifyInstance,
  siteRepo: SiteRepository | null,
): void {
  fastify.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.method !== 'OPTIONS') return;
    if (!req.url.startsWith('/v1/')) return;

    const rawOrigin = req.headers['origin'];
    const normalized = normalizeOrigin(rawOrigin);
    const traceId =
      (req as FastifyRequest & RequestWithTraceId).traceId ??
      resolveTraceId(req.headers['x-trace-id']);
    reply.header('x-trace-id', traceId);
    reply.header('Vary', 'Origin');

    if (!normalized || !siteRepo) {
      await reply.status(403).send({
        error: {
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Nguồn truy cập không được phép.',
          trace_id: traceId,
        },
      });
      return reply;
    }

    const allowed = await siteRepo.isOriginAllowedForAnyActiveSite(normalized);
    if (!allowed) {
      await reply.status(403).send({
        error: {
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Nguồn truy cập không được phép.',
          trace_id: traceId,
        },
      });
      return reply;
    }

    applyStrictCorsHeaders(reply, normalized);
    reply.header('Access-Control-Allow-Methods', CORS_ALLOWED_METHODS);
    reply.header('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS);
    reply.header('Access-Control-Max-Age', '600');
    await reply.status(204).send();
    return reply;
  });
}
