import { describe, expect, it, vi } from 'vitest';
import { AppError, type RetrievalService, type UnitRow } from '@app/shared-types';
import {
  clampSearchTextLimit,
  escapeIlikePattern,
  evaluateRetrieval,
  formatUtcDateIso,
  mapAmenityRow,
  mapPolicyRow,
  mapProjectInfo,
  mapRetrievedChunk,
  mapUnitRow,
  normalizeQueryText,
  normalizeUnitCode,
  parsePgInt,
  parsePgNumeric,
  resolveMinSimilarity,
  sanitizeUnitSearchFilter,
  ToolRunner,
  validateAndFormatVector,
  validateProjectIds,
  type ToolRetrievalService,
} from './index';

const PROJ_A = '11111111-1111-4111-8111-111111111111';
const PROJ_B = '22222222-2222-4222-8222-222222222222';
const PROJ_OUTSIDE = '99999999-9999-4999-8999-999999999999';
const BUILDING_A1 = '33333333-3333-4333-8333-333333333333';
const UNIT_ID_1 = '44444444-4444-4444-8444-444444444444';

function makeUnitRow(overrides: Partial<UnitRow> = {}): UnitRow {
  return {
    id: UNIT_ID_1,
    projectId: PROJ_A,
    code: 'A1-1205',
    buildingName: 'Tòa A1',
    floor: 12,
    unitType: '2PN',
    bedrooms: 2,
    bathrooms: 2,
    areaGrossM2: 74,
    areaNetM2: 68,
    direction: 'Đông Nam',
    view: 'Sông',
    price: 3_200_000_000,
    pricePerM2: 47_058_824,
    priceNote: 'Đã gồm VAT',
    status: 'available',
    ...overrides,
  };
}

describe('Retrieval validators & mappers', () => {
  it('validateProjectIds từ chối mảng rỗng, > 20 phần tử, hoặc UUID sai', () => {
    expect(() => validateProjectIds([])).toThrow(AppError);
    const tooMany = Array.from(
      { length: 21 },
      (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
    );
    expect(() => validateProjectIds(tooMany)).toThrow(AppError);
    expect(() => validateProjectIds(['not-a-uuid'])).toThrow(AppError);
    expect(validateProjectIds([PROJ_A, PROJ_A.toUpperCase()])).toEqual([PROJ_A]);
  });

  it('validateAndFormatVector kiểm tra đúng 768 chiều, số hữu hạn và làm tròn 6 chữ số', () => {
    expect(() => validateAndFormatVector([0.1, 0.2])).toThrow(/768/);
    const withNaN = Array.from({ length: 768 }, () => 0);
    withNaN[10] = Number.NaN;
    expect(() => validateAndFormatVector(withNaN)).toThrow(/số hữu hạn/);

    const vec = Array.from({ length: 768 }, (_, i) =>
      i === 0 ? 0.123456789 : i === 1 ? -0.0000001 : 0,
    );
    const formatted = validateAndFormatVector(vec);
    expect(formatted.startsWith('[0.123457,0,0,')).toBe(true);
    expect(formatted.endsWith(',0]')).toBe(true);
  });

  it('normalizeQueryText loại ký tự điều khiển, gọn khoảng trắng và cắt <= 300 ký tự', () => {
    const raw = `  Hồ bơi\u0000\u0007 tầng 5 \t\n ${'a'.repeat(400)}`;
    const out = normalizeQueryText(raw);
    expect(out.length).toBe(300);
    expect(out.startsWith('Hồ bơi tầng 5 a')).toBe(true);
    expect(out).not.toContain('\u0000');
  });

  it('clampSearchTextLimit mặc định 8, kẹp trong [1, 12]', () => {
    expect(clampSearchTextLimit(undefined)).toBe(8);
    expect(clampSearchTextLimit(0)).toBe(1);
    expect(clampSearchTextLimit(99)).toBe(12);
    expect(clampSearchTextLimit(5.9)).toBe(5);
  });

  it('escapeIlikePattern thoát %, _ và \\', () => {
    expect(escapeIlikePattern('Đông_Nam%\\100')).toBe('Đông\\_Nam\\%\\\\100');
  });

  it('normalizeUnitCode chuẩn hóa hoa/thường, bỏ khoảng trắng và dấu gạch lạ', () => {
    expect(normalizeUnitCode('a1 1205')).toBe('A11205');
    expect(normalizeUnitCode('A1-1205')).toBe('A11205');
    expect(normalizeUnitCode('  a1—1205_ ')).toBe('A11205');
    expect(normalizeUnitCode('Đ1.0501')).toBe('D10501');
  });

  it('sanitizeUnitSearchFilter kẹp khoảng hợp lệ và ném AppError khi min > max', () => {
    const clamped = sanitizeUnitSearchFilter({
      projectIds: [PROJ_A],
      minPrice: -500,
      maxPrice: 999_000_000_000,
      bedrooms: 25,
      minArea: -10,
      maxArea: 5000,
      direction: 'đông_nam%',
      buildingId: BUILDING_A1,
      limit: 50,
    });
    expect(clamped).toEqual({
      projectIds: [PROJ_A],
      minPrice: 0,
      maxPrice: 100_000_000_000,
      bedrooms: 10,
      minArea: 0,
      maxArea: 1_000,
      direction: 'đông\\_nam\\%',
      buildingId: BUILDING_A1,
      limit: 10,
    });

    expect(() =>
      sanitizeUnitSearchFilter({
        projectIds: [PROJ_A],
        minPrice: 5_000_000_000,
        maxPrice: 3_000_000_000,
      }),
    ).toThrow(AppError);

    expect(() =>
      sanitizeUnitSearchFilter({
        projectIds: [PROJ_A],
        minArea: 120,
        maxArea: 60,
      }),
    ).toThrow(AppError);
  });

  it('ánh xạ snake_case -> camelCase và chuyển numeric chuỗi -> number', () => {
    expect(parsePgNumeric('3200000000')).toBe(3_200_000_000);
    expect(parsePgNumeric(null)).toBeNull();
    expect(parsePgInt('12')).toBe(12);
    expect(formatUtcDateIso(new Date('2026-12-26T15:00:00Z'))).toBe('2026-12-26');

    const unit = mapUnitRow({
      id: UNIT_ID_1,
      project_id: PROJ_A,
      code: 'A1-1205',
      building_name: 'Tòa A1',
      floor: '12',
      unit_type: '2PN',
      bedrooms: '2',
      bathrooms: '2',
      area_gross_m2: '74.00',
      area_net_m2: '68.50',
      direction: 'Đông Nam',
      view: 'Sông',
      price: '3200000000',
      price_per_m2: '47058824',
      price_note: 'Đã gồm VAT',
      status: 'available',
    });
    expect(typeof unit.price).toBe('number');
    expect(unit.price).toBe(3_200_000_000);
    expect(unit.areaNetM2).toBe(68.5);
    expect(unit.bedrooms).toBe(2);

    const amenity = mapAmenityRow({
      id: UNIT_ID_1,
      category: 'thể thao',
      name: 'Hồ bơi',
      description: 'Dài 50m',
      is_internal: true,
      distance_km: '1.80',
      travel_min: '6',
    });
    expect(typeof amenity.distanceKm).toBe('number');
    expect(amenity.distanceKm).toBe(1.8);
    expect(amenity.travelMin).toBe(6);

    const project = mapProjectInfo({
      id: PROJ_A,
      code: 'SR',
      name: 'Sunrise',
      developer: null,
      project_type: null,
      address: null,
      district: null,
      city: null,
      handover_date: new Date('2027-12-31T00:00:00Z'),
      legal_status: null,
      description: null,
      highlights: ['A', '', 123, 'B'],
      status: 'selling',
    });
    expect(project.highlights).toEqual(['A', 'B']);
    expect(project.handoverDate).toBe('2027-12-31');

    const policy = mapPolicyRow({
      id: UNIT_ID_1,
      policy_type: 'loan',
      title: 'Vay',
      content: '70%',
      valid_from: '2026-01-01',
      valid_to: null,
    });
    expect(policy.validFrom).toBe('2026-01-01');
    expect(policy.validTo).toBeNull();

    const chunk = mapRetrievedChunk({
      id: UNIT_ID_1,
      source_type: 'faq',
      source_id: PROJ_A,
      title: 'Hồ bơi',
      content: 'Nội dung',
      metadata: null,
      similarity: '1.05',
      score: '0.032',
    });
    expect(chunk.similarity).toBe(1);
    expect(chunk.metadata).toEqual({});
  });
});

describe('evaluateRetrieval threshold boundaries', () => {
  it('xử lý các biên: rỗng, bằng ngưỡng, dưới ngưỡng, ghi đè theo site và env', () => {
    expect(evaluateRetrieval([], { minSimilarity: 0.55 })).toEqual({
      enough: false,
      topSimilarity: null,
      threshold: 0.55,
      reason: 'empty',
    });

    expect(evaluateRetrieval([{ similarity: 0.55 }], { minSimilarity: 0.55 })).toEqual({
      enough: true,
      topSimilarity: 0.55,
      threshold: 0.55,
      reason: 'ok',
    });

    expect(
      evaluateRetrieval([{ similarity: 0.549 }, { similarity: 0.4 }], { minSimilarity: 0.55 }),
    ).toEqual({
      enough: false,
      topSimilarity: 0.549,
      threshold: 0.55,
      reason: 'below_threshold',
    });

    // Site handoff_config overrides env and default
    expect(
      resolveMinSimilarity({
        siteHandoffConfig: { min_similarity: 0.62 },
        minSimilarity: 0.5,
        env: { RETRIEVAL_MIN_SIMILARITY: '0.45' },
      }),
    ).toBe(0.62);

    // Env overrides constant when site override missing/invalid
    expect(
      resolveMinSimilarity({
        siteHandoffConfig: { min_similarity: 'invalid' },
        env: { RETRIEVAL_MIN_SIMILARITY: '0.6' },
      }),
    ).toBe(0.6);

    // Falls back to 0.55 constant
    expect(resolveMinSimilarity({ env: {} })).toBe(0.55);
  });
});

describe('ToolRunner & 5 LLM tools (unit & security)', () => {
  function createMockRetrieval(): ToolRetrievalService {
    const svc: RetrievalService & {
      countUnits: ReturnType<typeof vi.fn>;
      findUnitsByCode: ReturnType<typeof vi.fn>;
      findBuildings: ReturnType<typeof vi.fn>;
    } = {
      searchText: vi.fn().mockResolvedValue([]),
      searchUnits: vi.fn().mockResolvedValue([makeUnitRow()]),
      countUnits: vi.fn().mockResolvedValue(1),
      getUnitByCode: vi.fn().mockResolvedValue(makeUnitRow({ status: 'sold' })),
      findUnitsByCode: vi.fn().mockResolvedValue([makeUnitRow({ status: 'sold' })]),
      getUnitsByIds: vi.fn().mockResolvedValue([makeUnitRow()]),
      getProjectInfo: vi.fn().mockResolvedValue({
        id: PROJ_A,
        code: 'SR',
        name: 'Sunrise Riverside',
        developer: 'Ánh Dương',
        projectType: 'Chung cư',
        address: '88 Đường Ven Sông',
        district: 'Quận 7',
        city: 'TP. HCM',
        handoverDate: '2027-12-31',
        legalStatus: '1/500',
        description: 'Mô tả',
        highlights: ['Hồ bơi'],
        status: 'selling',
      }),
      listAmenities: vi.fn().mockResolvedValue([
        {
          id: '55555555-5555-4555-8555-555555555555',
          category: 'thể thao',
          name: 'Hồ bơi',
          description: 'Tầng 5',
          isInternal: true,
          distanceKm: 0,
          travelMin: 1,
        },
      ]),
      getActivePolicies: vi.fn().mockResolvedValue([
        {
          id: '66666666-6666-4666-8666-666666666666',
          policyType: 'loan',
          title: 'Hỗ trợ vay',
          content: 'Vay 70%',
          validFrom: '2026-01-01',
          validTo: '2027-06-30',
        },
      ]),
      findBuildings: vi
        .fn()
        .mockResolvedValue([{ id: BUILDING_A1, projectId: PROJ_A, name: 'Tòa A1' }]),
    };
    return svc;
  }

  it('đăng ký đủ 5 công cụ với ToolDef hợp lệ', () => {
    const runner = new ToolRunner();
    const defs = runner.getToolDefs();
    expect(defs.map((d) => d.name).sort()).toEqual([
      'get_project_info',
      'get_sales_policy',
      'get_unit',
      'list_amenities',
      'search_units',
    ]);
    for (const d of defs) {
      expect(d.description.length).toBeGreaterThan(20);
      expect(d.parameters['type']).toBe('object');
    }
  });

  it('search_units ép kiểu số dạng chuỗi hợp lệ và từ chối giá trị vô nghĩa / min > max', async () => {
    const retrieval = createMockRetrieval();
    const runner = new ToolRunner();
    const ctx = { projectIds: [PROJ_A], retrieval };

    const okRes = await runner.run(
      'search_units',
      { bedrooms: '2', max_price: '3500000000', building: 'Tòa A1', limit: '3' },
      ctx,
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.sourceIds).toEqual([UNIT_ID_1]);
    }
    expect(retrieval.searchUnits).toHaveBeenCalledWith(
      expect.objectContaining({
        projectIds: [PROJ_A],
        bedrooms: 2,
        maxPrice: 3_500_000_000,
        buildingId: BUILDING_A1,
        limit: 3,
      }),
    );

    // Reject nonsense string like "2 phòng"
    const badBeds = await runner.run('search_units', { bedrooms: '2 phòng' }, ctx);
    expect(badBeds.ok).toBe(false);

    // Reject min_price > max_price
    const badRange = await runner.run(
      'search_units',
      { min_price: 4_000_000_000, max_price: 2_000_000_000 },
      ctx,
    );
    expect(badRange.ok).toBe(false);
    if (!badRange.ok) {
      expect(badRange.error).toContain('min_price');
    }
  });

  it('từ chối project_id nằm ngoài phạm vi site trên cả 5 công cụ', async () => {
    const retrieval = createMockRetrieval();
    const runner = new ToolRunner();
    const ctx = { projectIds: [PROJ_A], retrieval };

    const calls: [string, Record<string, unknown>][] = [
      ['search_units', { project_id: PROJ_OUTSIDE, bedrooms: 2 }],
      ['get_unit', { project_id: PROJ_OUTSIDE, code: 'A1-1205' }],
      ['get_project_info', { project_id: PROJ_OUTSIDE }],
      ['list_amenities', { project_id: PROJ_OUTSIDE }],
      ['get_sales_policy', { project_id: PROJ_OUTSIDE }],
    ];

    for (const [name, args] of calls) {
      const res = await runner.run(name, args, ctx);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('không thuộc phạm vi');
      }
    }
    expect(retrieval.searchUnits).not.toHaveBeenCalled();
    expect(retrieval.findUnitsByCode).not.toHaveBeenCalled();
    expect(retrieval.getUnitByCode).not.toHaveBeenCalled();
    expect(retrieval.getProjectInfo).not.toHaveBeenCalled();
    expect(retrieval.listAmenities).not.toHaveBeenCalled();
    expect(retrieval.getActivePolicies).not.toHaveBeenCalled();
  });

  it('site có 1 dự án cho phép bỏ qua project_id; site có nhiều dự án yêu cầu chỉ rõ project_id', async () => {
    const retrieval = createMockRetrieval();
    const runner = new ToolRunner();

    const single = await runner.run('get_project_info', {}, { projectIds: [PROJ_A], retrieval });
    expect(single.ok).toBe(true);
    if (single.ok) {
      expect(single.sourceIds).toEqual([PROJ_A]);
    }

    const multi = await runner.run(
      'get_project_info',
      {},
      { projectIds: [PROJ_A, PROJ_B], retrieval },
    );
    expect(multi.ok).toBe(false);
  });

  it('xử lý lỗi tham số thiếu, sai kiểu, tên công cụ lạ, và tín hiệu hủy AbortSignal', async () => {
    const retrieval = createMockRetrieval();
    const runner = new ToolRunner();
    const ctx = { projectIds: [PROJ_A], retrieval };

    const missingCode = await runner.run('get_unit', {}, ctx);
    expect(missingCode.ok).toBe(false);

    const badPolicyType = await runner.run('get_sales_policy', { policy_type: 'unknown' }, ctx);
    expect(badPolicyType.ok).toBe(false);

    const unknownTool = await runner.run('drop_database', {}, ctx);
    expect(unknownTool.ok).toBe(false);

    const nonObj = await runner.run('get_project_info', 'raw-string', ctx);
    expect(nonObj.ok).toBe(false);

    const ac = new AbortController();
    ac.abort();
    const aborted = await runner.run('get_project_info', {}, { ...ctx, signal: ac.signal });
    expect(aborted.ok).toBe(false);
  });

  it('list_amenities và get_sales_policy ép kiểu boolean/enum và trả về sourceIds', async () => {
    const retrieval = createMockRetrieval();
    const runner = new ToolRunner();
    const ctx = { projectIds: [PROJ_A], retrieval };

    const amenitiesRes = await runner.run(
      'list_amenities',
      { category: 'thể thao', internal: 'true' },
      ctx,
    );
    expect(amenitiesRes.ok).toBe(true);
    if (amenitiesRes.ok) {
      expect(amenitiesRes.sourceIds).toEqual(['55555555-5555-4555-8555-555555555555']);
    }
    expect(retrieval.listAmenities).toHaveBeenCalledWith(PROJ_A, {
      category: 'thể thao',
      internal: true,
    });

    const policyRes = await runner.run('get_sales_policy', { policy_type: 'LOAN' }, ctx);
    expect(policyRes.ok).toBe(true);
    if (policyRes.ok) {
      expect(policyRes.sourceIds).toEqual(['66666666-6666-4666-8666-666666666666']);
    }
  });
});
