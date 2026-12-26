import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';

const DEFAULT_OUTBOX_RETENTION_DAYS = 30;
const DEFAULT_WEBHOOK_RETENTION_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1_000;

export interface CleanupStats {
  outboxDoneDeleted: number;
  metaWebhooksDeleted: number;
}

export interface CleanupOptions {
  outboxRetentionDays?: number | undefined;
  webhookRetentionDays?: number | undefined;
}

/**
 * Daily retention cleanup job:
 * - Deletes `outbox_events` with `status = 'done'` older than 30 days.
 * - Deletes `meta_webhook_events` older than 90 days (if table exists and role has DELETE privilege).
 */
export async function runCleanupJob(
  db: Db,
  clock: Clock,
  logger: Logger,
  options: CleanupOptions = {},
): Promise<CleanupStats> {
  const outboxDays = options.outboxRetentionDays ?? DEFAULT_OUTBOX_RETENTION_DAYS;
  const webhookDays = options.webhookRetentionDays ?? DEFAULT_WEBHOOK_RETENTION_DAYS;

  const nowMs = clock.now().getTime();
  const outboxCutoff = new Date(nowMs - outboxDays * MS_PER_DAY);
  const webhookCutoff = new Date(nowMs - webhookDays * MS_PER_DAY);

  const outboxRes = await db.query(
    `DELETE FROM outbox_events
     WHERE status = 'done'
       AND COALESCE(processed_at, created_at) < $1`,
    [outboxCutoff],
  );
  const outboxDoneDeleted = outboxRes.rowCount;

  let metaWebhooksDeleted = 0;
  const tblCheck = await db.query<{ exists: string | null }>(
    `SELECT to_regclass('public.meta_webhook_events')::text AS exists`,
  );
  if (tblCheck.rows[0]?.exists) {
    try {
      const webhookRes = await db.query(`DELETE FROM meta_webhook_events WHERE received_at < $1`, [
        webhookCutoff,
      ]);
      metaWebhooksDeleted = webhookRes.rowCount;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === '42501') {
        logger.warn('Current DB role lacks DELETE privilege on meta_webhook_events; skipping');
      } else {
        throw err;
      }
    }
  }

  const stats: CleanupStats = { outboxDoneDeleted, metaWebhooksDeleted };
  logger.info(stats, 'Completed worker retention cleanup job');
  return stats;
}
