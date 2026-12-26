import crypto from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCryptoFromEnv } from '@app/core-utils';
import {
  createTcpProxy,
  createTestDb,
  createTestRedis,
  globalSetup,
  loadEnvLocal,
  type TestDbHandle,
  type TestRedisHandle,
} from '@app/test-infra';
import {
  JwtService,
  REFRESH_REUSE_GRACE_MS,
  RefreshTokenStore,
  SECURITY_TOKENS,
} from '../../common/auth';
import type { SiteRepository } from '../../common/guards';
import type { RateLimiterService } from '../../common/rate-limit';
import { loadConfig } from '../../config/env';
import { createApiApp } from '../../main';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

const ORIGIN = 'http://localhost:5173';
const SITE_KEY = 'sk_t06_regression';
const CONSENT_VERSION = 'v1';

interface CustomerRow {
  id: string;
  full_name: string;
  phone_last4: string | null;
  has_email: boolean;
  profile: Record<string, unknown>;
}

describe.skipIf(skipInUnitOnlyCi)('T06 hồi quy trên ứng dụng thật (createApiApp)', () => {
  let db: TestDbHandle;
  let redis: TestRedisHandle;
  let chatPool: Pool;
  let app: NestFastifyApplication;
  let siteId: string;
  let ipSeq = 0;
  const redisKeys: string[] = [];
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    await globalSetup();
    db = await createTestDb();
    redis = await createTestRedis();
    chatPool = new Pool({ connectionString: db.url, max: 2 });
    const site = await db.pool.query<{ id: string }>(
      `INSERT INTO sites (name, site_key, allowed_origins, widget_config, is_active)
       VALUES ('Regression', $1, $2, $3::jsonb, true) RETURNING id`,
      [SITE_KEY, [ORIGIN], JSON.stringify({ consent_version: CONSENT_VERSION })],
    );
    siteId = site.rows[0]!.id;

    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: db.url,
      REDIS_URL: redis.url,
      JWT_SIGNING_KEY: crypto.randomBytes(32).toString('hex'),
      JWT_KID: 'k1',
      DATA_ENCRYPTION_KEYS: JSON.stringify({ '1': crypto.randomBytes(32).toString('base64') }),
      DATA_ENCRYPTION_ACTIVE_VERSION: '1',
      PHONE_HASH_PEPPER: crypto.randomBytes(32).toString('hex'),
      TRUSTED_PROXIES: '127.0.0.1',
    });
    delete process.env['JWT_VERIFY_KEYS'];
    delete process.env['TURNSTILE_SECRET'];
    app = await createApiApp(loadConfig());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close().catch(() => undefined);
    if (redis) {
      if (redisKeys.length > 0) await redis.client.del(...redisKeys).catch(() => undefined);
      await redis.cleanup().catch(() => undefined);
    }
    await chatPool?.end().catch(() => undefined);
    await db?.drop();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  async function register(body: Record<string, unknown>, ip?: string) {
    ipSeq += 1;
    const clientIp = ip ?? `198.51.${100 + (ipSeq >> 8)}.${ipSeq & 255}`;
    const ipKey = createCryptoFromEnv(process.env).hmacHash(clientIp).toString('hex').slice(0, 32);
    redisKeys.push(`chatbox:rl:leads_ip_10m:${ipKey}`);
    const res = await app.inject({
      method: 'POST',
      url: '/v1/leads',
      headers: { origin: ORIGIN, 'x-site-key': SITE_KEY, 'x-forwarded-for': clientIp },
      payload: {
        full_name: 'Khách Thử',
        consent: true,
        consent_version: CONSENT_VERSION,
        ...body,
      },
    });
    if (res.statusCode === 201) {
      redisKeys.push(`chatbox:refresh:${String(res.json().session_id)}`);
    }
    return res;
  }

  function cookieOf(res: { headers: Record<string, unknown> }): { pair: string; path: string } {
    const raw = String(res.headers['set-cookie']);
    return { pair: raw.split(';')[0]!, path: /Path=([^;]+)/.exec(raw)![1]! };
  }

  function refresh(sessionId: string, cookie: string) {
    return app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/token`,
      headers: { origin: ORIGIN, cookie },
    });
  }

  async function customersByLast4(last4: string[]): Promise<CustomerRow[]> {
    const res = await db.pool.query<CustomerRow>(
      `SELECT id, full_name, phone_last4, email_hash IS NOT NULL AS has_email, profile
       FROM customers WHERE phone_last4 = ANY($1) ORDER BY phone_last4`,
      [last4],
    );
    return res.rows;
  }

  it('Redis sẵn sàng ngay từ yêu cầu đầu tiên, không rơi về bộ nhớ', async () => {
    const limiter = app.get<RateLimiterService>(SECURITY_TOKENS.RATE_LIMITER, { strict: false });
    const key = crypto.randomUUID();
    redisKeys.push(`chatbox:rl:first_request:${key}`);
    const decision = await limiter.consume({
      bucket: 'first_request',
      key,
      limit: 5,
      windowSec: 60,
    });
    expect(decision.degraded).toBe(false);
  });

  it('phản hồi lỗi 401, 404, 429 vẫn có header CORS để trình duyệt đọc được', async () => {
    const lead = await register({ phone: '0901000001' });
    const sessionId = String(lead.json().session_id);
    const claims = JSON.parse(
      Buffer.from(String(lead.json().access_token).split('.')[1]!, 'base64url').toString('utf8'),
    ) as { sub: string };
    const expired = JwtService.fromEnv(process.env, {
      now: () => new Date(Date.now() - 3_600_000),
    }).sign({ sub: claims.sub, sid: sessionId, site: siteId }).token;

    const expiredRes = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}/messages`,
      headers: { origin: ORIGIN, authorization: `Bearer ${expired}` },
    });
    expect(expiredRes.json().error.code).toBe('TOKEN_EXPIRED');

    const refreshRes = await refresh(sessionId, 'chatbox_rt=sai');
    expect(refreshRes.statusCode).toBe(401);

    const notFound = await app.inject({
      method: 'GET',
      url: '/v1/khong-co',
      headers: { origin: ORIGIN },
    });
    expect(notFound.statusCode).toBe(404);

    let limited = lead;
    for (let i = 0; i < 6; i += 1) limited = await register({ phone: '0901000002' }, '203.0.113.7');
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

    for (const res of [expiredRes, refreshRes, notFound, limited]) {
      expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
      expect(String(res.headers['access-control-expose-headers'])).toContain('Retry-After');
    }

    const evil = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}/messages`,
      headers: { origin: `${ORIGIN}.evil.com`, authorization: `Bearer ${expired}` },
    });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('site bị tắt: preflight qua và widget đọc được SITE_DISABLED', async () => {
    const siteRepo = app.get<SiteRepository>(SECURITY_TOKENS.SITE_REPO, { strict: false });
    await db.pool.query(`UPDATE sites SET is_active = false WHERE id = $1::uuid`, [siteId]);
    siteRepo.clearCache();
    try {
      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/v1/widget/config',
        headers: { origin: ORIGIN, 'access-control-request-method': 'GET' },
      });
      expect(preflight.statusCode).toBe(204);
      const config = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { origin: ORIGIN, 'x-site-key': SITE_KEY },
      });
      expect(config.json().error.code).toBe('SITE_DISABLED');
      expect(config.headers['access-control-allow-origin']).toBe(ORIGIN);
    } finally {
      await db.pool.query(`UPDATE sites SET is_active = true WHERE id = $1::uuid`, [siteId]);
      siteRepo.clearCache();
    }
  });

  it('hai khách chỉ có email cùng lúc thêm một SĐT: không ai bị lỗi 500', async () => {
    for (let round = 0; round < 8; round += 1) {
      const phone = `09020000${String(10 + round)}`;
      await Promise.all([
        register({ email: `u${round}@example.com` }),
        register({ email: `v${round}@example.com` }),
      ]);
      const results = await Promise.all([
        register({ phone, email: `u${round}@example.com` }),
        register({ phone, email: `v${round}@example.com` }),
        register({ phone }),
      ]);
      expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201]);
      expect(await customersByLast4([phone.slice(-4)])).toHaveLength(1);
    }
  });

  it('email đã có nhưng SĐT khác: giữ SĐT mới ở khách mới có cờ, không sửa khách cũ', async () => {
    await register({ full_name: 'Khách Gốc', phone: '0903006666', email: 'goc@example.com' });
    const second = await register({
      full_name: 'Người Khác',
      phone: '0903007777',
      email: 'goc@example.com',
    });
    expect(second.statusCode).toBe(201);

    const [original, added] = await customersByLast4(['6666', '7777']);
    expect(original).toMatchObject({ full_name: 'Khách Gốc', has_email: true, profile: {} });
    expect(added).toMatchObject({
      full_name: 'Người Khác',
      has_email: false,
      profile: { _conflict_email: true },
    });
  });

  it("tên chứa $& hoặc $' được giữ nguyên trong câu chào", async () => {
    const name = "An $& B $' C";
    const res = await register({ phone: '0904000001', full_name: name });
    expect(String(res.json().greeting).split(name)).toHaveLength(2);
    expect(res.json().greeting).not.toContain('{{name}}');
  });

  it('phân trang không mất tin nhắn khi nhiều tin nằm trong cùng một mili giây', async () => {
    const lead = await register({ phone: '0905000001' });
    const sessionId = String(lead.json().session_id);
    for (let i = 0; i < 7; i += 1) {
      await chatPool.query(
        `INSERT INTO chat_messages (session_id, role, content, created_at)
         VALUES ($1::uuid, 'user', $2, $3::timestamptz)`,
        [sessionId, `m${i}`, `2026-12-26T00:00:00.1234${i}0Z`],
      );
    }
    let seen: string[] = [];
    let before = '';
    for (let page = 0; page < 5; page += 1) {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionId}/messages?limit=2${before}`,
        headers: {
          origin: ORIGIN,
          authorization: `Bearer ${String(lead.json().access_token)}`,
        },
      });
      const body = res.json() as {
        messages: { content: string }[];
        has_more: boolean;
        next_before: string | null;
      };
      seen = [...body.messages.map((m) => m.content), ...seen];
      if (!body.has_more) break;
      before = `&before=${body.next_before}`;
    }
    expect(seen).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  });

  it('hai tab làm mới cùng lúc: cả hai nhận cùng cookie mới và phiên vẫn mở', async () => {
    const lead = await register({ phone: '0906000001' });
    const sessionId = String(lead.json().session_id);
    const { pair } = cookieOf(lead);
    const [a, b] = await Promise.all([refresh(sessionId, pair), refresh(sessionId, pair)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(cookieOf(a).pair).toBe(cookieOf(b).pair);
    expect(cookieOf(a).pair).not.toBe(pair);

    const next = await refresh(sessionId, cookieOf(a).pair);
    expect(next.statusCode).toBe(200);
    // Token gốc đã cũ hơn một lần xoay -> coi là bị đánh cắp dù còn trong 10 giây
    const replay = await refresh(sessionId, pair);
    expect(replay.statusCode).toBe(401);
    const status = await db.pool.query(`SELECT status FROM chat_sessions WHERE id = $1::uuid`, [
      sessionId,
    ]);
    expect(status.rows[0]).toEqual({ status: 'closed' });
  });

  it('cookie làm mới gắn riêng từng phiên nên hai cuộc chat không đè nhau', async () => {
    const first = await register({ phone: '0907000001' });
    const second = await register({ phone: '0907000002' });
    expect(cookieOf(first).path).toBe(`/v1/sessions/${String(first.json().session_id)}`);
    expect(cookieOf(second).path).toBe(`/v1/sessions/${String(second.json().session_id)}`);

    const rejected = await refresh(String(first.json().session_id), 'chatbox_rt=sai');
    expect(cookieOf(rejected).path).toBe(cookieOf(first).path);

    const malformed = await refresh('khong-phai-uuid', 'chatbox_rt=x');
    expect(malformed.statusCode).toBe(401);
    expect(malformed.headers['set-cookie']).toBeUndefined();
  });

  it('cache site không phình theo site key lạ', async () => {
    const siteRepo = app.get<SiteRepository>(SECURITY_TOKENS.SITE_REPO, { strict: false });
    for (let i = 0; i < 1_050; i += 1) await siteRepo.findBySiteKey(`la_${i}`);
    const cache = (siteRepo as unknown as { byKeyCache: Map<string, unknown> }).byKeyCache;
    expect(cache.size).toBeLessThanOrEqual(1_000);
  });

  it('RefreshTokenStore trên Redis: dùng lại token sau thời gian ân hạn thì thu hồi', async () => {
    let nowMs = Date.now();
    const store = new RefreshTokenStore({
      redis: redis.client,
      clock: { now: () => new Date(nowMs) },
      keyPrefix: redis.key('grace:'),
    });
    const token = await store.issue('s1');
    const rotated = await store.rotate('s1', token);
    const stored = String(await redis.client.get(redis.key('grace:s1')));
    expect(stored).toContain('activeHash');
    expect(stored).not.toContain(token);
    expect(stored).not.toContain((rotated as { newToken: string }).newToken);
    nowMs += REFRESH_REUSE_GRACE_MS;
    expect(await store.rotate('s1', token)).toEqual(rotated);
    nowMs += 1;
    expect(await store.rotate('s1', token)).toEqual({ status: 'reused' });
  });

  it('mất Redis: báo tạm gián đoạn chứ không đăng xuất; token cấp lúc mất Redis vẫn dùng được sau đó', async () => {
    const target = new URL(redis.url);
    const proxy = await createTcpProxy({
      host: target.hostname,
      port: Number(target.port || 6379),
    });
    const client = redis.client.duplicate({
      host: '127.0.0.1',
      port: proxy.port,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => 50,
    });
    client.on('error', () => undefined);
    try {
      await client.connect();
      const store = new RefreshTokenStore({ redis: client, keyPrefix: redis.key('outage:') });
      const inRedis = await store.issue('s-redis');
      proxy.down();
      expect(await store.rotate('s-redis', inRedis)).toEqual({ status: 'unavailable' });
      const inMemory = await store.issue('s-memory');
      proxy.up();
      await new Promise<void>((resolve) => {
        if (client.status === 'ready') resolve();
        else client.once('ready', () => resolve());
      });
      expect((await store.rotate('s-memory', inMemory)).status).toBe('rotated');
      expect((await store.rotate('s-redis', inRedis)).status).toBe('rotated');
    } finally {
      client.disconnect();
      await proxy.close();
    }
  });

  it('app_chat và app_worker tạo được ticket gắn tin nhắn; app_admin vẫn không đọc được nội dung', async () => {
    const lead = await register({ phone: '0908000001' });
    const sessionId = String(lead.json().session_id);
    const customer = await db.pool.query<{ customer_id: string }>(
      `SELECT customer_id FROM chat_sessions WHERE id = $1::uuid`,
      [sessionId],
    );
    const message = await chatPool.query<{ id: string }>(
      `INSERT INTO chat_messages (session_id, role, content) VALUES ($1::uuid, 'assistant', 'x')
       RETURNING id`,
      [sessionId],
    );
    const workerPool = new Pool({ connectionString: db.workerUrl, max: 1 });
    const insertTicket = (pool: Pool, messageId: string) =>
      pool.query(
        `INSERT INTO handoff_tickets
           (customer_id, session_id, message_id, question, reason, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'q', 'no_data', gen_random_uuid()::text)`,
        [customer.rows[0]!.customer_id, sessionId, messageId],
      );
    try {
      for (const pool of [chatPool, workerPool]) {
        await insertTicket(pool, message.rows[0]!.id);
        await expect(insertTicket(pool, crypto.randomUUID())).rejects.toMatchObject({
          code: '23503',
        });
      }
    } finally {
      await workerPool.end();
    }
    const denied = { code: '42501' };
    await expect(db.pool.query(`SELECT content FROM chat_messages`)).rejects.toMatchObject(denied);
    await expect(db.pool.query(`UPDATE chat_messages SET content = 'y'`)).rejects.toMatchObject(
      denied,
    );
    await expect(db.pool.query(`DELETE FROM chat_messages`)).rejects.toMatchObject(denied);
  });
});
