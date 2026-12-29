import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StaffChannel } from '@app/shared-types';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import { SecurityPgDb } from '../auth';
import { StaffInboundService } from './staff-inbound.service';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

describe.skipIf(skipInUnitOnlyCi)('StaffInboundService trên Postgres (role app_worker)', () => {
  let handle: TestDbHandle;
  let pool: Pool;

  beforeAll(async () => {
    await globalSetup();
    handle = await createTestDb();
    pool = new Pool({ connectionString: handle.workerUrl, max: 2 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await handle?.drop();
  });

  it.each<[StaffChannel, string]>([
    ['messenger', 'meta_webhook_events'],
    ['zalo_bot', 'zalo_webhook_events'],
  ])('%s: lưu vào %s, chống lặp và đánh dấu đã xử lý', async (channel, table) => {
    const commands = { handle: vi.fn(async () => ({ staffId: null })) };
    const service = new StaffInboundService(
      new SecurityPgDb(pool),
      commands,
      pino({ level: 'silent' }),
    );
    const event = { channel, eventId: 'e1', eventName: 'message', address: 'a', text: 'NHAN 5' };
    await service.accept([event]);
    await service.accept([event]);
    await service.idle();
    expect(commands.handle).toHaveBeenCalledTimes(1);
    const rows = await pool.query(`SELECT event_id, payload, processed FROM ${table}`);
    expect(rows.rows).toEqual([{ event_id: 'e1', payload: { command: 'ack' }, processed: true }]);
  });

  it('app_chat không đọc được sự kiện Zalo', async () => {
    const chat = new Pool({ connectionString: handle.url, max: 1 });
    await expect(chat.query('SELECT 1 FROM zalo_webhook_events')).rejects.toThrow(
      /permission denied/,
    );
    await chat.end();
  });
});
