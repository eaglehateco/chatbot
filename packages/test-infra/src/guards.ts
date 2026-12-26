import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { DB_NAME_PREFIX } from '@app/shared-types';

const VALID_DB_NAME_REGEX = /^chatbox_[a-z0-9_]+$/;

export interface TestInfraEnv {
  localPgSuperuserUrl: string;
  devRedisUrl: string;
  testRedisUrl: string;
  e2eRedisUrl?: string | undefined;
  appChatPassword: string;
  appWorkerPassword: string;
  appAdminPassword: string;
  appReportPassword: string;
}

export function findRepoRoot(startDir: string = process.cwd()): string {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export function loadEnvLocal(startDir: string = process.cwd()): void {
  const root = findRepoRoot(startDir);
  const candidate = path.join(root, '.env.local');
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate, override: false });
  }
}

export function assertChatboxDbName(dbName: string): void {
  if (!dbName.startsWith(DB_NAME_PREFIX) || !VALID_DB_NAME_REGEX.test(dbName)) {
    throw new Error(
      `Từ chối thao tác DB "${dbName}": tên database bắt buộc bắt đầu bằng "${DB_NAME_PREFIX}" (chỉ gồm a-z, 0-9, _).`,
    );
  }
}

export function parseRedisDbIndex(rawUrl: string): number {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL Redis không hợp lệ');
  }
  const trimmed = parsed.pathname.replace(/^\/+/, '');
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Chỉ số DB Redis không hợp lệ: "${parsed.pathname}"`);
  }
  return Number.parseInt(trimmed, 10);
}

export function assertSafeTestRedisUrl(testOrE2eUrl: string, devRedisUrl: string): void {
  const devIdx = parseRedisDbIndex(devRedisUrl);
  const targetIdx = parseRedisDbIndex(testOrE2eUrl);
  if (targetIdx === devIdx) {
    throw new Error(
      `Từ chối kết nối Redis test: chỉ số DB (${targetIdx}) trùng với REDIS_URL dev (${devIdx}).`,
    );
  }
}

export function buildRoleUrl(
  superuserUrl: string,
  role: string,
  password: string,
  dbName: string,
): string {
  assertChatboxDbName(dbName);
  const parsed = new URL(superuserUrl);
  parsed.username = encodeURIComponent(role);
  parsed.password = encodeURIComponent(password);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

export function withDatabaseUrl(baseUrl: string, dbName: string): string {
  assertChatboxDbName(dbName);
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

export function loadTestInfraEnv(env: NodeJS.ProcessEnv = process.env): TestInfraEnv {
  loadEnvLocal();
  const required = [
    'LOCAL_PG_SUPERUSER_URL',
    'REDIS_URL',
    'TEST_REDIS_URL',
    'APP_CHAT_PASSWORD',
    'APP_WORKER_PASSWORD',
    'APP_ADMIN_PASSWORD',
    'APP_REPORT_PASSWORD',
  ] as const;

  const missing = required.filter((k) => !env[k] || env[k]?.trim().length === 0);
  if (missing.length > 0) {
    throw new Error(
      `Thiếu biến môi trường cho @app/test-infra: ${missing.join(', ')}. ` +
        'Hãy cấu hình trong .env.local (không commit).',
    );
  }

  const devRedisUrl = env['REDIS_URL'] as string;
  const testRedisUrl = env['TEST_REDIS_URL'] as string;
  assertSafeTestRedisUrl(testRedisUrl, devRedisUrl);

  const e2eRedisUrl = env['E2E_REDIS_URL'];
  if (e2eRedisUrl && e2eRedisUrl.trim().length > 0) {
    assertSafeTestRedisUrl(e2eRedisUrl, devRedisUrl);
  }

  return {
    localPgSuperuserUrl: env['LOCAL_PG_SUPERUSER_URL'] as string,
    devRedisUrl,
    testRedisUrl,
    e2eRedisUrl,
    appChatPassword: env['APP_CHAT_PASSWORD'] as string,
    appWorkerPassword: env['APP_WORKER_PASSWORD'] as string,
    appAdminPassword: env['APP_ADMIN_PASSWORD'] as string,
    appReportPassword: env['APP_REPORT_PASSWORD'] as string,
  };
}
