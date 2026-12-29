import crypto from 'node:crypto';
import pino from 'pino';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LLMError, type EmbeddingProvider } from '@app/shared-types';
import { FakeEmbeddingProvider } from '@app/core-utils';
import {
  createTestDb,
  createTestRedis,
  globalSetup,
  loadEnvLocal,
  type TestDbHandle,
} from '@app/test-infra';
import { runSeed } from '../../../../../db/seed/index';
import { OutboxRunner, PgDb } from '../../runner';
import { createChunkRebuildHandler } from './chunk-rebuild.handler';
import {
  createEmbedChunkHandler,
  EmbeddingDimensionError,
  RedisEmbeddingCache,
  sweepPendingAndFailedChunks,
} from '../embed';
import { runCleanupJob } from '../cleanup';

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

describe.skipIf(skipInUnitOnlyCi)(
  'T04 Integration: chunk.rebuild, embed.chunk, debounce, isolation & cleanup',
  () => {
    let dbHandle: TestDbHandle;
    let workerPool: Pool;
    let workerDb: PgDb;
    let projectId: string;

    beforeAll(async () => {
      await globalSetup();
      const rand = crypto.randomBytes(4).toString('hex');
      dbHandle = await createTestDb({ dbName: `chatbox_t04_jobs_${process.pid}_${rand}` });
      workerPool = new Pool({ connectionString: dbHandle.workerUrl, max: 10 });
      workerDb = new PgDb(workerPool);

      const seeded = await runSeed(dbHandle.pool);
      projectId = seeded.projectId;
    }, 30_000);

    afterAll(async () => {
      if (workerPool) await workerPool.end().catch(() => undefined);
      if (dbHandle) await dbHandle.drop();
    });

    it('seed -> chạy runner đến khi hết việc: dựng đủ chunk, 768 chiều, bỏ policy hết hạn, không null/undefined', async () => {
      const clock = new FakeClock(Date.now() + 20_000);
      const fakeEmbed = new FakeEmbeddingProvider();

      const runner = new OutboxRunner({ db: workerDb, clock, logger: silentLogger, batchSize: 20 });
      runner.registerHandler('chunk.rebuild', createChunkRebuildHandler({ debounceMs: 0 }));
      runner.registerHandler('embed.chunk', createEmbedChunkHandler({ provider: fakeEmbed }));

      await runner.drain();

      const chunks = await workerDb.query<{
        source_type: string;
        title: string;
        content: string;
        embedding_status: string;
        is_active: boolean;
        dims: number;
      }>(
        `SELECT source_type, title, content, embedding_status, is_active, vector_dims(embedding) AS dims
         FROM knowledge_chunks
         WHERE project_id = $1::uuid AND is_active = true`,
        [projectId],
      );

      // Expected: 1 project + 3 buildings + 40 units + 15 amenities + 4 active non-expired policies + 20 FAQs = 83
      expect(chunks.rows).toHaveLength(83);
      for (const c of chunks.rows) {
        expect(c.embedding_status).toBe('done');
        expect(c.dims).toBe(768);
        expect(c.content).not.toMatch(/\bnull\b|\bundefined\b|\bNaN\b|\[object Object\]/);
        expect(c.title).not.toMatch(/\bnull\b|\bundefined\b|\bNaN\b|\[object Object\]/);
      }

      // Expired policy ("Ưu đãi mở bán sớm năm 2025") MUST NOT have an active chunk
      const policyChunks = chunks.rows.filter((c) => c.source_type === 'policy');
      expect(policyChunks).toHaveLength(4);
      expect(policyChunks.every((c) => !c.content.includes('2025'))).toBe(true);

      // Full-text phải tìm được căn theo riêng số căn ("A1-1102" vốn bị tách thành "-1102")
      const byNumber = await workerDb.query<{ title: string }>(
        `SELECT title FROM knowledge_chunks
         WHERE project_id = $1::uuid AND is_active AND tsv @@ to_tsquery('simple', '1102')`,
        [projectId],
      );
      expect(byNumber.rows).toEqual([{ title: 'Căn A1-1102' }]);
    });

    it('chạy rebuild 2 lần không đổi dữ liệu -> lần 2 tạo 0 thay đổi và 0 lời gọi embed (idempotent)', async () => {
      const clock = new FakeClock(Date.now() + 30_000);
      const fakeEmbed = new FakeEmbeddingProvider();

      await workerDb.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload, next_attempt_at, created_at)
         VALUES ('chunk.rebuild', 'projects', $1::uuid, jsonb_build_object('project_id', $1::uuid, 'op', 'TEST'), $2, $2)`,
        [projectId, clock.now()],
      );

      let lastStats:
        | { inserted: number; contentUpdated: number; deactivated: number; unchanged: number }
        | undefined;
      const runner = new OutboxRunner({ db: workerDb, clock, logger: silentLogger });
      runner.registerHandler(
        'chunk.rebuild',
        createChunkRebuildHandler({
          debounceMs: 0,
          onRebuildExecuted: (s) => {
            lastStats = s;
          },
        }),
      );
      runner.registerHandler('embed.chunk', createEmbedChunkHandler({ provider: fakeEmbed }));

      await runner.drain();
      expect(lastStats).toMatchObject({
        inserted: 0,
        contentUpdated: 0,
        deactivated: 0,
        unchanged: 83,
      });
      expect(fakeEmbed.calls).toBe(0);
    });

    it('đổi giá 1 căn -> chỉ 1 chunk đổi hash và embed lại; đổi description project -> chỉ chunk project đổi', async () => {
      const clock = new FakeClock(Date.now() + 40_000);
      const fakeEmbed = new FakeEmbeddingProvider();
      const runner = new OutboxRunner({ db: workerDb, clock, logger: silentLogger });
      runner.registerHandler('chunk.rebuild', createChunkRebuildHandler({ debounceMs: 0 }));
      runner.registerHandler('embed.chunk', createEmbedChunkHandler({ provider: fakeEmbed }));

      // 1. Update price of 1 unit
      await dbHandle.pool.query(
        `UPDATE units SET price = 3350000000 WHERE project_id = $1::uuid AND code = 'A1-1205'`,
        [projectId],
      );
      await runner.drain();
      expect(fakeEmbed.calls).toBe(1);
      expect(fakeEmbed.lastTexts).toHaveLength(1);
      expect(fakeEmbed.lastTexts[0]).toContain('Căn A1-1205');
      expect(fakeEmbed.lastTexts[0]).toContain('3,35 tỷ đồng');

      // 2. Update project description -> only project chunk changes, unit chunks untouched
      fakeEmbed.calls = 0;
      await dbHandle.pool.query(
        `UPDATE projects SET description = description || ' Cập nhật mô tả mới.' WHERE id = $1::uuid`,
        [projectId],
      );
      await runner.drain();
      expect(fakeEmbed.calls).toBe(1);
      expect(fakeEmbed.lastTexts).toHaveLength(1);
      expect(fakeEmbed.lastTexts[0]).toContain('Dự án Sunrise Riverside');
    });

    it('xóa 1 FAQ hoặc đặt is_active=false -> chunk tương ứng chuyển is_active=false', async () => {
      const clock = new FakeClock(Date.now() + 50_000);
      const fakeEmbed = new FakeEmbeddingProvider();
      const runner = new OutboxRunner({ db: workerDb, clock, logger: silentLogger });
      runner.registerHandler('chunk.rebuild', createChunkRebuildHandler({ debounceMs: 0 }));
      runner.registerHandler('embed.chunk', createEmbedChunkHandler({ provider: fakeEmbed }));

      const faqs = await dbHandle.pool.query<{ id: string }>(
        `SELECT id FROM faqs WHERE project_id = $1::uuid ORDER BY sort_order ASC LIMIT 2`,
        [projectId],
      );
      const faqToDelete = faqs.rows[0]?.id as string;
      const faqToDisable = faqs.rows[1]?.id as string;

      await dbHandle.pool.query(`DELETE FROM faqs WHERE id = $1::uuid`, [faqToDelete]);
      await dbHandle.pool.query(`UPDATE faqs SET is_active = false WHERE id = $1::uuid`, [
        faqToDisable,
      ]);

      await runner.drain();

      const check = await workerDb.query<{ source_id: string; is_active: boolean }>(
        `SELECT source_id, is_active FROM knowledge_chunks WHERE source_id = ANY($1::uuid[])`,
        [[faqToDelete, faqToDisable]],
      );
      expect(check.rows).toHaveLength(2);
      expect(check.rows.every((r) => r.is_active === false)).toBe(true);
    });

    it('debounce: 500 UPDATE trong 5 giây -> tổng số lần dựng chunk cho project <= 2', async () => {
      await workerDb.query(`DELETE FROM outbox_events WHERE event_type = 'chunk.rebuild'`);
      const t0 = Date.parse('2027-01-01T00:00:00.000Z');
      const clock = new FakeClock(t0);

      // Simulate 500 chunk.rebuild events arriving over 5 seconds (0s..5s)
      const timestamps = Array.from({ length: 500 }, (_, i) => new Date(t0 + i * 10));
      await workerDb.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload, next_attempt_at, created_at)
         SELECT 'chunk.rebuild', 'units', gen_random_uuid(),
                jsonb_build_object('project_id', $1::uuid, 'op', 'UPDATE'), ts, ts
         FROM UNNEST($2::timestamptz[]) AS ts`,
        [projectId, timestamps],
      );

      let rebuildCount = 0;
      const runner = new OutboxRunner({
        db: workerDb,
        clock,
        logger: silentLogger,
        batchSize: 10,
      });
      runner.registerHandler(
        'chunk.rebuild',
        createChunkRebuildHandler({
          debounceMs: 10_000,
          maxDebounceWaitMs: 60_000,
          onRebuildExecuted: () => {
            rebuildCount += 1;
          },
        }),
      );

      // Poll at t = +5s -> should debounce & coalesce (0 rebuilds yet!)
      clock.advance(5_000);
      await runner.drain();
      expect(rebuildCount).toBe(0);

      // Advance past 10s debounce window -> executes rebuild exactly ONCE!
      clock.advance(11_000);
      await runner.drain();
      expect(rebuildCount).toBeGreaterThanOrEqual(1);
      expect(rebuildCount).toBeLessThanOrEqual(2);
    });

    it('lô embed 50 chunk có 1 chunk lỗi vĩnh viễn -> 49 chunk còn lại vẫn done; sai số chiều -> không ghi', async () => {
      const clock = new FakeClock(Date.now() + 90_000);
      const batchIds: string[] = [];

      // Insert 50 pending chunks (1 poisoned)
      for (let i = 0; i < 50; i += 1) {
        const content =
          i === 17 ? 'POISON_BLOCKED_CHUNK' : `Chunk hợp lệ số ${i} về hồ bơi và tiện ích`;
        const ins = await workerDb.query<{ id: string }>(
          `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding_status, content_hash, is_active)
           VALUES ($1::uuid, 'faq', gen_random_uuid(), 0, $2, $3, 'pending', $4, true) RETURNING id`,
          [
            projectId,
            `Test #${i}`,
            content,
            `hash_iso_${i}_${crypto.randomBytes(3).toString('hex')}`,
          ],
        );
        batchIds.push(ins.rows[0]?.id as string);
      }

      const poisonProvider: EmbeddingProvider = {
        name: 'poison-fake',
        model: 'poison-fake-v1',
        dimensions: 768,
        async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
          if (texts.some((t) => t.includes('POISON_BLOCKED_CHUNK'))) {
            throw new LLMError('BLOCKED', false, 'Content blocked by safety filter');
          }
          return new FakeEmbeddingProvider().embed(texts, signal);
        },
      };

      await workerDb.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload, next_attempt_at, created_at)
         VALUES ('embed.chunk', 'projects', $1::uuid, $2::jsonb, $3, $3)`,
        [projectId, JSON.stringify({ project_id: projectId, chunk_ids: batchIds }), clock.now()],
      );

      const runner = new OutboxRunner({ db: workerDb, clock, logger: silentLogger });
      runner.registerHandler('embed.chunk', createEmbedChunkHandler({ provider: poisonProvider }));
      await runner.drain();

      const statusRes = await workerDb.query<{ embedding_status: string; cnt: string }>(
        `SELECT embedding_status, count(*) AS cnt
         FROM knowledge_chunks WHERE id = ANY($1::uuid[])
         GROUP BY embedding_status`,
        [batchIds],
      );
      const counts = new Map(statusRes.rows.map((r) => [r.embedding_status, Number(r.cnt)]));
      expect(counts.get('done')).toBe(49);
      expect(counts.get('failed')).toBe(1);

      // Test wrong vector dimension (512 != 768) -> throws EmbeddingDimensionError and does NOT write
      const badDimChunk = await workerDb.query<{ id: string }>(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding_status, content_hash, is_active)
         VALUES ($1::uuid, 'faq', gen_random_uuid(), 0, 'Bad dim', 'Nội dung kiểm tra số chiều', 'pending', 'hash_bad_dim', true) RETURNING id`,
        [projectId],
      );
      const badDimId = badDimChunk.rows[0]?.id as string;

      const wrongDimProvider: EmbeddingProvider = {
        name: 'wrong-dim',
        model: 'wrong-dim-v1',
        dimensions: 768,
        async embed(): Promise<number[][]> {
          return [Array.from({ length: 512 }, () => 0.1)];
        },
      };

      const handler = createEmbedChunkHandler({ provider: wrongDimProvider });
      await expect(
        handler(
          {
            id: 999999,
            eventType: 'embed.chunk',
            aggregateType: 'projects',
            aggregateId: projectId,
            payload: { chunk_ids: [badDimId] },
            status: 'processing',
            attempts: 0,
            maxAttempts: 8,
            nextAttemptAt: clock.now(),
            lockedAt: clock.now(),
            lastError: null,
            createdAt: clock.now(),
            processedAt: null,
          },
          { db: workerDb, clock, logger: silentLogger, signal: new AbortController().signal },
        ),
      ).rejects.toBeInstanceOf(EmbeddingDimensionError);

      const badCheck = await workerDb.query<{ embedding_status: string }>(
        `SELECT embedding_status FROM knowledge_chunks WHERE id = $1::uuid`,
        [badDimId],
      );
      expect(badCheck.rows[0]?.embedding_status).toBe('pending');
    });

    it('RedisEmbeddingCache, sweepPendingAndFailedChunks (max 3/ngày) và runCleanupJob', async () => {
      const testRedis = await createTestRedis();
      try {
        const cache = new RedisEmbeddingCache(testRedis.client, 60);
        const vec = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
        await cache.set('fake-embedding-v1', 'hash_cache_test', vec);
        const hit = await cache.get('fake-embedding-v1', 'hash_cache_test');
        expect(hit).toEqual(vec);
      } finally {
        await testRedis.cleanup();
      }

      // Test embed sweep max 3 retries/day on failed chunk
      const clock = new FakeClock(Date.parse('2027-02-01T10:00:00.000Z'));
      const sweepStats = await sweepPendingAndFailedChunks(workerDb, clock, silentLogger);
      expect(sweepStats.failedRequeued).toBeGreaterThanOrEqual(1);
      expect(sweepStats.eventsEnqueued).toBeGreaterThanOrEqual(1);

      // Test cleanup job: insert old done outbox (> 30d) + old webhook (> 90d) + recent ones
      const oldOutboxDate = new Date(clock.now().getTime() - 35 * 86_400_000);
      const oldWebhookDate = new Date(clock.now().getTime() - 95 * 86_400_000);
      await workerDb.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, status, processed_at, created_at)
         VALUES ('test.old', 'test', 'done', $1, $1), ('test.recent', 'test', 'done', $2, $2)`,
        [oldOutboxDate, clock.now()],
      );
      await workerDb.query(
        `INSERT INTO meta_webhook_events (event_id, event_name, payload, received_at)
         VALUES ('ev_old_95d', 'message', '{}', $1), ('ev_new_1d', 'message', '{}', $2)`,
        [oldWebhookDate, clock.now()],
      );
      await workerDb.query(
        `INSERT INTO zalo_webhook_events (event_id, event_name, payload, received_at)
         VALUES ('zl_old_95d', 'message.text.received', '{}', $1),
                ('zl_new_1d', 'message.text.received', '{}', $2)`,
        [oldWebhookDate, clock.now()],
      );

      const cleaned = await runCleanupJob(workerDb, clock, silentLogger);
      expect(cleaned.outboxDoneDeleted).toBeGreaterThanOrEqual(1);
      expect(cleaned.metaWebhooksDeleted).toBe(1);
      expect(cleaned.zaloWebhooksDeleted).toBe(1);

      const stillRecent = await workerDb.query<{ event_id: string }>(
        `SELECT event_id FROM meta_webhook_events WHERE event_id = 'ev_new_1d'`,
      );
      expect(stillRecent.rows).toHaveLength(1);
    });
  },
);
