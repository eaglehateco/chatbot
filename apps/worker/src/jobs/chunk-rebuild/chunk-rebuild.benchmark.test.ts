import crypto from 'node:crypto';
import { Pool } from 'pg';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { FakeEmbeddingProvider } from '@app/core-utils';
import { createTestDb, globalSetup, loadEnvLocal } from '@app/test-infra';
import { PgDb } from '../../runner';
import { reconcileProjectChunks } from './chunk-rebuild.handler';
import { createEmbedChunkHandler } from '../embed';

loadEnvLocal();
const runBench = process.env['RUN_50K_BENCH'] === '1';

describe.skipIf(!runBench)('T04 50,000-chunk rebuild + Fake embed benchmark', () => {
  it(
    'dựng và embed 50.000 chunk giả với FakeEmbeddingProvider trong < 10 phút',
    async () => {
      const TOTAL_FAQS = 50_000;
      const BATCH_SIZE = 2_000;

      await globalSetup();
      const rand = crypto.randomBytes(4).toString('hex');
      const dbHandle = await createTestDb({ dbName: `chatbox_t04_bench_${process.pid}_${rand}` });
      const workerPool = new Pool({ connectionString: dbHandle.workerUrl, max: 10 });
      const workerDb = new PgDb(workerPool);
      const silentLogger = pino({ level: 'silent' });

      try {
        const prjRes = await dbHandle.pool.query<{ id: string }>(
          `INSERT INTO projects (code, name, status) VALUES ('BENCH_T04', 'Benchmark T04', 'selling') RETURNING id`,
        );
        const projectId = prjRes.rows[0]?.id as string;

        await dbHandle.pool.query('ALTER TABLE faqs DISABLE TRIGGER trg_faqs_chunks');
        for (let offset = 0; offset < TOTAL_FAQS; offset += BATCH_SIZE) {
          const count = Math.min(BATCH_SIZE, TOTAL_FAQS - offset);
          const questions = Array.from(
            { length: count },
            (_, i) =>
              `Câu hỏi mẫu số ${offset + i + 1} về tiện ích hồ bơi và chính sách thanh toán?`,
          );
          const answers = Array.from(
            { length: count },
            (_, i) =>
              `Trả lời mẫu số ${offset + i + 1}: Dự án có hồ bơi vô cực tầng 5 và công viên ven sông.`,
          );
          await dbHandle.pool.query(
            `INSERT INTO faqs (project_id, question, answer, is_active)
             SELECT $1::uuid, q, a, true FROM UNNEST($2::text[], $3::text[]) AS x(q, a)`,
            [projectId, questions, answers],
          );
        }
        await dbHandle.pool.query('ALTER TABLE faqs ENABLE TRIGGER trg_faqs_chunks');

        const rebuildStart = Date.now();
        const stats = await workerDb.withTransaction((tx) =>
          reconcileProjectChunks(tx, projectId, '2026-12-26', 50),
        );
        const rebuildMs = Date.now() - rebuildStart;

        const fakeProvider = new FakeEmbeddingProvider();
        const embedHandler = createEmbedChunkHandler({ provider: fakeProvider, batchSize: 50 });
        const clock = { now: () => new Date() };
        const signal = new AbortController().signal;

        const embedStart = Date.now();
        const eventsRes = await workerDb.query<{ id: string; payload: Record<string, unknown> }>(
          `SELECT id, payload FROM outbox_events WHERE event_type = 'embed.chunk' ORDER BY id ASC`,
        );
        const CONCURRENCY = 4;
        let cursor = 0;
        const workerFn = async (): Promise<void> => {
          while (cursor < eventsRes.rows.length) {
            const idx = cursor;
            cursor += 1;
            const ev = eventsRes.rows[idx];
            if (!ev) break;
            await embedHandler(
              {
                id: Number(ev.id),
                eventType: 'embed.chunk',
                aggregateType: 'projects',
                aggregateId: projectId,
                payload: ev.payload,
                status: 'processing',
                attempts: 0,
                maxAttempts: 8,
                nextAttemptAt: clock.now(),
                lockedAt: clock.now(),
                lastError: null,
                createdAt: clock.now(),
                processedAt: null,
              },
              { db: workerDb, clock, logger: silentLogger, signal },
            );
          }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, () => workerFn()));
        const embedMs = Date.now() - embedStart;

        const doneRes = await workerDb.query<{ cnt: string }>(
          `SELECT count(*) AS cnt FROM knowledge_chunks WHERE project_id = $1::uuid AND embedding_status = 'done'`,
          [projectId],
        );

        const totalMs = rebuildMs + embedMs;
        process.stdout.write(
          `\n=== T04 50,000-chunk Benchmark ===\n` +
            `Chunks rebuilt: ${stats.inserted}\n` +
            `Rebuild time: ${(rebuildMs / 1000).toFixed(2)} s (${rebuildMs} ms)\n` +
            `Embed time (Fake, 4 workers, batch 50): ${(embedMs / 1000).toFixed(2)} s (${embedMs} ms)\n` +
            `Total time: ${(totalMs / 1000).toFixed(2)} s\n` +
            `Chunks done: ${doneRes.rows[0]?.cnt}\n`,
        );

        expect(stats.inserted).toBe(TOTAL_FAQS + 1);
        expect(Number(doneRes.rows[0]?.cnt)).toBe(TOTAL_FAQS + 1);
        expect(totalMs).toBeLessThan(10 * 60 * 1_000);
      } finally {
        await workerPool.end().catch(() => undefined);
        await dbHandle.drop();
      }
    },
    10 * 60 * 1_000,
  );
});
