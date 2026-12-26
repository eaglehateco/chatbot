import { describe, expect, it } from 'vitest';
import type ExcelJS from 'exceljs';
import {
  EMPTY_FORMULA_RESULT,
  extractRawCellString,
  normalizeHeader,
  parseCsvContent,
} from './reader';
import {
  parseBooleanVN,
  parseDateCell,
  parseIntRangeCell,
  parseMoneyCell,
  parsePositiveDecimalCell,
  validateWorkbook,
  type ExistingDbContext,
} from './validator';
import { parseCliArgs } from './cli';

const EMPTY_DB: ExistingDbContext = {
  projectCodes: new Set(),
  buildingsByProject: new Map(),
};

describe('reader & parser helpers', () => {
  it('normalizeHeader bỏ dấu *, khoảng trắng thừa và không phân biệt hoa/thường', () => {
    expect(normalizeHeader('  Code* ')).toBe('code');
    expect(normalizeHeader('Project Code*')).toBe('project_code');
    expect(normalizeHeader('  STATUS*  ')).toBe('status');
    expect(normalizeHeader('Area\u00A0Net\u00A0M2')).toBe('area_net_m2');
  });

  it('parseCsvContent hỗ trợ UTF-8 BOM, dấu phẩy trong ngoặc kép và dấu nháy đôi escape', () => {
    const csv = '\uFEFFcode*,name*,description\r\n"p-1","Dự án A","Có ""hồ bơi"", công viên"\r\n';
    const rows = parseCsvContent(csv);
    expect(rows).toEqual([
      ['code*', 'name*', 'description'],
      ['p-1', 'Dự án A', 'Có "hồ bơi", công viên'],
    ]);
  });

  it('parseMoneyCell hiểu 3,2 tỷ, 3.200.000.000, 3200000000, 3 200 000 000 và giữ trống là null', () => {
    expect(parseMoneyCell('')).toEqual({ ok: true, value: null });
    expect(parseMoneyCell('   ')).toEqual({ ok: true, value: null });
    expect(parseMoneyCell('0')).toEqual({ ok: true, value: 0 });
    expect(parseMoneyCell('3,2 tỷ')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('3.200.000.000')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('3200000000')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('3 200 000 000')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('850 triệu')).toEqual({ ok: true, value: 850_000_000 });
    expect(parseMoneyCell('-100').ok).toBe(false);
    expect(parseMoneyCell('giá thỏa thuận').ok).toBe(false);
    expect(parseMoneyCell('3 tỷ 200 triệu')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('3,205 tỷ')).toEqual({ ok: true, value: 3_205_000_000 });
    expect(parseMoneyCell('3,200,000,000 VND')).toEqual({ ok: true, value: 3_200_000_000 });
    expect(parseMoneyCell('3,2 tỷ đồng/căn')).toEqual({ ok: true, value: 3_200_000_000 });
  });

  it.each(['60 triệu/m2', '3-3,5 tỷ', 'từ 3 tỷ', '3.205 tỷ', '3,2 tỷ (chưa VAT)', '3.200,000'])(
    'parseMoneyCell từ chối thay vì đoán: "%s"',
    (raw) => {
      expect(parseMoneyCell(raw).ok).toBe(false);
    },
  );

  it('parseMoneyCell chỉ nhận đơn giá /m2 ở cột price_per_m2', () => {
    expect(parseMoneyCell('60 triệu/m2', { perM2: true })).toEqual({ ok: true, value: 60_000_000 });
  });

  it('parsePositiveDecimalCell: phần nghìn, giá trị mơ hồ, làm tròn 2 số lẻ và giới hạn', () => {
    const land = { dotThousands: true };
    expect(parsePositiveDecimalCell('25.000', false, land)).toEqual({ ok: true, value: 25_000 });
    expect(parsePositiveDecimalCell('25.000 m2', false, land)).toEqual({ ok: true, value: 25_000 });
    expect(parsePositiveDecimalCell('25.000,5', false, land)).toEqual({
      ok: true,
      value: 25_000.5,
    });
    expect(parsePositiveDecimalCell('1.200').ok).toBe(false);
    expect(parsePositiveDecimalCell('25,000', false, land).ok).toBe(false);
    expect(parsePositiveDecimalCell('66.6666')).toEqual({ ok: true, value: 66.67 });
    expect(parsePositiveDecimalCell('12345678').ok).toBe(false);
  });

  it('extractRawCellString giữ lỗi công thức và phân biệt số thập phân với phần nghìn', () => {
    const read = (value: unknown) => extractRawCellString({ value } as ExcelJS.Cell);
    expect(read({ formula: 'A1', result: { error: '#REF!' } })).toBe('#REF!');
    expect(read({ error: '#N/A' })).toBe('#N/A');
    expect(read({ formula: 'A1' })).toBe(EMPTY_FORMULA_RESULT);
    expect(read({ formula: 'A1', result: 0 })).toBe('0');
    expect(read(68.125)).toBe('68.1250');
    expect(parsePositiveDecimalCell(read(68.125))).toEqual({ ok: true, value: 68.13 });
  });

  it('parseDateCell hiểu dd/mm/yyyy, yyyy-mm-dd và số serial Excel, từ chối ngày sai lịch', () => {
    expect(parseDateCell('')).toEqual({ ok: true, value: null });
    expect(parseDateCell('31/12/2027')).toEqual({ ok: true, value: '2027-12-31' });
    expect(parseDateCell('2027-12-31')).toEqual({ ok: true, value: '2027-12-31' });
    expect(parseDateCell('46752')).toEqual({ ok: true, value: '2027-12-31' });
    expect(parseDateCell('2027').ok).toBe(false);
    expect(parseDateCell('10000').ok).toBe(false);
    expect(parseDateCell('30/02/2026').ok).toBe(false);
    expect(parseDateCell('not-a-date').ok).toBe(false);
  });

  it('parseBooleanVN, parsePositiveDecimalCell, parseIntRangeCell', () => {
    expect(parseBooleanVN('1', false)).toEqual({ ok: true, value: true });
    expect(parseBooleanVN('có', false)).toEqual({ ok: true, value: true });
    expect(parseBooleanVN('KHÔNG', true)).toEqual({ ok: true, value: false });
    expect(parseBooleanVN('false', true)).toEqual({ ok: true, value: false });
    expect(parseBooleanVN('maybe', true).ok).toBe(false);

    expect(parsePositiveDecimalCell('68,5')).toEqual({ ok: true, value: 68.5 });
    expect(parsePositiveDecimalCell('68,5 m²')).toEqual({ ok: true, value: 68.5 });
    expect(parsePositiveDecimalCell('0', false).ok).toBe(false);
    expect(parsePositiveDecimalCell('0', true)).toEqual({ ok: true, value: 0 });

    expect(parseIntRangeCell('-2', -5, 120)).toEqual({ ok: true, value: -2 });
    expect(parseIntRangeCell('121', -5, 120).ok).toBe(false);
  });

  it('parseCliArgs phân tích đúng cờ và báo lỗi khi thiếu/sai tham số', () => {
    expect(
      parseCliArgs(['a.xlsx', '--dry-run', '--prune', '--project', 'p1', '--report', 'out.md']),
    ).toEqual({
      xlsxPath: 'a.xlsx',
      dryRun: true,
      prune: true,
      projectCode: 'p1',
      reportPath: 'out.md',
    });
    expect(() => parseCliArgs([])).toThrow();
    expect(() => parseCliArgs(['a.xlsx', '--csv-dir', 'dir'])).toThrow();
    expect(() => parseCliArgs(['a.xlsx', '--unknown'])).toThrow();
  });
});

describe('validateWorkbook: mỗi quy tắc ở mục 4.2 báo đúng sheet/dòng/cột', () => {
  it('báo lỗi khi thiếu sheet projects và DB chưa có dự án nào', () => {
    const res = validateWorkbook(
      {
        units: [
          { rowNumber: 2, values: { project_code: 'p1', code: 'A1-01', status: 'available' } },
        ],
      },
      EMPTY_DB,
    );
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.sheet === 'projects')).toBe(true);
    expect(
      res.errors.some((e) => e.sheet === 'units' && e.row === 2 && e.column === 'project_code'),
    ).toBe(true);
  });

  it('báo lỗi projects: mã sai ký tự, trùng mã, thiếu tên, status sai', () => {
    const res = validateWorkbook(
      {
        projects: [
          { rowNumber: 2, values: { code: 'p-1', name: 'Dự án 1', status: 'selling' } },
          { rowNumber: 3, values: { code: 'p-1', name: '', status: 'bad_status' } },
          { rowNumber: 4, values: { code: 'mã lỗi!', name: 'Dự án 2', status: 'selling' } },
        ],
      },
      EMPTY_DB,
    );
    expect(res.valid).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'projects', row: 3, column: 'code' }),
        expect.objectContaining({ sheet: 'projects', row: 3, column: 'name' }),
        expect.objectContaining({ sheet: 'projects', row: 3, column: 'status' }),
        expect.objectContaining({ sheet: 'projects', row: 4, column: 'code' }),
      ]),
    );
  });

  it('báo lỗi trùng khóa ở amenities, sales_policies, faqs', () => {
    const amenity = { project_code: 'p1', name: 'Gym' };
    const policy = { project_code: 'p1', policy_type: 'loan', title: 'Vay', content: 'x' };
    const faq = { project_code: 'p1', question: 'Q?', answer: 'A' };
    const twice = (values: Record<string, string>) => [
      { rowNumber: 2, values },
      { rowNumber: 3, values },
    ];
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1' } }],
        amenities: twice(amenity),
        sales_policies: twice(policy),
        faqs: twice(faq),
      },
      EMPTY_DB,
    );
    expect(res.errors.map((e) => [e.sheet, e.row, e.column])).toEqual([
      ['amenities', 3, 'name'],
      ['sales_policies', 3, 'title'],
      ['faqs', 3, 'question'],
    ]);
  });

  it('ô lỗi công thức báo đúng một lỗi; cảnh báo cột thiếu, cột lạ và giá thấp bất thường', () => {
    const base = { project_code: 'p1', status: 'sold', gia: '' };
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1' } }],
        units: [
          { rowNumber: 2, values: { ...base, code: 'A1', price: '#REF!' } },
          { rowNumber: 3, values: { ...base, code: 'A2', price: EMPTY_FORMULA_RESULT } },
          { rowNumber: 4, values: { ...base, code: 'A3', price: '3.200' } },
        ],
      },
      EMPTY_DB,
    );
    expect(res.errors.map((e) => [e.row, e.column])).toEqual([
      [2, 'price'],
      [3, 'price'],
    ]);
    const unitWarnings = res.warnings.filter((w) => w.sheet === 'units');
    expect(unitWarnings.some((w) => w.row === 1 && w.column === 'gia')).toBe(true);
    expect(unitWarnings.some((w) => w.row === 1 && w.column.includes('view'))).toBe(true);
    expect(unitWarnings.some((w) => w.row === 4 && w.column === 'price')).toBe(true);
  });

  it('--project vẫn báo lỗi dòng thiếu project_code, chỉ bỏ qua dòng của dự án khác', () => {
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1' } }],
        units: [
          { rowNumber: 2, values: { project_code: '', code: 'A1', status: 'available' } },
          { rowNumber: 3, values: { project_code: 'p2', code: 'A1', status: 'bad' } },
        ],
      },
      EMPTY_DB,
      { projectFilter: 'p1' },
    );
    expect(res.errors.map((e) => [e.sheet, e.row, e.column])).toEqual([
      ['units', 2, 'project_code'],
    ]);
  });

  it('báo lỗi buildings: trùng tên tòa trong cùng project & project_code không tồn tại', () => {
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1', status: 'selling' } }],
        buildings: [
          { rowNumber: 2, values: { project_code: 'p1', name: 'Tòa A1' } },
          { rowNumber: 3, values: { project_code: 'p1', name: 'Tòa A1' } },
          { rowNumber: 4, values: { project_code: 'missing', name: 'Tòa B1' } },
        ],
      },
      EMPTY_DB,
    );
    expect(res.valid).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'buildings', row: 3, column: 'name' }),
        expect.objectContaining({ sheet: 'buildings', row: 4, column: 'project_code' }),
      ]),
    );
  });

  it('báo lỗi units: trùng code, sai status, giá âm, bedrooms/floor ngoài khoảng, tòa không khớp; cảnh báo area_net > area_gross & price_per_m2 trống', () => {
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1', status: 'selling' } }],
        buildings: [{ rowNumber: 2, values: { project_code: 'p1', name: 'Tòa A1' } }],
        units: [
          {
            rowNumber: 2,
            values: {
              project_code: 'p1',
              building_name: 'Tòa A1',
              code: 'A1-01',
              floor: '10',
              bedrooms: '2',
              bathrooms: '2',
              area_gross_m2: '65',
              area_net_m2: '70', // cảnh báo > gross
              price: '3,2 tỷ',
              price_per_m2: '', // cảnh báo không tự tính
              status: 'available',
            },
          },
          {
            rowNumber: 3,
            values: {
              project_code: 'p1',
              building_name: 'Tòa Sai',
              code: 'A1-01', // trùng
              floor: '200', // > 120
              bedrooms: '12', // > 10
              price: '-500', // âm
              status: 'unknown', // sai status
            },
          },
        ],
      },
      EMPTY_DB,
    );

    expect(res.valid).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'units', row: 3, column: 'building_name' }),
        expect.objectContaining({ sheet: 'units', row: 3, column: 'code' }),
        expect.objectContaining({ sheet: 'units', row: 3, column: 'floor' }),
        expect.objectContaining({ sheet: 'units', row: 3, column: 'bedrooms' }),
        expect.objectContaining({ sheet: 'units', row: 3, column: 'price' }),
        expect.objectContaining({ sheet: 'units', row: 3, column: 'status' }),
      ]),
    );

    // Row 2 warnings: area_net > area_gross AND price_per_m2 empty (kept null, not computed)
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'units', row: 2, column: 'area_net_m2' }),
        expect.objectContaining({ sheet: 'units', row: 2, column: 'price_per_m2' }),
      ]),
    );
    expect(res.data.units[0]?.price_per_m2).toBeNull();
  });

  it('báo lỗi amenities, sales_policies (valid_to < valid_from), faqs; cảnh báo chính sách hết hạn và FAQ trùng không dấu', () => {
    const res = validateWorkbook(
      {
        projects: [{ rowNumber: 2, values: { code: 'p1', name: 'P1', status: 'selling' } }],
        amenities: [
          {
            rowNumber: 2,
            values: { project_code: 'p1', name: '', is_internal: 'sai', distance_km: '-1' },
          },
        ],
        sales_policies: [
          {
            rowNumber: 2,
            values: {
              project_code: 'p1',
              policy_type: 'bad',
              title: 'CS 1',
              content: 'ND 1',
              valid_from: '2027-06-01',
              valid_to: '2027-01-01',
            },
          },
          {
            rowNumber: 3,
            values: {
              project_code: 'p1',
              policy_type: 'discount',
              title: 'CS hết hạn',
              content: 'ND 2',
              valid_from: '2024-01-01',
              valid_to: '2024-12-31',
            },
          },
        ],
        faqs: [
          {
            rowNumber: 2,
            values: { project_code: 'p1', question: 'Có hồ bơi không?', answer: 'Có.' },
          },
          {
            rowNumber: 3,
            values: { project_code: 'p1', question: 'co ho boi khong?', answer: 'Có ạ.' },
          },
          { rowNumber: 4, values: { project_code: 'p1', question: 'Thiếu đáp án', answer: '' } },
        ],
      },
      EMPTY_DB,
      { today: new Date('2026-12-26T00:00:00Z') },
    );

    expect(res.valid).toBe(false);
    expect(res.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'amenities', row: 2, column: 'name' }),
        expect.objectContaining({ sheet: 'amenities', row: 2, column: 'is_internal' }),
        expect.objectContaining({ sheet: 'amenities', row: 2, column: 'distance_km' }),
        expect.objectContaining({ sheet: 'sales_policies', row: 2, column: 'policy_type' }),
        expect.objectContaining({ sheet: 'sales_policies', row: 2, column: 'valid_to' }),
        expect.objectContaining({ sheet: 'faqs', row: 4, column: 'answer' }),
      ]),
    );
    expect(res.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sheet: 'sales_policies', row: 3, column: 'valid_to' }),
        expect.objectContaining({ sheet: 'faqs', row: 3, column: 'question' }),
      ]),
    );
  });
});
