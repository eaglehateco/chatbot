import pino from 'pino';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LLMError, type EmbeddingProvider, type LLMErrorCode } from '@app/shared-types';
import { FakeEmbeddingProvider } from '@app/core-utils';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import { OutboxRunner, PgDb, type OutboxEventRow } from '../runner';
import {
  createChunkRebuildHandler,
  reconcileProjectChunks,
  sweepPolicyValidity,
} from './chunk-rebuild';
import { createEmbedChunkHandler, sweepPendingAndFailedChunks } from './embed';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];
const logger = pino({ level: 'silent' });
const at = (iso: string) => ({ now: () => new Date(iso) });

describe.skipIf(skipInUnitOnlyCi)('T04: test hồi quy sau review', () => {
  let handle: TestDbHandle;
  let pool: Pool;
  let db: PgDb;
  let projectId: string;

  beforeAll(async () => {
    await globalSetup();
    handle = await createTestDb();
    pool = new Pool({ connectionString: handle.workerUrl, max: 5 });
    db = new PgDb(pool);
  }, 30_000);

  afterAll(async () => {
    if (pool) await pool.end();
    if (handle) await handle.drop();
  });

  beforeEach(async () => {
    await handle.pool.query('DELETE FROM projects');
    const res = await handle.pool.query<{ id: string }>(
      `INSERT INTO projects (code, name) VALUES ('p1', 'Dự án 1') RETURNING id`,
    );
    projectId = res.rows[0]?.id as string;
    await handle.pool.query('DELETE FROM outbox_events');
  });

  const rebuild = (day: string) =>
    db.withTransaction((tx) => reconcileProjectChunks(tx, projectId, day));

  const addFaqs = async (count: number): Promise<void> => {
    await handle.pool.query(
      `INSERT INTO faqs (project_id, question, answer)
       SELECT $1, 'Câu hỏi ' || i, 'Trả lời ' || i FROM generate_series(1, $2::int) i`,
      [projectId, count],
    );
    await rebuild('2026-12-27');
    await handle.pool.query('DELETE FROM outbox_events');
  };

  const statusCounts = async (): Promise<Record<string, number>> => {
    const res = await db.query<{ s: string; n: number }>(
      `SELECT embedding_status AS s, count(*)::int AS n FROM knowledge_chunks GROUP BY 1`,
    );
    return Object.fromEntries(res.rows.map((r) => [r.s, r.n]));
  };

  const provider = (embed: EmbeddingProvider['embed']): EmbeddingProvider => ({
    name: 'test',
    model: 'test-v1',
    dimensions: 768,
    embed,
  });

  const runEmbed = (p: EmbeddingProvider): Promise<unknown> => {
    const event: OutboxEventRow = {
      id: 1,
      eventType: 'embed.chunk',
      aggregateType: 'projects',
      aggregateId: projectId,
      payload: {},
      status: 'processing',
      attempts: 0,
      maxAttempts: 8,
      nextAttemptAt: new Date(),
      lockedAt: new Date(),
      lastError: null,
      createdAt: new Date(),
      processedAt: null,
    };
    return createEmbedChunkHandler({ provider: p })(event, {
      db,
      clock: { now: () => new Date() },
      logger,
      signal: new AbortController().signal,
    });
  };

  describe('hiệu lực chính sách', () => {
    const addPolicy = async (from: string | null, to: string | null): Promise<void> => {
      await handle.pool.query(
        `INSERT INTO sales_policies (project_id, policy_type, title, content, valid_from, valid_to)
         VALUES ($1, 'discount', 'Ưu đãi', 'Giảm 3%', $2, $3)`,
        [projectId, from, to],
      );
      await handle.pool.query('DELETE FROM outbox_events');
    };
    const activePolicyChunks = async (): Promise<number> =>
      (await db.query(`SELECT 1 FROM knowledge_chunks WHERE source_type = 'policy' AND is_active`))
        .rows.length;
    const sweepAndRun = async (iso: string): Promise<number> => {
      const enqueued = await sweepPolicyValidity(db, at(iso), logger);
      const runner = new OutboxRunner({ db, clock: at(iso), logger });
      runner.registerHandler('chunk.rebuild', createChunkRebuildHandler({ debounceMs: 0 }));
      await runner.drain();
      return enqueued;
    };

    it('chunk tự bật khi chính sách bắt đầu và tự tắt khi hết hạn, theo ngày Việt Nam', async () => {
      await addPolicy('2026-12-20', '2026-12-27');

      expect(await sweepAndRun('2026-12-19T16:59:00Z')).toBe(0); // 23:59 ngày 19/12
      expect(await activePolicyChunks()).toBe(0);
      expect(await sweepAndRun('2026-12-19T17:01:00Z')).toBe(1); // 00:01 ngày 20/12
      expect(await activePolicyChunks()).toBe(1);
      expect(await sweepAndRun('2026-12-27T16:59:00Z')).toBe(0); // 23:59 ngày 27/12
      expect(await activePolicyChunks()).toBe(1);
      expect(await sweepAndRun('2026-12-27T17:01:00Z')).toBe(1); // 00:01 ngày 28/12
      expect(await activePolicyChunks()).toBe(0);
      expect(await sweepAndRun('2026-12-28T17:01:00Z')).toBe(0);
    });

    it('quét nhiều lần không tạo sự kiện trùng khi sự kiện trước chưa xử lý', async () => {
      await addPolicy(null, null);
      expect(await sweepPolicyValidity(db, at('2026-12-27T05:00:00Z'), logger)).toBe(1);
      expect(await sweepPolicyValidity(db, at('2026-12-27T05:05:00Z'), logger)).toBe(0);
    });
  });

  describe('phân loại lỗi embedding', () => {
    it('lỗi mạng không phải LLMError: ném ra để thử lại, không đánh dấu failed', async () => {
      await addFaqs(4);
      let calls = 0;
      const offline = provider(async () => {
        calls += 1;
        throw new TypeError('fetch failed');
      });
      await expect(runEmbed(offline)).rejects.toThrow('fetch failed');
      expect(calls).toBe(1);
      expect(await statusCounts()).toEqual({ pending: 5 });
    });

    it.each<[LLMErrorCode, Record<string, number>]>([
      ['UPSTREAM', { pending: 5 }],
      ['BLOCKED', { failed: 5 }],
    ])('mọi chunk bị từ chối với mã %s', async (code, expected) => {
      await addFaqs(4);
      const run = runEmbed(
        provider(async () => {
          throw new LLMError(code, false, 'rejected');
        }),
      );
      if (code === 'UPSTREAM') await expect(run).rejects.toThrow('rejected');
      else await run;
      expect(await statusCounts()).toEqual(expected);
    });

    it('lỗi tạm giữa lúc tách từng chunk: lưu phần đã xong, dừng gọi, phần còn lại pending', async () => {
      await addFaqs(4);
      let singles = 0;
      const flaky = provider(async (texts) => {
        if (texts.length > 1) throw new LLMError('BLOCKED', false, 'blocked');
        singles += 1;
        if (singles > 2) throw new LLMError('RATE_LIMIT', true, '429');
        return new FakeEmbeddingProvider().embed(texts);
      });
      await expect(runEmbed(flaky)).rejects.toThrow('429');
      expect(singles).toBe(3);
      expect(await statusCounts()).toEqual({ done: 2, pending: 3 });
    });

    it('nội dung đổi trong lúc embed lỗi: nội dung mới vẫn pending', async () => {
      const racing = provider(async () => {
        await db.query(`UPDATE knowledge_chunks SET content = 'mới', content_hash = 'mới'`);
        throw new LLMError('BLOCKED', false, 'blocked');
      });
      await rebuild('2026-12-27');
      await runEmbed(racing);
      expect(await statusCounts()).toEqual({ pending: 1 });
    });
  });

  describe('job quét embedding', () => {
    it('giữ giới hạn 3 lần/ngày dù chunk được dựng lại xen kẽ; embed xong thì xóa bộ đếm', async () => {
      await rebuild('2026-12-27');
      const clock = at('2026-12-27T05:00:00Z');
      let retried = 0;
      for (let i = 0; i < 6; i += 1) {
        await db.query(`UPDATE knowledge_chunks SET embedding_status = 'failed'`);
        retried += (await sweepPendingAndFailedChunks(db, clock, logger)).failedRequeued;
        expect(await rebuild('2026-12-27')).toMatchObject({ metaUpdated: 0, unchanged: 1 });
      }
      expect(retried).toBe(3);

      // Đổi metadata thật vẫn giữ bộ đếm
      await db.query(`UPDATE knowledge_chunks SET metadata = metadata || '{"old": 1}'`);
      expect((await rebuild('2026-12-27')).metaUpdated).toBe(1);
      const meta = async () =>
        (await db.query<{ metadata: unknown }>(`SELECT metadata FROM knowledge_chunks`)).rows[0]
          ?.metadata;
      expect(await meta()).toEqual({
        type: 'project',
        _embed_retry: { date: '2026-12-27', count: 3 },
      });

      await db.query(`UPDATE knowledge_chunks SET embedding_status = 'pending'`);
      await runEmbed(new FakeEmbeddingProvider());
      expect(await meta()).toEqual({ type: 'project' });
    });

    it('không tạo sự kiện trùng cho chunk đang có sự kiện chờ', async () => {
      await addFaqs(4);
      const later = { now: () => new Date(Date.now() + 10 * 60_000) };
      const enqueued: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        enqueued.push((await sweepPendingAndFailedChunks(db, later, logger)).eventsEnqueued);
      }
      expect(enqueued).toEqual([1, 0, 0]);
    });
  });
});
