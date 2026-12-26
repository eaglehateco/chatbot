import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Pool } from 'pg';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { FakeEmbeddingProvider, sha256Hex } from '@app/core-utils';
import { createTestDb, globalSetup, loadEnvLocal } from '@app/test-infra';
import { PgRetrievalService, RetrievalPgDb, validateAndFormatVector } from './index';

loadEnvLocal();
const runPerf = process.env['RUN_50K_PERF'] === '1';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

describe.skipIf(!runPerf)('T05 50,000-chunk searchText latency benchmark', () => {
  it(
    '50.000 chunk -> searchText p95 < 200 ms',
    async () => {
      const TOTAL_CHUNKS = 50_000;
      const INSERT_BATCH = 500;

      await globalSetup();
      const rand = crypto.randomBytes(4).toString('hex');
      const dbHandle = await createTestDb({ dbName: `chatbox_t05_perf_${process.pid}_${rand}` });
      const chatPool = new Pool({ connectionString: dbHandle.url, max: 5 });
      const fakeEmbed = new FakeEmbeddingProvider();
      const silentLogger = pino({ level: 'silent' });

      try {
        const prjRes = await dbHandle.pool.query<{ id: string }>(
          `INSERT INTO projects (code, name, status, is_active)
           VALUES ('PERF_T05', 'Perf T05 Project', 'selling', true) RETURNING id`,
        );
        const projectId = prjRes.rows[0]?.id as string;

        const topics = [
          'Hồ bơi vô cực tầng 5 mở cửa từ 6h00 đến 21h00',
          'Chính sách hỗ trợ vay ngân hàng 70% lãi suất 0% trong 18 tháng',
          'Căn hộ 2 phòng ngủ diện tích 68 m2 hướng Đông Nam view sông giá 3,2 tỷ đồng',
          'Phí quản lý vận hành dự kiến 16.000 đồng/m2 thông thủy mỗi tháng',
          'Trường liên cấp quốc tế Tân Phong cách dự án 1,5 km chỉ 5 phút di chuyển',
          'Ba hầm đỗ xe thông nhau rộng rãi có trạm sạc xe điện đạt chuẩn PCCC',
          'Dự án dự kiến bàn giao Quý 4 năm 2027 với pháp lý quy hoạch 1/500 đầy đủ',
          'Tòa B1 yên tĩnh mật độ thấp phù hợp gia đình nhiều thế hệ và người lớn tuổi',
        ];

        // Pre-compute 80 distinct realistic embeddings and cycle them with unique text variants
        const baseTexts = Array.from(
          { length: 80 },
          (_, idx) => `${topics[idx % topics.length]} — chi tiết mẫu #${idx + 1}.`,
        );
        const baseVectors = (await fakeEmbed.embed(baseTexts)).map(validateAndFormatVector);

        for (let offset = 0; offset < TOTAL_CHUNKS; offset += INSERT_BATCH) {
          const count = Math.min(INSERT_BATCH, TOTAL_CHUNKS - offset);
          const titles: string[] = [];
          const contents: string[] = [];
          const vectors: string[] = [];
          const hashes: string[] = [];
          for (let i = 0; i < count; i += 1) {
            const globalIdx = offset + i;
            const slot = globalIdx % baseTexts.length;
            const title = `Chunk mẫu #${globalIdx + 1}`;
            const content = `${baseTexts[slot]} Mã tham chiếu K-${globalIdx + 1}.`;
            titles.push(title);
            contents.push(content);
            vectors.push(baseVectors[slot]!);
            hashes.push(sha256Hex(content));
          }

          await dbHandle.pool.query(
            `INSERT INTO knowledge_chunks (
               project_id, source_type, source_id, chunk_index, title, content,
               embedding, embedding_model, embedding_status, content_hash, token_count, is_active
             )
             SELECT $1::uuid, 'faq', gen_random_uuid(), 0, ti, co,
                    vec::vector(768), $6, 'done', ch, 30, true
             FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS x(ti, co, vec, ch)`,
            [projectId, titles, contents, vectors, hashes, fakeEmbed.model],
          );
        }

        await dbHandle.pool.query('ANALYZE knowledge_chunks');

        const retrieval = new PgRetrievalService({
          db: new RetrievalPgDb(chatPool),
          logger: silentLogger,
        });

        const sampleQueries = [
          'Hồ bơi tầng 5 mở cửa mấy giờ?',
          'Chính sách vay ngân hàng tối đa bao nhiêu phần trăm?',
          'Tìm căn 2 phòng ngủ hướng Đông Nam view sông',
          'Phí quản lý bao nhiêu tiền một m2?',
          'Gần dự án có trường học quốc tế không?',
          'Dự án có mấy hầm gửi xe và sạc xe điện không?',
          'Khi nào dự án bàn giao và pháp lý thế nào?',
          'Tòa nào yên tĩnh phù hợp gia đình lớn tuổi?',
        ];
        const queryVecs = await fakeEmbed.embed(sampleQueries);

        // Warmup 5 calls
        for (let w = 0; w < 5; w += 1) {
          await retrieval.searchText({
            projectIds: [projectId],
            queryText: sampleQueries[w % sampleQueries.length]!,
            embedding: queryVecs[w % queryVecs.length]!,
            limit: 8,
          });
        }

        // Measure 30 calls
        const latenciesMs: number[] = [];
        for (let i = 0; i < 30; i += 1) {
          const qi = i % sampleQueries.length;
          const t0 = performance.now();
          const res = await retrieval.searchText({
            projectIds: [projectId],
            queryText: sampleQueries[qi]!,
            embedding: queryVecs[qi]!,
            limit: 8,
          });
          latenciesMs.push(performance.now() - t0);
          expect(res.length).toBe(8);
        }

        const sorted = [...latenciesMs].sort((a, b) => a - b);
        const p50 = percentile(sorted, 50);
        const p95 = percentile(sorted, 95);
        const p99 = percentile(sorted, 99);

        process.stdout.write(
          `\n=== T05 50,000-chunk searchText Latency ===\n` +
            `Chunks: ${TOTAL_CHUNKS}\n` +
            `Samples: ${latenciesMs.length}\n` +
            `p50: ${p50.toFixed(2)} ms | p95: ${p95.toFixed(2)} ms | p99: ${p99.toFixed(2)} ms\n`,
        );

        expect(p95).toBeLessThan(200);
      } finally {
        await chatPool.end().catch(() => undefined);
        await dbHandle.drop();
      }
    },
    5 * 60 * 1_000,
  );
});
