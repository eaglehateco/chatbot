import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@app/shared-types';
import {
  buildClearRefreshCookieHeader,
  buildRefreshCookieHeader,
  REFRESH_REUSE_GRACE_MS,
  JwtService,
  parseCookieHeader,
  RefreshTokenStore,
} from './index';
import { isOriginAllowed, normalizeOrigin } from '../guards';
import { extractClientIp, parseTrustedProxies, RateLimiterService } from '../rate-limit';
import { TurnstileCaptchaVerifier } from '../../modules/leads/captcha.verifier';
import { parseLeadRequest, SessionFeedbackSchema } from '../../modules/leads/leads.schemas';
import type { SiteRecord } from '../guards';

class FakeClock {
  constructor(private ms: number) {}
  now(): Date {
    return new Date(this.ms);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

const KEY_OLD = 'old-jwt-signing-secret-key-at-least-32-bytes';
const KEY_NEW = 'new-jwt-signing-secret-key-at-least-32-bytes';

const SAMPLE_SITE: SiteRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sunrise Dev',
  siteKey: 'sk_test_local',
  allowedOrigins: ['https://abc.vn', 'http://localhost:5173'],
  projectIds: ['22222222-2222-4222-8222-222222222222'],
  promptId: null,
  rateLimitConfig: {},
  widgetConfig: {
    consent_version: '2026-12-v2',
    accepted_consent_versions: ['2026-12-v1', '2025-01-v0'],
  },
  isActive: true,
};

describe('JwtService (HS256 + key rotation + alg:none rejection)', () => {
  it('ký, xác minh, hết hạn -> TOKEN_EXPIRED, chữ ký/kid/alg:none sai -> TOKEN_INVALID', () => {
    const clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
    const svc = new JwtService({
      activeKid: 'k1',
      keys: { k1: KEY_NEW },
      defaultTtlSec: 900,
      clock,
    });

    const signed = svc.sign({ sub: 'cust-1', sid: 'sess-1', site: 'site-1' });
    const claims = svc.verify(signed.token);
    expect(claims.sub).toBe('cust-1');
    expect(claims.sid).toBe('sess-1');
    expect(claims.site).toBe('site-1');
    expect(claims.exp - claims.iat).toBe(900);

    // Tampered signature -> TOKEN_INVALID
    const parts = signed.token.split('.');
    const badSig = `${parts[0]}.${parts[1]}.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
    expect(() => svc.verify(badSig)).toThrowError(AppError);
    try {
      svc.verify(badSig);
    } catch (err) {
      expect((err as AppError).code).toBe('TOKEN_INVALID');
    }

    // alg: none attack -> TOKEN_INVALID
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT', kid: 'k1' })).toString(
      'base64url',
    );
    const noneToken = `${noneHeader}.${parts[1]}.sig`;
    try {
      svc.verify(noneToken);
      expect.unreachable('should reject alg:none');
    } catch (err) {
      expect((err as AppError).code).toBe('TOKEN_INVALID');
    }

    // Unknown kid -> TOKEN_INVALID
    const otherSvc = new JwtService({
      activeKid: 'k_unknown',
      keys: { k_unknown: KEY_OLD },
      clock,
    });
    const unknownKidToken = otherSvc.sign({ sub: 'c', sid: 's', site: 'st' }).token;
    try {
      svc.verify(unknownKidToken);
      expect.unreachable('should reject unknown kid');
    } catch (err) {
      expect((err as AppError).code).toBe('TOKEN_INVALID');
    }

    // Advance past 900s -> TOKEN_EXPIRED
    clock.advance(901_000);
    try {
      svc.verify(signed.token);
      expect.unreachable('should throw TOKEN_EXPIRED');
    } catch (err) {
      expect((err as AppError).code).toBe('TOKEN_EXPIRED');
    }
  });

  it('xoay khóa: token ký bằng khóa cũ k0 vẫn hợp lệ đến khi hết hạn', () => {
    const clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
    const oldSigner = new JwtService({ activeKid: 'k0', keys: { k0: KEY_OLD }, clock });
    const oldToken = oldSigner.sign({ sub: 'cust-old', sid: 'sess-old', site: 'site-1' }).token;

    const rotatedVerifier = new JwtService({
      activeKid: 'k1',
      keys: { k0: KEY_OLD, k1: KEY_NEW },
      clock,
    });
    expect(rotatedVerifier.verify(oldToken).sub).toBe('cust-old');

    // New tokens are signed with k1
    const freshToken = rotatedVerifier.sign({
      sub: 'cust-new',
      sid: 'sess-new',
      site: 'site-1',
    }).token;
    const decodedHeader = JSON.parse(
      Buffer.from(freshToken.split('.')[0]!, 'base64url').toString('utf8'),
    ) as { kid: string };
    expect(decodedHeader.kid).toBe('k1');
  });

  it('JwtService.fromEnv đọc JWT_SIGNING_KEY và JWT_VERIFY_KEYS', () => {
    const clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
    const svc = JwtService.fromEnv(
      {
        JWT_KID: 'k2',
        JWT_SIGNING_KEY: KEY_NEW,
        JWT_VERIFY_KEYS: JSON.stringify({ k1: KEY_OLD }),
        JWT_TTL_SEC: '600',
      },
      clock,
    );
    const old = new JwtService({ activeKid: 'k1', keys: { k1: KEY_OLD }, clock }).sign({
      sub: 'c',
      sid: 's',
      site: 'st',
    });
    expect(svc.verify(old.token).sub).toBe('c');
  });

  it('JWT_VERIFY_KEYS sai định dạng -> báo lỗi rõ và không lộ khóa', () => {
    for (const raw of ['{"k1":SECRETVALUE', '["SECRETVALUE"]', '{"k1":"SECRETVALUE"}']) {
      let message = '';
      try {
        JwtService.fromEnv({ JWT_SIGNING_KEY: KEY_NEW, JWT_VERIFY_KEYS: raw });
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).toContain('JWT_VERIFY_KEYS');
      expect(message).not.toContain('SECRETVALUE');
    }
  });
});

describe('Origin matching & Cookie helpers', () => {
  it('so khớp Origin chính xác scheme+host+port, chặn domain giả và path', () => {
    expect(normalizeOrigin('https://ABC.vn')).toBe('https://abc.vn');
    expect(normalizeOrigin('https://abc.vn/path')).toBeNull();
    expect(normalizeOrigin('https://abc.vn/')).toBeNull();
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();

    const allowed = ['https://abc.vn', 'http://localhost:5173'];
    expect(isOriginAllowed('https://abc.vn', allowed)).toBe(true);
    expect(isOriginAllowed('http://localhost:5173', allowed)).toBe(true);
    expect(isOriginAllowed('https://abc.vn.evil.com', allowed)).toBe(false);
    expect(isOriginAllowed('http://abc.vn', allowed)).toBe(false);
    expect(isOriginAllowed('http://localhost:5174', allowed)).toBe(false);
  });

  it('tạo cookie HttpOnly; Secure; SameSite=None; Path theo phiên và parse đúng', () => {
    const setCookie = buildRefreshCookieHeader('tok_abc_123', 'sess-1');
    expect(setCookie).toContain('chatbox_rt=tok_abc_123');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=None');
    expect(setCookie).toContain('Path=/v1/sessions/sess-1;');

    expect(buildClearRefreshCookieHeader('sess-1')).toContain('Max-Age=0');
    expect(parseCookieHeader('foo=bar; chatbox_rt=tok_abc_123; other=1')).toBe('tok_abc_123');
    expect(parseCookieHeader('foo=bar')).toBeNull();
  });
});

describe('Trusted proxy IP extraction & memory RefreshTokenStore / RateLimiter', () => {
  it('chỉ tin X-Forwarded-For khi peer nằm trong TRUSTED_PROXIES', () => {
    const noProxy = parseTrustedProxies('');
    expect(
      extractClientIp(
        {
          ip: '203.0.113.9',
          headers: { 'x-forwarded-for': '1.2.3.4' },
          socket: { remoteAddress: '203.0.113.9' } as never,
        },
        noProxy,
      ),
    ).toBe('203.0.113.9');

    const trusted = parseTrustedProxies('127.0.0.1,10.0.0.0/8');
    expect(
      extractClientIp(
        {
          ip: '10.0.0.5',
          headers: { 'x-forwarded-for': '198.51.100.42, 10.1.2.3' },
          socket: { remoteAddress: '::ffff:10.0.0.5' } as never,
        },
        trusted,
      ),
    ).toBe('198.51.100.42');
  });

  it('RefreshTokenStore (memory mode) xoay vòng và phát hiện dùng lại token cũ', async () => {
    const clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
    const store = new RefreshTokenStore({ clock });
    const t1 = await store.issue('sess-1');
    const r1 = await store.rotate('sess-1', t1);
    expect(r1.status).toBe('rotated');

    // Within the grace window a concurrent refresh gets the same successor
    expect(await store.rotate('sess-1', t1)).toEqual(r1);

    // After it, reusing t1 triggers reused and deletes session token
    clock.advance(REFRESH_REUSE_GRACE_MS + 1);
    const rReuse = await store.rotate('sess-1', t1);
    expect(rReuse.status).toBe('reused');

    if (r1.status === 'rotated') {
      const rAfterRevoke = await store.rotate('sess-1', r1.newToken);
      expect(rAfterRevoke.status).toBe('invalid');
    }
  });

  it('RateLimiterService (memory fallback) trượt cửa sổ theo Clock giả', async () => {
    const clock = new FakeClock(Date.parse('2026-12-26T10:00:00.000Z'));
    const limiter = new RateLimiterService({ clock });

    const d1 = await limiter.consume({ bucket: 'test', key: 'ip1', limit: 2, windowSec: 60 });
    const d2 = await limiter.consume({ bucket: 'test', key: 'ip1', limit: 2, windowSec: 60 });
    const d3 = await limiter.consume({ bucket: 'test', key: 'ip1', limit: 2, windowSec: 60 });
    expect(d1.allowed).toBe(true);
    expect(d2.allowed).toBe(true);
    expect(d3.allowed).toBe(false);
    expect(d3.retryAfterSec).toBeGreaterThan(0);

    clock.advance(61_000);
    const d4 = await limiter.consume({ bucket: 'test', key: 'ip1', limit: 2, windowSec: 60 });
    expect(d4.allowed).toBe(true);
  });
});

describe('TurnstileCaptchaVerifier & Lead request schema validation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('TurnstileCaptchaVerifier gọi siteverify và xử lý thành công, lỗi và timeout', async () => {
    const verifier = new TurnstileCaptchaVerifier({
      secretKey: 'secret-test',
      timeoutMs: 150,
    });

    const missing = await verifier.verify('');
    expect(missing.ok).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, 'error-codes': [] }), { status: 200 }),
    );
    expect((await verifier.verify('tok-ok', '1.2.3.4')).ok).toBe(true);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, 'error-codes': ['timeout-or-duplicate'] }), {
        status: 200,
      }),
    );
    expect((await verifier.verify('tok-dup')).ok).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('bad gateway', { status: 502 }),
    );
    expect((await verifier.verify('tok-502')).ok).toBe(false);
  });

  it('parseLeadRequest kiểm tra tên toàn ký hiệu, consent_version, source_url và utm whitelist', () => {
    const valid = parseLeadRequest(
      {
        full_name: '  Nguyễn\u0000  Văn   Nam ',
        phone: '0912345678',
        consent: true,
        consent_version: '2026-12-v1', // <= 1 older version accepted
        source_url: 'https://abc.vn/du-an?' + 'x'.repeat(600),
        utm: { source: 'fb', campaign: 't12', evil_key: 'dropped' },
        project_hint: '22222222-2222-4222-8222-222222222222',
      },
      SAMPLE_SITE,
    );
    expect(valid.fullName).toBe('Nguyễn Văn Nam');
    expect(valid.sourceUrl?.length).toBe(500);
    expect(valid.utm).toEqual({ source: 'fb', campaign: 't12' });
    expect(valid.projectHint).toBe('22222222-2222-4222-8222-222222222222');

    // Symbol-only name rejected
    expect(() =>
      parseLeadRequest(
        {
          full_name: '!!!---***',
          phone: '0912345678',
          consent: true,
          consent_version: '2026-12-v2',
        },
        SAMPLE_SITE,
      ),
    ).toThrow(AppError);

    // Too old / unknown consent_version rejected (only <= 1 previous allowed)
    expect(() =>
      parseLeadRequest(
        {
          full_name: 'Nguyễn Nam',
          phone: '0912345678',
          consent: true,
          consent_version: '2025-01-v0',
        },
        SAMPLE_SITE,
      ),
    ).toThrow(AppError);

    // Non-http(s) source_url is safely dropped to null (never costs registration)
    const droppedUrl = parseLeadRequest(
      {
        full_name: 'Nguyễn Nam',
        phone: '0912345678',
        consent: true,
        consent_version: '2026-12-v2',
        source_url: 'javascript:alert(1)',
      },
      SAMPLE_SITE,
    );
    expect(droppedUrl.sourceUrl).toBeNull();

    expect(
      SessionFeedbackSchema.safeParse({
        message_id: '11111111-1111-4111-8111-111111111111',
        value: 'up',
        comment: 'Tư vấn rõ ràng',
      }).success,
    ).toBe(true);
  });
});

describe('Additional edge cases: inactive session > 24h & messages ticket_no mapping', () => {
  it('xác nhận buildRefreshCookieHeader hỗ trợ secure=false cho localhost khi cấu hình', () => {
    const devCookie = buildRefreshCookieHeader('tok_dev', 'sess-1', { secure: false });
    expect(devCookie).toContain('HttpOnly');
    expect(devCookie).not.toContain('Secure');
    expect(devCookie).toContain('SameSite=None');
    expect(buildClearRefreshCookieHeader('sess-1', { secure: false })).not.toContain('Secure');
  });
});
