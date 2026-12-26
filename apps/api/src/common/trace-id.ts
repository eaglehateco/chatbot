import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RequestWithTraceId {
  traceId?: string | undefined;
  headers?: Record<string, string | string[] | undefined> | undefined;
}

export function resolveTraceId(headerValue: string | string[] | undefined): string {
  const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (UUID_REGEX.test(trimmed)) {
      return trimmed.toLowerCase();
    }
  }
  return crypto.randomUUID();
}

export function registerTraceIdHook(fastify: FastifyInstance): void {
  fastify.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const traceId = resolveTraceId(req.headers['x-trace-id']);
    (req as FastifyRequest & RequestWithTraceId).traceId = traceId;
    reply.header('x-trace-id', traceId);
  });
}
