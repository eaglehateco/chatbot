import crypto from 'node:crypto';
import { Writable } from 'node:stream';
import { Global, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import Redis from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCrypto, pinoRedactConfig } from '@app/core-utils';
import {
  createTcpProxy,
  createTestDb,
  createTestRedis,
  globalSetup,
  loadEnvLocal,
  type TestDbHandle,
  type TestRedisHandle,
} from '@app/test-infra';
import { runSeed } from '../../../../../db/seed/index';
import { GlobalExceptionFilter } from '../../common/http-exception.filter';
import { registerTraceIdHook } from '../../common/trace-id';
import {
  JwtGuard,
  JwtService,
  REFRESH_COOKIE_NAME,
  REFRESH_REUSE_GRACE_MS,
  RefreshTokenStore,
  SECURITY_TOKENS,
  SecurityPgDb,
  parseCookieHeader,
} from '../../common/auth';
import { registerStrictCorsHook, SiteGuard, SiteRepository } from '../../common/guards';
import { parseTrustedProxies, RateLimiterService, RateLimitGuard } from '../../common/rate-limit';
import { WidgetController } from '../widget/widget.controller';
import { FakeCaptchaVerifier } from './captcha.verifier';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { SessionsController } from './sessions.controller';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

class FakeClock {
  constructor(private ms: number) {}
  now(): Date {
    return new Date(this.ms);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
  set(ms: number): void {
    this.ms = ms;
  }
}

const TEST_SITE_KEY = 'sk_test_local';
const ALLOWED_ORIGIN = 'http://localhost:5173';
const KEY_OLD = 'old-test-jwt-secret-key-at-least-32-chars!!';
const KEY_ACTIVE = 'active-test-jwt-secret-key-at-least-32-chars';

describe.skipIf(skipInUnitOnlyCi)(
  'T06 Integration: Widget config, Lead gate, JWT/Refresh, Rate-limit & PII safety',
  () => {
    let dbHandle: TestDbHandle;
    let redisHandle: TestRedisHandle;
    let chatPool: Pool;
    let app: NestFastifyApplication;
    let clock: FakeClock;
    let siteRepo: SiteRepository;
    let jwtService: JwtService;
    let cryptoService: ReturnType<typeof createCrypto>;
    let seededProjectId: string;
    let seededSiteId: string;
    const capturedLogs: string[] = [];

    beforeAll(async () => {
      await globalSetup();
      const rand = crypto.randomBytes(4).toString('hex');
      dbHandle = await createTestDb({ dbName: `chatbox_t06_int_${process.pid}_${rand}` });
      redisHandle = await createTestRedis();

      const seeded = await runSeed(dbHandle.pool);
      seededProjectId = seeded.projectId;
      seededSiteId = seeded.siteId;

      chatPool = new Pool({ connectionString: dbHandle.url, max: 10 });
      const chatDb = new SecurityPgDb(chatPool);

      clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
      cryptoService = createCrypto({
        keys: { '1': crypto.randomBytes(32) },
        activeVersion: '1',
        pepper: 't06-integration-test-pepper-at-least-32-bytes',
      });

      const logStream = new Writable({
        write(chunk, _enc, cb) {
          capturedLogs.push(chunk.toString('utf8'));
          cb();
        },
      });
      const testLogger = pino(
        {
          level: 'debug',
          redact: {
            paths: [...pinoRedactConfig.paths],
            censor: pinoRedactConfig.censor,
          },
        },
        logStream,
      );

      jwtService = new JwtService({
        activeKid: 'k2',
        keys: { k1: KEY_OLD, k2: KEY_ACTIVE },
        defaultTtlSec: 900,
        clock,
      });
      siteRepo = new SiteRepository({ db: chatDb, clock, cacheTtlMs: 30_000 });
      const refreshStore = new RefreshTokenStore({
        redis: redisHandle.client,
        clock,
        logger: testLogger,
        keyPrefix: `${redisHandle.prefix}refresh:`,
      });
      const rateLimiter = new RateLimiterService({
        redis: redisHandle.client,
        clock,
        logger: testLogger,
        keyPrefix: `${redisHandle.prefix}rl:`,
      });
      const fakeCaptcha = new FakeCaptchaVerifier({
        rejectTokens: ['bad-captcha'],
        requireToken: true,
      });

      @Global()
      @Module({
        controllers: [WidgetController, LeadsController, SessionsController],
        providers: [
          { provide: SECURITY_TOKENS.DB, useValue: chatDb },
          { provide: SECURITY_TOKENS.REDIS, useValue: redisHandle.client },
          { provide: SECURITY_TOKENS.CLOCK, useValue: clock },
          { provide: SECURITY_TOKENS.LOGGER, useValue: testLogger },
          { provide: SECURITY_TOKENS.CRYPTO, useValue: cryptoService },
          { provide: SECURITY_TOKENS.JWT_SERVICE, useValue: jwtService },
          { provide: SECURITY_TOKENS.SITE_REPO, useValue: siteRepo },
          { provide: SECURITY_TOKENS.REFRESH_STORE, useValue: refreshStore },
          { provide: SECURITY_TOKENS.RATE_LIMITER, useValue: rateLimiter },
          { provide: SECURITY_TOKENS.CAPTCHA_VERIFIER, useValue: fakeCaptcha },
          { provide: SECURITY_TOKENS.TRUSTED_PROXIES, useValue: parseTrustedProxies('127.0.0.1') },
          { provide: SECURITY_TOKENS.COOKIE_SECURE, useValue: true },
          { provide: SECURITY_TOKENS.TURNSTILE_SITE_KEY, useValue: '0x4AAAAAA_test_site_key' },
          SiteGuard,
          JwtGuard,
          RateLimitGuard,
          LeadsService,
        ],
      })
      class TestT06AppModule {}

      const adapter = new FastifyAdapter({ logger: false });
      registerTraceIdHook(adapter.getInstance());
      registerStrictCorsHook(adapter.getInstance(), siteRepo);
      app = await NestFactory.create<NestFastifyApplication>(TestT06AppModule, adapter, {
        logger: false,
      });
      app.useGlobalFilters(new GlobalExceptionFilter(testLogger));
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
    }, 30_000);

    afterAll(async () => {
      if (app) await app.close().catch(() => undefined);
      if (chatPool) await chatPool.end().catch(() => undefined);
      if (redisHandle) {
        await redisHandle.cleanup().catch(() => undefined);
      }
      if (dbHandle) await dbHandle.drop();
    });

    it('SiteGuard + CORS: Origin sai / key sai / thiếu Origin -> 403 ORIGIN_NOT_ALLOWED giống nhau; cache site tắt <= 30s', async () => {
      // Valid GET /v1/widget/config returns ONLY public fields
      const ok = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': TEST_SITE_KEY, origin: ALLOWED_ORIGIN },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
      expect(ok.headers['vary']).toContain('Origin');
      expect(ok.headers['access-control-allow-credentials']).toBe('true');
      const cfg = ok.json() as Record<string, unknown>;
      expect(cfg['site_name']).toBe('Sunrise Riverside Dev Site');
      expect(cfg['turnstile_site_key']).toBe('0x4AAAAAA_test_site_key');
      expect(cfg['project_hint_allowed']).toBe(true);
      expect(cfg['llm_config']).toBeUndefined();
      expect(cfg['handoff_config']).toBeUndefined();
      expect(cfg['project_ids']).toBeUndefined();

      // OPTIONS preflight approved vs rejected
      const preOk = await app.inject({
        method: 'OPTIONS',
        url: '/v1/leads',
        headers: { origin: ALLOWED_ORIGIN },
      });
      expect(preOk.statusCode).toBe(204);
      expect(preOk.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
      expect(String(preOk.headers['access-control-allow-headers'])).toContain('X-Site-Key');

      const preBad = await app.inject({
        method: 'OPTIONS',
        url: '/v1/leads',
        headers: { origin: 'http://localhost:5173.evil.com' },
      });
      expect(preBad.statusCode).toBe(403);
      expect(preBad.headers['access-control-allow-origin']).toBeUndefined();

      // Wrong key, wrong origin, and missing origin produce identical 403 ORIGIN_NOT_ALLOWED message
      const badKey = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': 'sk_nonexistent', origin: ALLOWED_ORIGIN },
      });
      const badOrigin = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': TEST_SITE_KEY, origin: 'http://localhost:5173.evil.com' },
      });
      const noOrigin = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': TEST_SITE_KEY },
      });

      expect(badKey.statusCode).toBe(403);
      expect(badOrigin.statusCode).toBe(403);
      expect(noOrigin.statusCode).toBe(403);
      expect(badKey.json().error.code).toBe('ORIGIN_NOT_ALLOWED');
      expect(badOrigin.json().error.code).toBe('ORIGIN_NOT_ALLOWED');
      expect(badKey.json().error.message).toBe(badOrigin.json().error.message);
      expect(badKey.json().error.trace_id).toBeTruthy();

      // Site cache TTL 30s: disable site in DB -> blocked after <= 30s
      await dbHandle.pool.query(`UPDATE sites SET is_active = false WHERE id = $1::uuid`, [
        seededSiteId,
      ]);
      // Still cached at +15s
      clock.advance(15_000);
      const stillCached = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': TEST_SITE_KEY, origin: ALLOWED_ORIGIN },
      });
      expect(stillCached.statusCode).toBe(200);

      // Expired cache at +31s -> 403 SITE_DISABLED
      clock.advance(16_000);
      const disabledRes = await app.inject({
        method: 'GET',
        url: '/v1/widget/config',
        headers: { 'x-site-key': TEST_SITE_KEY, origin: ALLOWED_ORIGIN },
      });
      expect(disabledRes.statusCode).toBe(403);
      expect(disabledRes.json().error.code).toBe('SITE_DISABLED');

      // Re-enable site and clear cache for subsequent tests
      await dbHandle.pool.query(`UPDATE sites SET is_active = true WHERE id = $1::uuid`, [
        seededSiteId,
      ]);
      siteRepo.clearCache();
    });

    it('POST /v1/leads: validate đầu vào, mã hóa PII (DB & log không chứa bản rõ), đăng ký lại tạo phiên mới history:[], xung đột email gắn cờ', async () => {
      const secretPhone = '0912345678';
      const secretEmail = 'nam.khachhang@example.com';

      // Invalid cases (using distinct XFF IPs via trusted 127.0.0.1 so rate limit doesn't trip here)
      const missingConsent = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.1',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam',
          phone: secretPhone,
          consent: false,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok',
        },
      });
      expect(missingConsent.statusCode).toBe(400);
      expect(missingConsent.json().error.code).toBe('VALIDATION_ERROR');

      const badPhone = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.2',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam',
          phone: '0123456789',
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok',
        },
      });
      expect(badPhone.statusCode).toBe(400);

      const badCaptcha = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.3',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam',
          phone: secretPhone,
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'bad-captcha',
        },
      });
      expect(badCaptcha.statusCode).toBe(400);

      // 1. Valid registration (phone only)
      const reg1 = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.10',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam',
          phone: secretPhone,
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok-token',
          project_hint: seededProjectId,
        },
      });
      expect(reg1.statusCode).toBe(201);
      const body1 = reg1.json();
      expect(body1.session_id).toBeTruthy();
      expect(body1.access_token).toBeTruthy();
      expect(body1.expires_in).toBe(900);
      expect(body1.greeting).toContain('Nguyễn Văn Nam');
      expect(body1.history).toEqual([]);
      const setCookie1 = String(reg1.headers['set-cookie']);
      expect(setCookie1).toContain(`${REFRESH_COOKIE_NAME}=`);
      expect(setCookie1).toContain('HttpOnly');
      expect(setCookie1).toContain('Secure');
      expect(setCookie1).toContain('SameSite=None');
      expect(setCookie1).toContain('Path=/v1/sessions');

      // 2. Valid registration (email only -> customer B)
      const regEmailOnly = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.11',
        },
        payload: {
          full_name: 'Trần Thị Mai',
          email: secretEmail,
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok-token',
        },
      });
      expect(regEmailOnly.statusCode).toBe(201);

      // 3. Re-register with customer A's phone -> SAME customer_id, NEW session_id, history: []
      const reg2 = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.12',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam (Cập nhật)',
          phone: '+84 912 345 678',
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok-token',
        },
      });
      expect(reg2.statusCode).toBe(201);
      const body2 = reg2.json();
      expect(body2.session_id).not.toBe(body1.session_id);
      expect(body2.history).toEqual([]);

      const claims1 = jwtService.verify(body1.access_token);
      const claims2 = jwtService.verify(body2.access_token);
      expect(claims2.sub).toBe(claims1.sub);

      // 4. Conflict: customer A's phone + customer B's email -> NOT merged, uses A + sets _conflict_email=true
      const regConflict = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.13',
        },
        payload: {
          full_name: 'Nguyễn Văn Nam',
          phone: secretPhone,
          email: secretEmail,
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok-token',
        },
      });
      expect(regConflict.statusCode).toBe(201);
      const conflictClaims = jwtService.verify(regConflict.json().access_token);
      expect(conflictClaims.sub).toBe(claims1.sub);

      // 5. Verify DB contains NO plaintext phone/email and ciphertext decrypts accurately
      const custRows = await dbHandle.pool.query<{
        id: string;
        full_name: string;
        phone_enc: Buffer | null;
        phone_hash: Buffer | null;
        phone_last4: string | null;
        email_enc: Buffer | null;
        email_hash: Buffer | null;
        profile: Record<string, unknown>;
      }>(
        `SELECT id, full_name, phone_enc, phone_hash, phone_last4, email_enc, email_hash, profile FROM customers`,
      );
      expect(custRows.rows).toHaveLength(2); // Customer A and Customer B were NOT merged

      const custA = custRows.rows.find((r) => r.id === claims1.sub)!;
      const custB = custRows.rows.find((r) => r.id !== claims1.sub)!;
      expect(custA.profile['_conflict_email']).toBe(true);
      expect(custA.phone_last4).toBe('5678');
      expect(cryptoService.decryptField(custA.phone_enc!)).toBe('+84912345678');
      expect(cryptoService.decryptField(custB.email_enc!)).toBe(secretEmail);

      // Raw DB dump must not contain plaintext phone or email
      const dbSerialized = JSON.stringify(custRows.rows);
      expect(dbSerialized).not.toContain(secretPhone);
      expect(dbSerialized).not.toContain('+84912345678');
      expect(dbSerialized).not.toContain(secretEmail);

      // 6. Verify captured Pino logs contain NO plaintext phone or email
      const allLogs = capturedLogs.join('\n');
      expect(allLogs).not.toContain(secretPhone);
      expect(allLogs).not.toContain('+84912345678');
      expect(allLogs).not.toContain(secretEmail);
    });

    it('JWT Guard, IDOR, key rotation, Refresh rotation + reuse revocation, messages pagination & feedback 501', async () => {
      // Register two separate sessions A and B
      const resA = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.20',
        },
        payload: {
          full_name: 'Khách Phiên A',
          phone: '0988111222',
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok',
        },
      });
      const resB = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': '198.51.100.21',
        },
        payload: {
          full_name: 'Khách Phiên B',
          phone: '0988333444',
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok',
        },
      });
      expect(resA.statusCode).toBe(201);
      expect(resB.statusCode).toBe(201);

      const sessionA = resA.json().session_id as string;
      const tokenA = resA.json().access_token as string;
      const rtA1 = parseCookieHeader(resA.headers['set-cookie'])!;
      const sessionB = resB.json().session_id as string;

      // Seed 3 user/assistant messages + 1 system message + 1 ticket on sessionA via app_chat role
      const m1 = await chatPool.query<{ id: string }>(
        `INSERT INTO chat_messages (session_id, role, content, created_at)
         VALUES ($1::uuid, 'user', 'Tin nhắn 1', '2026-12-26T10:01:00Z') RETURNING id`,
        [sessionA],
      );
      await chatPool.query(
        `INSERT INTO chat_messages (session_id, role, content, created_at)
         VALUES ($1::uuid, 'system', 'Prompt nội bộ không được lộ', '2026-12-26T10:01:30Z')`,
        [sessionA],
      );
      const m2 = await chatPool.query<{ id: string }>(
        `INSERT INTO chat_messages (session_id, role, content, created_at)
         VALUES ($1::uuid, 'assistant', 'Trả lời 2', '2026-12-26T10:02:00Z') RETURNING id`,
        [sessionA],
      );
      const custAId = jwtService.verify(tokenA).sub;
      const m3 = await chatPool.query<{ id: string }>(
        `INSERT INTO chat_messages (session_id, role, content, created_at)
         VALUES ($1::uuid, 'user', 'Tin nhắn 3', '2026-12-26T10:03:00Z') RETURNING id`,
        [sessionA],
      );

      // 1. GET /v1/sessions/:id/messages with pagination (excludes role=system)
      const page1 = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages?limit=2`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(page1.statusCode).toBe(200);
      const p1Body = page1.json();
      expect(p1Body.messages).toHaveLength(2);
      expect(p1Body.messages[0].id).toBe(m2.rows[0]!.id);
      expect(p1Body.messages[1].id).toBe(m3.rows[0]!.id);
      expect(p1Body.has_more).toBe(true);

      const page2 = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages?limit=2&before=${p1Body.next_before}`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(page2.statusCode).toBe(200);
      expect(page2.json().messages).toHaveLength(1);
      expect(page2.json().messages[0].id).toBe(m1.rows[0]!.id);
      expect(page2.json().has_more).toBe(false);

      // 2. IDOR: Session A JWT calling Session B -> 403 FORBIDDEN
      const idorRes = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionB}/messages`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(idorRes.statusCode).toBe(403);
      expect(idorRes.json().error.code).toBe('FORBIDDEN');

      // 3. Feedback endpoint: invalid body -> 400; valid body -> 501 NOT_IMPLEMENTED
      const badFb = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionA}/feedback`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
        payload: { message_id: 'not-uuid', value: 'up' },
      });
      expect(badFb.statusCode).toBe(400);

      const okFb = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionA}/feedback`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
        payload: { message_id: m2.rows[0]!.id, value: 'up', comment: 'Chính xác' },
      });
      expect(okFb.statusCode).toBe(501);
      expect(okFb.json().error.code).toBe('NOT_IMPLEMENTED');
      expect(okFb.json().error.trace_id).toBeTruthy();

      // 4. Key rotation: JWT signed with old k1 still works until expiry
      const oldKeyJwt = new JwtService({ activeKid: 'k1', keys: { k1: KEY_OLD }, clock }).sign({
        sub: custAId,
        sid: sessionA,
        site: seededSiteId,
      }).token;
      const rotatedOk = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages?limit=1`,
        headers: { authorization: `Bearer ${oldKeyJwt}`, origin: ALLOWED_ORIGIN },
      });
      expect(rotatedOk.statusCode).toBe(200);

      // 5. JWT expiry -> 401 TOKEN_EXPIRED
      clock.advance(950_000);
      const expiredRes = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages`,
        headers: { authorization: `Bearer ${tokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(expiredRes.statusCode).toBe(401);
      expect(expiredRes.json().error.code).toBe('TOKEN_EXPIRED');

      // 6. Refresh token rotation -> issues new JWT + new cookie rtA2
      const refresh1 = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionA}/token`,
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${rtA1}`, origin: ALLOWED_ORIGIN },
      });
      expect(refresh1.statusCode).toBe(200);
      const freshTokenA = refresh1.json().access_token as string;
      const rtA2 = parseCookieHeader(refresh1.headers['set-cookie'])!;
      expect(rtA2).not.toBe(rtA1);

      const afterRefreshOk = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages?limit=1`,
        headers: { authorization: `Bearer ${freshTokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(afterRefreshOk.statusCode).toBe(200);

      // 7. Reusing old refresh token rtA1 after the grace window -> revokes entire session + 401
      clock.advance(REFRESH_REUSE_GRACE_MS + 1);
      const replay = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionA}/token`,
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${rtA1}`, origin: ALLOWED_ORIGIN },
      });
      expect(replay.statusCode).toBe(401);
      expect(replay.json().error.code).toBe('TOKEN_INVALID');

      // Session is now closed -> even freshTokenA is rejected with 401
      const afterRevoke = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionA}/messages`,
        headers: { authorization: `Bearer ${freshTokenA}`, origin: ALLOWED_ORIGIN },
      });
      expect(afterRevoke.statusCode).toBe(401);
      expect(afterRevoke.json().error.code).toBe('TOKEN_INVALID');

      // 8. Refresh sessionB (tokenB expired at step 5), test ISO `before` pagination, then idle > 24h -> TOKEN_EXPIRED
      const rtB1 = parseCookieHeader(resB.headers['set-cookie'])!;
      const refreshB = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionB}/token`,
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${rtB1}`, origin: ALLOWED_ORIGIN },
      });
      expect(refreshB.statusCode).toBe(200);
      const freshTokenB = refreshB.json().access_token as string;
      const rtB2 = parseCookieHeader(refreshB.headers['set-cookie'])!;

      const isoPage = await app.inject({
        method: 'GET',
        url: `/v1/sessions/${sessionB}/messages?limit=10&before=2026-12-27T00:00:00.000Z`,
        headers: { authorization: `Bearer ${freshTokenB}`, origin: ALLOWED_ORIGIN },
      });
      expect(isoPage.statusCode).toBe(200);
      expect(isoPage.json().messages).toEqual([]);

      // Advance clock > 24 hours since sessionB last_active_at -> refresh rejected with TOKEN_EXPIRED
      clock.advance(25 * 60 * 60 * 1_000);
      const staleRefresh = await app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionB}/token`,
        headers: { cookie: `${REFRESH_COOKIE_NAME}=${rtB2}`, origin: ALLOWED_ORIGIN },
      });
      expect(staleRefresh.statusCode).toBe(401);
      expect(staleRefresh.json().error.code).toBe('TOKEN_EXPIRED');
    });

    it('RateLimit: vượt 5 lần/10 phút/IP -> 429 RATE_LIMITED kèm Retry-After; mất Redis qua createTcpProxy -> degrade bộ nhớ', async () => {
      // 5 registrations from same IP succeed, 6th returns 429 + Retry-After
      const spamIp = '198.51.100.77';
      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/v1/leads',
          headers: {
            'x-site-key': TEST_SITE_KEY,
            origin: ALLOWED_ORIGIN,
            'x-forwarded-for': spamIp,
          },
          payload: {
            full_name: `Khách Spam ${i}`,
            phone: `091230000${i}`,
            consent: true,
            consent_version: '2026-12-v1',
            turnstile_token: 'ok',
          },
        });
        expect(res.statusCode).toBe(201);
      }

      const sixth = await app.inject({
        method: 'POST',
        url: '/v1/leads',
        headers: {
          'x-site-key': TEST_SITE_KEY,
          origin: ALLOWED_ORIGIN,
          'x-forwarded-for': spamIp,
        },
        payload: {
          full_name: 'Khách Spam 6',
          phone: '0912300009',
          consent: true,
          consent_version: '2026-12-v1',
          turnstile_token: 'ok',
        },
      });
      expect(sixth.statusCode).toBe(429);
      expect(sixth.json().error.code).toBe('RATE_LIMITED');
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);

      // Redis outage simulation via createTcpProxy (NEVER stopping host Redis)
      const redisUrl = new URL(redisHandle.url);
      const proxy = await createTcpProxy({
        host: redisUrl.hostname || '127.0.0.1',
        port: Number(redisUrl.port || 6379),
      });
      const proxiedUrl = new URL(redisHandle.url);
      proxiedUrl.hostname = '127.0.0.1';
      proxiedUrl.port = String(proxy.port);

      const proxiedRedis = new Redis(proxiedUrl.toString(), {
        lazyConnect: true,
        connectTimeout: 1_000,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      proxiedRedis.on('error', () => undefined);

      try {
        await proxiedRedis.connect();
        await proxiedRedis.ping();
        const rlClock = new FakeClock(Date.parse('2026-12-26T12:00:00.000Z'));
        const rl = new RateLimiterService({
          redis: proxiedRedis,
          clock: rlClock,
          redisTimeoutMs: 300,
          keyPrefix: `${redisHandle.prefix}rl_proxy:`,
        });

        // While proxy is open -> backed by Redis (degraded: false)
        const r1 = await rl.consume({ bucket: 'proxy_test', key: 'k1', limit: 2, windowSec: 60 });
        expect(r1.allowed).toBe(true);
        expect(r1.degraded).toBe(false);

        // Cut TCP proxy to simulate Redis outage
        proxy.down();

        // Still enforces limit via in-memory fallback (degraded: true), never crashes
        const r2 = await rl.consume({ bucket: 'proxy_test', key: 'k2', limit: 2, windowSec: 60 });
        const r3 = await rl.consume({ bucket: 'proxy_test', key: 'k2', limit: 2, windowSec: 60 });
        const r4 = await rl.consume({ bucket: 'proxy_test', key: 'k2', limit: 2, windowSec: 60 });
        expect(r2.degraded).toBe(true);
        expect(r2.allowed).toBe(true);
        expect(r3.allowed).toBe(true);
        expect(r4.allowed).toBe(false);
        expect(r4.retryAfterSec).toBeGreaterThan(0);
      } finally {
        proxiedRedis.disconnect();
        await proxy.close().catch(() => undefined);
      }
    });
  },
);
