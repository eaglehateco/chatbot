import { Client } from 'pg';
import Redis from 'ioredis';
import { loadEnvLocal } from './bootstrap';

const TEST_DB_PREFIX = 'chatbox_test_';
const TEMPLATE_DB = 'chatbox_test_template';
const REDIS_TEST_KEY_PREFIX = 'chatbox:test:';
const REDIS_TEST_KEY_PATTERN = `${REDIS_TEST_KEY_PREFIX}*`;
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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = the process exists but belongs to another user
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Names look like `<prefix><pid>_<rand>`; other names carry no owner and are treated as orphans. */
function belongsToLiveProcess(name: string, prefix: string): boolean {
  const match = /^(\d+)_/.exec(name.slice(prefix.length));
  return match?.[1] !== undefined && isProcessAlive(Number.parseInt(match[1], 10));
}

const CONNECTION_CHECK_ATTEMPTS = 10;

/** Backends can outlive a closed client briefly, so wait a little before calling a DB "in use". */
async function hasActiveConnections(client: Client, dbName: string): Promise<boolean> {
  for (let attempt = 1; attempt <= CONNECTION_CHECK_ATTEMPTS; attempt += 1) {
    const res = await client.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 LIMIT 1', [
      dbName,
    ]);
    if (res.rows.length === 0) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

export interface CleanTestResult {
  droppedDatabases: string[];
  /** Test DBs left alone because a running test process still owns or uses them */
  skippedDatabases: string[];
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
  const skippedDatabases: string[] = [];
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
      if (
        belongsToLiveProcess(name, TEST_DB_PREFIX) ||
        (await hasActiveConnections(client, name))
      ) {
        skippedDatabases.push(name);
        log(`[SKIP] Test DB still in use: ${name}`);
        continue;
      }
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
      const orphanKeys = keys.filter((key) => !belongsToLiveProcess(key, REDIS_TEST_KEY_PREFIX));
      if (orphanKeys.length > 0) {
        const deleted = await redis.del(...orphanKeys);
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

  return { droppedDatabases, skippedDatabases, deletedRedisKeys };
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
