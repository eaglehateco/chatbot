import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, WorkerConfigValidationError } from './env';

const VALID_AES_KEY = crypto.randomBytes(32).toString('base64');

function createValidWorkerEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    DATABASE_URL_WORKER: 'postgres://app_worker:workerpass@127.0.0.1:5432/chatbox_dev',
    REDIS_URL: 'redis://127.0.0.1:6379/0',
    DATA_ENCRYPTION_KEYS: JSON.stringify({ '1': VALID_AES_KEY }),
    DATA_ENCRYPTION_ACTIVE_VERSION: '1',
    PHONE_HASH_PEPPER: 'secret-pepper-value-1234-abcdefgh',
    ...overrides,
  };
}

describe('Worker loadConfig', () => {
  it('tải thành công cấu hình worker hợp lệ với giá trị mặc định', () => {
    const cfg = loadConfig(createValidWorkerEnv());
    expect(cfg.WORKER_HEALTH_HOST).toBe('127.0.0.1');
    expect(cfg.WORKER_HEALTH_PORT).toBe(3001);
    expect(cfg.MESSENGER_WINDOW_HOURS).toBe(24);
  });

  it('từ chối PHONE_HASH_PEPPER ngắn hơn 32 byte', () => {
    expect(() => loadConfig(createValidWorkerEnv({ PHONE_HASH_PEPPER: 'x'.repeat(31) }))).toThrow(
      /PHONE_HASH_PEPPER/,
    );
  });

  it('báo lỗi rõ khi thiếu biến bắt buộc và không in bí mật', () => {
    const secretPepper = 'ULTRA_SECRET_PEPPER_DO_NOT_LEAK_1';
    let caught: unknown;
    try {
      loadConfig(
        createValidWorkerEnv({
          DATABASE_URL_WORKER: undefined,
          PHONE_HASH_PEPPER: secretPepper,
        }),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WorkerConfigValidationError);
    const err = caught as WorkerConfigValidationError;
    expect(err.message).toContain('DATABASE_URL_WORKER');
    expect(err.message).not.toContain(secretPepper);
    expect(err.message).not.toContain(VALID_AES_KEY);
  });

  it('biến Zalo để trống nghĩa là chưa cấu hình; secret quá ngắn bị từ chối', () => {
    expect(
      loadConfig(createValidWorkerEnv({ ZALO_BOT_TOKEN: '', ZALO_WEBHOOK_SECRET: ' ' }))
        .ZALO_BOT_TOKEN,
    ).toBe(undefined);
    expect(() => loadConfig(createValidWorkerEnv({ ZALO_WEBHOOK_SECRET: 'ngan' }))).toThrow(
      /ZALO_WEBHOOK_SECRET/,
    );
  });

  it('webhook chuyển tiếp Messenger bắt buộc có secret, và https khi chạy production', () => {
    const url = { MESSENGER_FORWARD_WEBHOOK_URL: 'http://n8n.test/hook' };
    expect(() => loadConfig(createValidWorkerEnv(url))).toThrow(/MESSENGER_FORWARD_WEBHOOK_SECRET/);
    const withSecret = { ...url, MESSENGER_FORWARD_WEBHOOK_SECRET: 's'.repeat(16) };
    expect(() => loadConfig(createValidWorkerEnv(withSecret))).not.toThrow();
    expect(() =>
      loadConfig(createValidWorkerEnv({ ...withSecret, NODE_ENV: 'production' })),
    ).toThrow(/https/);
  });
});
