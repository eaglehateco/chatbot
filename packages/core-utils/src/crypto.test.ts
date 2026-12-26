import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  constantTimeEqual,
  createCrypto,
  createCryptoFromEnv,
  CryptoError,
  decryptField,
  encryptField,
  hmacHash,
  reencryptField,
  resetDefaultCrypto,
  sha256Hex,
  verifyHmacHash,
} from './crypto';

const KEY_V1 = crypto.randomBytes(32).toString('base64');
const KEY_V2 = crypto.randomBytes(32).toString('base64');
const PEPPER_A = 'pepper-a-at-least-32-bytes-long-secret-value-001';
const PEPPER_B = 'pepper-b-at-least-32-bytes-long-secret-value-002';

describe('crypto: AES-256-GCM & HMAC-SHA256', () => {
  afterEach(() => {
    resetDefaultCrypto();
  });

  it.each([
    ['tiếng Việt có dấu', 'Nguyễn Thị Minh Châu — 0912345678 — Căn A1-1205'],
    ['chuỗi rỗng', ''],
    ['chuỗi dài 10KB', 'Bất động sản Sunrise Riverside '.repeat(350)],
    ['Unicode & emoji', 'Khách VIP 🏢🏡 — café@example.vn'],
  ])('mã hóa & giải mã khứ hồi: %s', (_label, plain) => {
    const svc = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_A });
    const enc = svc.encryptField(plain);
    expect(enc[0]).toBe(1);
    expect(enc.length).toBe(1 + 12 + Buffer.byteLength(plain, 'utf8') + 16);
    expect(svc.decryptField(enc)).toBe(plain);
  });

  it('hai lần mã hóa cùng dữ liệu tạo ra bản mã khác nhau (nonce ngẫu nhiên)', () => {
    const svc = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_A });
    const enc1 = svc.encryptField('+84912345678');
    const enc2 = svc.encryptField('+84912345678');
    expect(enc1.equals(enc2)).toBe(false);
    expect(svc.decryptField(enc1)).toBe('+84912345678');
    expect(svc.decryptField(enc2)).toBe('+84912345678');
  });

  it('phát hiện mọi hành vi sửa đổi 1 byte (version, nonce, ciphertext, auth tag)', () => {
    const svc = createCrypto({
      keys: { '1': KEY_V1, '2': KEY_V2 },
      activeVersion: 1,
      pepper: PEPPER_A,
    });
    const secretPlain = 'TOP_SECRET_PHONE_+84912345678';
    const original = svc.encryptField(secretPlain);

    const tamperPositions = [
      0, // version byte (authenticated via AAD!)
      1, // nonce byte
      13, // ciphertext byte
      original.length - 1, // auth tag byte
    ];

    for (const pos of tamperPositions) {
      const tampered = Buffer.from(original);
      tampered[pos] = (tampered[pos] ?? 0) ^ 0xff;
      let caught: unknown;
      try {
        svc.decryptField(tampered);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CryptoError);
      expect((caught as CryptoError).message).not.toContain(secretPlain);
      expect((caught as CryptoError).message).not.toContain(KEY_V1);
    }
  });

  it('từ chối buffer quá ngắn hoặc version khóa không tồn tại', () => {
    const svc = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_A });
    expect(() => svc.decryptField(Buffer.alloc(10))).toThrow(CryptoError);

    const svcV2 = createCrypto({ keys: { '2': KEY_V2 }, activeVersion: 2, pepper: PEPPER_A });
    const encV2 = svcV2.encryptField('hello');
    expect(() => svc.decryptField(encV2)).toThrow(CryptoError);
  });

  it('xoay khóa: mã hóa v1 -> chuyển active v2 -> vẫn giải mã được và reencryptField ra v2', () => {
    const v1Svc = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_A });
    const encV1 = v1Svc.encryptField('+84987654321');
    expect(encV1[0]).toBe(1);

    const rotatedSvc = createCrypto({
      keys: { '1': KEY_V1, '2': KEY_V2 },
      activeVersion: 2,
      pepper: PEPPER_A,
    });
    expect(rotatedSvc.decryptField(encV1)).toBe('+84987654321');

    const encV2 = rotatedSvc.reencryptField(encV1);
    expect(encV2[0]).toBe(2);

    // Even after retiring key v1, v2 decrypts cleanly
    const v2OnlySvc = createCrypto({ keys: { '2': KEY_V2 }, activeVersion: 2, pepper: PEPPER_A });
    expect(v2OnlySvc.decryptField(encV2)).toBe('+84987654321');
  });

  it('báo lỗi rõ khi cấu hình sai và KHÔNG lộ khóa hay pepper', () => {
    const shortKey = crypto.randomBytes(16).toString('base64');
    const shortPepper = 'too-short-pepper';

    expect(() => createCrypto({ keys: {}, activeVersion: 1, pepper: PEPPER_A })).toThrow(
      CryptoError,
    );
    expect(() =>
      createCrypto({ keys: { '1': shortKey }, activeVersion: 1, pepper: PEPPER_A }),
    ).toThrow(CryptoError);
    expect(() =>
      createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 2, pepper: PEPPER_A }),
    ).toThrow(CryptoError);
    expect(() =>
      createCrypto({ keys: { '0': KEY_V1 }, activeVersion: 0, pepper: PEPPER_A }),
    ).toThrow(CryptoError);

    let errMsg = '';
    try {
      createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: shortPepper });
    } catch (err) {
      errMsg = (err as Error).message;
    }
    expect(errMsg).toContain('32 bytes');
    expect(errMsg).not.toContain(shortPepper);
    expect(errMsg).not.toContain(KEY_V1);

    expect(() => createCryptoFromEnv({})).toThrow(CryptoError);
    expect(() =>
      createCryptoFromEnv({
        DATA_ENCRYPTION_KEYS: 'not-json',
        DATA_ENCRYPTION_ACTIVE_VERSION: '1',
        PHONE_HASH_PEPPER: PEPPER_A,
      }),
    ).toThrow(CryptoError);
  });

  it('hmacHash hằng định 32 byte, đổi pepper ra kết quả khác, verifyHmacHash dùng timingSafeEqual', () => {
    const svcA = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_A });
    const svcB = createCrypto({ keys: { '1': KEY_V1 }, activeVersion: 1, pepper: PEPPER_B });

    const h1 = svcA.hmacHash('+84912345678');
    const h2 = svcA.hmacHash('+84912345678');
    const hDiffPepper = svcB.hmacHash('+84912345678');

    expect(h1.length).toBe(32);
    expect(h1.equals(h2)).toBe(true);
    expect(h1.equals(hDiffPepper)).toBe(false);
    expect(svcA.verifyHmacHash('+84912345678', h1)).toBe(true);
    expect(svcA.verifyHmacHash('+84912345679', h1)).toBe(false);
    expect(svcA.verifyHmacHash('+84912345678', Buffer.alloc(16))).toBe(false);
  });

  it('các hàm export mặc định đọc env + sha256Hex + constantTimeEqual', () => {
    const prevKeys = process.env['DATA_ENCRYPTION_KEYS'];
    const prevVer = process.env['DATA_ENCRYPTION_ACTIVE_VERSION'];
    const prevPepper = process.env['PHONE_HASH_PEPPER'];

    process.env['DATA_ENCRYPTION_KEYS'] = JSON.stringify({ '1': KEY_V1 });
    process.env['DATA_ENCRYPTION_ACTIVE_VERSION'] = '1';
    process.env['PHONE_HASH_PEPPER'] = PEPPER_A;
    resetDefaultCrypto();

    try {
      const enc = encryptField('default-env-test');
      expect(decryptField(enc)).toBe('default-env-test');
      const re = reencryptField(enc);
      expect(decryptField(re)).toBe('default-env-test');
      const h = hmacHash('user@example.com');
      expect(verifyHmacHash('user@example.com', h)).toBe(true);
    } finally {
      if (prevKeys === undefined) delete process.env['DATA_ENCRYPTION_KEYS'];
      else process.env['DATA_ENCRYPTION_KEYS'] = prevKeys;
      if (prevVer === undefined) delete process.env['DATA_ENCRYPTION_ACTIVE_VERSION'];
      else process.env['DATA_ENCRYPTION_ACTIVE_VERSION'] = prevVer;
      if (prevPepper === undefined) delete process.env['PHONE_HASH_PEPPER'];
      else process.env['PHONE_HASH_PEPPER'] = prevPepper;
      resetDefaultCrypto();
    }

    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(constantTimeEqual('hello', 'hello')).toBe(true);
    expect(constantTimeEqual('hello', 'world')).toBe(false);
    expect(constantTimeEqual('short', 'longer')).toBe(false);
  });
});
