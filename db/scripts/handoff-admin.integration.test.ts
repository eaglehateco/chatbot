import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, globalSetup, type TestDbHandle } from '@app/test-infra';
import { loadEnvLocal } from './bootstrap';
import { readOrUpdateChannels } from './handoff-channels';
import { issueLinkCode } from './staff-link';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

describe.skipIf(skipInUnitOnlyCi)('Lệnh quản trị kênh nhận ticket (role app_admin)', () => {
  let db: TestDbHandle;

  beforeAll(async () => {
    await globalSetup();
    db = await createTestDb();
  }, 60_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('đổi công tắc của một site, giữ các cấu hình khác và ghi nhật ký', async () => {
    await db.pool.query(
      `INSERT INTO sites (name, site_key, allowed_origins, handoff_config)
       VALUES ('A', 'sk_a', '{}', '{"escalate_after_min": 7}'), ('B', 'sk_b', '{}', '{}')`,
    );
    const updated = await readOrUpdateChannels(db.pool, 'sk_a', { zalo: 'on', messenger: 'off' });
    expect(updated).toMatchObject([
      { siteKey: 'sk_a', channels: { messenger: { enabled: false }, zalo_bot: { enabled: true } } },
    ]);
    const all = await readOrUpdateChannels(db.pool, null, null);
    expect(all.map((s) => s.channels.zalo_bot.enabled)).toEqual([true, false]);
    const raw = await db.pool.query<{ handoff_config: { escalate_after_min?: number } }>(
      `SELECT handoff_config FROM sites WHERE site_key = 'sk_a'`,
    );
    expect(raw.rows[0]?.handoff_config.escalate_after_min).toBe(7);
  });

  it('mã liên kết chỉ lưu dạng băm và có hạn', async () => {
    const staff = await db.pool.query<{ id: string }>(
      `INSERT INTO staff_members (full_name) VALUES ('An') RETURNING id`,
    );
    const id = staff.rows[0]?.id as string;
    const issued = await issueLinkCode(db.pool, id);
    expect(issued?.code).toMatch(/^[A-Z2-9]{8}$/);
    const row = await db.pool.query<{ link_code_hash: Buffer; valid: boolean }>(
      `SELECT link_code_hash, link_code_expires_at > now() AS valid FROM staff_members WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]?.valid).toBe(true);
    expect(row.rows[0]?.link_code_hash.toString('hex')).toBe(
      crypto
        .createHash('sha256')
        .update(issued?.code ?? '')
        .digest('hex'),
    );
    expect(await issueLinkCode(db.pool, crypto.randomUUID())).toBeNull();
  });
});
