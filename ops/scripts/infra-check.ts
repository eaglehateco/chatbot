import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import Redis from 'ioredis';

const REQUIRED_PG_EXTENSIONS = ['vector', 'unaccent', 'pg_trgm', 'pgcrypto'] as const;
const MIN_PG_MAJOR = 16;
const MIN_PGVECTOR_MAJOR = 0;
const MIN_PGVECTOR_MINOR = 7;
const MIN_REDIS_MAJOR_PROD = 7;
const MIN_REDIS_MAJOR_DEV = 5;
const CONNECT_TIMEOUT_MS = 3_000;

export interface CheckItem {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string | undefined;
}

export interface InfraCheckSummary {
  ok: boolean;
  items: CheckItem[];
}

export function sanitizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const portPart = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${parsed.hostname}${portPart}${parsed.pathname}`;
  } catch {
    return '<invalid-url>';
  }
}

export function parseRedisDbIndex(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl);
    const trimmed = parsed.pathname.replace(/^\/+/, '');
    if (trimmed === '') return 0;
    if (!/^\d+$/.test(trimmed)) return null;
    return Number.parseInt(trimmed, 10);
  } catch {
    return null;
  }
}

export function isSemverAtLeast(version: string, minMajor: number, minMinor: number): boolean {
  const match = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return false;
  const major = Number.parseInt(match[1] ?? '0', 10);
  const minor = Number.parseInt(match[2] ?? '0', 10);
  if (major > minMajor) return true;
  if (major < minMajor) return false;
  return minor >= minMinor;
}

export function parseRedisInfoVersion(infoText: string): string | null {
  const match = /^redis_version:([^\r\n]+)/m.exec(infoText);
  return match?.[1]?.trim() ?? null;
}

function loadEnvLocal(startDir: string = process.cwd()): void {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(dir, '.env.local');
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

function extractSafeErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const codeSuffix = typeof code === 'string' && code.length > 0 ? ` (${code})` : '';
    // Strip any embedded credentials like user:pass@host from driver error text
    const scrubbed = err.message.replace(/\/\/[^/\s@]+@/g, '//***@');
    return `${scrubbed}${codeSuffix}`;
  }
  return 'Unknown connection error';
}

async function checkPostgres(url: string): Promise<CheckItem[]> {
  const items: CheckItem[] = [];
  const safeTarget = sanitizeUrl(url);
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: CONNECT_TIMEOUT_MS,
  });

  try {
    await client.connect();
    items.push({
      name: 'PostgreSQL connection',
      ok: true,
      detail: `Connected to ${safeTarget}`,
    });

    const verRes = await client.query<{
      server_version: string;
      server_version_num: string;
    }>(
      "SELECT current_setting('server_version') AS server_version, current_setting('server_version_num') AS server_version_num",
    );
    const row = verRes.rows[0];
    const verNum = Number.parseInt(row?.server_version_num ?? '0', 10);
    const pgMajor = Math.floor(verNum / 10000);
    const pgOk = pgMajor >= MIN_PG_MAJOR;
    items.push({
      name: `PostgreSQL version (>= ${MIN_PG_MAJOR})`,
      ok: pgOk,
      detail: `Detected ${row?.server_version ?? 'unknown'}`,
      ...(pgOk
        ? {}
        : {
            fix: 'Cài đặt hoặc nâng cấp PostgreSQL lên phiên bản 16 trở lên trên máy cục bộ.',
          }),
    });

    const listenRes = await client.query<{ listen_addresses: string }>(
      "SELECT current_setting('listen_addresses') AS listen_addresses",
    );
    const listenAddr = listenRes.rows[0]?.listen_addresses ?? 'unknown';
    const isLocalOnly =
      listenAddr === 'localhost' ||
      listenAddr === '127.0.0.1' ||
      listenAddr === '127.0.0.1, ::1' ||
      listenAddr === 'localhost, 127.0.0.1';
    items.push({
      name: 'PostgreSQL listen_addresses (khuyến nghị 127.0.0.1/localhost)',
      ok: true,
      detail: isLocalOnly
        ? `listen_addresses = "${listenAddr}"`
        : `listen_addresses = "${listenAddr}" (Cảnh báo: cân nhắc đặt listen_addresses = '127.0.0.1' trong postgresql.conf)`,
    });

    const extRes = await client.query<{ name: string; default_version: string }>(
      'SELECT name, default_version FROM pg_available_extensions WHERE name = ANY($1::text[])',
      [REQUIRED_PG_EXTENSIONS],
    );
    const available = new Map(extRes.rows.map((r) => [r.name, r.default_version]));

    for (const ext of REQUIRED_PG_EXTENSIONS) {
      const version = available.get(ext);
      if (!version) {
        items.push({
          name: `PostgreSQL extension "${ext}"`,
          ok: false,
          detail: 'Không tìm thấy trong pg_available_extensions',
          fix:
            ext === 'vector'
              ? 'Cài gói pgvector cho PostgreSQL 16 (Ubuntu/Debian: sudo apt install postgresql-16-pgvector; macOS: brew install pgvector; Windows: cài DLL pgvector vào thư mục lib & share/extension của PostgreSQL).'
              : `Cài gói postgresql-contrib cho PostgreSQL 16 để có extension "${ext}".`,
        });
      } else if (
        ext === 'vector' &&
        !isSemverAtLeast(version, MIN_PGVECTOR_MAJOR, MIN_PGVECTOR_MINOR)
      ) {
        items.push({
          name: `PostgreSQL extension "vector" (>= ${MIN_PGVECTOR_MAJOR}.${MIN_PGVECTOR_MINOR})`,
          ok: false,
          detail: `Phiên bản hiện tại ${version} quá cũ`,
          fix: 'Nâng cấp gói pgvector lên >= 0.7 để hỗ trợ chỉ mục HNSW ổn định.',
        });
      } else {
        items.push({
          name: `PostgreSQL extension "${ext}"`,
          ok: true,
          detail: `Sẵn sàng (default_version=${version})`,
        });
      }
    }
  } catch (err) {
    items.push({
      name: 'PostgreSQL connection',
      ok: false,
      detail: `Không kết nối được ${safeTarget}: ${extractSafeErrorMessage(err)}`,
      fix: 'Kiểm tra dịch vụ PostgreSQL đang chạy trên 127.0.0.1:5432 và biến LOCAL_PG_SUPERUSER_URL trong .env.local.',
    });
  } finally {
    await client.end().catch(() => undefined);
  }

  return items;
}

async function checkSingleRedis(
  label: string,
  url: string,
  nodeEnv: string | undefined,
): Promise<CheckItem[]> {
  const items: CheckItem[] = [];
  const safeTarget = sanitizeUrl(url);
  const redis = new Redis(url, {
    connectTimeout: CONNECT_TIMEOUT_MS,
    commandTimeout: CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  redis.on('error', () => undefined);

  try {
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== 'PONG') {
      throw new Error(`Unexpected PING response: ${pong}`);
    }
    const info = await redis.info('server');
    const version = parseRedisInfoVersion(info);
    const major = version ? Number.parseInt(version.split('.')[0] ?? '0', 10) : 0;
    const isProdLike = nodeEnv === 'production' || nodeEnv === 'staging';
    const minMajor = isProdLike ? MIN_REDIS_MAJOR_PROD : MIN_REDIS_MAJOR_DEV;
    const verOk = major >= minMajor;
    const devBelowRecommended =
      !isProdLike && major >= MIN_REDIS_MAJOR_DEV && major < MIN_REDIS_MAJOR_PROD;

    items.push({
      name: `Redis ${label}`,
      ok: verOk,
      detail: devBelowRecommended
        ? `Connected to ${safeTarget} (version=${version ?? 'unknown'} — Cảnh báo dev: khuyến nghị nâng cấp Redis >= ${MIN_REDIS_MAJOR_PROD} cho staging/production)`
        : `Connected to ${safeTarget} (version=${version ?? 'unknown'})`,
      ...(verOk
        ? {}
        : {
            fix: `Nâng cấp Redis cục bộ lên phiên bản ${minMajor} trở lên.`,
          }),
    });
  } catch (err) {
    items.push({
      name: `Redis ${label}`,
      ok: false,
      detail: `Không kết nối được ${safeTarget}: ${extractSafeErrorMessage(err)}`,
      fix: `Kiểm tra dịch vụ Redis cục bộ đang chạy và cấu hình đúng biến ${label} trong .env.local.`,
    });
  } finally {
    await redis.quit().catch(() => {
      redis.disconnect();
    });
  }

  return items;
}

export async function runInfraCheck(
  env: NodeJS.ProcessEnv = process.env,
): Promise<InfraCheckSummary> {
  const items: CheckItem[] = [];

  const requiredVars = [
    'LOCAL_PG_SUPERUSER_URL',
    'REDIS_URL',
    'TEST_REDIS_URL',
    'E2E_REDIS_URL',
  ] as const;

  let missingAny = false;
  for (const key of requiredVars) {
    const val = env[key];
    if (!val || val.trim().length === 0) {
      missingAny = true;
      items.push({
        name: `Env ${key}`,
        ok: false,
        detail: 'Chưa khai báo',
        fix: `Sao chép .env.example thành .env.local và điền biến ${key}.`,
      });
    } else {
      items.push({
        name: `Env ${key}`,
        ok: true,
        detail: `Đã khai báo (${sanitizeUrl(val)})`,
      });
    }
  }

  const pgUrl = env['LOCAL_PG_SUPERUSER_URL'];
  const redisUrl = env['REDIS_URL'];
  const testRedisUrl = env['TEST_REDIS_URL'];
  const e2eRedisUrl = env['E2E_REDIS_URL'];

  if (redisUrl && testRedisUrl && e2eRedisUrl) {
    const dbDev = parseRedisDbIndex(redisUrl);
    const dbTest = parseRedisDbIndex(testRedisUrl);
    const dbE2e = parseRedisDbIndex(e2eRedisUrl);
    const allValid = dbDev !== null && dbTest !== null && dbE2e !== null;
    const uniqueCount = new Set([dbDev, dbTest, dbE2e]).size;
    const distinctOk = allValid && uniqueCount === 3;
    items.push({
      name: 'Redis DB index isolation (REDIS_URL / TEST_REDIS_URL / E2E_REDIS_URL)',
      ok: distinctOk,
      detail: allValid
        ? `Indices: dev=${dbDev}, test=${dbTest}, e2e=${dbE2e}`
        : 'Một trong ba URL Redis có chỉ số DB không hợp lệ',
      ...(distinctOk
        ? {}
        : {
            fix: 'Đặt 3 chỉ số DB Redis khác nhau trong .env.local (ví dụ /0 cho dev, /15 cho test, /14 cho e2e).',
          }),
    });
  }

  if (!missingAny && pgUrl && redisUrl && testRedisUrl && e2eRedisUrl) {
    const pgResults = await checkPostgres(pgUrl);
    items.push(...pgResults);

    const redisResults = await Promise.all([
      checkSingleRedis('REDIS_URL', redisUrl, env['NODE_ENV']),
      checkSingleRedis('TEST_REDIS_URL', testRedisUrl, env['NODE_ENV']),
      checkSingleRedis('E2E_REDIS_URL', e2eRedisUrl, env['NODE_ENV']),
    ]);
    for (const group of redisResults) {
      items.push(...group);
    }
  }

  const ok = items.every((item) => item.ok);
  return { ok, items };
}

export function formatInfraCheckReport(summary: InfraCheckSummary): string {
  const lines: string[] = ['=== Local Infrastructure Check (PostgreSQL & Redis) ==='];
  for (const item of summary.items) {
    const tag = item.ok ? '[OK]   ' : '[THIẾU]';
    lines.push(`${tag} ${item.name}: ${item.detail}`);
    if (!item.ok && item.fix) {
      lines.push(`        -> Hướng dẫn: ${item.fix}`);
    }
  }
  lines.push(
    summary.ok
      ? 'Kết luận: TẤT CẢ ĐẠT (exit 0)'
      : 'Kết luận: CÓ MỤC CHƯA ĐẠT (exit 1). Vui lòng khắc phục các mục [THIẾU] ở trên.',
  );
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  loadEnvLocal();
  const summary = await runInfraCheck(process.env);
  process.stdout.write(formatInfraCheckReport(summary));
  process.exit(summary.ok ? 0 : 1);
}

if (require.main === module) {
  void main();
}
