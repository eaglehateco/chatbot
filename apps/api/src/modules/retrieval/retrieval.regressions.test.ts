import crypto from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DI_TOKENS } from '@app/shared-types';
import { createTestDb, globalSetup, loadEnvLocal, type TestDbHandle } from '@app/test-infra';
import { runSeed } from '../../../../../db/seed/index';
import { createRealHealthProbes } from '../health/health.probes';
import { PgRetrievalService, RetrievalModule, RetrievalPgDb, ToolRunner } from './index';
import { formatVnDateIso, pickBuildingMatches, pickUnitCodeMatches } from './validators';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

function captureLogger(): { logger: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = pino({ level: 'debug' }, { write: (line: string) => void lines.push(line) });
  return { logger, lines };
}

describe('T05 hồi quy: so khớp tên tòa, mã căn và ngày Việt Nam', () => {
  const buildings = [{ name: 'Tòa A1' }, { name: 'Tòa A10' }, { name: 'Tòa B1' }];

  it.each(['A1', 'a1', 'toa a1', 'tòa nhà A1', 'Block A1', 'tháp A1', 'A-1'])(
    'tên tòa "%s" chỉ khớp Tòa A1, không khớp Tòa A10',
    (typed) => {
      expect(pickBuildingMatches(buildings, typed)).toEqual([{ name: 'Tòa A1' }]);
    },
  );

  it('tên tòa không có thật hoặc rỗng thì không khớp', () => {
    expect(pickBuildingMatches(buildings, 'Z9')).toEqual([]);
    expect(pickBuildingMatches(buildings, '%')).toEqual([]);
  });

  it('mã căn gõ đúng được ưu tiên hơn mã chỉ trùng ký tự; gõ liền thì vẫn mơ hồ', () => {
    const units = [{ code: 'A1-1205' }, { code: 'A11-205' }];
    expect(pickUnitCodeMatches(units, 'A1-1205')).toEqual([{ code: 'A1-1205' }]);
    expect(pickUnitCodeMatches(units, 'căn hộ a11 205')).toEqual([{ code: 'A11-205' }]);
    expect(pickUnitCodeMatches(units, 'A11205')).toHaveLength(2);
  });

  it('ngày Việt Nam đổi lúc 17:00 UTC', () => {
    expect(formatVnDateIso(new Date('2026-12-26T16:59:59Z'))).toBe('2026-12-26');
    expect(formatVnDateIso(new Date('2026-12-26T17:00:00Z'))).toBe('2026-12-27');
  });
});

describe.skipIf(skipInUnitOnlyCi)('T05 hồi quy trên Postgres thật (app_chat)', () => {
  let dbHandle: TestDbHandle;
  let chatPool: Pool;
  let retrieval: PgRetrievalService;
  let projectId: string;
  let secondId: string;
  let inactiveId: string;
  const runner = new ToolRunner();

  async function run(
    name: string,
    args: unknown,
    projectIds: string[] = [projectId],
  ): Promise<{ result: Record<string, unknown>; sourceIds: string[] }> {
    const res = await runner.run(name, args, { projectIds, retrieval });
    if (!res.ok) throw new Error(res.error);
    return { result: res.result as Record<string, unknown>, sourceIds: res.sourceIds };
  }

  async function addProject(code: string, isActive: boolean): Promise<string> {
    const res = await dbHandle.pool.query<{ id: string }>(
      `WITH p AS (
         INSERT INTO projects (code, name, status, is_active)
         VALUES ($1, $1, 'selling', $2) RETURNING id
       ), b AS (
         INSERT INTO buildings (project_id, name) SELECT id, 'Tòa A1' FROM p RETURNING id, project_id
       ), u AS (
         INSERT INTO units (project_id, building_id, code, status, bedrooms, price)
         SELECT project_id, id, 'A1-1205', 'available', 2, 2000000000 FROM b
       ), a AS (
         INSERT INTO amenities (project_id, category, name) SELECT id, 'thể thao', 'Sân bóng' FROM p
       ), s AS (
         INSERT INTO sales_policies (project_id, policy_type, title, content)
         SELECT id, 'other', 'Chính sách', 'Nội dung' FROM p
       )
       SELECT id FROM p`,
      [code, isActive],
    );
    return res.rows[0]?.id as string;
  }

  beforeAll(async () => {
    await globalSetup();
    const rand = crypto.randomBytes(4).toString('hex');
    dbHandle = await createTestDb({ dbName: `chatbox_t05_reg_${process.pid}_${rand}` });
    chatPool = new Pool({
      connectionString: dbHandle.url,
      max: 5,
      application_name: 't05-regressions',
    });
    projectId = (await runSeed(dbHandle.pool)).projectId;
    secondId = await addProject('SECOND', true);
    inactiveId = await addProject('INACTIVE', false);
    await dbHandle.pool.query(`INSERT INTO buildings (project_id, name) VALUES ($1, 'Tòa A10')`, [
      projectId,
    ]);
    retrieval = new PgRetrievalService({ db: new RetrievalPgDb(chatPool) });
  }, 30_000);

  afterAll(async () => {
    if (chatPool) await chatPool.end().catch(() => undefined);
    if (dbHandle) await dbHandle.drop();
  });

  it('chính sách có hiệu lực theo ngày Việt Nam, kể cả từ 0h đến 7h sáng', async () => {
    await dbHandle.pool.query(
      `INSERT INTO sales_policies (project_id, policy_type, title, content, valid_from, valid_to)
       VALUES ($1, 'other', 'Bắt đầu 27/12', 'x', '2026-12-27', NULL),
              ($1, 'other', 'Hết hạn 26/12', 'x', NULL, '2026-12-26')`,
      [projectId],
    );
    const titlesAt = async (iso: string): Promise<string[]> =>
      (await retrieval.getActivePolicies(projectId, 'other', new Date(iso))).map((p) => p.title);

    // 23:30 on 26/12, then 01:30 on 27/12 in Vietnam: still 26/12 in UTC both times
    expect(await titlesAt('2026-12-26T16:30:00Z')).toEqual(['Hết hạn 26/12']);
    expect(await titlesAt('2026-12-26T18:30:00Z')).toEqual(['Bắt đầu 27/12']);
  });

  it('search_units trả total là tổng số căn khớp, không phải số căn được liệt kê', async () => {
    const real = await dbHandle.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM units
       WHERE project_id = $1 AND status = 'available' AND bedrooms = 2`,
      [projectId],
    );
    const { result } = await run('search_units', { bedrooms: 2, limit: 3 });
    expect(real.rows[0]?.n).toBeGreaterThan(3);
    expect(result['total']).toBe(real.rows[0]?.n);
    expect(result['returned']).toBe(3);
  });

  it('countUnits dùng cùng điều kiện lọc với search_units', async () => {
    const [building] = await retrieval.findBuildings([projectId], 'A1');
    const filters = [
      { direction: 'dong nam', bedrooms: 2 },
      { minPrice: 3_000_000_000, maxPrice: 3_300_000_000 },
      { minArea: 60, maxArea: 66 },
      { bedrooms: 3, buildingId: building?.id },
      { direction: '%' },
    ];
    for (const f of filters) {
      const filter = { projectIds: [projectId], limit: 10, ...f };
      const listed = await retrieval.searchUnits(filter);
      const total = await retrieval.countUnits(filter);
      expect(Math.min(total, 10), JSON.stringify(f)).toBe(listed.length);
    }
  });

  it('get_unit hiểu "căn A1-1205" và không bị căn A11-205 làm mơ hồ', async () => {
    await dbHandle.pool.query(
      `INSERT INTO units (project_id, code, status) VALUES ($1, 'A11-205', 'available')`,
      [projectId],
    );
    for (const code of ['căn A1-1205', 'A1-1205', 'a1 1205']) {
      const { result } = await run('get_unit', { code });
      expect(result['unit'], code).toMatchObject({ code: 'A1-1205' });
    }
  });

  it('mã căn hoặc tên tòa trùng ở nhiều dự án được báo là mơ hồ, không báo "không có"', async () => {
    const both = [projectId, secondId];
    const unit = await run('get_unit', { code: 'A1-1205' }, both);
    expect(unit.result).toMatchObject({ found: false, ambiguous: true });
    expect(unit.result['candidates']).toHaveLength(2);
    expect(unit.sourceIds).toEqual([]);

    const building = await run('search_units', { building: 'A1' }, both);
    expect(building.result).toMatchObject({ ambiguous: true });
    expect(building.result).not.toHaveProperty('total');
    expect(building.result['candidates']).toHaveLength(2);

    const narrowed = await run('get_unit', { code: 'A1-1205', project_id: secondId }, both);
    expect(narrowed.result['unit']).toMatchObject({ project_id: secondId });
  });

  it('site nhiều dự án: căn có project_id; site một dự án: bỏ trường thừa', async () => {
    const multi = await run('search_units', { bedrooms: 2, limit: 2 }, [projectId, secondId]);
    const single = await run('search_units', { bedrooms: 2, limit: 2 });
    for (const u of multi.result['units'] as object[]) expect(u).toHaveProperty('project_id');
    for (const u of single.result['units'] as object[]) expect(u).not.toHaveProperty('project_id');
  });

  it('giá không phải VND đầy đủ bị từ chối kèm hướng dẫn, min_price = 0 vẫn được nhận', async () => {
    const ctx = { projectIds: [projectId], retrieval };
    for (const args of [{ max_price: 3.5 }, { max_price: '3.5' }, { min_price: 3500 }]) {
      const res = await runner.run('search_units', args, ctx);
      expect(res.ok, JSON.stringify(args)).toBe(false);
    }
    const res = await runner.run('search_units', { max_price: 3500 }, ctx);
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('3500000000') });
    const ok = await runner.run('search_units', { min_price: 0, max_price: 3_500_000_000 }, ctx);
    expect(ok.ok).toBe(true);
  });

  it('tham số chữ bằng null được coi là không truyền', async () => {
    const units = await run('search_units', { bedrooms: 2, direction: null, building: null });
    expect(units.result['returned']).toBe(5);
    const amenities = await run('list_amenities', { category: null, internal: null });
    expect(amenities.result['total']).toBeGreaterThan(0);
  });

  it('dự án đã tắt không trả căn, tòa, tiện ích hay chính sách', async () => {
    const ids = [inactiveId];
    expect(await retrieval.searchUnits({ projectIds: ids })).toEqual([]);
    expect(await retrieval.countUnits({ projectIds: ids })).toBe(0);
    expect(await retrieval.findUnitsByCode(ids, 'A1-1205')).toEqual([]);
    expect(await retrieval.findBuildings(ids, 'A1')).toEqual([]);
    expect(await retrieval.listAmenities(inactiveId)).toEqual([]);
    expect(await retrieval.getActivePolicies(inactiveId)).toEqual([]);
    expect(await retrieval.searchUnits({ projectIds: [secondId] })).toHaveLength(1);
  });

  it('lỗi DB trong công cụ được ghi log, không lộ chuỗi kết nối hay SĐT', async () => {
    const { logger, lines } = captureLogger();
    const failing = new PgRetrievalService({
      db: {
        query: () =>
          Promise.reject(new Error('fail postgres://app_chat:s3cret@h/db khách 0912345678')),
        withTransaction: () => Promise.reject(new Error('unused')),
      },
    });
    const res = await new ToolRunner(undefined, logger).run(
      'get_unit',
      { code: 'A1-1205' },
      { projectIds: [projectId], retrieval: failing },
    );
    expect(res.ok).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('get_unit');
    expect(lines[0]).not.toContain('s3cret');
    expect(lines[0]).not.toContain('0912345678');
  });

  it('module và health probe vẫn chạy sau khi Postgres ngắt kết nối đang rảnh', async () => {
    const saved = { url: process.env['DATABASE_URL'], level: process.env['LOG_LEVEL'] };
    process.env['DATABASE_URL'] = dbHandle.url;
    process.env['LOG_LEVEL'] = 'fatal';
    const probes = createRealHealthProbes(dbHandle.url, 'redis://127.0.0.1:1');
    const app = await NestFactory.createApplicationContext(RetrievalModule, { logger: false });
    try {
      const svc = app.get<PgRetrievalService>(DI_TOKENS.RETRIEVAL_SERVICE);
      expect(await svc.getProjectInfo(projectId)).not.toBeNull();
      expect(await probes.checkPostgres()).toBe(true);

      // Only this test's own database; an unhandled pool error would fail the whole run
      const killed = await chatPool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = current_database() AND usename = 'app_chat'
           AND pid <> pg_backend_pid() AND application_name = ''`,
      );
      expect(killed.rowCount).toBeGreaterThanOrEqual(2);
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(await svc.getProjectInfo(projectId)).not.toBeNull();
      expect(await probes.checkPostgres()).toBe(true);
    } finally {
      await app.close();
      await probes.close?.();
      if (saved.url === undefined) delete process.env['DATABASE_URL'];
      else process.env['DATABASE_URL'] = saved.url;
      if (saved.level === undefined) delete process.env['LOG_LEVEL'];
      else process.env['LOG_LEVEL'] = saved.level;
    }
  });
});
