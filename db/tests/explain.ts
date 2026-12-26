import fs from 'node:fs';
import path from 'node:path';
import { createTestDb, findRepoRoot, globalSetup } from '@app/test-infra';
import { loadEnvLocal, runBootstrap } from '../scripts/bootstrap';

const TOTAL_UNITS = 5_000;
const TOTAL_CHUNKS = 50_000;
const CHUNK_BATCH_SIZE = 2_000;
const UNIT_BATCH_SIZE = 1_000;

function makeNormalizedVector(seed: number): string {
  const dims = 768;
  const vals: number[] = [];
  let normSq = 0;
  for (let i = 0; i < dims; i += 1) {
    const v =
      Math.sin((i + 1) * (seed + 1) * 0.091) + Math.cos((i + 3) * (seed % 17) * 0.037) + 0.15;
    vals.push(v);
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  return `[${vals.map((v) => (v / norm).toFixed(5)).join(',')}]`;
}

function parseExecutionMs(planLines: string[]): number | null {
  for (const line of planLines) {
    const match = /Execution Time:\s*([\d.]+)\s*ms/i.exec(line);
    if (match?.[1]) {
      return Number.parseFloat(match[1]);
    }
  }
  return null;
}

async function main(): Promise<void> {
  loadEnvLocal();
  await runBootstrap(process.env, { silent: true });
  await globalSetup();

  const db = await createTestDb();
  const startedAt = Date.now();

  try {
    process.stdout.write(`Benchmark DB created: ${db.dbName}\n`);

    // Create 2 projects + 4 buildings
    const p1Res = await db.pool.query<{ id: string }>(
      `INSERT INTO projects (code, name, district, city, status)
       VALUES ('BENCH_P1', 'Dự án Benchmark 1', 'Quận 7', 'TP.HCM', 'selling') RETURNING id`,
    );
    const p2Res = await db.pool.query<{ id: string }>(
      `INSERT INTO projects (code, name, district, city, status)
       VALUES ('BENCH_P2', 'Dự án Benchmark 2', 'Quận 2', 'TP.HCM', 'selling') RETURNING id`,
    );
    const project1Id = p1Res.rows[0]?.id as string;
    const project2Id = p2Res.rows[0]?.id as string;

    const b1Res = await db.pool.query<{ id: string }>(
      `INSERT INTO buildings (project_id, name, total_floors) VALUES ($1::uuid, 'Tòa A1', 35) RETURNING id`,
      [project1Id],
    );
    const b2Res = await db.pool.query<{ id: string }>(
      `INSERT INTO buildings (project_id, name, total_floors) VALUES ($1::uuid, 'Tòa B1', 30) RETURNING id`,
      [project2Id],
    );
    const building1Id = b1Res.rows[0]?.id as string;
    const building2Id = b2Res.rows[0]?.id as string;

    // Drop triggers temporarily on this isolated benchmark DB so bulk insert of 5,000 units doesn't bloat outbox_events
    await db.pool.query('ALTER TABLE units DISABLE TRIGGER trg_units_chunks');

    // Insert 5,000 units in batches
    const directions = ['Đông Nam', 'Đông Bắc', 'Tây Nam', 'Tây Bắc', 'Nam', 'Đông'];
    const statuses = ['available', 'available', 'available', 'reserved', 'sold'];
    for (let offset = 0; offset < TOTAL_UNITS; offset += UNIT_BATCH_SIZE) {
      const count = Math.min(UNIT_BATCH_SIZE, TOTAL_UNITS - offset);
      const projectIds: string[] = [];
      const buildingIds: string[] = [];
      const codes: string[] = [];
      const floors: number[] = [];
      const bedrooms: number[] = [];
      const areas: number[] = [];
      const dirs: string[] = [];
      const prices: number[] = [];
      const stats: string[] = [];

      for (let i = 0; i < count; i += 1) {
        const idx = offset + i;
        const isP1 = idx % 2 === 0;
        projectIds.push(isP1 ? project1Id : project2Id);
        buildingIds.push(isP1 ? building1Id : building2Id);
        codes.push(`U-${idx.toString().padStart(5, '0')}`);
        floors.push((idx % 35) + 1);
        bedrooms.push((idx % 4) as number);
        areas.push(35 + (idx % 80));
        dirs.push(directions[idx % directions.length] ?? 'Đông Nam');
        prices.push(1_600_000_000 + (idx % 55) * 100_000_000);
        stats.push(statuses[idx % statuses.length] ?? 'available');
      }

      await db.pool.query(
        `INSERT INTO units (project_id, building_id, code, floor, bedrooms, area_net_m2, direction, price, status)
         SELECT * FROM UNNEST(
           $1::uuid[], $2::uuid[], $3::text[], $4::int[], $5::smallint[],
           $6::numeric[], $7::text[], $8::numeric[], $9::text[]
         )`,
        [projectIds, buildingIds, codes, floors, bedrooms, areas, dirs, prices, stats],
      );
    }
    await db.pool.query('ALTER TABLE units ENABLE TRIGGER trg_units_chunks');
    process.stdout.write(`Inserted ${TOTAL_UNITS} units.\n`);

    // Precompute 64 distinct normalized 768-dim vectors so bulk loading 50,000 chunks is fast while realistic
    const vectorPool = Array.from({ length: 64 }, (_, i) => makeNormalizedVector(i + 1));
    const templates = [
      'Tiện ích nội khu: Hồ bơi vô cực tầng 5 dài 50m có khu trẻ em và công viên ven sông xanh mát.',
      'Chính sách thanh toán chuẩn theo tiến độ xây dựng, hỗ trợ vay ngân hàng tối đa 70% trong 25 năm.',
      'Căn hộ 2 phòng ngủ hướng Đông Nam diện tích 68 m2 view sông thoáng mát, bàn giao nội thất cơ bản.',
      'Pháp lý dự án đầy đủ quy hoạch 1/500 và giấy phép xây dựng, hình thức sở hữu lâu dài.',
      'Khu vui chơi trẻ em, phòng gym 600 m2, sân cầu lông và trung tâm thương mại khối đế 3 tầng.',
      'Vị trí trung tâm Quận 7 kết nối nhanh trục đại lộ chính, gần trường quốc tế và bệnh viện đa khoa.',
    ];

    // Drop HNSW index before bulk loading, then rebuild (standard Postgres bulk load best practice)
    await db.pool.query('DROP INDEX idx_kc_vec');

    for (let offset = 0; offset < TOTAL_CHUNKS; offset += CHUNK_BATCH_SIZE) {
      const count = Math.min(CHUNK_BATCH_SIZE, TOTAL_CHUNKS - offset);
      const projectIds: string[] = [];
      const titles: string[] = [];
      const contents: string[] = [];
      const embeddings: string[] = [];
      const hashes: string[] = [];

      for (let i = 0; i < count; i += 1) {
        const idx = offset + i;
        projectIds.push(idx % 2 === 0 ? project1Id : project2Id);
        titles.push(`Chunk mẫu #${idx}`);
        contents.push(`${templates[idx % templates.length]} Mã tham chiếu C${idx}.`);
        embeddings.push(vectorPool[idx % vectorPool.length] as string);
        hashes.push(`bench_hash_${idx}`);
      }

      await db.pool.query(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding, embedding_status, content_hash, is_active)
         SELECT p, 'faq', gen_random_uuid(), 0, t, c, e::vector(768), 'done', h, true
         FROM UNNEST($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[]) AS x(p, t, c, e, h)`,
        [projectIds, titles, contents, embeddings, hashes],
      );
    }

    process.stdout.write(`Inserted ${TOTAL_CHUNKS} chunks. Building HNSW index...\n`);
    const idxStart = Date.now();
    await db.pool.query(
      'CREATE INDEX idx_kc_vec ON knowledge_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)',
    );
    const idxBuildMs = Date.now() - idxStart;
    await db.pool.query('ANALYZE units');
    await db.pool.query('ANALYZE knowledge_chunks');
    process.stdout.write(
      `HNSW index built in ${idxBuildMs} ms. Running EXPLAIN (ANALYZE, BUFFERS)...\n`,
    );

    const queryVec = vectorPool[0] as string;

    // Warm-up run + measured run for search_units
    await db.pool.query(
      `SELECT * FROM search_units(ARRAY[$1::uuid], p_max_price := 3500000000, p_bedrooms := 2::smallint, p_direction := 'dong nam', p_limit := 10)`,
      [project1Id],
    );
    const searchUnitsPlan = await db.pool.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, BUFFERS)
       SELECT * FROM search_units(
         ARRAY[$1::uuid],
         p_max_price := 3500000000,
         p_bedrooms := 2::smallint,
         p_direction := 'dong nam',
         p_limit := 10
       )`,
      [project1Id],
    );

    // Warm-up + measured run for hybrid_search (default settings)
    await db.pool.query(
      `SELECT * FROM hybrid_search(ARRAY[$1::uuid], $2::vector(768), 'dự án có hồ bơi và công viên không', 8)`,
      [project1Id, queryVec],
    );
    const hybridDefaultPlan = await db.pool.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, BUFFERS)
       SELECT * FROM hybrid_search(
         ARRAY[$1::uuid],
         $2::vector(768),
         'dự án có hồ bơi và công viên không',
         8
       )`,
      [project1Id, queryVec],
    );

    // Measured run for hybrid_search with pgvector >= 0.8 iterative_scan = relaxed_order
    const client = await db.pool.connect();
    let hybridIterPlanLines: string[] = [];
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
      const hybridIterPlan = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT * FROM hybrid_search(
           ARRAY[$1::uuid],
           $2::vector(768),
           'dự án có hồ bơi và công viên không',
           8
         )`,
        [project1Id, queryVec],
      );
      hybridIterPlanLines = hybridIterPlan.rows.map((r) => r['QUERY PLAN']);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const searchUnitsLines = searchUnitsPlan.rows.map((r) => r['QUERY PLAN']);
    const hybridDefaultLines = hybridDefaultPlan.rows.map((r) => r['QUERY PLAN']);

    const searchUnitsMs = parseExecutionMs(searchUnitsLines);
    const hybridDefaultMs = parseExecutionMs(hybridDefaultLines);
    const hybridIterMs = parseExecutionMs(hybridIterPlanLines);

    const reportPath = path.join(findRepoRoot(), 'docs', 'reports', 'T01-explain.md');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });

    const md = `# Báo cáo hiệu năng EXPLAIN (ANALYZE, BUFFERS) - T01

- **Dữ liệu thử nghiệm:** ${TOTAL_CHUNKS.toLocaleString('en-US')} \`knowledge_chunks\` (vector 768 chiều, HNSW \`m=16, ef_construction=64\`) + ${TOTAL_UNITS.toLocaleString('en-US')} \`units\` trên 2 dự án.
- **Thời gian dựng chỉ mục HNSW cho 50.000 vector:** ${idxBuildMs} ms.
- **Tổng thời gian chạy script benchmark:** ${((Date.now() - startedAt) / 1000).toFixed(1)} s.
- **Mục tiêu:** Mỗi truy vấn < 100 ms.

## Tóm tắt kết quả

| Truy vấn | Execution Time | Mục tiêu (< 100 ms) |
|---|---:|---|
| \`search_units\` (lọc giá, 2PN, hướng \`dong nam\`, limit 10) | ${searchUnitsMs !== null ? `${searchUnitsMs.toFixed(3)} ms` : 'N/A'} | ${searchUnitsMs !== null && searchUnitsMs < 100 ? 'ĐẠT' : 'CHƯA ĐẠT'} |
| \`hybrid_search\` (mặc định) | ${hybridDefaultMs !== null ? `${hybridDefaultMs.toFixed(3)} ms` : 'N/A'} | ${hybridDefaultMs !== null && hybridDefaultMs < 100 ? 'ĐẠT' : 'CHƯA ĐẠT'} |
| \`hybrid_search\` (\`SET LOCAL hnsw.iterative_scan = relaxed_order\`) | ${hybridIterMs !== null ? `${hybridIterMs.toFixed(3)} ms` : 'N/A'} | ${hybridIterMs !== null && hybridIterMs < 100 ? 'ĐẠT' : 'CHƯA ĐẠT'} |

## 1. EXPLAIN (ANALYZE, BUFFERS) — \`search_units\`

\`\`\`text
${searchUnitsLines.join('\n')}
\`\`\`

## 2. EXPLAIN (ANALYZE, BUFFERS) — \`hybrid_search\` (mặc định)

\`\`\`text
${hybridDefaultLines.join('\n')}
\`\`\`

## 3. EXPLAIN (ANALYZE, BUFFERS) — \`hybrid_search\` (\`hnsw.iterative_scan = relaxed_order\`)

\`\`\`text
${hybridIterPlanLines.join('\n')}
\`\`\`

## Nhận xét & đề xuất
- Hàm \`search_units\` sử dụng chỉ mục tổng hợp \`idx_units_search (project_id, status, bedrooms, price)\` để lọc nhanh căn \`available\`.
- Hàm \`hybrid_search\` kết hợp nhánh vector (\`idx_kc_vec\` HNSW cosine) và nhánh full-text (\`idx_kc_tsv\` GIN). Với pgvector \`>= 0.8\`, bật \`SET LOCAL hnsw.iterative_scan = relaxed_order\` giúp đảm bảo đủ ứng viên khi lọc \`project_id\` mà vẫn giữ độ trễ thấp.
- Nếu thực tế có truy vấn nào vượt 100 ms khi số chunk tăng mạnh: cân nhắc tăng \`work_mem\`/\`shared_buffers\` theo \`ops/postgres/postgresql.conf.sample\` hoặc đề xuất migration thêm partial index/partition theo \`project_id\` (không tự sửa \`schema.sql\` trong T01).
`;

    fs.writeFileSync(reportPath, md, 'utf8');
    process.stdout.write(
      `Report written to ${reportPath}\n` +
        `search_units=${searchUnitsMs} ms | hybrid_search(default)=${hybridDefaultMs} ms | hybrid_search(iterative_scan)=${hybridIterMs} ms\n`,
    );
  } finally {
    await db.drop();
  }
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Explain benchmark failed';
  process.stderr.write(`[ERROR] ${message}\n`);
  process.exit(1);
});
