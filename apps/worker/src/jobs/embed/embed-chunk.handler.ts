import { z } from 'zod';
import { LLMError, type EmbeddingProvider } from '@app/shared-types';
import type { HandlerContext, OutboxEventRow, OutboxHandler } from '../../runner';
import { NoopEmbeddingCache, type EmbeddingCache } from './embedding-cache';

const EXPECTED_VECTOR_DIMENSIONS = 768;
const MAX_BATCH_SIZE = 50;

const EmbedChunkPayloadSchema = z.object({
  project_id: z.string().uuid().optional(),
  chunk_ids: z.array(z.string().uuid()).optional(),
});

export class EmbeddingDimensionError extends Error {
  constructor(expected: number, actual: number) {
    super(`Embedding vector dimension mismatch: expected ${expected}, received ${actual}`);
    this.name = 'EmbeddingDimensionError';
  }
}

interface PendingChunkRow {
  id: string;
  content: string;
  content_hash: string;
}

export interface EmbedChunkHandlerOptions {
  provider: EmbeddingProvider;
  cache?: EmbeddingCache | undefined;
  batchSize?: number | undefined;
}

function assertValidVector(vec: number[] | undefined, expectedDims: number): number[] {
  if (!vec || !Array.isArray(vec) || vec.length !== expectedDims) {
    throw new EmbeddingDimensionError(expectedDims, vec ? vec.length : 0);
  }
  for (let i = 0; i < vec.length; i += 1) {
    const val = vec[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Embedding vector contains non-finite value at index ${i}`);
    }
  }
  return vec;
}

function formatPgVector(vec: readonly number[]): string {
  return `[${vec.join(',')}]`;
}

function isTransientError(err: unknown): boolean {
  if (err instanceof EmbeddingDimensionError) return false;
  if (err instanceof LLMError) {
    return err.retryable || err.code === 'ABORTED';
  }
  return false;
}

/**
 * Outbox handler for `embed.chunk`.
 * Processes up to 50 pending chunks per invocation, checks vector dimensions = 768,
 * updates conditionally on `(id, content_hash)`, uses optional Redis cache, and isolates
 * permanent single-chunk failures so the remaining 49 chunks still complete as `done`.
 */
export function createEmbedChunkHandler(options: EmbedChunkHandlerOptions): OutboxHandler {
  const { provider } = options;
  const cache: EmbeddingCache = options.cache ?? new NoopEmbeddingCache();
  const batchSize = Math.max(1, Math.min(options.batchSize ?? MAX_BATCH_SIZE, MAX_BATCH_SIZE));

  return async (event: OutboxEventRow, ctx: HandlerContext): Promise<void> => {
    if (provider.dimensions !== EXPECTED_VECTOR_DIMENSIONS) {
      throw new EmbeddingDimensionError(EXPECTED_VECTOR_DIMENSIONS, provider.dimensions);
    }

    const parsed = EmbedChunkPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new Error(`Invalid embed.chunk payload for event ${event.id}`);
    }

    const requestedIds = parsed.data.chunk_ids;
    const chunksRes =
      requestedIds && requestedIds.length > 0
        ? await ctx.db.query<PendingChunkRow>(
            `SELECT id, content, content_hash
             FROM knowledge_chunks
             WHERE id = ANY($1::uuid[])
               AND is_active = true
               AND embedding_status = 'pending'
             ORDER BY id ASC
             LIMIT $2`,
            [requestedIds, batchSize],
          )
        : await ctx.db.query<PendingChunkRow>(
            `SELECT id, content, content_hash
             FROM knowledge_chunks
             WHERE is_active = true
               AND embedding_status = 'pending'
             ORDER BY updated_at ASC
             LIMIT $1`,
            [batchSize],
          );

    const chunks = chunksRes.rows;
    if (chunks.length === 0) {
      return;
    }

    const toWrite: { id: string; contentHash: string; vector: number[] }[] = [];
    const cacheMisses: PendingChunkRow[] = [];

    // 1. Check cache first (by model + content_hash)
    for (const chunk of chunks) {
      const cached = await cache.get(provider.model, chunk.content_hash);
      if (cached && cached.length === EXPECTED_VECTOR_DIMENSIONS) {
        toWrite.push({ id: chunk.id, contentHash: chunk.content_hash, vector: cached });
      } else {
        cacheMisses.push(chunk);
      }
    }

    const permanentFailedIds: string[] = [];
    let deferredTransientError: unknown = null;

    // 2. Call provider in batch for cache misses
    if (cacheMisses.length > 0) {
      try {
        const vectors = await provider.embed(
          cacheMisses.map((c) => c.content),
          ctx.signal,
        );
        if (vectors.length !== cacheMisses.length) {
          throw new Error(
            `Embedding count mismatch: requested ${cacheMisses.length}, received ${vectors.length}`,
          );
        }
        for (let i = 0; i < cacheMisses.length; i += 1) {
          const chunk = cacheMisses[i] as PendingChunkRow;
          const vec = assertValidVector(vectors[i], EXPECTED_VECTOR_DIMENSIONS);
          toWrite.push({ id: chunk.id, contentHash: chunk.content_hash, vector: vec });
          await cache.set(provider.model, chunk.content_hash, vec);
        }
      } catch (batchErr) {
        if (batchErr instanceof EmbeddingDimensionError || isTransientError(batchErr)) {
          throw batchErr;
        }

        // Permanent data error on batch -> isolate by embedding chunks 1-by-1
        ctx.logger.warn(
          { eventId: event.id, batchSize: cacheMisses.length },
          'Batch embedding failed with data error; falling back to per-chunk isolation',
        );

        for (const chunk of cacheMisses) {
          try {
            const singleVecs = await provider.embed([chunk.content], ctx.signal);
            const vec = assertValidVector(singleVecs[0], EXPECTED_VECTOR_DIMENSIONS);
            toWrite.push({ id: chunk.id, contentHash: chunk.content_hash, vector: vec });
            await cache.set(provider.model, chunk.content_hash, vec);
          } catch (singleErr) {
            if (singleErr instanceof EmbeddingDimensionError) {
              throw singleErr;
            }
            if (isTransientError(singleErr)) {
              deferredTransientError = singleErr;
            } else {
              permanentFailedIds.push(chunk.id);
              ctx.logger.error(
                { chunkId: chunk.id, eventId: event.id },
                'Permanent embedding failure on chunk; marking embedding_status=failed',
              );
            }
          }
        }
      }
    }

    // 3. Persist succeeded embeddings conditionally on (id, content_hash) in a single batched UPDATE
    if (toWrite.length > 0) {
      await ctx.db.query(
        `UPDATE knowledge_chunks kc
         SET embedding = v.vec::vector(768),
             embedding_model = $1,
             embedding_status = 'done'
         FROM UNNEST($2::uuid[], $3::text[], $4::text[]) AS v(id, ch, vec)
         WHERE kc.id = v.id AND kc.content_hash = v.ch`,
        [
          provider.model,
          toWrite.map((x) => x.id),
          toWrite.map((x) => x.contentHash),
          toWrite.map((x) => formatPgVector(x.vector)),
        ],
      );
    }

    // 4. Mark permanently failed chunks as `failed` without blocking the other 49 chunks
    if (permanentFailedIds.length > 0) {
      await ctx.db.query(
        `UPDATE knowledge_chunks
         SET embedding_status = 'failed'
         WHERE id = ANY($1::uuid[]) AND embedding_status = 'pending'`,
        [permanentFailedIds],
      );
    }

    ctx.logger.info(
      {
        eventId: event.id,
        embedded: toWrite.length,
        failed: permanentFailedIds.length,
        model: provider.model,
      },
      'Completed embed.chunk batch',
    );

    if (deferredTransientError) {
      throw deferredTransientError;
    }
  };
}
