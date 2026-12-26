import { z } from 'zod';
import {
  AppError,
  type AmenityRow,
  type PolicyRow,
  type ProjectInfo,
  type UnitRow,
} from '@app/shared-types';
import {
  MAX_AREA_M2,
  MAX_BEDROOMS,
  MAX_UNIT_LIMIT,
  MAX_UNIT_PRICE_VND,
  MIN_AREA_M2,
  MIN_BEDROOMS,
  MIN_UNIT_LIMIT,
} from '../validators';
import type { ExecutableTool, ToolExecutionContext } from './types';

const MAX_AMBIGUOUS_CANDIDATES = 5;
const NUMERIC_STRING_REGEX = /^-?\d+(?:\.\d+)?$/;

/**
 * Strict number coercion for LLM tool args: accepts finite numbers or clean numeric strings
 * (e.g. "2", "3200000000", "68.5") and rejects nonsense ("", "2 PN", true, [], {}).
 */
function strictOptionalNumber(opts: { integer?: boolean; min?: number; max?: number } = {}) {
  let numSchema = z.number().finite();
  if (opts.integer) {
    numSchema = numSchema.int();
  }
  if (opts.min !== undefined) {
    numSchema = numSchema.min(opts.min);
  }
  if (opts.max !== undefined) {
    numSchema = numSchema.max(opts.max);
  }

  return z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'number') return val;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length === 0) return undefined;
      if (NUMERIC_STRING_REGEX.test(trimmed)) {
        return Number(trimmed);
      }
      return val; // Let z.number() reject with clear type error
    }
    return val;
  }, numSchema.optional());
}

/** LLMs often quote prices in "tỷ" or "triệu"; no unit is sold below this, so reject instead of guessing. */
const MIN_PLAUSIBLE_PRICE_VND = 100_000_000;

function optionalPriceVnd(opts: { allowZero: boolean }) {
  return strictOptionalNumber({ integer: true, max: MAX_UNIT_PRICE_VND }).refine(
    (v) => v === undefined || v >= MIN_PLAUSIBLE_PRICE_VND || (opts.allowZero && v === 0),
    { message: 'giá phải là số VND đầy đủ, ví dụ 3500000000 cho 3,5 tỷ' },
  );
}

/** Optional text: `null` and blank strings mean "not provided", like the other optional args. */
function optionalText(maxLength: number) {
  return z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val !== 'string') return val;
    const trimmed = val.trim();
    return trimmed === '' ? undefined : trimmed;
  }, z.string().max(maxLength).optional());
}

/**
 * Strict optional boolean coercion for LLM tool args: accepts boolean or "true"/"false".
 */
function strictOptionalBoolean() {
  return z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === '') return undefined;
      if (lower === 'true') return true;
      if (lower === 'false') return false;
    }
    return val;
  }, z.boolean().optional());
}

const optionalProjectIdSchema = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string' && val.trim() === '') return undefined;
  return val;
}, z.string().uuid('project_id phải là UUID hợp lệ').optional());

/**
 * Ensures any project_id supplied by the LLM belongs strictly to the site's authorized projectIds.
 */
export function resolveAuthorizedSingleProjectId(
  requestedProjectId: string | undefined,
  ctx: ToolExecutionContext,
): { ok: true; projectId: string } | { ok: false; error: string } {
  const allowed = ctx.projectIds;
  if (allowed.length === 0) {
    return { ok: false, error: 'Site hiện chưa được cấu hình dự án hợp lệ.' };
  }

  if (requestedProjectId !== undefined) {
    const match = allowed.find((id) => id.toLowerCase() === requestedProjectId.toLowerCase());
    if (!match) {
      return {
        ok: false,
        error: 'project_id không thuộc phạm vi dự án của website này nên bị từ chối truy cập.',
      };
    }
    return { ok: true, projectId: match };
  }

  if (allowed.length === 1 && allowed[0]) {
    return { ok: true, projectId: allowed[0] };
  }

  return {
    ok: false,
    error: 'Website có nhiều dự án, vui lòng chỉ rõ project_id cần tra cứu.',
  };
}

export function resolveAuthorizedProjectIds(
  requestedProjectId: string | undefined,
  ctx: ToolExecutionContext,
): { ok: true; projectIds: string[] } | { ok: false; error: string } {
  const allowed = [...ctx.projectIds];
  if (allowed.length === 0) {
    return { ok: false, error: 'Site hiện chưa được cấu hình dự án hợp lệ.' };
  }

  if (requestedProjectId === undefined) {
    return { ok: true, projectIds: allowed };
  }

  const match = allowed.find((id) => id.toLowerCase() === requestedProjectId.toLowerCase());
  if (!match) {
    return {
      ok: false,
      error: 'project_id không thuộc phạm vi dự án của website này nên bị từ chối truy cập.',
    };
  }
  return { ok: true, projectIds: [match] };
}

function compactObject<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined && val !== null) {
      out[key] = val;
    }
  }
  return out;
}

/** Sites with several projects need `project_id` to tell which project a unit belongs to. */
function toCompactUnit(u: UnitRow, ctx: ToolExecutionContext): Record<string, unknown> {
  return compactObject({
    id: u.id,
    project_id: ctx.projectIds.length > 1 ? u.projectId : undefined,
    code: u.code,
    building: u.buildingName,
    floor: u.floor,
    unit_type: u.unitType,
    bedrooms: u.bedrooms,
    bathrooms: u.bathrooms,
    area_net_m2: u.areaNetM2,
    area_gross_m2: u.areaGrossM2,
    direction: u.direction,
    view: u.view,
    price: u.price,
    price_per_m2: u.pricePerM2,
    price_note: u.priceNote,
    status: u.status,
  });
}

function toCompactProject(p: ProjectInfo): Record<string, unknown> {
  return compactObject({
    id: p.id,
    code: p.code,
    name: p.name,
    developer: p.developer,
    project_type: p.projectType,
    address: p.address,
    district: p.district,
    city: p.city,
    handover_date: p.handoverDate,
    legal_status: p.legalStatus,
    description: p.description,
    highlights: p.highlights,
    status: p.status,
  });
}

function toCompactAmenity(a: AmenityRow): Record<string, unknown> {
  return compactObject({
    id: a.id,
    category: a.category,
    name: a.name,
    description: a.description,
    is_internal: a.isInternal,
    distance_km: a.distanceKm,
    travel_min: a.travelMin,
  });
}

function toCompactPolicy(p: PolicyRow): Record<string, unknown> {
  return compactObject({
    id: p.id,
    policy_type: p.policyType,
    title: p.title,
    content: p.content,
    valid_from: p.validFrom,
    valid_to: p.validTo,
  });
}

// =====================================================================
// 1. search_units
// =====================================================================
const SearchUnitsArgsSchema = z
  .object({
    project_id: optionalProjectIdSchema,
    min_price: optionalPriceVnd({ allowZero: true }),
    max_price: optionalPriceVnd({ allowZero: false }),
    bedrooms: strictOptionalNumber({ integer: true, min: MIN_BEDROOMS, max: MAX_BEDROOMS }),
    min_area: strictOptionalNumber({ min: MIN_AREA_M2, max: MAX_AREA_M2 }),
    max_area: strictOptionalNumber({ min: MIN_AREA_M2, max: MAX_AREA_M2 }),
    direction: optionalText(60),
    building: optionalText(80),
    limit: strictOptionalNumber({ integer: true, min: MIN_UNIT_LIMIT, max: MAX_UNIT_LIMIT }),
  })
  .strict()
  .refine(
    (d) => d.min_price === undefined || d.max_price === undefined || d.min_price <= d.max_price,
    { message: 'min_price không được lớn hơn max_price' },
  )
  .refine((d) => d.min_area === undefined || d.max_area === undefined || d.min_area <= d.max_area, {
    message: 'min_area không được lớn hơn max_area',
  });

export const searchUnitsTool: ExecutableTool<z.infer<typeof SearchUnitsArgsSchema>> = {
  def: {
    name: 'search_units',
    description:
      'Tìm kiếm danh sách căn hộ ĐANG CÒN BÁN (available) theo bộ lọc giá bán (đơn vị VND dạng số nguyên, ví dụ 3200000000 cho 3,2 tỷ), số phòng ngủ, diện tích thông thủy (m2), hướng, tên tòa nhà. Chỉ trả căn còn bán: total là tổng số căn khớp bộ lọc, units chỉ liệt kê tối đa 10 căn. KHÔNG dùng khi khách hỏi thông tin một mã căn cụ thể (hãy dùng get_unit).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project_id: {
          type: 'string',
          description: 'UUID dự án (tùy chọn nếu website chỉ có 1 dự án).',
        },
        min_price: {
          type: 'integer',
          description: 'Giá tối thiểu, số VND đầy đủ (ví dụ 2000000000 cho 2 tỷ).',
        },
        max_price: {
          type: 'integer',
          description: 'Giá tối đa, số VND đầy đủ (ví dụ 3500000000 cho 3,5 tỷ).',
        },
        bedrooms: {
          type: 'integer',
          description: 'Số phòng ngủ (0 cho Studio, 1..10).',
        },
        min_area: {
          type: 'number',
          description: 'Diện tích thông thủy tối thiểu (m2, 0..1000).',
        },
        max_area: {
          type: 'number',
          description: 'Diện tích thông thủy tối đa (m2, 0..1000).',
        },
        direction: {
          type: 'string',
          description: 'Hướng căn hộ (ví dụ: "Đông Nam", "dong nam", "Tây").',
        },
        building: {
          type: 'string',
          description: 'Tên tòa nhà (ví dụ: "Tòa A1" hoặc "A1").',
        },
        limit: {
          type: 'integer',
          description: 'Số lượng căn tối đa trả về (1..10, mặc định 5).',
        },
      },
    },
  },
  schema: SearchUnitsArgsSchema,
  async execute(args, ctx) {
    const scope = resolveAuthorizedProjectIds(args.project_id, ctx);
    if (!scope.ok) return scope;

    let buildingId: string | undefined;
    if (args.building !== undefined) {
      const matches = await ctx.retrieval.findBuildings(scope.projectIds, args.building);
      if (matches.length === 0) {
        return {
          ok: true,
          result: {
            total: 0,
            returned: 0,
            units: [],
            note: `Không tìm thấy tòa "${args.building}" trong phạm vi dự án.`,
          },
          sourceIds: [],
        };
      }
      if (matches.length > 1) {
        return {
          ok: true,
          result: {
            ambiguous: true,
            note: `Tên tòa "${args.building}" khớp với ${matches.length} tòa. Hãy hỏi lại khách muốn tòa nào; không trả lời là không có.`,
            candidates: matches
              .slice(0, MAX_AMBIGUOUS_CANDIDATES)
              .map((m) => ({ building: m.name, project_id: m.projectId })),
          },
          sourceIds: [],
        };
      }
      buildingId = matches[0]!.id;
    }

    const filter = {
      projectIds: scope.projectIds,
      minPrice: args.min_price,
      maxPrice: args.max_price,
      bedrooms: args.bedrooms,
      minArea: args.min_area,
      maxArea: args.max_area,
      direction: args.direction,
      buildingId,
      limit: args.limit,
    };
    const [units, total] = await Promise.all([
      ctx.retrieval.searchUnits(filter),
      ctx.retrieval.countUnits(filter),
    ]);

    return {
      ok: true,
      result: {
        total,
        returned: units.length,
        units: units.map((u) => toCompactUnit(u, ctx)),
      },
      sourceIds: units.map((u) => u.id),
    };
  },
};

// =====================================================================
// 2. get_unit
// =====================================================================
const GetUnitArgsSchema = z
  .object({
    project_id: optionalProjectIdSchema,
    code: z.string().trim().min(1, 'code không được để trống').max(60),
  })
  .strict();

export const getUnitTool: ExecutableTool<z.infer<typeof GetUnitArgsSchema>> = {
  def: {
    name: 'get_unit',
    description:
      'Tra cứu thông tin chi tiết một căn hộ theo mã căn (ví dụ "A1-1205" hoặc "a1 1205"). Trả về mọi trạng thái (còn trống, đã đặt chỗ, đã bán) để thông báo chính xác tình trạng căn.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: {
        project_id: {
          type: 'string',
          description: 'UUID dự án (tùy chọn nếu website chỉ có 1 dự án).',
        },
        code: {
          type: 'string',
          description: 'Mã căn hộ cần tra cứu (ví dụ: "A1-1205").',
        },
      },
    },
  },
  schema: GetUnitArgsSchema,
  async execute(args, ctx) {
    const scope = resolveAuthorizedProjectIds(args.project_id, ctx);
    if (!scope.ok) return scope;

    const matches = await ctx.retrieval.findUnitsByCode(scope.projectIds, args.code);
    if (matches.length === 0) {
      return {
        ok: true,
        result: { found: false, unit: null },
        sourceIds: [],
      };
    }
    if (matches.length > 1) {
      return {
        ok: true,
        result: {
          found: false,
          ambiguous: true,
          unit: null,
          note: `Mã căn "${args.code}" khớp ${matches.length} căn khác nhau. Hãy hỏi lại khách để xác định đúng căn; không trả lời là không có.`,
          candidates: matches
            .slice(0, MAX_AMBIGUOUS_CANDIDATES)
            .map((u) =>
              compactObject({ code: u.code, building: u.buildingName, project_id: u.projectId }),
            ),
        },
        sourceIds: [],
      };
    }

    const unit = matches[0]!;
    return {
      ok: true,
      result: { found: true, unit: toCompactUnit(unit, ctx) },
      sourceIds: [unit.id],
    };
  },
};

// =====================================================================
// 3. get_project_info
// =====================================================================
const GetProjectInfoArgsSchema = z
  .object({
    project_id: optionalProjectIdSchema,
  })
  .strict();

export const getProjectInfoTool: ExecutableTool<z.infer<typeof GetProjectInfoArgsSchema>> = {
  def: {
    name: 'get_project_info',
    description:
      'Lấy thông tin tổng quan chính thức của dự án: tên, chủ đầu tư, vị trí, tiến độ bàn giao, pháp lý, mô tả và điểm nổi bật. Có thể bỏ qua project_id nếu website chỉ có 1 dự án.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project_id: {
          type: 'string',
          description: 'UUID dự án (bỏ qua nếu website chỉ có 1 dự án).',
        },
      },
    },
  },
  schema: GetProjectInfoArgsSchema,
  async execute(args, ctx) {
    const scope = resolveAuthorizedSingleProjectId(args.project_id, ctx);
    if (!scope.ok) return scope;

    const project = await ctx.retrieval.getProjectInfo(scope.projectId);
    if (!project) {
      return {
        ok: true,
        result: { found: false, project: null },
        sourceIds: [],
      };
    }

    return {
      ok: true,
      result: { found: true, project: toCompactProject(project) },
      sourceIds: [project.id],
    };
  },
};

// =====================================================================
// 4. list_amenities
// =====================================================================
const ListAmenitiesArgsSchema = z
  .object({
    project_id: optionalProjectIdSchema,
    category: optionalText(60),
    internal: strictOptionalBoolean(),
  })
  .strict();

export const listAmenitiesTool: ExecutableTool<z.infer<typeof ListAmenitiesArgsSchema>> = {
  def: {
    name: 'list_amenities',
    description:
      'Liệt kê tiện ích nội khu và tiện ích xung quanh của dự án (có thể lọc theo nhóm category như "thể thao", "giáo dục", "y tế", "thương mại" và cờ internal true/false).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project_id: {
          type: 'string',
          description: 'UUID dự án (bỏ qua nếu website chỉ có 1 dự án).',
        },
        category: {
          type: 'string',
          description: 'Nhóm tiện ích (ví dụ: "thể thao", "giáo dục", "y tế").',
        },
        internal: {
          type: 'boolean',
          description: 'true = tiện ích nội khu, false = tiện ích xung quanh.',
        },
      },
    },
  },
  schema: ListAmenitiesArgsSchema,
  async execute(args, ctx) {
    const scope = resolveAuthorizedSingleProjectId(args.project_id, ctx);
    if (!scope.ok) return scope;

    const amenities = await ctx.retrieval.listAmenities(scope.projectId, {
      category: args.category,
      internal: args.internal,
    });

    return {
      ok: true,
      result: {
        total: amenities.length,
        amenities: amenities.map(toCompactAmenity),
      },
      sourceIds: amenities.map((a) => a.id),
    };
  },
};

// =====================================================================
// 5. get_sales_policy
// =====================================================================
const POLICY_TYPES = ['payment', 'discount', 'loan', 'booking', 'other'] as const;

const GetSalesPolicyArgsSchema = z
  .object({
    project_id: optionalProjectIdSchema,
    policy_type: z.preprocess((val) => {
      if (val === undefined || val === null) return undefined;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        return lower === '' ? undefined : lower;
      }
      return val;
    }, z.enum(POLICY_TYPES).optional()),
  })
  .strict();

export const getSalesPolicyTool: ExecutableTool<z.infer<typeof GetSalesPolicyArgsSchema>> = {
  def: {
    name: 'get_sales_policy',
    description:
      'Lấy các chính sách bán hàng ĐANG CÒN HIỆU LỰC của dự án (tự động loại chính sách đã hết hạn). Có thể lọc theo policy_type: payment (thanh toán), discount (chiết khấu/ưu đãi), loan (vay ngân hàng), booking (đặt chỗ), other.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project_id: {
          type: 'string',
          description: 'UUID dự án (bỏ qua nếu website chỉ có 1 dự án).',
        },
        policy_type: {
          type: 'string',
          enum: [...POLICY_TYPES],
          description: 'Loại chính sách: payment | discount | loan | booking | other.',
        },
      },
    },
  },
  schema: GetSalesPolicyArgsSchema,
  async execute(args, ctx) {
    const scope = resolveAuthorizedSingleProjectId(args.project_id, ctx);
    if (!scope.ok) return scope;

    const at = ctx.clock ? ctx.clock.now() : undefined;
    const policies = await ctx.retrieval.getActivePolicies(scope.projectId, args.policy_type, at);

    return {
      ok: true,
      result: {
        total: policies.length,
        policies: policies.map(toCompactPolicy),
      },
      sourceIds: policies.map((p) => p.id),
    };
  },
};

export const BUILTIN_RETRIEVAL_TOOLS: readonly ExecutableTool[] = [
  searchUnitsTool,
  getUnitTool,
  getProjectInfoTool,
  listAmenitiesTool,
  getSalesPolicyTool,
];

export function formatToolError(err: unknown): string {
  if (err instanceof AppError) {
    return err.message;
  }
  return 'Không thể thực thi công cụ tra cứu do lỗi tạm thời.';
}
