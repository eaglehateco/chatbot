import { Client } from 'pg';
import Redis from 'ioredis';
import { loadEnvLocal } from './bootstrap';

const TEST_DB_PREFIX = 'chatbox_test_';
const TEMPLATE_DB = 'chatbox_test_template';
const REDIS_TEST_KEY_PATTERN = 'chatbox:test:*';
const VALID_IDENT_REGEX = /^[a-z_][a-z0-9_]*$/;

function parseRedisDbIndex(rawUrl: string): number {
  const parsed = new URL(rawUrl);
  const trimmed = parsed.pathname.replace(/^\/+/, '');
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid Redis DB index in URL path "${parsed.pathname}"`);
  }
  return Number.parseInt(trimmed, 10);
}

export interface CleanTestResult {
  droppedDatabases: string[];
  deletedRedisKeys: number;
}

export async function runCleanTest(
  env: NodeJS.ProcessEnv = process.env,
  options: { silent?: boolean } = {},
): Promise<CleanTestResult> {
  const superuserUrl = env['LOCAL_PG_SUPERUSER_URL'];
  const devRedisUrl = env['REDIS_URL'];
  const testRedisUrl = env['TEST_REDIS_URL'];

  const missing: string[] = [];
  if (!superuserUrl) missing.push('LOCAL_PG_SUPERUSER_URL');
  if (!devRedisUrl) missing.push('REDIS_URL');
  if (!testRedisUrl) missing.push('TEST_REDIS_URL');
  if (missing.length > 0) {
    throw new Error(`Thiếu biến môi trường cho infra:clean-test: ${missing.join(', ')}`);
  }

  const devDbIdx = parseRedisDbIndex(devRedisUrl as string);
  const testDbIdx = parseRedisDbIndex(testRedisUrl as string);
  if (devDbIdx === testDbIdx) {
    throw new Error(
      `Từ chối dọn Redis: TEST_REDIS_URL (db=${testDbIdx}) trùng chỉ số với REDIS_URL (db=${devDbIdx}).`,
    );
  }

  const log = (msg: string): void => {
    if (!options.silent) process.stdout.write(`${msg}\n`);
  };

  // 1. Drop orphan chatbox_test_* databases (never touch template or chatbox_dev)
  const droppedDatabases: string[] = [];
  const client = new Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    const res = await client.query<{ datname: string }>(
      `SELECT datname FROM pg_database
       WHERE datname LIKE $1 AND datname <> $2`,
      [`${TEST_DB_PREFIX}%`, TEMPLATE_DB],
    );

    for (const row of res.rows) {
      const name = row.datname;
      if (
        !name.startsWith(TEST_DB_PREFIX) ||
        name === TEMPLATE_DB ||
        !VALID_IDENT_REGEX.test(name)
      ) {
        continue;
      }
      await client.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [name],
      );
      await client.query(`DROP DATABASE IF EXISTS "${name}"`);
      droppedDatabases.push(name);
      log(`[OK] Dropped orphan test DB: ${name}`);
    }
  } finally {
    await client.end();
  }

  // 2. Delete chatbox:test:* keys in TEST_REDIS_URL via SCAN (never FLUSHALL / KEYS *)
  let deletedRedisKeys = 0;
  const redis = new Redis(testRedisUrl as string, {
    connectTimeout: 3_000,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    let cursor = '0';
    do {
      const [nextCursor, keys] = await redis.scan(
        cursor,
        'MATCH',
        REDIS_TEST_KEY_PATTERN,
        'COUNT',
        200,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        const deleted = await redis.del(...keys);
        deletedRedisKeys += deleted;
      }
    } while (cursor !== '0');
    log(
      `[OK] Deleted ${deletedRedisKeys} Redis keys matching ${REDIS_TEST_KEY_PATTERN} (db=${testDbIdx})`,
    );
  } finally {
    await redis.quit().catch(() => {
      redis.disconnect();
    });
  }

  return { droppedDatabases, deletedRedisKeys };
}

async function main(): Promise<void> {
  loadEnvLocal();
  try {
    const res = await runCleanTest(process.env);
    process.stdout.write(
      `Clean-test done: dropped ${res.droppedDatabases.length} DB(s), deleted ${res.deletedRedisKeys} Redis key(s).\n`,
    );
    process.exit(0);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown clean-test error';
    process.stderr.write(`[ERROR] ${message}\n`);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
