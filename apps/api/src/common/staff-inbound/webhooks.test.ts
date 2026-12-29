import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pino from 'pino';
import type { Db } from '@app/shared-types';
import { loadConfig } from '../../config/env';
import { createApiApp } from '../../main';
import { StaffInboundService, type StaffInboundEvent } from './staff-inbound.service';

const ZALO_SECRET = 'zalo-webhook-secret-1';
const APP_SECRET = 'meta-app-secret';
const VERIFY_TOKEN = 'meta-verify-token';

describe('POST /webhooks/zalo và /webhooks/meta', () => {
  let app: NestFastifyApplication;
  let accepted: StaffInboundEvent[];

  beforeAll(async () => {
    vi.stubEnv('ZALO_WEBHOOK_SECRET', ZALO_SECRET);
    vi.stubEnv('META_APP_SECRET', APP_SECRET);
    vi.stubEnv('META_VERIFY_TOKEN', VERIFY_TOKEN);
    for (const name of ['DATABASE_URL', 'DATABASE_URL_WORKER', 'REDIS_URL']) vi.stubEnv(name, '');
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://app_chat:test@127.0.0.1:5432/chatbox_dev',
      REDIS_URL: 'redis://127.0.0.1:6379/15',
      JWT_SIGNING_KEY: 'test-jwt-signing-key-at-least-32-chars-long',
      JWT_KID: 'k1',
      DATA_ENCRYPTION_KEYS: JSON.stringify({ '1': crypto.randomBytes(32).toString('base64') }),
      DATA_ENCRYPTION_ACTIVE_VERSION: '1',
      PHONE_HASH_PEPPER: 'test-pepper-with-at-least-32-bytes',
    });
    app = await createApiApp(config, {
      checkPostgres: async () => true,
      checkRedis: async () => true,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    vi.spyOn(app.get(StaffInboundService, { strict: false }), 'accept').mockImplementation(
      async (events) => {
        accepted.push(...events);
      },
    );
  });

  beforeEach(() => {
    accepted = [];
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  const zaloEvent = {
    event_name: 'message.text.received',
    message: {
      message_id: 'mid-1',
      date: 1,
      from: { id: 'u1', display_name: 'An', is_bot: false },
      chat: { id: 'c1', chat_type: 'PRIVATE' },
      text: 'NHAN 12',
    },
  };

  const post = (url: string, payload: string, headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: { 'content-type': 'application/json', ...headers },
    });

  it('Zalo: secret đúng -> 200 và chuyển sự kiện đi xử lý', async () => {
    const res = await post('/webhooks/zalo', JSON.stringify(zaloEvent), {
      'x-bot-api-secret-token': ZALO_SECRET,
    });
    expect(res.statusCode).toBe(200);
    expect(accepted).toEqual([
      {
        channel: 'zalo_bot',
        eventId: 'mid-1',
        eventName: 'message.text.received',
        address: 'c1',
        text: 'NHAN 12',
      },
    ]);
  });

  it('Zalo: secret sai hoặc thiếu -> 403, không xử lý gì', async () => {
    for (const headers of [{}, { 'x-bot-api-secret-token': 'sai' }]) {
      expect(
        (await post('/webhooks/zalo', JSON.stringify(zaloEvent), headers as Record<string, string>))
          .statusCode,
      ).toBe(403);
    }
    expect(accepted).toEqual([]);
  });

  it('Zalo: yêu cầu gọi thử khi setWebhook (nội dung lạ) vẫn trả 200', async () => {
    const res = await post('/webhooks/zalo', '{"event_name":"webhook.test"}', {
      'x-bot-api-secret-token': ZALO_SECRET,
    });
    expect(res.statusCode).toBe(200);
    expect(accepted).toEqual([]);
  });

  it('Meta: chữ ký tính trên raw body có tiếng Việt và ký tự escape -> 200; sửa body -> 401', async () => {
    const body =
      '{"object":"page","entry":[{"messaging":[{"sender":{"id":"p1"},"timestamp":1,"message":{"mid":"m1","text":"nh\\u1eadn 12 🔔 ạ"}}]}]}';
    const signature = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
    const ok = await post('/webhooks/meta', body, { 'x-hub-signature-256': signature });
    expect(ok.statusCode).toBe(200);
    expect(accepted).toMatchObject([{ channel: 'messenger', address: 'p1', eventId: 'm1' }]);
    const bad = await post('/webhooks/meta', body.replace('12', '13'), {
      'x-hub-signature-256': signature,
    });
    expect(bad.statusCode).toBe(401);
    expect(accepted).toHaveLength(1);
  });

  it('Meta: bắt tay GET trả đúng challenge, sai token -> 403', async () => {
    const url = (token: string) =>
      `/webhooks/meta?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`;
    const ok = await app.inject({ method: 'GET', url: url(VERIFY_TOKEN) });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    expect((await app.inject({ method: 'GET', url: url('sai') })).statusCode).toBe(403);
  });
});

describe('StaffInboundService', () => {
  it('sự kiện trùng chỉ chạy một lần; không lưu nội dung tin; lỗi lệnh không làm hỏng tin sau', async () => {
    const seen = new Set<string>();
    const statements: { sql: string; params: readonly unknown[] }[] = [];
    const db = {
      query: async (sql: string, params: readonly unknown[] = []) => {
        statements.push({ sql, params });
        const id = String(params[0]);
        if (!sql.startsWith('INSERT')) return { rows: [], rowCount: 1 };
        const isNew = !seen.has(id);
        seen.add(id);
        return { rows: [], rowCount: isNew ? 1 : 0 };
      },
    } as unknown as Db;
    const handle = vi
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue({ staffId: null });
    const service = new StaffInboundService(db, { handle }, pino({ level: 'silent' }));
    const event = (eventId: string): StaffInboundEvent => ({
      channel: 'zalo_bot',
      eventId,
      eventName: 'message.text.received',
      address: 'c1',
      text: 'DANGKY AB12CD34',
    });

    await service.accept([event('1'), event('2')]);
    await service.accept([event('1')]);
    await service.idle();

    expect(handle).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(statements)).not.toContain('AB12CD34');
    const done = statements.filter((s) => s.sql.startsWith('UPDATE zalo_webhook_events'));
    expect(done.map((s) => s.params[0])).toEqual(['2']);
  });
});
