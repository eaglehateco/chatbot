import type { Logger } from 'pino';
import type { Clock, Db } from '@app/shared-types';

const DEFAULT_OUTBOX_RETENTION_DAYS = 30;
const DEFAULT_WEBHOOK_RETENTION_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1_000;

export interface CleanupStats {
  outboxDoneDeleted: number;
  metaWebhooksDeleted: number;
  zaloWebhooksDeleted: number;
}

export interface CleanupOptions {
  outboxRetentionDays?: number | undefined;
  webhookRetentionDays?: number | undefined;
}

const DELETE_WEBHOOK_EVENTS_SQL = {
  meta_webhook_events: 'DELETE FROM meta_webhook_events WHERE received_at < $1',
  zalo_webhook_events: 'DELETE FROM zalo_webhook_events WHERE received_at < $1',
} as const;

async function deleteOldWebhookEvents(
  db: Db,
  logger: Logger,
  table: keyof typeof DELETE_WEBHOOK_EVENTS_SQL,
  cutoff: Date,
): Promise<number> {
  const check = await db.query<{ exists: string | null }>(
    `SELECT to_regclass($1)::text AS exists`,
    [`public.${table}`],
  );
  if (!check.rows[0]?.exists) return 0;
  try {
    return (await db.query(DELETE_WEBHOOK_EVENTS_SQL[table], [cutoff])).rowCount;
  } catch (err) {
    if ((err as { code?: string }).code !== '42501') throw err;
    logger.warn(`Current DB role lacks DELETE privilege on ${table}; skipping`);
    return 0;
  }
}

/**
 * Daily retention cleanup job:
 * - Deletes `outbox_events` with `status = 'done'` older than 30 days.
 * - Deletes `meta_webhook_events` and `zalo_webhook_events` older than 90 days (if the table exists
 *   and the role has DELETE privilege).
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

  const metaWebhooksDeleted = await deleteOldWebhookEvents(
    db,
    logger,
    'meta_webhook_events',
    webhookCutoff,
  );
  const zaloWebhooksDeleted = await deleteOldWebhookEvents(
    db,
    logger,
    'zalo_webhook_events',
    webhookCutoff,
  );

  const stats: CleanupStats = {
    outboxDoneDeleted,
    metaWebhooksDeleted,
    zaloWebhooksDeleted,
  };
  logger.info(stats, 'Completed worker retention cleanup job');
  return stats;
}
