import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createApiApp } from '../../main';
import { loadConfig } from '../../config/env';
import type { HealthProbes } from './health.probes';

const TEST_AES_KEY = crypto.randomBytes(32).toString('base64');

function buildTestConfig() {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://app_chat:test@127.0.0.1:5432/chatbox_dev',
    REDIS_URL: 'redis://127.0.0.1:6379/15',
    JWT_SIGNING_KEY: 'test-jwt-signing-key-at-least-32-chars-long',
    JWT_KID: 'k1',
    DATA_ENCRYPTION_KEYS: JSON.stringify({ '1': TEST_AES_KEY }),
    DATA_ENCRYPTION_ACTIVE_VERSION: '1',
    PHONE_HASH_PEPPER: 'test-pepper-with-at-least-32-bytes',
  });
}

describe('HealthModule (/healthz & /readyz)', () => {
  let app: NestFastifyApplication | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  async function initWithProbes(probes: HealthProbes): Promise<NestFastifyApplication> {
    app = await createApiApp(buildTestConfig(), probes);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  it('GET /healthz luôn trả 200 kèm header x-trace-id', async () => {
    const instance = await initWithProbes({
      checkPostgres: async () => false,
      checkRedis: async () => false,
    });

    const incomingTrace = '11111111-1111-4111-8111-111111111111';
    const res = await instance.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-trace-id': incomingTrace },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-trace-id']).toBe(incomingTrace);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /readyz trả 200 khi cả Postgres và Redis đều kết nối được', async () => {
    const instance = await initWithProbes({
      checkPostgres: async () => true,
      checkRedis: async () => true,
    });

    const res = await instance.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ready',
      checks: { postgres: 'ok', redis: 'ok' },
    });
  });

  it('GET /readyz trả 503 khi Redis lỗi', async () => {
    const instance = await initWithProbes({
      checkPostgres: async () => true,
      checkRedis: async () => false,
    });

    const res = await instance.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'not_ready',
      checks: { postgres: 'ok', redis: 'error' },
    });
  });

  it('GET /readyz trả 503 khi Postgres ném ngoại lệ', async () => {
    const instance = await initWithProbes({
      checkPostgres: async () => {
        throw new Error('connection refused');
      },
      checkRedis: async () => true,
    });

    const res = await instance.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      status: 'not_ready',
      checks: { postgres: 'error', redis: 'ok' },
    });
  });
});
