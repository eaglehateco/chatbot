import crypto from 'node:crypto';
import pino from 'pino';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '@app/shared-types';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import {
  computeBackoffDelayMs,
  DEFAULT_BACKOFF_MS,
  OutboxRunner,
  sanitizeLastError,
} from './outbox-runner';
import { PgDb } from './pg-db';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];
const silentLogger = pino({ level: 'silent' });

class FakeClock {
  constructor(private currentMs: number) {}
  now(): Date {
    return new Date(this.currentMs);
  }
  advance(ms: number): void {
    this.currentMs += ms;
  }
}

describe('OutboxRunner pure utilities', () => {
  it('sanitizeLastError che SĐT/email và cắt tối đa 2.000 ký tự', () => {
    const err = new Error(
      'Lỗi gọi cho khách 0912 345 678 hoặc nam@example.com ' + 'x'.repeat(2500),
    );
    const safe = sanitizeLastError(err);
    expect(safe.length).toBeLessThanOrEqual(2000);
    expect(safe).not.toContain('0912 345 678');
    expect(safe).not.toContain('nam@example.com');
    expect(safe).toContain('[SĐT đã ẩn]');
    expect(safe).toContain('[email đã ẩn]');
  });

  it('computeBackoffDelayMs tuân thủ lịch backoff kèm jitter ±10%', () => {
    expect(computeBackoffDelayMs(1, DEFAULT_BACKOFF_MS, 0)).toBe(10_000);
    expect(computeBackoffDelayMs(2, DEFAULT_BACKOFF_MS, 0)).toBe(30_000);
    expect(computeBackoffDelayMs(3, DEFAULT_BACKOFF_MS, 0)).toBe(120_000);
    // Min jitter (-10%) & max jitter (+10%)
    expect(computeBackoffDelayMs(1, DEFAULT_BACKOFF_MS, 0.1, () => 0)).toBe(9_000);
    expect(computeBackoffDelayMs(1, DEFAULT_BACKOFF_MS, 0.1, () => 1)).toBe(11_000);
  });
});

describe.skipIf(skipInUnitOnlyCi)('OutboxRunner integration tests (Postgres SKIP LOCKED)', () => {
  let dbHandle: TestDbHandle;
  let workerPool: Pool;
  let db: PgDb;

  beforeAll(async () => {
    await globalSetup();
    const rand = crypto.randomBytes(4).toString('hex');
    dbHandle = await createTestDb({ dbName: `chatbox_t04_runner_${process.pid}_${rand}` });
    workerPool = new Pool({ connectionString: dbHandle.workerUrl, max: 10 });
    db = new PgDb(workerPool);
  }, 30_000);

  afterAll(async () => {
    if (workerPool) await workerPool.end().catch(() => undefined);
    if (dbHandle) await dbHandle.drop();
  });

  it('hai instance runner chạy song song xử lý mỗi sự kiện ĐÚNG 1 lần (SKIP LOCKED)', async () => {
    await db.query('DELETE FROM outbox_events');
    const eventCount = 20;
    const now = new Date('2026-12-26T10:00:00.000Z');
    for (let i = 0; i < eventCount; i += 1) {
      await db.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, payload, next_attempt_at, created_at)
         VALUES ('test.concurrent', 'test', $1::jsonb, $2, $2)`,
        [JSON.stringify({ idx: i }), now],
      );
    }

    const handledByEventId = new Map<number, number>();
    const clock = new FakeClock(now.getTime());

    const makeRunner = () => {
      const r = new OutboxRunner({
        db,
        clock,
        logger: silentLogger,
        batchSize: 5,
        concurrency: 5,
      });
      r.registerHandler('test.concurrent', async (ev) => {
        handledByEventId.set(ev.id, (handledByEventId.get(ev.id) ?? 0) + 1);
      });
      return r;
    };

    const r1 = makeRunner();
    const r2 = makeRunner();
    await Promise.all([r1.drain(), r2.drain()]);

    expect(handledByEventId.size).toBe(eventCount);
    for (const count of handledByEventId.values()) {
      expect(count).toBe(1);
    }
  });

  it('handler lỗi -> failed + backoff theo Clock giả + che PII; quá max_attempts -> dead', async () => {
    await db.query('DELETE FROM outbox_events');
    const baseMs = Date.parse('2026-12-26T12:00:00.000Z');
    const clock = new FakeClock(baseMs);

    const ins = await db.query<{ id: string }>(
      `INSERT INTO outbox_events (event_type, aggregate_type, payload, max_attempts, next_attempt_at, created_at)
       VALUES ('test.fail', 'test', '{}', 3, $1, $1) RETURNING id`,
      [clock.now()],
    );
    const eventId = Number(ins.rows[0]?.id);

    const runner = new OutboxRunner({
      db,
      clock,
      logger: silentLogger,
      jitterRatio: 0, // deterministic backoff verification
    });
    runner.registerHandler(
      'test.fail',
      async () => {
        throw new Error('Upstream error for 0912345678');
      },
      { backoffMs: [10_000, 30_000, 120_000] },
    );

    // Attempt 1 -> failed, backoff 10s
    expect(await runner.pollOnce()).toBe(1);
    let row = (
      await db.query<{
        status: string;
        attempts: number;
        next_attempt_at: Date;
        last_error: string;
      }>(`SELECT status, attempts, next_attempt_at, last_error FROM outbox_events WHERE id = $1`, [
        eventId,
      ])
    ).rows[0];
    expect(row?.status).toBe('failed');
    expect(row?.attempts).toBe(1);
    expect(row?.next_attempt_at.getTime()).toBe(baseMs + 10_000);
    expect(row?.last_error).not.toContain('0912345678');
    expect(row?.last_error).toContain('[SĐT đã ẩn]');

    // Before 10s -> not claimed
    clock.advance(5_000);
    expect(await runner.pollOnce()).toBe(0);

    // At +10s -> Attempt 2 -> failed, backoff 30s
    clock.advance(5_000);
    expect(await runner.pollOnce()).toBe(1);
    row = (
      await db.query<{
        status: string;
        attempts: number;
        next_attempt_at: Date;
        last_error: string;
      }>(`SELECT status, attempts, next_attempt_at, last_error FROM outbox_events WHERE id = $1`, [
        eventId,
      ])
    ).rows[0];
    expect(row?.status).toBe('failed');
    expect(row?.attempts).toBe(2);
    expect(row?.next_attempt_at.getTime()).toBe(baseMs + 10_000 + 30_000);

    // At +40s -> Attempt 3 == max_attempts -> dead!
    clock.advance(30_000);
    expect(await runner.pollOnce()).toBe(1);
    row = (
      await db.query<{
        status: string;
        attempts: number;
        next_attempt_at: Date;
        last_error: string;
      }>(`SELECT status, attempts, next_attempt_at, last_error FROM outbox_events WHERE id = $1`, [
        eventId,
      ])
    ).rows[0];
    expect(row?.status).toBe('dead');
    expect(row?.attempts).toBe(3);
  });

  it('sự kiện processing bị bỏ rơi quá lockTimeout (5 phút) được khôi phục và xử lý lại', async () => {
    await db.query('DELETE FROM outbox_events');
    const baseMs = Date.parse('2026-12-26T13:00:00.000Z');
    const clock = new FakeClock(baseMs);

    const ins = await db.query<{ id: string }>(
      `INSERT INTO outbox_events (event_type, aggregate_type, status, locked_at, next_attempt_at, created_at)
       VALUES ('test.recover', 'test', 'processing', $1, $1, $1) RETURNING id`,
      [new Date(baseMs - 6 * 60 * 1_000)], // stuck for 6 minutes (> 5 min timeout)
    );
    const eventId = Number(ins.rows[0]?.id);

    let executed = false;
    const runner = new OutboxRunner({
      db,
      clock,
      logger: silentLogger,
      lockTimeoutMs: 5 * 60 * 1_000,
    });
    runner.registerHandler('test.recover', async () => {
      executed = true;
    });

    await runner.pollOnce();
    expect(executed).toBe(true);

    const check = await db.query<{ status: string }>(
      `SELECT status FROM outbox_events WHERE id = $1`,
      [eventId],
    );
    expect(check.rows[0]?.status).toBe('done');
  });

  describe('vòng lặp nền và tắt êm', () => {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const enqueue = async (type: string, count = 1): Promise<void> => {
      await db.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, next_attempt_at)
         SELECT $1, 'test', now() - interval '1 minute' FROM generate_series(1, $2::int)`,
        [type, count],
      );
    };
    const statuses = async (): Promise<string[]> =>
      (await db.query<{ status: string }>(`SELECT status FROM outbox_events ORDER BY id`)).rows.map(
        (r) => r.status,
      );

    it('việc chậm không chặn việc khác khi còn chỗ trống', async () => {
      await db.query('DELETE FROM outbox_events');
      let releaseSlow = (): void => undefined;
      const slow = new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      let fastDone = false;
      const runner = new OutboxRunner({ db, logger: silentLogger, pollIntervalMs: 20 });
      runner.registerHandler('test.slow', () => slow);
      runner.registerHandler('test.fast', async () => {
        fastDone = true;
      });
      await enqueue('test.slow');
      runner.start();
      await vi.waitFor(async () => expect(await statuses()).toEqual(['processing']));

      await enqueue('test.fast');
      await vi.waitFor(async () => expect(await statuses()).toEqual(['processing', 'done']));
      expect(fastDone).toBe(true);
      releaseSlow();
      await runner.stop();
      expect(await statuses()).toEqual(['done', 'done']);
    });

    it('xử lý hàng tồn liên tục, không chờ pollIntervalMs giữa các lô', async () => {
      await db.query('DELETE FROM outbox_events');
      await enqueue('test.backlog', 40);
      const runner = new OutboxRunner({ db, logger: silentLogger, pollIntervalMs: 60_000 });
      runner.registerHandler('test.backlog', async () => undefined);
      runner.start();
      await vi.waitFor(
        async () => expect((await statuses()).every((s) => s === 'done')).toBe(true),
        { timeout: 5_000 },
      );
      await runner.stop();
    });

    it('stop() trả về đúng hạn dù handler bỏ qua tín hiệu hủy', async () => {
      await db.query('DELETE FROM outbox_events');
      let release = (): void => undefined;
      const stuck = new Promise<void>((resolve) => {
        release = resolve;
      });
      let aborted = false;
      const runner = new OutboxRunner({
        db,
        logger: silentLogger,
        pollIntervalMs: 20,
        shutdownTimeoutMs: 300,
      });
      runner.registerHandler('test.stuck', async (_ev, ctx) => {
        ctx.signal.addEventListener('abort', () => {
          aborted = true;
        });
        await stuck;
      });
      await enqueue('test.stuck');
      runner.start();
      await vi.waitFor(async () => expect(await statuses()).toEqual(['processing']));

      const startedAt = Date.now();
      await runner.stop();
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(aborted).toBe(true);
      release();
      await vi.waitFor(async () => expect(await statuses()).toEqual(['done']));
    });

    it('stop() trong lúc đang lấy việc: trả sự kiện về hàng đợi, không chạy handler', async () => {
      await db.query('DELETE FROM outbox_events');
      await enqueue('test.claim');
      let claimed = false;
      const slowClaimDb: Db = {
        withTransaction: (fn) => db.withTransaction(fn),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches Db contract
        async query<T = any>(sql: string, params?: readonly unknown[]) {
          const res = await db.query<T>(sql, params);
          if (sql.includes('WITH claimed')) {
            claimed = true;
            await sleep(100);
          }
          return res;
        },
      };
      let handled = false;
      const runner = new OutboxRunner({ db: slowClaimDb, logger: silentLogger });
      runner.registerHandler('test.claim', async () => {
        handled = true;
      });
      runner.start();
      await vi.waitFor(() => expect(claimed).toBe(true));
      await runner.stop();
      expect(await statuses()).toEqual(['pending']);
      expect(handled).toBe(false);
    });

    it('việc chạy lâu hơn lockTimeout không bị runner khác lấy lại', async () => {
      await db.query('DELETE FROM outbox_events');
      await enqueue('test.long');
      let runs = 0;
      const make = (): OutboxRunner => {
        const r = new OutboxRunner({
          db,
          logger: silentLogger,
          pollIntervalMs: 20,
          lockTimeoutMs: 400,
        });
        r.registerHandler('test.long', async () => {
          runs += 1;
          await sleep(1_200);
        });
        return r;
      };
      const runners = [make(), make()];
      runners.forEach((r) => r.start());
      await vi.waitFor(async () => expect(await statuses()).toEqual(['done']), { timeout: 4_000 });
      await Promise.all(runners.map((r) => r.stop()));
      expect(runs).toBe(1);
    });
  });
});
