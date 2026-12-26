import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';
import { formatVnDate } from '../local-date';

/**
 * A policy starts or expires because time passes, which fires no DB trigger. This sweep compares
 * each policy's validity today with its chunk and enqueues `chunk.rebuild` for projects that
 * differ. Projects that already have an open rebuild are skipped, so it is safe to run often.
 */
export async function sweepPolicyValidity(db: Db, clock: Clock, logger: Logger): Promise<number> {
  const now = clock.now();
  const res = await db.query<{ aggregate_id: string }>(
    `INSERT INTO outbox_events
       (event_type, aggregate_type, aggregate_id, payload, created_at, next_attempt_at)
     SELECT 'chunk.rebuild', 'projects', p.id,
            jsonb_build_object('project_id', p.id, 'op', 'POLICY_VALIDITY'),
            $2::timestamptz, $2::timestamptz
     FROM projects p
     WHERE EXISTS (
         SELECT 1
         FROM sales_policies sp
         LEFT JOIN knowledge_chunks kc
           ON kc.source_type = 'policy' AND kc.source_id = sp.id AND kc.is_active
         WHERE sp.project_id = p.id
           AND (kc.id IS NOT NULL) <> (
             p.is_active AND sp.is_active
             AND (sp.valid_from IS NULL OR sp.valid_from <= $1::date)
             AND (sp.valid_to IS NULL OR sp.valid_to >= $1::date)
           )
       )
       AND NOT EXISTS (
         SELECT 1 FROM outbox_events o
         WHERE o.event_type = 'chunk.rebuild'
           AND o.status IN ('pending', 'processing', 'failed')
           AND o.payload->>'project_id' = p.id::text
       )
     RETURNING aggregate_id`,
    [formatVnDate(now), now],
  );
  if (res.rows.length > 0) {
    logger.info({ projects: res.rows.length }, 'Policy validity changed; chunk.rebuild enqueued');
  }
  return res.rows.length;
}
