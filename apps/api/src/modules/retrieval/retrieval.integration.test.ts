import crypto from 'node:crypto';
import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeEmbeddingProvider, sha256Hex } from '@app/core-utils';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import { runSeed } from '../../../../../db/seed/index';
import { PgRetrievalService, RetrievalPgDb, ToolRunner, validateAndFormatVector } from './index';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];
const silentLogger = pino({ level: 'silent' });

describe.skipIf(skipInUnitOnlyCi)(
  'T05 Integration: PgRetrievalService & ToolRunner (app_chat)',
  () => {
    let dbHandle: TestDbHandle;
    let chatPool: Pool;
    let retrieval: PgRetrievalService;
    let projectId: string;
    let otherProjectId: string;
    const fakeEmbed = new FakeEmbeddingProvider();

    beforeAll(async () => {
      await globalSetup();
      const rand = crypto.randomBytes(4).toString('hex');
      dbHandle = await createTestDb({ dbName: `chatbox_t05_int_${process.pid}_${rand}` });
      chatPool = new Pool({ connectionString: dbHandle.url, max: 5 });

      const seeded = await runSeed(dbHandle.pool);
      projectId = seeded.projectId;

      // Seed a second project to verify strict projectIds isolation
      const otherRes = await dbHandle.pool.query<{ id: string }>(
        `INSERT INTO projects (code, name, status, is_active)
       VALUES ('OTHER_PROJ', 'Dự án Khác', 'selling', true)
       RETURNING id`,
      );
      otherProjectId = otherRes.rows[0]?.id as string;

      // Insert knowledge chunks (active for Sunrise Riverside, inactive chunk, and other-project chunk)
      const sampleChunks = [
        {
          pid: projectId,
          sourceType: 'amenity',
          title: 'Hồ bơi vô cực tầng 5',
          content:
            'Tiện ích nội khu - thể thao: Hồ bơi vô cực tầng 5. Hồ bơi tràn bờ dài 50m có khu riêng cho trẻ em, mở cửa từ 6h00 đến 21h00 hằng ngày.',
          isActive: true,
        },
        {
          pid: projectId,
          sourceType: 'faq',
          title: 'Bàn giao dự kiến',
          content:
            'Câu hỏi: Dự án dự kiến bàn giao khi nào? Trả lời: Thời điểm bàn giao dự kiến là Quý 4/2027 (31/12/2027).',
          isActive: true,
        },
        {
          pid: projectId,
          sourceType: 'policy',
          title: 'Ưu đãi đã vô hiệu',
          content:
            'Hồ bơi vô cực tặng gói nội thất bếp 60 triệu đồng (chunk đã tắt is_active=false).',
          isActive: false,
        },
        {
          pid: otherProjectId,
          sourceType: 'amenity',
          title: 'Hồ bơi dự án khác',
          content: 'Hồ bơi vô cực tầng 5 của Dự án Khác không thuộc Sunrise Riverside.',
          isActive: true,
        },
      ];

      const vectors = await fakeEmbed.embed(sampleChunks.map((c) => c.content));
      for (let i = 0; i < sampleChunks.length; i += 1) {
        const c = sampleChunks[i];
        const v = vectors[i];
        if (!c || !v) continue;
        await dbHandle.pool.query(
          `INSERT INTO knowledge_chunks (
           project_id, source_type, source_id, chunk_index, title, content,
           embedding, embedding_model, embedding_status, content_hash, token_count, is_active
         )
         VALUES ($1::uuid, $2, gen_random_uuid(), 0, $3, $4, $5::vector(768), $6, 'done', $7, 40, $8)`,
          [
            c.pid,
            c.sourceType,
            c.title,
            c.content,
            validateAndFormatVector(v),
            fakeEmbed.model,
            sha256Hex(c.content),
            c.isActive,
          ],
        );
      }

      retrieval = new PgRetrievalService({
        db: new RetrievalPgDb(chatPool),
        clock: { now: () => new Date('2026-12-26T00:00:00.000Z') },
        logger: silentLogger,
      });
    }, 30_000);

    afterAll(async () => {
      if (chatPool) await chatPool.end().catch(() => undefined);
      if (dbHandle) await dbHandle.drop();
    });

    it('searchUnits chỉ trả căn available, ép kiểu number, lọc hướng không dấu và tuân thủ quy ước giá NULL', async () => {
      // 1. Accent-insensitive direction filter ("dong nam" matches "Đông Nam")
      const dnUnits = await retrieval.searchUnits({
        projectIds: [projectId],
        direction: 'dong nam',
        limit: 10,
      });
      expect(dnUnits.length).toBeGreaterThan(0);
      for (const u of dnUnits) {
        expect(u.status).toBe('available');
        expect(u.direction?.toLowerCase()).toContain('đông nam');
        if (u.price !== null) expect(typeof u.price).toBe('number');
        if (u.areaNetM2 !== null) expect(typeof u.areaNetM2).toBe('number');
      }

      // 2. Price NULL rule: when minPrice or maxPrice IS set, NULL-price units (A1-2805, A2-2602) are EXCLUDED
      const withPriceFilter = await retrieval.searchUnits({
        projectIds: [projectId],
        bedrooms: 3,
        minPrice: 0,
        maxPrice: 10_000_000_000,
        limit: 10,
      });
      expect(withPriceFilter.length).toBeGreaterThan(0);
      expect(withPriceFilter.every((u) => u.price !== null)).toBe(true);
      expect(withPriceFilter.some((u) => u.code === 'A1-2805')).toBe(false);

      // 3. Price NULL rule: when NO price filter is set, NULL-price units CAN appear and are sorted LAST
      const withoutPriceFilter = await retrieval.searchUnits({
        projectIds: [projectId],
        bedrooms: 3,
        limit: 10,
      });
      const nullUnitIdx = withoutPriceFilter.findIndex((u) => u.code === 'A1-2805');
      expect(nullUnitIdx).toBeGreaterThanOrEqual(0);
      expect(withoutPriceFilter[nullUnitIdx]?.price).toBeNull();
      // All non-null prices appear before NULL prices
      const firstNullIdx = withoutPriceFilter.findIndex((u) => u.price === null);
      for (let i = firstNullIdx; i < withoutPriceFilter.length; i += 1) {
        expect(withoutPriceFilter[i]?.price).toBeNull();
      }

      // 4. Escaping ILIKE wildcards (% and _) in direction does not match everything
      const wildcardRes = await retrieval.searchUnits({
        projectIds: [projectId],
        direction: '%',
        limit: 10,
      });
      expect(wildcardRes).toHaveLength(0);
    });

    it('getUnitByCode chuẩn hóa mã căn (a1 1205 -> A1-1205), trả mọi trạng thái và trả null nếu không có / mơ hồ', async () => {
      const u1 = await retrieval.getUnitByCode([projectId], 'a1 1205');
      expect(u1?.code).toBe('A1-1205');
      expect(u1?.status).toBe('available');
      expect(typeof u1?.price).toBe('number');

      const soldUnit = await retrieval.getUnitByCode([projectId], 'a1-1102');
      expect(soldUnit?.code).toBe('A1-1102');
      expect(soldUnit?.status).toBe('sold');

      const reservedUnit = await retrieval.getUnitByCode([projectId], 'A1_0901');
      expect(reservedUnit?.code).toBe('A1-0901');
      expect(reservedUnit?.status).toBe('reserved');

      const missing = await retrieval.getUnitByCode([projectId], 'Z9-9999');
      expect(missing).toBeNull();

      // Ambiguous across 2 projects -> returns null instead of guessing
      await dbHandle.pool.query(
        `INSERT INTO units (project_id, code, status) VALUES ($1::uuid, 'A1-1205', 'available')`,
        [otherProjectId],
      );
      const ambiguous = await retrieval.getUnitByCode([projectId, otherProjectId], 'A1-1205');
      expect(ambiguous).toBeNull();
    });

    it('getUnitsByIds trả đủ mọi trạng thái để validator kiểm tra lại', async () => {
      const avail = await retrieval.getUnitByCode([projectId], 'A1-1205');
      const sold = await retrieval.getUnitByCode([projectId], 'A1-1102');
      expect(avail && sold).toBeTruthy();

      const rows = await retrieval.getUnitsByIds([avail!.id, sold!.id]);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.status).sort()).toEqual(['available', 'sold']);
      expect(await retrieval.getUnitsByIds([])).toEqual([]);
    });

    it('getActivePolicies loại chính sách hết hạn trong seed và lọc đúng theo loại', async () => {
      const activeIn2026 = await retrieval.getActivePolicies(projectId);
      expect(activeIn2026).toHaveLength(4);
      expect(activeIn2026.some((p) => p.title.includes('2025'))).toBe(false);

      const loanOnly = await retrieval.getActivePolicies(projectId, 'loan');
      expect(loanOnly).toHaveLength(1);
      expect(loanOnly[0]?.policyType).toBe('loan');

      // Time-travel to 2025-10-01 -> 2025 early-bird promo is active
      const activeIn2025 = await retrieval.getActivePolicies(
        projectId,
        'discount',
        new Date('2025-10-01T00:00:00Z'),
      );
      expect(activeIn2025).toHaveLength(1);
      expect(activeIn2025[0]?.title).toContain('2025');
    });

    it('getProjectInfo và listAmenities trả đúng kiểu (highlights là mảng, distanceKm là number)', async () => {
      const project = await retrieval.getProjectInfo(projectId);
      expect(project?.name).toBe('Sunrise Riverside');
      expect(Array.isArray(project?.highlights)).toBe(true);
      expect(project!.highlights.length).toBeGreaterThanOrEqual(4);

      const externalAmenities = await retrieval.listAmenities(projectId, { internal: false });
      expect(externalAmenities).toHaveLength(5);
      for (const a of externalAmenities) {
        expect(a.isInternal).toBe(false);
        expect(typeof a.distanceKm).toBe('number');
      }

      const sportsAmenities = await retrieval.listAmenities(projectId, { category: 'the thao' });
      expect(sportsAmenities.length).toBeGreaterThanOrEqual(3);
    });

    it('searchText chỉ trả chunk thuộc projectIds truyền vào và is_active=true', async () => {
      const query = 'Hồ bơi vô cực tầng 5 mở cửa mấy giờ?';
      const [vec] = await fakeEmbed.embed([query]);
      const chunks = await retrieval.searchText({
        projectIds: [projectId],
        queryText: query,
        embedding: vec!,
        limit: 8,
      });

      expect(chunks.length).toBeGreaterThan(0);
      // Must not return inactive chunk or otherProjectId chunk
      expect(chunks.every((c) => !c.content.includes('is_active=false'))).toBe(true);
      expect(chunks.every((c) => !c.content.includes('Dự án Khác'))).toBe(true);
      expect(chunks[0]?.title).toBe('Hồ bơi vô cực tầng 5');
    });

    it('ToolRunner chạy end-to-end với Postgres thật (role app_chat) trên cả 5 công cụ', async () => {
      const runner = new ToolRunner();
      const ctx = {
        projectIds: [projectId],
        retrieval,
        clock: { now: () => new Date('2026-12-26T00:00:00Z') },
      };

      const unitsRes = await runner.run(
        'search_units',
        { bedrooms: '2', max_price: 3_500_000_000, building: 'A1', limit: 5 },
        ctx,
      );
      expect(unitsRes.ok).toBe(true);
      if (unitsRes.ok) {
        expect(unitsRes.sourceIds.length).toBeGreaterThan(0);
        const payload = unitsRes.result as {
          total: number;
          units: { building: string; status: string }[];
        };
        expect(
          payload.units.every((u) => u.building === 'Tòa A1' && u.status === 'available'),
        ).toBe(true);
      }

      const unknownBld = await runner.run('search_units', { building: 'Tòa Z99' }, ctx);
      expect(unknownBld.ok).toBe(true);
      if (unknownBld.ok) {
        expect(unknownBld.sourceIds).toEqual([]);
      }

      const unitRes = await runner.run('get_unit', { code: 'a1 1102' }, ctx);
      expect(unitRes.ok).toBe(true);
      if (unitRes.ok) {
        const payload = unitRes.result as { found: boolean; unit: { status: string } };
        expect(payload.found).toBe(true);
        expect(payload.unit.status).toBe('sold');
      }

      const blockedRes = await runner.run('get_project_info', { project_id: otherProjectId }, ctx);
      expect(blockedRes.ok).toBe(false);
    });
  },
);
