import crypto from 'node:crypto';
import { Client } from 'pg';
import Redis from 'ioredis';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assertChatboxDbName,
  assertSafeTestRedisUrl,
  createTcpProxy,
  createTestDb,
  createTestRedis,
  globalSetup,
  loadTestInfraEnv,
} from '@app/test-infra';
import { loadEnvLocal, RoleConflictError, runBootstrap } from '../scripts/bootstrap';
import { runCleanTest } from '../scripts/clean-test';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

describe.skipIf(skipInUnitOnlyCi)('Local Postgres/Redis test-infra & bootstrap guards', () => {
  beforeAll(async () => {
    await runBootstrap(process.env, { silent: true });
    await globalSetup();
  }, 30_000);

  it('infra:bootstrap chạy 2 lần liên tiếp (idempotent) không lỗi', async () => {
    const first = await runBootstrap(process.env, { silent: true });
    const second = await runBootstrap(process.env, { silent: true });
    expect(first.extensionsEnsured.length).toBe(8);
    expect(second.databasesCreated).toEqual([]);
    expect(second.rolesCreated).toEqual([]);
  });

  it('nhiều infra:bootstrap chạy đồng thời không lỗi "tuple concurrently updated"', async () => {
    const runs = Array.from({ length: 6 }, () => runBootstrap(process.env, { silent: true }));
    await expect(Promise.all(runs)).resolves.toHaveLength(6);
  }, 30_000);

  it('infra:clean-test không đụng DB và khóa Redis của tiến trình test đang chạy', async () => {
    const live = await createTestDb();
    const liveRedis = await createTestRedis();
    try {
      await liveRedis.client.set(liveRedis.key('k'), 'v', 'EX', 60);
      const res = await runCleanTest(process.env, { silent: true });
      expect(res.skippedDatabases).toContain(live.dbName);
      expect(res.droppedDatabases).not.toContain(live.dbName);
      await expect(live.pool.query('SELECT 1')).resolves.toBeDefined();
      expect(await liveRedis.client.get(liveRedis.key('k'))).toBe('v');
    } finally {
      await liveRedis.cleanup();
      await live.drop();
    }
  }, 20_000);

  it('từ chối role trùng tên không có COMMENT chatbox và không sửa role đó', async () => {
    const env = loadTestInfraEnv();
    const conflictRole = `chatbox_conflict_${crypto.randomBytes(3).toString('hex')}`;
    const superClient = new Client({ connectionString: env.localPgSuperuserUrl });
    await superClient.connect();
    try {
      await superClient.query(`CREATE ROLE "${conflictRole}" NOLOGIN`);
      await expect(
        runBootstrap(process.env, {
          databases: [],
          roles: [{ role: conflictRole, passwordEnv: 'APP_CHAT_PASSWORD' }],
          silent: true,
        }),
      ).rejects.toBeInstanceOf(RoleConflictError);

      // Verify the conflicting role was NOT altered (still NOLOGIN, no comment)
      const verify = await superClient.query<{ rolcanlogin: boolean; desc: string | null }>(
        `SELECT r.rolcanlogin, pg_catalog.shobj_description(r.oid, 'pg_authid') AS desc
         FROM pg_catalog.pg_roles r WHERE r.rolname = $1`,
        [conflictRole],
      );
      expect(verify.rows[0]?.rolcanlogin).toBe(false);
      expect(verify.rows[0]?.desc).toBeNull();
    } finally {
      await superClient.query(`DROP ROLE IF EXISTS "${conflictRole}"`).catch(() => undefined);
      await superClient.end();
    }
  });

  it('từ chối tên DB không bắt đầu bằng chatbox_ và Redis test trùng chỉ số dev', async () => {
    expect(() => assertChatboxDbName('other_project_db')).toThrow(/chatbox_/);
    await expect(createTestDb({ dbName: 'production_db' })).rejects.toThrow(/chatbox_/);
    expect(() =>
      assertSafeTestRedisUrl('redis://127.0.0.1:6379/0', 'redis://127.0.0.1:6379/0'),
    ).toThrow(/trùng/);
  });

  it('hai createTestDb() chạy song song độc lập hoàn toàn nhau và tự xóa sạch', async () => {
    const [db1, db2] = await Promise.all([createTestDb(), createTestDb()]);
    try {
      expect(db1.dbName).not.toBe(db2.dbName);
      await db1.pool.query(
        `INSERT INTO projects (code, name) VALUES ('ISO_ONLY_DB1', 'Isolation DB1')`,
      );

      const inDb1 = await db1.pool.query<{ code: string }>(
        `SELECT code FROM projects WHERE code = 'ISO_ONLY_DB1'`,
      );
      const inDb2 = await db2.pool.query<{ code: string }>(
        `SELECT code FROM projects WHERE code = 'ISO_ONLY_DB1'`,
      );
      expect(inDb1.rows).toHaveLength(1);
      expect(inDb2.rows).toHaveLength(0);
    } finally {
      await Promise.all([db1.drop(), db2.drop()]);
    }
  }, 20_000);

  it('createTestRedis().cleanup() chỉ xóa khóa trong tiền tố, KHÔNG chạm khóa ngoài tiền tố', async () => {
    const env = loadTestInfraEnv();
    const externalKey = `other_app:sentinel:${crypto.randomBytes(4).toString('hex')}`;
    const externalClient = new Redis(env.testRedisUrl);
    const testRedis = await createTestRedis();

    try {
      await externalClient.set(externalKey, 'keep-me', 'EX', 60);
      await testRedis.client.set(testRedis.key('k1'), 'v1', 'EX', 60);
      await testRedis.client.set(testRedis.key('k2'), 'v2', 'EX', 60);

      const deleted = await testRedis.cleanup();
      expect(deleted).toBe(2);

      // External key outside prefix MUST remain untouched
      expect(await externalClient.get(externalKey)).toBe('keep-me');
      expect(await externalClient.get(testRedis.key('k1'))).toBeNull();
    } finally {
      await externalClient.del(externalKey).catch(() => undefined);
      await externalClient.quit().catch(() => undefined);
    }
  });

  it('createTcpProxy() mô phỏng mất/khôi phục kết nối Redis mà không tắt dịch vụ máy chủ', async () => {
    const env = loadTestInfraEnv();
    const parsedRedis = new URL(env.testRedisUrl);
    const proxy = await createTcpProxy({
      host: parsedRedis.hostname || '127.0.0.1',
      port: Number.parseInt(parsedRedis.port || '6379', 10),
    });

    const buildClient = () => {
      const c = new Redis({
        host: proxy.host,
        port: proxy.port,
        db: 15,
        connectTimeout: 1_000,
        commandTimeout: 1_000,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      c.on('error', () => undefined);
      return c;
    };

    try {
      const c1 = buildClient();
      await c1.connect();
      expect(await c1.ping()).toBe('PONG');
      await c1.quit();

      proxy.down();
      const c2 = buildClient();
      await expect(c2.connect().then(() => c2.ping())).rejects.toThrow();
      c2.disconnect();

      proxy.up();
      const c3 = buildClient();
      await c3.connect();
      expect(await c3.ping()).toBe('PONG');
      await c3.quit();
    } finally {
      await proxy.close();
    }
  });

  it('infra:clean-test chỉ xóa DB chatbox_test_* mồ côi và giữ nguyên chatbox_dev / template', async () => {
    const orphanName = `chatbox_test_orphan_${crypto.randomBytes(3).toString('hex')}`;
    const orphan = await createTestDb({ dbName: orphanName });
    // Release pool but intentionally do NOT drop() to simulate orphan DB
    await orphan.pool.end();

    const res = await runCleanTest(process.env, { silent: true });
    expect(res.droppedDatabases).toContain(orphanName);

    const env = loadTestInfraEnv();
    const superClient = new Client({ connectionString: env.localPgSuperuserUrl });
    await superClient.connect();
    try {
      const check = await superClient.query<{ datname: string }>(
        `SELECT datname FROM pg_database WHERE datname IN ('chatbox_dev', 'chatbox_test_template', $1)`,
        [orphanName],
      );
      const names = check.rows.map((r) => r.datname);
      expect(names).toContain('chatbox_dev');
      expect(names).toContain('chatbox_test_template');
      expect(names).not.toContain(orphanName);
    } finally {
      await superClient.end();
    }
  }, 20_000);
});
