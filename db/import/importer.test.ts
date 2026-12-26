import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, globalSetup, type TestDbHandle } from '@app/test-infra';
import { loadEnvLocal } from '../scripts/bootstrap';
import { runImportCli } from './cli';
import { importWorkbook } from './importer';
import { readCsvDir, readXlsxFile } from './reader';
import { formatMarkdownReport } from './reporter';
import { generateSampleSeedWorkbook, generateTemplateWorkbook } from './template';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

async function writeSampleXlsx(
  filePath: string,
  options: {
    priceOverrides?: Record<string, string>;
    extraUnits?: Record<string, unknown>[];
    omitProjectsSheet?: boolean;
    messyHeaders?: boolean;
  } = {},
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  if (!options.omitProjectsSheet) {
    const pWs = wb.addWorksheet('projects');
    pWs.addRow(
      options.messyHeaders
        ? ['  Code* ', ' NAME* ', ' Status ', ' Highlights ', ' Description ']
        : ['code*', 'name*', 'status', 'highlights', 'description'],
    );
    pWs.addRow([
      'sunrise-test',
      'Sunrise Test',
      'selling',
      'View sông | Hồ bơi',
      'Mô tả dự án test',
    ]);
  }

  const bWs = wb.addWorksheet('buildings');
  bWs.addRow(['project_code*', 'name*', 'total_floors', 'description']);
  bWs.addRow(['sunrise-test', 'Tòa A1', 35, 'Tòa mặt sông']);

  const uWs = wb.addWorksheet('units');
  uWs.addRow(
    options.messyHeaders
      ? [
          ' Project_Code* ',
          ' Building_Name ',
          ' CODE* ',
          ' Floor ',
          ' Bedrooms ',
          ' Area_Net_M2 ',
          ' Price ',
          ' STATUS* ',
        ]
      : [
          'project_code*',
          'building_name',
          'code*',
          'floor',
          'bedrooms',
          'area_net_m2',
          'price',
          'status*',
        ],
  );
  uWs.addRow([
    'sunrise-test',
    'Tòa A1',
    'A1-1001',
    10,
    2,
    '68,5',
    options.priceOverrides?.['A1-1001'] ?? '3,2 tỷ',
    'available',
  ]);
  uWs.addRow([
    'sunrise-test',
    'Tòa A1',
    'A1-1002',
    11,
    2,
    '68',
    options.priceOverrides?.['A1-1002'] ?? '3.200.000.000',
    'available',
  ]);
  uWs.addRow([
    'sunrise-test',
    'Tòa A1',
    'A1-1003',
    12,
    2,
    '70',
    options.priceOverrides?.['A1-1003'] ?? '3200000000',
    'available',
  ]);
  uWs.addRow(['sunrise-test', 'Tòa A1', 'A1-1004', 14, 3, '95', '', 'available']); // empty price -> NULL

  for (const extra of options.extraUnits ?? []) {
    uWs.addRow([
      extra['project_code'] ?? 'sunrise-test',
      extra['building_name'] ?? 'Tòa A1',
      extra['code'],
      extra['floor'] ?? 5,
      extra['bedrooms'] ?? 1,
      extra['area_net_m2'] ?? 45,
      extra['price'] ?? '2,1 tỷ',
      extra['status'] ?? 'available',
    ]);
  }

  const aWs = wb.addWorksheet('amenities');
  aWs.addRow(['project_code*', 'category', 'name*', 'description', 'is_internal', 'distance_km']);
  aWs.addRow(['sunrise-test', 'thể thao', 'Hồ bơi tầng 5', 'Dài 50m', 'có', 0]);

  const polWs = wb.addWorksheet('sales_policies');
  polWs.addRow(['project_code*', 'policy_type*', 'title*', 'content*', 'valid_from', 'valid_to']);
  polWs.addRow([
    'sunrise-test',
    'payment',
    'Thanh toán chuẩn',
    'Đặt cọc 100tr',
    '01/01/2026',
    '31/12/2027',
  ]);

  const faqWs = wb.addWorksheet('faqs');
  faqWs.addRow(['project_code*', 'question*', 'answer*']);
  faqWs.addRow(['sunrise-test', 'Dự án có hồ bơi không?', 'Có hồ bơi vô cực tầng 5.']);

  await wb.xlsx.writeFile(filePath);
}

describe.skipIf(skipInUnitOnlyCi)('Excel/CSV importer integration tests (@app/test-infra)', () => {
  let db: TestDbHandle;
  let tmpDir: string;

  beforeAll(async () => {
    await globalSetup();
    db = await createTestDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatbox-import-test-'));
  }, 30_000);

  afterAll(async () => {
    if (db) await db.drop();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('nạp file hợp lệ đúng số lượng, giá 3 kiểu bằng nhau, ô trống là NULL; chạy lần 2 -> 0 thay đổi và 0 outbox mới', async () => {
    const file = path.join(tmpDir, 'valid-messy-headers.xlsx');
    await writeSampleXlsx(file, { messyHeaders: true });

    const wb = await readXlsxFile(file);
    const r1 = await importWorkbook(db.pool, wb, { sourceLabel: file });
    expect(r1.success).toBe(true);
    expect(r1.exitCode).toBe(0);
    expect(r1.stats.projects.created).toBe(1);
    expect(r1.stats.buildings.created).toBe(1);
    expect(r1.stats.units.created).toBe(4);
    expect(r1.stats.amenities.created).toBe(1);
    expect(r1.stats.sales_policies.created).toBe(1);
    expect(r1.stats.faqs.created).toBe(1);

    // Verify 3 different price notations produced identical 3200000000 and blank became NULL
    const prices = await db.pool.query<{ code: string; price: string | null }>(
      `SELECT code, price FROM units ORDER BY code`,
    );
    expect(prices.rows).toEqual([
      { code: 'A1-1001', price: '3200000000' },
      { code: 'A1-1002', price: '3200000000' },
      { code: 'A1-1003', price: '3200000000' },
      { code: 'A1-1004', price: null },
    ]);

    // Clear outbox_events and re-run exact same import -> MUST produce 0 updates and 0 new outbox events!
    await db.pool.query('DELETE FROM outbox_events');
    const r2 = await importWorkbook(db.pool, wb, { sourceLabel: file });
    expect(r2.success).toBe(true);
    expect(r2.stats.projects).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(r2.stats.units).toMatchObject({ created: 0, updated: 0, unchanged: 4 });
    expect(r2.stats.faqs).toMatchObject({ created: 0, updated: 0, unchanged: 1 });

    const outboxAfterRerun = await db.pool.query<{ cnt: string }>(
      'SELECT count(*) AS cnt FROM outbox_events',
    );
    expect(Number(outboxAfterRerun.rows[0]?.cnt)).toBe(0);
  });

  it('--dry-run mô phỏng đầy đủ (kể cả báo đổi giá) nhưng không ghi thay đổi nào vào DB', async () => {
    const file = path.join(tmpDir, 'dry-run-price.xlsx');
    await writeSampleXlsx(file, { priceOverrides: { 'A1-1001': '3,5 tỷ' } });
    const wb = await readXlsxFile(file);

    const dry = await importWorkbook(db.pool, wb, { sourceLabel: file, dryRun: true });
    expect(dry.success).toBe(true);
    expect(dry.stats.units.updated).toBe(1);
    expect(dry.priceChanges).toEqual([
      {
        projectCode: 'sunrise-test',
        unitCode: 'A1-1001',
        oldPrice: 3_200_000_000,
        newPrice: 3_500_000_000,
      },
    ]);

    // DB must still have old price 3,200,000,000
    const cur = await db.pool.query<{ price: string }>(
      `SELECT price FROM units WHERE code = 'A1-1001'`,
    );
    expect(cur.rows[0]?.price).toBe('3200000000');
  });

  it('đổi giá 1 căn thật -> đúng 1 căn cập nhật, báo cáo Markdown ghi rõ giá cũ -> giá mới', async () => {
    const file = path.join(tmpDir, 'update-one-price.xlsx');
    await writeSampleXlsx(file, { priceOverrides: { 'A1-1001': '3.350.000.000' } });
    const wb = await readXlsxFile(file);

    const res = await importWorkbook(db.pool, wb, { sourceLabel: file });
    expect(res.success).toBe(true);
    expect(res.stats.units.updated).toBe(1);
    expect(res.stats.units.unchanged).toBe(3);

    const md = formatMarkdownReport(res);
    expect(md).toContain('3,2 tỷ đồng');
    expect(md).toContain('3,35 tỷ đồng');
    expect(md).toContain('A1-1001');
  });

  it('lỗi ở dòng 50 của sheet units -> rollback toàn bộ, không ghi bản ghi nào vào DB', async () => {
    const isolatedDb = await createTestDb();
    try {
      const file = path.join(tmpDir, 'error-row-50.xlsx');
      const extraUnits: Record<string, unknown>[] = [];
      for (let i = 1; i <= 44; i += 1) {
        extraUnits.push({ code: `A1-20${String(i).padStart(2, '0')}`, status: 'available' });
      }
      // Row 1 header + 4 base units + 44 extra = row 49; next row is row 50 with invalid status!
      extraUnits.push({ code: 'A1-BAD-50', status: 'INVALID_STATUS' });

      await writeSampleXlsx(file, { extraUnits });
      const wb = await readXlsxFile(file);
      const res = await importWorkbook(isolatedDb.pool, wb, { sourceLabel: file });

      expect(res.success).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sheet: 'units', row: 50, column: 'status' }),
        ]),
      );

      // Zero records written across all tables!
      const counts = await isolatedDb.pool.query<{ p: string; u: string }>(
        `SELECT (SELECT count(*) FROM projects) AS p, (SELECT count(*) FROM units) AS u`,
      );
      expect(Number(counts.rows[0]?.p)).toBe(0);
      expect(Number(counts.rows[0]?.u)).toBe(0);
    } finally {
      await isolatedDb.drop();
    }
  });

  it('--prune ẩn faqs & sales_policies thiếu trong file, KHÔNG bao giờ xóa/đổi trạng thái units (chỉ liệt kê)', async () => {
    const csvDir = path.join(tmpDir, 'csv-prune');
    fs.mkdirSync(csvDir, { recursive: true });
    // Only keep A1-1001 in units (omit A1-1002..1004); the old faq & policy are replaced
    fs.writeFileSync(
      path.join(csvDir, 'units.csv'),
      'project_code*,building_name,code*,floor,bedrooms,area_net_m2,price,status*\n' +
        'sunrise-test,Tòa A1,A1-1001,10,2,68.5,3350000000,reserved\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(csvDir, 'faqs.csv'),
      'project_code*,question*,answer*\nsunrise-test,Câu hỏi mới?,Trả lời mới.\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(csvDir, 'sales_policies.csv'),
      'project_code*,policy_type*,title*,content*,valid_from,valid_to\n' +
        'sunrise-test,loan,Vay mới,Nội dung mới,,\n',
      'utf8',
    );
    fs.writeFileSync(path.join(csvDir, 'amenities.csv'), 'project_code*,name*\n', 'utf8');

    const wb = await readCsvDir(csvDir);
    const res = await importWorkbook(db.pool, wb, {
      sourceLabel: csvDir,
      prune: true,
      projectCode: 'sunrise-test',
    });
    expect(res.success).toBe(true);
    expect(res.statusChanges).toEqual([
      {
        projectCode: 'sunrise-test',
        unitCode: 'A1-1001',
        oldStatus: 'available',
        newStatus: 'reserved',
      },
    ]);
    expect(res.stats.faqs.pruned).toBe(1);
    expect(res.stats.sales_policies.pruned).toBe(1);
    expect(res.missingDbUnits.map((u) => u.identifier).sort()).toEqual([
      'A1-1002',
      'A1-1003',
      'A1-1004',
    ]);
    expect(res.missingDbAmenities.map((a) => a.identifier)).toContain('Hồ bơi tầng 5');

    // Units missing from file MUST still exist and keep their status='available'
    const remaining = await db.pool.query<{ code: string; status: string }>(
      `SELECT code, status FROM units WHERE code IN ('A1-1002','A1-1003','A1-1004') ORDER BY code`,
    );
    expect(remaining.rows).toHaveLength(3);
    expect(remaining.rows.every((r) => r.status === 'available')).toBe(true);
  });

  it('file thiếu cột giữ nguyên giá/view trong DB; diện tích nhiều số lẻ nhập lại không sinh thay đổi', async () => {
    const isolatedDb = await createTestDb();
    try {
      const projects = [{ rowNumber: 2, values: { code: 'p1', name: 'P1', status: 'upcoming' } }];
      const unit = { project_code: 'p1', code: 'A1', status: 'sold', area_net_m2: '66.6666' };
      const full = {
        projects,
        units: [{ rowNumber: 2, values: { ...unit, price: '3,2 tỷ', view: 'Sông' } }],
      };
      await importWorkbook(isolatedDb.pool, full, { sourceLabel: 'full' });
      await isolatedDb.pool.query('DELETE FROM outbox_events');

      const again = await importWorkbook(isolatedDb.pool, full, { sourceLabel: 'full' });
      expect(again.stats.units).toMatchObject({ updated: 0, unchanged: 1 });

      const partial = {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1' } }],
        units: [{ rowNumber: 2, values: unit }],
      };
      const res = await importWorkbook(isolatedDb.pool, partial, { sourceLabel: 'partial' });
      expect(res.stats.projects).toMatchObject({ updated: 0, unchanged: 1 });
      expect(res.stats.units).toMatchObject({ updated: 0, unchanged: 1 });
      expect(res.warnings.some((w) => w.row === 1 && w.column.includes('price'))).toBe(true);

      const rows = await isolatedDb.pool.query('SELECT price, view, area_net_m2 FROM units');
      expect(rows.rows).toEqual([{ price: '3200000000', view: 'Sông', area_net_m2: '66.67' }]);
      const outbox = await isolatedDb.pool.query('SELECT 1 FROM outbox_events');
      expect(outbox.rows).toHaveLength(0);
    } finally {
      await isolatedDb.drop();
    }
  });

  it('--prune với sheet chỉ có tiêu đề không ẩn dữ liệu cũ mà cảnh báo', async () => {
    const isolatedDb = await createTestDb();
    try {
      const projects = [{ rowNumber: 2, values: { code: 'p1', name: 'P1' } }];
      const faqs = [{ rowNumber: 2, values: { project_code: 'p1', question: 'Q?', answer: 'A' } }];
      await importWorkbook(isolatedDb.pool, { projects, faqs }, { sourceLabel: 'seed' });

      const res = await importWorkbook(
        isolatedDb.pool,
        { projects, faqs: [] },
        { sourceLabel: 'empty', prune: true },
      );
      expect(res.stats.faqs.pruned).toBe(0);
      expect(res.warnings.some((w) => w.sheet === 'faqs' && w.value === 'p1')).toBe(true);
      const active = await isolatedDb.pool.query('SELECT 1 FROM faqs WHERE is_active');
      expect(active.rows).toHaveLength(1);
    } finally {
      await isolatedDb.drop();
    }
  });

  it('template generator & du-an-mau.xlsx (khớp seed T01) nạp sạch qua CLI với đúng mã thoát 0/1/2 và xuất --report', async () => {
    const isolatedDb = await createTestDb();
    try {
      const tplPath = path.join(tmpDir, 'template.xlsx');
      await generateTemplateWorkbook(tplPath);
      expect(fs.existsSync(tplPath)).toBe(true);

      const samplePath = path.join(tmpDir, 'du-an-mau.xlsx');
      await generateSampleSeedWorkbook(samplePath);
      const reportPath = path.join(tmpDir, 'report.md');

      const exitOk = await runImportCli([samplePath, '--report', reportPath], {
        DATABASE_URL_ADMIN: isolatedDb.adminUrl,
      });
      expect(exitOk).toBe(0);
      expect(fs.existsSync(reportPath)).toBe(true);
      const reportText = fs.readFileSync(reportPath, 'utf8');
      expect(reportText).toContain('THÀNH CÔNG');

      const counts = await isolatedDb.pool.query<{ u: string; a: string; p: string; f: string }>(`
        SELECT
          (SELECT count(*) FROM units) AS u,
          (SELECT count(*) FROM amenities) AS a,
          (SELECT count(*) FROM sales_policies) AS p,
          (SELECT count(*) FROM faqs) AS f
      `);
      expect(Number(counts.rows[0]?.u)).toBe(40);
      expect(Number(counts.rows[0]?.a)).toBe(15);
      expect(Number(counts.rows[0]?.p)).toBe(5);
      expect(Number(counts.rows[0]?.f)).toBe(20);

      // Missing file -> system error exit code 2
      const exitSys = await runImportCli([path.join(tmpDir, 'does-not-exist.xlsx')], {
        DATABASE_URL_ADMIN: isolatedDb.adminUrl,
      });
      expect(exitSys).toBe(2);
    } finally {
      await isolatedDb.drop();
    }
  }, 20_000);

  it('hiệu năng: nạp 5.000 căn hộ < 30 giây', async () => {
    const perfDb = await createTestDb();
    try {
      const wb = {
        projects: [
          { rowNumber: 2, values: { code: 'perf-prj', name: 'Perf Project', status: 'selling' } },
        ],
        buildings: [{ rowNumber: 2, values: { project_code: 'perf-prj', name: 'Tòa P1' } }],
        units: Array.from({ length: 5_000 }, (_, i) => ({
          rowNumber: i + 2,
          values: {
            project_code: 'perf-prj',
            building_name: 'Tòa P1',
            code: `P1-${String(i + 1).padStart(5, '0')}`,
            floor: String((i % 40) + 1),
            bedrooms: String((i % 3) + 1),
            area_net_m2: '68.5',
            price: String(2_500_000_000 + (i % 20) * 100_000_000),
            price_per_m2: '45000000',
            status: 'available',
          },
        })),
      };

      const start = Date.now();
      const res = await importWorkbook(perfDb.pool, wb, { sourceLabel: 'perf-5000-units' });
      const elapsedMs = Date.now() - start;

      expect(res.success).toBe(true);
      expect(res.stats.units.created).toBe(5_000);
      expect(elapsedMs).toBeLessThan(30_000);
    } finally {
      await perfDb.drop();
    }
  }, 35_000);
});
