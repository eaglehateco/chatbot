import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';
import { formatVnDate } from '../local-date';

const DEFAULT_PENDING_STALE_MS = 5 * 60 * 1_000;
const DEFAULT_MAX_FAILED_RETRIES_PER_DAY = 3;
const DEFAULT_BATCH_SIZE = 50;

export interface EmbedSweepStats {
  stalePendingFound: number;
  failedRequeued: number;
  eventsEnqueued: number;
}

export interface EmbedSweepOptions {
  pendingStaleMs?: number | undefined;
  maxFailedRetriesPerDay?: number | undefined;
  batchSize?: number | undefined;
}

/**
 * Periodic sweep (every 5 minutes):
 * - Enqueues `embed.chunk` for active chunks stuck in `pending` longer than 5 minutes.
 * - Resets eligible `failed` chunks back to `pending` (max 3 retries per Vietnam day tracked in metadata)
 *   and enqueues `embed.chunk` in batches of 50.
 * Chunks already covered by an open `embed.chunk` event are not enqueued again.
 */
export async function sweepPendingAndFailedChunks(
  db: Db,
  clock: Clock,
  logger: Logger,
  options: EmbedSweepOptions = {},
): Promise<EmbedSweepStats> {
  const pendingStaleMs = options.pendingStaleMs ?? DEFAULT_PENDING_STALE_MS;
  const maxRetries = options.maxFailedRetriesPerDay ?? DEFAULT_MAX_FAILED_RETRIES_PER_DAY;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const now = clock.now();
  const cutoff = new Date(now.getTime() - pendingStaleMs);
  const todayIso = formatVnDate(now);

  return db.withTransaction(async (tx) => {
    // One sweep at a time, so that concurrent workers see each other's events
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('embed.sweep'))`);

    // 1. Requeue eligible failed chunks (fewer than 3 retries today)
    const failedRes = await tx.query<{ id: string; project_id: string }>(
      `UPDATE knowledge_chunks
       SET embedding_status = 'pending',
           metadata = jsonb_set(
             metadata,
             '{_embed_retry}',
             jsonb_build_object(
               'date', $1::text,
               'count', CASE
                 WHEN metadata->'_embed_retry'->>'date' = $1::text
                 THEN ((metadata->'_embed_retry'->>'count')::int + 1)
                 ELSE 1
               END
             ),
             true
           )
       WHERE is_active = true
         AND embedding_status = 'failed'
         AND (
           metadata->'_embed_retry' IS NULL
           OR metadata->'_embed_retry'->>'date' <> $1::text
           OR COALESCE((metadata->'_embed_retry'->>'count')::int, 0) < $2
         )
       RETURNING id, project_id`,
      [todayIso, maxRetries],
    );

    // 2. Find stale pending chunks (older than 5 minutes)
    const staleRes = await tx.query<{ id: string; project_id: string }>(
      `WITH open_ids AS (
         SELECT DISTINCT jsonb_array_elements_text(payload->'chunk_ids') AS id
         FROM outbox_events
         WHERE event_type = 'embed.chunk'
           AND status IN ('pending', 'processing', 'failed')
           AND jsonb_typeof(payload->'chunk_ids') = 'array'
       )
       SELECT kc.id, kc.project_id
       FROM knowledge_chunks kc
       LEFT JOIN open_ids o ON o.id = kc.id::text
       WHERE kc.is_active = true
         AND kc.embedding_status = 'pending'
         AND kc.updated_at <= $1
         AND o.id IS NULL
       ORDER BY kc.updated_at ASC`,
      [cutoff],
    );

    // Deduplicate and group chunk IDs by project_id
    const byProject = new Map<string, Set<string>>();
    const add = (projectId: string, chunkId: string): void => {
      let set = byProject.get(projectId);
      if (!set) {
        set = new Set<string>();
        byProject.set(projectId, set);
      }
      set.add(chunkId);
    };
    for (const r of failedRes.rows) add(r.project_id, r.id);
    for (const r of staleRes.rows) add(r.project_id, r.id);

    let eventsEnqueued = 0;
    for (const [projectId, idSet] of byProject.entries()) {
      const ids = Array.from(idSet);
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const chunkIds = ids.slice(offset, offset + batchSize);
        await tx.query(
          `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload)
           VALUES ('embed.chunk', 'projects', $1::uuid, $2::jsonb)`,
          [projectId, JSON.stringify({ project_id: projectId, chunk_ids: chunkIds })],
        );
        eventsEnqueued += 1;
      }
    }

    const stats: EmbedSweepStats = {
      stalePendingFound: staleRes.rows.length,
      failedRequeued: failedRes.rows.length,
      eventsEnqueued,
    };

    if (eventsEnqueued > 0) {
      logger.info(stats, 'Embed sweep enqueued pending/failed chunks');
    }
    return stats;
  });
}
