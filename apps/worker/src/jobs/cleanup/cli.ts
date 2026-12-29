import { Pool } from 'pg';
import pino from 'pino';
import { loadConfig, loadDotEnvLocal, WorkerConfigValidationError } from '../../config/env';
import { PgDb } from '../../runner';
import { runCleanupJob } from './cleanup.job';

async function main(): Promise<void> {
  loadDotEnvLocal();
  let databaseUrl: string;
  let logLevel = 'info';
  try {
    const cfg = loadConfig();
    databaseUrl = cfg.DATABASE_URL_WORKER;
    logLevel = cfg.LOG_LEVEL;
  } catch (err) {
    const msg =
      err instanceof WorkerConfigValidationError
        ? err.message
        : 'Failed to load worker configuration';
    process.stderr.write(`${msg}\n`);
    process.exit(1);
  }

  const logger = pino({ level: logLevel, base: { service: 'worker-cleanup' } });
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const db = new PgDb(pool);
    const stats = await runCleanupJob(db, { now: () => new Date() }, logger);
    process.stdout.write(
      `Cleanup complete: outbox_done_deleted=${stats.outboxDoneDeleted}, meta_webhooks_deleted=${stats.metaWebhooksDeleted}, zalo_webhooks_deleted=${stats.zaloWebhooksDeleted}\n`,
    );
  } finally {
    await pool.end();
  }
}

void main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'Worker cleanup failed';
  process.stderr.write(`[ERROR] ${msg}\n`);
  process.exit(1);
});
