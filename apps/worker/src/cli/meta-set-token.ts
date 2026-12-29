import { Pool } from 'pg';
import pino from 'pino';
import { createCrypto } from '@app/core-utils';
import { HttpMessengerClient, PageTokenService } from '@app/meta';
import { loadConfig, loadDotEnvLocal } from '../config/env';
import { PgDb } from '../runner';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim();
}

/** Usage: <command printing the token> | pnpm meta:set-token [--kind system_user] */
async function main(): Promise<void> {
  loadDotEnvLocal();
  const config = loadConfig();
  if (!config.META_PAGE_ID || !config.META_APP_ID) {
    throw new Error('Thiếu META_PAGE_ID hoặc META_APP_ID trong .env.local');
  }
  if (process.stdin.isTTY) {
    throw new Error('Token được đọc từ đầu vào chuẩn, ví dụ: Get-Clipboard | pnpm meta:set-token');
  }
  const token = await readStdin();
  if (!token) throw new Error('Không đọc được token từ đầu vào chuẩn');

  // Refuse a token Meta does not accept, before it replaces a working one
  await new HttpMessengerClient({
    graphVersion: config.META_GRAPH_VERSION,
    baseUrl: config.META_GRAPH_BASE_URL,
  }).getMe(token);

  const pool = new Pool({ connectionString: config.DATABASE_URL_WORKER, max: 1 });
  try {
    await new PageTokenService({
      db: new PgDb(pool),
      crypto: createCrypto({
        keys: config.DATA_ENCRYPTION_KEYS,
        activeVersion: config.DATA_ENCRYPTION_ACTIVE_VERSION,
        pepper: config.PHONE_HASH_PEPPER,
      }),
      pageId: config.META_PAGE_ID,
      clock: { now: () => new Date() },
      logger: pino({ level: config.LOG_LEVEL }),
    }).saveToken({
      appId: config.META_APP_ID,
      token,
      tokenKind: process.argv.includes('system_user') ? 'system_user' : 'page',
    });
  } finally {
    await pool.end();
  }
  process.stdout.write('Đã lưu Page token (mã hóa).\n');
}

void main().catch((err: unknown) => {
  process.stderr.write(`[ERROR] ${err instanceof Error ? err.message : 'Lỗi không rõ'}\n`);
  process.exit(1);
});
