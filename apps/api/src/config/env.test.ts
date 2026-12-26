import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigValidationError, loadConfig } from './env';

const VALID_AES_KEY = crypto.randomBytes(32).toString('base64');

function createValidEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://app_chat:devpass@127.0.0.1:5432/chatbox_dev',
    REDIS_URL: 'redis://127.0.0.1:6379/0',
    JWT_SIGNING_KEY: 'super-secret-jwt-key-at-least-32-chars-long',
    JWT_KID: 'k1',
    DATA_ENCRYPTION_KEYS: JSON.stringify({ '1': VALID_AES_KEY }),
    DATA_ENCRYPTION_ACTIVE_VERSION: '1',
    PHONE_HASH_PEPPER: 'secret-pepper-value-1234-abcdefgh',
    ...overrides,
  };
}

describe('API loadConfig', () => {
  it('tải thành công cấu hình hợp lệ và áp dụng giá trị mặc định', () => {
    const cfg = loadConfig(createValidEnv());
    expect(cfg.HOST).toBe('127.0.0.1');
    expect(cfg.PORT).toBe(3000);
    expect(cfg.CHAT_DEADLINE_MS).toBe(18_000);
    expect(cfg.DATA_ENCRYPTION_KEYS['1']?.length).toBe(32);
  });

  it('ném ConfigValidationError khi thiếu biến bắt buộc và KHÔNG lộ giá trị bí mật', () => {
    const secretJwt = 'VERY_SECRET_JWT_VALUE_SHOULD_NEVER_BE_LOGGED_12345';
    const env = createValidEnv({
      JWT_SIGNING_KEY: secretJwt,
      DATABASE_URL: undefined,
      PHONE_HASH_PEPPER: undefined,
    });

    let caught: unknown;
    try {
      loadConfig(env);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigValidationError);
    const err = caught as ConfigValidationError;
    expect(err.message).toContain('DATABASE_URL');
    expect(err.message).toContain('PHONE_HASH_PEPPER');
    expect(err.message).not.toContain(secretJwt);
    expect(err.message).not.toContain(VALID_AES_KEY);
  });

  it('từ chối PHONE_HASH_PEPPER ngắn hơn 32 byte', () => {
    expect(() => loadConfig(createValidEnv({ PHONE_HASH_PEPPER: 'x'.repeat(31) }))).toThrow(
      /PHONE_HASH_PEPPER/,
    );
  });

  it('từ chối khi active encryption key version không tồn tại trong DATA_ENCRYPTION_KEYS', () => {
    const env = createValidEnv({ DATA_ENCRYPTION_ACTIVE_VERSION: '2' });
    expect(() => loadConfig(env)).toThrow(ConfigValidationError);
  });

  it('từ chối đổi META_GRAPH_BASE_URL trong production nhưng cho phép ở môi trường test', () => {
    expect(() =>
      loadConfig(
        createValidEnv({
          NODE_ENV: 'production',
          META_GRAPH_BASE_URL: 'http://127.0.0.1:9999',
        }),
      ),
    ).toThrow(ConfigValidationError);

    const testCfg = loadConfig(
      createValidEnv({
        NODE_ENV: 'test',
        META_GRAPH_BASE_URL: 'http://127.0.0.1:9999',
      }),
    );
    expect(testCfg.META_GRAPH_BASE_URL).toBe('http://127.0.0.1:9999');
  });
});
