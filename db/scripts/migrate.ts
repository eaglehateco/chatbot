import path from 'node:path';
import { runner as runMigrations } from 'node-pg-migrate';
import { loadEnvLocal } from './bootstrap';

async function main(): Promise<void> {
  loadEnvLocal();
  const directionArg = process.argv[2] ?? 'up';
  if (directionArg !== 'up' && directionArg !== 'down') {
    process.stderr.write(`Usage: tsx scripts/migrate.ts <up|down>\n`);
    process.exit(1);
  }

  const databaseUrl = process.env['DATABASE_URL_ADMIN'];
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    process.stderr.write(
      '[ERROR] Thiếu biến môi trường DATABASE_URL_ADMIN trong .env.local. ' +
        'Chạy `pnpm infra:bootstrap` và cấu hình DATABASE_URL_ADMIN trước khi migrate.\n',
    );
    process.exit(1);
  }

  const migrationsDir = path.resolve(__dirname, '../migrations');
  const executed = await runMigrations({
    databaseUrl,
    dir: migrationsDir,
    direction: directionArg,
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    verbose: false,
    log: (msg) => {
      process.stdout.write(`${msg}\n`);
    },
  });

  process.stdout.write(
    `Migrations (${directionArg}) complete: ${executed.length} migration(s) applied.\n`,
  );
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Migration failed';
  process.stderr.write(`[ERROR] ${message}\n`);
  process.exit(1);
});
