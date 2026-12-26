import { z } from 'zod';
import type { SourceType, Tx } from '@app/shared-types';
import type { HandlerContext, HandlerResult, OutboxEventRow, OutboxHandler } from '../../runner';
import { formatVnDate } from '../local-date';
import {
  buildAmenityChunk,
  buildBuildingChunk,
  buildDocumentChunks,
  buildFaqChunk,
  buildPolicyChunk,
  buildProjectChunk,
  buildUnitChunk,
  stableJsonStringify,
  type AmenitySourceRow,
  type BuildingSourceRow,
  type DesiredChunk,
  type DocumentSourceRow,
  type FaqSourceRow,
  type PolicySourceRow,
  type ProjectSourceRow,
  type UnitSourceRow,
} from './chunk-templates';

const DEFAULT_DEBOUNCE_MS = 10_000;
const DEFAULT_MAX_DEBOUNCE_WAIT_MS = 60_000;
const DEFAULT_EMBED_BATCH_SIZE = 50;
const SQL_WRITE_BATCH_SIZE = 500;

const ChunkRebuildPayloadSchema = z.object({
  project_id: z.string().uuid(),
  op: z.string().optional(),
  first_seen_at: z.string().optional(),
});

export interface ChunkRebuildStats {
  projectId: string;
  inserted: number;
  contentUpdated: number;
  metaUpdated: number;
  deactivated: number;
  unchanged: number;
  embedEventsEnqueued: number;
}

export interface ChunkRebuildOptions {
  debounceMs?: number | undefined;
  maxDebounceWaitMs?: number | undefined;
  embedBatchSize?: number | undefined;
  onRebuildExecuted?: ((stats: ChunkRebuildStats) => void) | undefined;
}

/** `_embed_retry` is written by the embed sweep, not derived from source data. */
function withoutEmbedRetry(metadata: Record<string, unknown> | null): Record<string, unknown> {
  const { _embed_retry: _ignored, ...rest } = metadata ?? {};
  return rest;
}

interface ExistingChunkRow {
  id: string;
  source_type: SourceType;
  source_id: string;
  chunk_index: number;
  title: string | null;
  metadata: Record<string, unknown> | null;
  content_hash: string;
  is_active: boolean;
  embedding_status: string;
}

async function loadDesiredChunksForProject(
  tx: Tx,
  projectId: string,
  todayIso: string,
): Promise<DesiredChunk[]> {
  const prjRes = await tx.query<ProjectSourceRow>(
    `SELECT id, name, developer, project_type, address, district, city,
            handover_date::text AS handover_date, legal_status, description, highlights
     FROM projects
     WHERE id = $1::uuid AND is_active = true`,
    [projectId],
  );
  const project = prjRes.rows[0];
  if (!project) {
    // Project deleted or deactivated -> deactivate all existing chunks
    return [];
  }

  const buildingsRes = await tx.query<BuildingSourceRow>(
    `SELECT id, name, total_floors, description
     FROM buildings
     WHERE project_id = $1::uuid
     ORDER BY name ASC`,
    [projectId],
  );
  const unitsRes = await tx.query<UnitSourceRow>(
    `SELECT u.id, u.code, b.name AS building_name, u.floor, u.unit_type,
            u.bedrooms, u.bathrooms, u.area_gross_m2, u.area_net_m2,
            u.direction, u.balcony_direction, u.view, u.price, u.price_note, u.status
     FROM units u
     LEFT JOIN buildings b ON b.id = u.building_id
     WHERE u.project_id = $1::uuid
     ORDER BY u.code ASC`,
    [projectId],
  );
  const amenitiesRes = await tx.query<AmenitySourceRow>(
    `SELECT id, category, name, description, is_internal, distance_km, travel_min
     FROM amenities
     WHERE project_id = $1::uuid
     ORDER BY sort_order ASC, name ASC`,
    [projectId],
  );
  const policiesRes = await tx.query<PolicySourceRow>(
    `SELECT id, policy_type, title, content,
            valid_from::text AS valid_from, valid_to::text AS valid_to
     FROM sales_policies
     WHERE project_id = $1::uuid
       AND is_active = true
       AND (valid_from IS NULL OR valid_from <= $2::date)
       AND (valid_to IS NULL OR valid_to >= $2::date)
     ORDER BY policy_type ASC, title ASC`,
    [projectId, todayIso],
  );
  const faqsRes = await tx.query<FaqSourceRow>(
    `SELECT id, question, answer
     FROM faqs
     WHERE project_id = $1::uuid AND is_active = true
     ORDER BY sort_order ASC, question ASC`,
    [projectId],
  );
  const docsRes = await tx.query<DocumentSourceRow>(
    `SELECT id, title, doc_type, version, extracted_text
     FROM project_documents
     WHERE project_id = $1::uuid AND is_active = true
     ORDER BY title ASC`,
    [projectId],
  );

  const desired: DesiredChunk[] = [buildProjectChunk(project)];
  for (const b of buildingsRes.rows) desired.push(buildBuildingChunk(b, project.name));
  for (const u of unitsRes.rows) desired.push(buildUnitChunk(u));
  for (const a of amenitiesRes.rows) desired.push(buildAmenityChunk(a));
  for (const p of policiesRes.rows) desired.push(buildPolicyChunk(p));
  for (const f of faqsRes.rows) desired.push(buildFaqChunk(f));
  for (const d of docsRes.rows) desired.push(...buildDocumentChunks(d));

  return desired;
}

/**
 * Reconciles `knowledge_chunks` for a single project inside an active transaction
 * using batched UNNEST operations (capable of handling 50,000+ chunks efficiently).
 */
export async function reconcileProjectChunks(
  tx: Tx,
  projectId: string,
  todayIso: string,
  embedBatchSize: number = DEFAULT_EMBED_BATCH_SIZE,
): Promise<ChunkRebuildStats> {
  const desired = await loadDesiredChunksForProject(tx, projectId, todayIso);
  const existingRes = await tx.query<ExistingChunkRow>(
    `SELECT id, source_type, source_id, chunk_index, title, metadata,
            content_hash, is_active, embedding_status
     FROM knowledge_chunks
     WHERE project_id = $1::uuid`,
    [projectId],
  );

  const keyOf = (st: string, sid: string, idx: number): string => `${st}::${sid}::${idx}`;
  const existingMap = new Map<string, ExistingChunkRow>();
  for (const row of existingRes.rows) {
    existingMap.set(keyOf(row.source_type, row.source_id, row.chunk_index), row);
  }

  const desiredKeys = new Set<string>();
  const toInsert: DesiredChunk[] = [];
  const toUpdateContent: { id: string; chunk: DesiredChunk }[] = [];
  const toUpdateMetaOnly: { id: string; chunk: DesiredChunk }[] = [];
  let unchanged = 0;

  for (const chunk of desired) {
    const key = keyOf(chunk.sourceType, chunk.sourceId, chunk.chunkIndex);
    desiredKeys.add(key);
    const cur = existingMap.get(key);

    if (!cur) {
      toInsert.push(chunk);
      continue;
    }

    const hashChanged = cur.content_hash !== chunk.contentHash;
    const needsReactivateAndEmbed = !cur.is_active && cur.embedding_status !== 'done';

    if (hashChanged || needsReactivateAndEmbed) {
      toUpdateContent.push({ id: cur.id, chunk });
      continue;
    }

    const titleChanged = (cur.title ?? '') !== chunk.title;
    const metaChanged =
      stableJsonStringify(withoutEmbedRetry(cur.metadata)) !== stableJsonStringify(chunk.metadata);
    const reactivateOnly = !cur.is_active;

    if (titleChanged || metaChanged || reactivateOnly) {
      toUpdateMetaOnly.push({ id: cur.id, chunk });
    } else {
      unchanged += 1;
    }
  }

  const toDeactivateIds: string[] = [];
  for (const row of existingRes.rows) {
    const key = keyOf(row.source_type, row.source_id, row.chunk_index);
    if (row.is_active && !desiredKeys.has(key)) {
      toDeactivateIds.push(row.id);
    }
  }

  const chunkIdsNeedingEmbed: string[] = [];

  // 1. Batched INSERT for new chunks
  for (let offset = 0; offset < toInsert.length; offset += SQL_WRITE_BATCH_SIZE) {
    const batch = toInsert.slice(offset, offset + SQL_WRITE_BATCH_SIZE);
    const insRes = await tx.query<{ id: string }>(
      `INSERT INTO knowledge_chunks (
         project_id, source_type, source_id, chunk_index, title, content,
         metadata, embedding, embedding_status, content_hash, token_count, is_active
       )
       SELECT $1::uuid, st, sid, ci, ti, co, me, NULL, 'pending', ch, tc, true
       FROM UNNEST(
         $2::text[], $3::uuid[], $4::int[], $5::text[], $6::text[],
         $7::jsonb[], $8::text[], $9::int[]
       ) AS x(st, sid, ci, ti, co, me, ch, tc)
       RETURNING id`,
      [
        projectId,
        batch.map((c) => c.sourceType),
        batch.map((c) => c.sourceId),
        batch.map((c) => c.chunkIndex),
        batch.map((c) => c.title),
        batch.map((c) => c.content),
        batch.map((c) => JSON.stringify(c.metadata)),
        batch.map((c) => c.contentHash),
        batch.map((c) => c.tokenCount),
      ],
    );
    for (const row of insRes.rows) {
      chunkIdsNeedingEmbed.push(row.id);
    }
  }

  // 2. Batched UPDATE for content/hash changes (resets embedding=NULL & embedding_status='pending')
  for (let offset = 0; offset < toUpdateContent.length; offset += SQL_WRITE_BATCH_SIZE) {
    const batch = toUpdateContent.slice(offset, offset + SQL_WRITE_BATCH_SIZE);
    await tx.query(
      `UPDATE knowledge_chunks kc
       SET title = v.ti,
           content = v.co,
           metadata = v.me,
           content_hash = v.ch,
           token_count = v.tc,
           embedding = NULL,
           embedding_status = 'pending',
           is_active = true
       FROM UNNEST(
         $1::uuid[], $2::text[], $3::text[], $4::jsonb[], $5::text[], $6::int[]
       ) AS v(id, ti, co, me, ch, tc)
       WHERE kc.id = v.id`,
      [
        batch.map((x) => x.id),
        batch.map((x) => x.chunk.title),
        batch.map((x) => x.chunk.content),
        batch.map((x) => JSON.stringify(x.chunk.metadata)),
        batch.map((x) => x.chunk.contentHash),
        batch.map((x) => x.chunk.tokenCount),
      ],
    );
    for (const item of batch) {
      chunkIdsNeedingEmbed.push(item.id);
    }
  }

  // 3. Batched UPDATE for metadata/title/is_active only (does NOT re-embed)
  for (let offset = 0; offset < toUpdateMetaOnly.length; offset += SQL_WRITE_BATCH_SIZE) {
    const batch = toUpdateMetaOnly.slice(offset, offset + SQL_WRITE_BATCH_SIZE);
    await tx.query(
      `UPDATE knowledge_chunks kc
       SET title = v.ti,
           metadata = v.me || jsonb_strip_nulls(
             jsonb_build_object('_embed_retry', kc.metadata->'_embed_retry')
           ),
           is_active = true
       FROM UNNEST($1::uuid[], $2::text[], $3::jsonb[]) AS v(id, ti, me)
       WHERE kc.id = v.id`,
      [
        batch.map((x) => x.id),
        batch.map((x) => x.chunk.title),
        batch.map((x) => JSON.stringify(x.chunk.metadata)),
      ],
    );
  }

  // 4. Batched deactivation (soft delete: is_active=false)
  for (let offset = 0; offset < toDeactivateIds.length; offset += SQL_WRITE_BATCH_SIZE) {
    const batch = toDeactivateIds.slice(offset, offset + SQL_WRITE_BATCH_SIZE);
    await tx.query(`UPDATE knowledge_chunks SET is_active = false WHERE id = ANY($1::uuid[])`, [
      batch,
    ]);
  }

  // 5. Enqueue embed.chunk outbox events in batches of embedBatchSize (default 50)
  let embedEventsEnqueued = 0;
  for (let offset = 0; offset < chunkIdsNeedingEmbed.length; offset += embedBatchSize) {
    const chunkIds = chunkIdsNeedingEmbed.slice(offset, offset + embedBatchSize);
    await tx.query(
      `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload)
       VALUES ('embed.chunk', 'projects', $1::uuid, $2::jsonb)`,
      [projectId, JSON.stringify({ project_id: projectId, chunk_ids: chunkIds })],
    );
    embedEventsEnqueued += 1;
  }

  return {
    projectId,
    inserted: toInsert.length,
    contentUpdated: toUpdateContent.length,
    metaUpdated: toUpdateMetaOnly.length,
    deactivated: toDeactivateIds.length,
    unchanged,
    embedEventsEnqueued,
  };
}

/**
 * Outbox handler for `chunk.rebuild` events with non-blocking debounce (via `next_attempt_at`)
 * and single-transaction chunk reconciliation.
 */
export function createChunkRebuildHandler(options: ChunkRebuildOptions = {}): OutboxHandler {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const maxDebounceWaitMs = options.maxDebounceWaitMs ?? DEFAULT_MAX_DEBOUNCE_WAIT_MS;
  const embedBatchSize = options.embedBatchSize ?? DEFAULT_EMBED_BATCH_SIZE;

  return async (event: OutboxEventRow, ctx: HandlerContext): Promise<HandlerResult> => {
    const parsed = ChunkRebuildPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new Error(`Invalid chunk.rebuild payload for event ${event.id}`);
    }

    const projectId = parsed.data.project_id;
    const now = ctx.clock.now();
    const nowMs = now.getTime();

    const todayIso = formatVnDate(now);
    const outcome = await ctx.db.withTransaction(
      async (
        tx,
      ): Promise<
        | { kind: 'absorbed' }
        | { kind: 'deferred'; deferUntil: Date }
        | { kind: 'rebuilt'; stats: ChunkRebuildStats }
      > => {
        // Serialize chunk.rebuild decisions & execution per project across concurrent workers
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext('chunk.rebuild'), hashtext($1))`, [
          projectId,
        ]);

        // Check if a concurrent peer already absorbed this processing event
        const selfRes = await tx.query<{ absorbed: boolean | null }>(
          `SELECT (payload->>'absorbed')::boolean AS absorbed FROM outbox_events WHERE id = $1`,
          [event.id],
        );
        if (selfRes.rows[0]?.absorbed === true) {
          return { kind: 'absorbed' };
        }

        // Check debounce window across all active pending/processing chunk.rebuild events for this project
        if (debounceMs > 0) {
          const windowRes = await tx.query<{
            earliest: Date | string | null;
            latest: Date | string | null;
          }>(
            `SELECT min(created_at) AS earliest, max(created_at) AS latest
             FROM outbox_events
             WHERE event_type = 'chunk.rebuild'
               AND status IN ('pending', 'processing')
               AND payload->>'project_id' = $1`,
            [projectId],
          );

          const row = windowRes.rows[0];
          const latestMs = row?.latest ? new Date(row.latest).getTime() : event.createdAt.getTime();
          const firstSeenFromPayload = parsed.data.first_seen_at
            ? new Date(parsed.data.first_seen_at).getTime()
            : Number.NaN;
          const earliestDbMs = row?.earliest
            ? new Date(row.earliest).getTime()
            : event.createdAt.getTime();
          const firstSeenMs = Number.isFinite(firstSeenFromPayload)
            ? Math.min(firstSeenFromPayload, earliestDbMs)
            : earliestDbMs;

          const sinceLatest = nowMs - latestMs;
          const sinceFirst = nowMs - firstSeenMs;

          if (sinceLatest < debounceMs && sinceFirst < maxDebounceWaitMs) {
            const targetMs = Math.min(latestMs + debounceMs, firstSeenMs + maxDebounceWaitMs);
            const deferUntil = new Date(Math.max(nowMs + 1, targetMs));

            // Check if another event for this project is already scheduled for a future wake-up
            const leaderRes = await tx.query<{
              id: string | number;
              next_attempt_at: Date | string;
            }>(
              `SELECT id, next_attempt_at
               FROM outbox_events
               WHERE event_type = 'chunk.rebuild'
                 AND status IN ('pending', 'processing')
                 AND id <> $1
                 AND payload->>'project_id' = $2
                 AND next_attempt_at > $3
               ORDER BY next_attempt_at DESC
               LIMIT 1`,
              [event.id, projectId, now],
            );

            const leader = leaderRes.rows[0];
            if (leader) {
              const leaderNextMs = new Date(leader.next_attempt_at).getTime();
              if (deferUntil.getTime() > leaderNextMs) {
                await tx.query(`UPDATE outbox_events SET next_attempt_at = $2 WHERE id = $1`, [
                  Number(leader.id),
                  deferUntil,
                ]);
              }
              // Coalesce remaining pending siblings (excluding leader) and mark this event absorbed
              await tx.query(
                `UPDATE outbox_events
                 SET status = 'done', processed_at = $2
                 WHERE event_type = 'chunk.rebuild'
                   AND status = 'pending'
                   AND id <> $1
                   AND id <> $3
                   AND payload->>'project_id' = $4
                   AND created_at <= $2`,
                [event.id, now, Number(leader.id), projectId],
              );
              return { kind: 'absorbed' };
            }

            // Become the sole deferred leader for this debounce window
            await tx.query(
              `UPDATE outbox_events
               SET status = 'done', processed_at = $2
               WHERE event_type = 'chunk.rebuild'
                 AND status = 'pending'
                 AND id <> $1
                 AND payload->>'project_id' = $3
                 AND created_at <= $2`,
              [event.id, now, projectId],
            );
            await tx.query(
              `UPDATE outbox_events
               SET payload = payload || jsonb_build_object('first_seen_at', $2::text),
                   next_attempt_at = $3
               WHERE id = $1`,
              [event.id, new Date(firstSeenMs).toISOString(), deferUntil],
            );
            return { kind: 'deferred', deferUntil };
          }
        }

        // Absorb all other pending/failed chunk.rebuild events for this project in the same transaction
        await tx.query(
          `UPDATE outbox_events
           SET status = 'done', processed_at = $2
           WHERE event_type = 'chunk.rebuild'
             AND status IN ('pending', 'failed')
             AND id <> $1
             AND payload->>'project_id' = $3
             AND created_at <= $2`,
          [event.id, now, projectId],
        );

        // Mark any peer processing events for this project as absorbed so they don't rebuild again
        await tx.query(
          `UPDATE outbox_events
           SET payload = payload || '{"absorbed": true}'::jsonb
           WHERE event_type = 'chunk.rebuild'
             AND status = 'processing'
             AND id <> $1
             AND payload->>'project_id' = $2`,
          [event.id, projectId],
        );

        const stats = await reconcileProjectChunks(tx, projectId, todayIso, embedBatchSize);
        return { kind: 'rebuilt', stats };
      },
    );

    if (outcome.kind === 'absorbed') {
      ctx.logger.debug({ eventId: event.id, projectId }, 'Absorbed duplicate chunk.rebuild event');
      return;
    }

    if (outcome.kind === 'deferred') {
      ctx.logger.debug(
        { eventId: event.id, projectId, deferUntil: outcome.deferUntil.toISOString() },
        'Debouncing chunk.rebuild event',
      );
      return { deferUntil: outcome.deferUntil };
    }

    ctx.logger.info(outcome.stats, 'Completed chunk.rebuild for project');
    options.onRebuildExecuted?.(outcome.stats);
  };
}
