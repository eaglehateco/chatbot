import { extractMoneyVnd } from '@app/core-utils';
import { EMPTY_FORMULA_RESULT } from './reader';
import {
  SHEET_COLUMNS,
  SHEET_NAMES,
  type PolicyType,
  type ProjectStatus,
  type SheetName,
  type UnitStatus,
  type ValidatedData,
  type ValidationIssue,
  type ValidationResult,
  type WorkbookData,
} from './types';

const PROJECT_CODE_REGEX = /^[A-Za-z0-9_-]+$/;
const PROJECT_STATUSES = new Set<ProjectStatus>(['upcoming', 'selling', 'sold_out', 'handed_over']);
const UNIT_STATUSES = new Set<UnitStatus>(['available', 'reserved', 'sold']);
const POLICY_TYPES = new Set<PolicyType>(['payment', 'discount', 'loan', 'booking', 'other']);

export interface ExistingDbContext {
  projectCodes: Set<string>;
  buildingsByProject: Map<string, Set<string>>;
}

function stripVietnamese(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const INVALID_MONEY_MESSAGE =
  'Giá tiền không hợp lệ (ví dụ hợp lệ: 3200000000, 3.200.000.000, 3,2 tỷ; ghi chú khác đặt ở cột price_note)';

/** One amount with a unit: "3,2 tỷ", "3.2 tỷ", "3,205 tỷ", "3 tỷ 200 triệu", "3 tỷ 2", "850tr". */
const MONEY_WITH_UNIT_REGEX =
  /^(?:\d+(?:,\d{1,3}|\.\d{1,2})?\s*(?:tỷ|tỉ|ty|triệu|trieu|tr)|\d+\s*(?:tỷ|tỉ|ty)\s*\d{1,3}\s*(?:triệu|trieu|tr)|\d+\s*(?:tỷ|tỉ|ty)\s+\d{1,2})$/;

/**
 * Parses a cell that must hold exactly one amount. Ranges, extra words and (unless `perM2` is set)
 * prices per m2 are rejected rather than guessed.
 */
export function parseMoneyCell(
  raw: string,
  options: { perM2?: boolean } = {},
): { ok: true; value: number | null } | { ok: false; message: string } {
  const s = raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim()
    .toLowerCase();
  if (s.length === 0) return { ok: true, value: null };
  if (s.startsWith('-')) {
    return { ok: false, message: 'Giá tiền không được âm' };
  }

  const perM2Suffix = /\s*\/\s*(?:m2|m²)$/;
  if (perM2Suffix.test(s) && !options.perM2) {
    return {
      ok: false,
      message: 'Đây là đơn giá theo m2: hãy nhập vào cột price_per_m2, cột price là giá cả căn',
    };
  }
  const amount = s
    .replace(perM2Suffix, '')
    .replace(/\s*\/\s*căn$/, '')
    .replace(/\s*(?:đồng|dong|vnđ|vnd|đ|₫)$/, '');

  // "3200000000", or thousands grouped by one consistent separator: "3.200.000.000", "3 200 000 000"
  if (/^\d+$/.test(amount) || /^\d{1,3}([\s.,])\d{3}(?:\1\d{3})*$/.test(amount)) {
    const val = Number.parseInt(amount.replace(/[\s.,]/g, ''), 10);
    if (!Number.isSafeInteger(val)) {
      return { ok: false, message: 'Giá tiền vượt quá giới hạn số nguyên hợp lệ' };
    }
    return { ok: true, value: val };
  }

  if (MONEY_WITH_UNIT_REGEX.test(amount)) {
    const extracted = extractMoneyVnd(amount);
    if (extracted.length === 1 && extracted[0] !== undefined) {
      return { ok: true, value: extracted[0] };
    }
  }

  return { ok: false, message: INVALID_MONEY_MESSAGE };
}

/**
 * Parses a decimal and rounds it to the 2 decimals stored in the DB, so re-importing the same file
 * compares equal. "1.200" is ambiguous (1200 or 1,2): it is read as thousands only when
 * `dotThousands` is set (project land area) and rejected otherwise.
 */
export function parsePositiveDecimalCell(
  raw: string,
  allowZero: boolean = false,
  options: { max?: number; dotThousands?: boolean } = {},
): { ok: true; value: number | null } | { ok: false; message: string } {
  const max = options.max ?? 999_999.99;
  const s = raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s*(?:m2|m²|mét vuông|met vuong)$/, '');
  if (raw.trim().length === 0) return { ok: true, value: null };

  const isDotGrouped = /^\d{1,3}(?:\.\d{3})+$/.test(s);
  const isAmbiguous = /^[1-9]\d{0,2}[.,]\d{3}$/.test(s) && !(isDotGrouped && options.dotThousands);
  if (isAmbiguous) {
    return {
      ok: false,
      message: `"${s}" không rõ là phần nghìn hay phần thập phân: hãy ghi liền (1200) hoặc tối đa 2 số lẻ (68,13)`,
    };
  }

  let normalized: string;
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(s) || (isDotGrouped && options.dotThousands)) {
    normalized = s.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d+(?:[.,]\d+)?$/.test(s)) {
    normalized = s.replace(',', '.');
  } else {
    return { ok: false, message: 'Giá trị số thập phân không hợp lệ' };
  }

  const num = Math.round(Number.parseFloat(normalized) * 100) / 100;
  if (allowZero ? num < 0 : num <= 0) {
    return { ok: false, message: allowZero ? 'Giá trị phải >= 0' : 'Giá trị phải > 0' };
  }
  if (num > max) {
    return { ok: false, message: `Giá trị vượt quá mức tối đa cho phép (${max})` };
  }
  return { ok: true, value: num };
}

export function parseIntRangeCell(
  raw: string,
  min: number,
  max: number,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const s = raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim();
  if (s.length === 0) return { ok: true, value: null };
  if (!/^-?\d+$/.test(s)) {
    return { ok: false, message: `Phải là số nguyên trong khoảng [${min}, ${max}]` };
  }
  const num = Number.parseInt(s, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, message: `Giá trị phải nằm trong khoảng [${min}, ${max}]` };
  }
  return { ok: true, value: num };
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseDateCell(
  raw: string,
): { ok: true; value: string | null } | { ok: false; message: string } {
  const s = raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim();
  if (s.length === 0) return { ok: true, value: null };

  // yyyy-mm-dd
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (isoMatch) {
    const y = Number.parseInt(isoMatch[1] ?? '0', 10);
    const m = Number.parseInt(isoMatch[2] ?? '0', 10);
    const d = Number.parseInt(isoMatch[3] ?? '0', 10);
    if (!isValidCalendarDate(y, m, d)) {
      return { ok: false, message: 'Ngày không tồn tại trên lịch' };
    }
    return {
      ok: true,
      value: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
  }

  // dd/mm/yyyy
  const vnMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (vnMatch) {
    const d = Number.parseInt(vnMatch[1] ?? '0', 10);
    const m = Number.parseInt(vnMatch[2] ?? '0', 10);
    const y = Number.parseInt(vnMatch[3] ?? '0', 10);
    if (!isValidCalendarDate(y, m, d)) {
      return { ok: false, message: 'Ngày không tồn tại trên lịch' };
    }
    return {
      ok: true,
      value: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
  }

  if (/^\d{4}$/.test(s)) {
    return { ok: false, message: `Chỉ có năm "${s}": hãy nhập đủ ngày, ví dụ 31/12/${s}` };
  }

  // Excel serial date number (e.g. 46387 -> 2026-12-31), limited to 1950..2199 so that ordinary
  // numbers are not mistaken for dates
  if (/^\d{5,6}(?:\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number.parseFloat(s));
    if (serial >= 18_264 && serial <= 109_574) {
      const excelEpochMs = Date.UTC(1899, 11, 30);
      const dt = new Date(excelEpochMs + serial * 86_400_000);
      const y = dt.getUTCFullYear();
      const m = dt.getUTCMonth() + 1;
      const d = dt.getUTCDate();
      return {
        ok: true,
        value: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      };
    }
  }

  return {
    ok: false,
    message: 'Định dạng ngày không hợp lệ (chấp nhận dd/mm/yyyy, yyyy-mm-dd hoặc số serial Excel)',
  };
}

export function parseBooleanVN(
  raw: string,
  defaultValue: boolean,
): { ok: true; value: boolean } | { ok: false; message: string } {
  const s = stripVietnamese(raw);
  if (s.length === 0) return { ok: true, value: defaultValue };
  if (s === '1' || s === 'true' || s === 'co' || s === 'yes' || s === 'x') {
    return { ok: true, value: true };
  }
  if (s === '0' || s === 'false' || s === 'khong' || s === 'no') {
    return { ok: true, value: false };
  }
  return {
    ok: false,
    message: 'Giá trị đúng/sai không hợp lệ (chấp nhận 1/0, true/false, có/không)',
  };
}

function getField(values: Record<string, string>, ...aliases: string[]): string {
  for (const key of aliases) {
    const val = values[key];
    if (val !== undefined) return val;
  }
  return '';
}

const EXCEL_ERROR_REGEX = /^#(?:REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!)$/i;

/** Sale prices below this are almost always a missing unit ("3200" meaning 3.200 triệu). */
const SUSPICIOUS_PRICE_BELOW = 100_000_000;
const MAX_PRICE_PER_M2 = 99_999_999_999_999; // numeric(14,0)
const MAX_PROJECT_AREA_M2 = 999_999_999_999.99; // numeric(14,2)
const MAX_DISTANCE_KM = 9_999.99; // numeric(6,2)

function getProjectCode(sheet: SheetName, values: Record<string, string>): string {
  return getField(values, sheet === 'projects' ? 'code' : 'project_code');
}

/** Rows with a blank project code are kept so they are reported instead of silently skipped. */
function isOtherProject(code: string, projectFilter: string | undefined): boolean {
  return projectFilter !== undefined && code.length > 0 && code !== projectFilter;
}

function formatTodayIso(today: Date): string {
  const y = today.getUTCFullYear();
  const m = String(today.getUTCMonth() + 1).padStart(2, '0');
  const d = String(today.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function validateWorkbook(
  workbook: WorkbookData,
  existing: ExistingDbContext,
  options: { projectFilter?: string | undefined; today?: Date | undefined } = {},
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const todayIso = formatTodayIso(options.today ?? new Date());
  const projectFilter = options.projectFilter?.trim() || undefined;

  const presentSheets = new Set<SheetName>();
  for (const name of SHEET_NAMES) {
    if (workbook[name] !== undefined) {
      presentSheets.add(name);
    }
  }

  const presentColumns = {} as Record<SheetName, Set<string>>;
  for (const sheet of SHEET_NAMES) {
    const columns = new Set<string>();
    for (const raw of workbook[sheet] ?? []) {
      for (const column of Object.keys(raw.values)) columns.add(column);
    }
    presentColumns[sheet] = columns;
    if (columns.size === 0) continue;

    const missing = SHEET_COLUMNS[sheet].filter((column) => !columns.has(column));
    if (missing.length > 0) {
      warnings.push({
        sheet,
        row: 1,
        column: missing.join(', '),
        value: '',
        message:
          'File không có các cột này: bản ghi đã có giữ nguyên giá trị cũ, bản ghi mới để trống',
      });
    }
    const unknown = [...columns].filter((column) => !SHEET_COLUMNS[sheet].includes(column));
    if (unknown.length > 0) {
      warnings.push({
        sheet,
        row: 1,
        column: unknown.join(', '),
        value: '',
        message: 'Tên cột không nhận ra nên bị bỏ qua (kiểm tra lỗi gõ ở dòng tiêu đề)',
      });
    }
  }

  // Excel error cells. Other errors on the same cell are dropped at the end as they only repeat it.
  const brokenCells = new Set<string>();
  const cellErrors: ValidationIssue[] = [];
  for (const sheet of SHEET_NAMES) {
    for (const raw of workbook[sheet] ?? []) {
      if (isOtherProject(getProjectCode(sheet, raw.values), projectFilter)) continue;
      for (const column of SHEET_COLUMNS[sheet]) {
        const value = raw.values[column] ?? '';
        const isEmptyFormula = value === EMPTY_FORMULA_RESULT;
        if (!isEmptyFormula && !EXCEL_ERROR_REGEX.test(value)) continue;
        brokenCells.add(`${sheet}:${raw.rowNumber}:${column}`);
        cellErrors.push({
          sheet,
          row: raw.rowNumber,
          column,
          value: isEmptyFormula ? '' : value,
          message: isEmptyFormula
            ? 'Công thức chưa có kết quả hoặc trả về rỗng: hãy dán giá trị (Paste Values) hoặc xóa hẳn ô'
            : `Ô bị lỗi công thức Excel (${value}): hãy sửa công thức hoặc nhập giá trị`,
        });
      }
    }
  }

  const data: ValidatedData = {
    presentSheets,
    presentColumns,
    projects: [],
    buildings: [],
    units: [],
    amenities: [],
    sales_policies: [],
    faqs: [],
  };

  if (presentSheets.size === 0) {
    errors.push({
      sheet: 'file',
      row: 1,
      column: 'sheets',
      value: '',
      message:
        'File không chứa sheet hợp lệ nào (cần ít nhất 1 trong: projects, buildings, units, amenities, sales_policies, faqs)',
    });
    return { valid: false, errors, warnings, data };
  }

  const fileProjectCodes = new Set<string>();
  const allKnownProjects = new Set<string>(existing.projectCodes);

  // 1. Validate projects
  for (const raw of workbook.projects ?? []) {
    const code = getField(raw.values, 'code');
    if (isOtherProject(code, projectFilter)) continue;

    if (code.length === 0) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'code',
        value: code,
        message: 'Thiếu mã dự án (code)',
      });
    } else if (!PROJECT_CODE_REGEX.test(code)) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'code',
        value: code,
        message: 'Mã dự án chỉ được chứa chữ cái không dấu, số, gạch ngang (-) hoặc gạch dưới (_)',
      });
    } else if (fileProjectCodes.has(code)) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'code',
        value: code,
        message: `Trùng mã dự án "${code}" trong sheet projects`,
      });
    } else {
      fileProjectCodes.add(code);
      allKnownProjects.add(code);
    }

    const name = getField(raw.values, 'name');
    if (name.length === 0) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'name',
        value: name,
        message: 'Thiếu tên dự án (name)',
      });
    }

    const statusRaw = getField(raw.values, 'status').toLowerCase() || 'selling';
    if (!PROJECT_STATUSES.has(statusRaw as ProjectStatus)) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'status',
        value: statusRaw,
        message: 'Trạng thái dự án phải thuộc: upcoming, selling, sold_out, handed_over',
      });
    }

    const totalAreaRes = parsePositiveDecimalCell(getField(raw.values, 'total_area_m2'), false, {
      max: MAX_PROJECT_AREA_M2,
      dotThousands: true,
    });
    if (!totalAreaRes.ok) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'total_area_m2',
        value: getField(raw.values, 'total_area_m2'),
        message: totalAreaRes.message,
      });
    }

    const totalUnitsRes = parseIntRangeCell(getField(raw.values, 'total_units'), 1, 1_000_000);
    if (!totalUnitsRes.ok) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'total_units',
        value: getField(raw.values, 'total_units'),
        message: totalUnitsRes.message,
      });
    }

    const handoverRes = parseDateCell(getField(raw.values, 'handover_date'));
    if (!handoverRes.ok) {
      errors.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'handover_date',
        value: getField(raw.values, 'handover_date'),
        message: handoverRes.message,
      });
    }

    const description = getField(raw.values, 'description') || null;
    if (!description) {
      warnings.push({
        sheet: 'projects',
        row: raw.rowNumber,
        column: 'description',
        value: '',
        message: 'Dự án chưa có mô tả tổng quan (description)',
      });
    }

    const highlightsRaw = getField(raw.values, 'highlights');
    const highlights = highlightsRaw
      ? highlightsRaw
          .split('|')
          .map((h) => h.trim())
          .filter((h) => h.length > 0)
      : [];

    data.projects.push({
      rowNumber: raw.rowNumber,
      code,
      name,
      developer: getField(raw.values, 'developer') || null,
      project_type: getField(raw.values, 'project_type') || null,
      address: getField(raw.values, 'address') || null,
      district: getField(raw.values, 'district') || null,
      city: getField(raw.values, 'city') || null,
      total_area_m2: totalAreaRes.ok ? totalAreaRes.value : null,
      total_units: totalUnitsRes.ok ? totalUnitsRes.value : null,
      handover_date: handoverRes.ok ? handoverRes.value : null,
      legal_status: getField(raw.values, 'legal_status') || null,
      description,
      highlights,
      status: (PROJECT_STATUSES.has(statusRaw as ProjectStatus)
        ? statusRaw
        : 'selling') as ProjectStatus,
    });
  }

  if (allKnownProjects.size === 0) {
    errors.push({
      sheet: 'projects',
      row: 1,
      column: 'code',
      value: '',
      message: 'Thiếu sheet projects và cơ sở dữ liệu hiện chưa có dự án nào để liên kết',
    });
  }

  if (projectFilter && !allKnownProjects.has(projectFilter)) {
    errors.push({
      sheet: 'projects',
      row: 1,
      column: 'code',
      value: projectFilter,
      message: `Không tìm thấy dự án "${projectFilter}" trong file hay cơ sở dữ liệu`,
    });
  }

  // Track buildings available per project (existing DB + valid file rows)
  const knownBuildingsByProject = new Map<string, Set<string>>();
  for (const [pCode, bSet] of existing.buildingsByProject.entries()) {
    knownBuildingsByProject.set(pCode, new Set(bSet));
  }
  const fileBuildingsByProject = new Map<string, Set<string>>();

  // 2. Validate buildings
  for (const raw of workbook.buildings ?? []) {
    const projectCode = getField(raw.values, 'project_code');
    if (isOtherProject(projectCode, projectFilter)) continue;

    if (projectCode.length === 0) {
      errors.push({
        sheet: 'buildings',
        row: raw.rowNumber,
        column: 'project_code',
        value: '',
        message: 'Thiếu project_code',
      });
    } else if (!allKnownProjects.has(projectCode)) {
      errors.push({
        sheet: 'buildings',
        row: raw.rowNumber,
        column: 'project_code',
        value: projectCode,
        message: `project_code "${projectCode}" không tồn tại trong file hay DB`,
      });
    }

    const name = getField(raw.values, 'name');
    if (name.length === 0) {
      errors.push({
        sheet: 'buildings',
        row: raw.rowNumber,
        column: 'name',
        value: '',
        message: 'Thiếu tên tòa (name)',
      });
    } else if (projectCode.length > 0) {
      let seen = fileBuildingsByProject.get(projectCode);
      if (!seen) {
        seen = new Set<string>();
        fileBuildingsByProject.set(projectCode, seen);
      }
      if (seen.has(name)) {
        errors.push({
          sheet: 'buildings',
          row: raw.rowNumber,
          column: 'name',
          value: name,
          message: `Trùng tên tòa "${name}" trong cùng dự án "${projectCode}"`,
        });
      } else {
        seen.add(name);
      }

      let known = knownBuildingsByProject.get(projectCode);
      if (!known) {
        known = new Set<string>();
        knownBuildingsByProject.set(projectCode, known);
      }
      known.add(name);
    }

    const floorsRes = parseIntRangeCell(getField(raw.values, 'total_floors'), 1, 200);
    if (!floorsRes.ok) {
      errors.push({
        sheet: 'buildings',
        row: raw.rowNumber,
        column: 'total_floors',
        value: getField(raw.values, 'total_floors'),
        message: floorsRes.message,
      });
    }

    const description = getField(raw.values, 'description') || null;
    if (!description) {
      warnings.push({
        sheet: 'buildings',
        row: raw.rowNumber,
        column: 'description',
        value: '',
        message: `Tòa "${name}" chưa có mô tả (description)`,
      });
    }

    data.buildings.push({
      rowNumber: raw.rowNumber,
      project_code: projectCode,
      name,
      total_floors: floorsRes.ok ? floorsRes.value : null,
      description,
    });
  }

  // 3. Validate units
  const seenUnitsByProject = new Map<string, Set<string>>();
  for (const raw of workbook.units ?? []) {
    const projectCode = getField(raw.values, 'project_code');
    if (isOtherProject(projectCode, projectFilter)) continue;

    if (projectCode.length === 0) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'project_code',
        value: '',
        message: 'Thiếu project_code',
      });
    } else if (!allKnownProjects.has(projectCode)) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'project_code',
        value: projectCode,
        message: `project_code "${projectCode}" không tồn tại trong file hay DB`,
      });
    }

    const code = getField(raw.values, 'code');
    if (code.length === 0) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'code',
        value: '',
        message: 'Thiếu mã căn (code)',
      });
    } else if (projectCode.length > 0) {
      let seen = seenUnitsByProject.get(projectCode);
      if (!seen) {
        seen = new Set<string>();
        seenUnitsByProject.set(projectCode, seen);
      }
      if (seen.has(code)) {
        errors.push({
          sheet: 'units',
          row: raw.rowNumber,
          column: 'code',
          value: code,
          message: `Trùng mã căn "${code}" trong dự án "${projectCode}"`,
        });
      } else {
        seen.add(code);
      }
    }

    const buildingName = getField(raw.values, 'building_name') || null;
    if (buildingName && projectCode && allKnownProjects.has(projectCode)) {
      const validBuildings = knownBuildingsByProject.get(projectCode);
      if (!validBuildings || !validBuildings.has(buildingName)) {
        errors.push({
          sheet: 'units',
          row: raw.rowNumber,
          column: 'building_name',
          value: buildingName,
          message: `Tòa "${buildingName}" không thuộc dự án "${projectCode}"`,
        });
      }
    }

    const statusRaw = getField(raw.values, 'status').toLowerCase();
    if (statusRaw.length === 0) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'status',
        value: '',
        message: 'Thiếu trạng thái căn (status)',
      });
    } else if (!UNIT_STATUSES.has(statusRaw as UnitStatus)) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'status',
        value: statusRaw,
        message: 'Trạng thái căn phải thuộc: available, reserved, sold',
      });
    }

    const floorRes = parseIntRangeCell(getField(raw.values, 'floor'), -5, 120);
    if (!floorRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'floor',
        value: getField(raw.values, 'floor'),
        message: floorRes.message,
      });
    }

    const bedroomsRes = parseIntRangeCell(getField(raw.values, 'bedrooms'), 0, 10);
    if (!bedroomsRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'bedrooms',
        value: getField(raw.values, 'bedrooms'),
        message: bedroomsRes.message,
      });
    }

    const bathroomsRes = parseIntRangeCell(getField(raw.values, 'bathrooms'), 0, 10);
    if (!bathroomsRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'bathrooms',
        value: getField(raw.values, 'bathrooms'),
        message: bathroomsRes.message,
      });
    }

    const areaGrossRes = parsePositiveDecimalCell(getField(raw.values, 'area_gross_m2'));
    if (!areaGrossRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'area_gross_m2',
        value: getField(raw.values, 'area_gross_m2'),
        message: areaGrossRes.message,
      });
    }

    const areaNetRes = parsePositiveDecimalCell(getField(raw.values, 'area_net_m2'));
    if (!areaNetRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'area_net_m2',
        value: getField(raw.values, 'area_net_m2'),
        message: areaNetRes.message,
      });
    }

    const areaGross = areaGrossRes.ok ? areaGrossRes.value : null;
    const areaNet = areaNetRes.ok ? areaNetRes.value : null;
    if (areaGross !== null && areaNet !== null && areaNet > areaGross) {
      warnings.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'area_net_m2',
        value: String(areaNet),
        message: `Diện tích thông thủy (${areaNet} m2) lớn hơn diện tích tim tường (${areaGross} m2)`,
      });
    }

    const priceRes = parseMoneyCell(getField(raw.values, 'price'));
    if (!priceRes.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price',
        value: getField(raw.values, 'price'),
        message: priceRes.message,
      });
    }

    const pricePerM2Res = parseMoneyCell(getField(raw.values, 'price_per_m2'), { perM2: true });
    if (!pricePerM2Res.ok) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price_per_m2',
        value: getField(raw.values, 'price_per_m2'),
        message: pricePerM2Res.message,
      });
    }

    const price = priceRes.ok ? priceRes.value : null;
    const pricePerM2 = pricePerM2Res.ok ? pricePerM2Res.value : null;
    if (pricePerM2 !== null && pricePerM2 > MAX_PRICE_PER_M2) {
      errors.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price_per_m2',
        value: getField(raw.values, 'price_per_m2'),
        message: 'Đơn giá/m2 vượt quá giới hạn cho phép',
      });
    }
    if (price !== null && price < SUSPICIOUS_PRICE_BELOW) {
      warnings.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price',
        value: getField(raw.values, 'price'),
        message: `Căn "${code}" có giá thấp bất thường (dưới 100 triệu đồng): kiểm tra lại đơn vị`,
      });
    }

    if (
      presentColumns.units.has('price_per_m2') &&
      price !== null &&
      (areaNet !== null || areaGross !== null) &&
      pricePerM2 === null
    ) {
      warnings.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price_per_m2',
        value: '',
        message: `Căn "${code}" có giá và diện tích nhưng trống đơn giá/m2 (giữ NULL, không tự tính)`,
      });
    }

    if (presentColumns.units.has('price') && statusRaw === 'available' && price === null) {
      warnings.push({
        sheet: 'units',
        row: raw.rowNumber,
        column: 'price',
        value: '',
        message: `Căn "${code}" trạng thái available nhưng chưa công bố giá (price = NULL)`,
      });
    }

    data.units.push({
      rowNumber: raw.rowNumber,
      project_code: projectCode,
      building_name: buildingName,
      code,
      floor: floorRes.ok ? floorRes.value : null,
      unit_type: getField(raw.values, 'unit_type') || null,
      bedrooms: bedroomsRes.ok ? bedroomsRes.value : null,
      bathrooms: bathroomsRes.ok ? bathroomsRes.value : null,
      area_gross_m2: areaGross,
      area_net_m2: areaNet,
      direction: getField(raw.values, 'direction') || null,
      balcony_direction: getField(raw.values, 'balcony_direction') || null,
      view: getField(raw.values, 'view') || null,
      price,
      price_per_m2: pricePerM2,
      price_note: getField(raw.values, 'price_note') || null,
      status: (UNIT_STATUSES.has(statusRaw as UnitStatus) ? statusRaw : 'available') as UnitStatus,
      floorplan_url: getField(raw.values, 'floorplan_url') || null,
    });
  }

  // 4. Validate amenities
  const seenAmenities = new Set<string>();
  for (const raw of workbook.amenities ?? []) {
    const projectCode = getField(raw.values, 'project_code');
    if (isOtherProject(projectCode, projectFilter)) continue;

    if (projectCode.length === 0) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'project_code',
        value: '',
        message: 'Thiếu project_code',
      });
    } else if (!allKnownProjects.has(projectCode)) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'project_code',
        value: projectCode,
        message: `project_code "${projectCode}" không tồn tại trong file hay DB`,
      });
    }

    const name = getField(raw.values, 'name');
    if (name.length === 0) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'name',
        value: '',
        message: 'Thiếu tên tiện ích (name)',
      });
    } else {
      const key = `${projectCode}::${name}`;
      if (seenAmenities.has(key)) {
        errors.push({
          sheet: 'amenities',
          row: raw.rowNumber,
          column: 'name',
          value: name,
          message: `Trùng tiện ích "${name}" trong dự án "${projectCode}"`,
        });
      }
      seenAmenities.add(key);
    }

    const isInternalRes = parseBooleanVN(getField(raw.values, 'is_internal'), true);
    if (!isInternalRes.ok) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'is_internal',
        value: getField(raw.values, 'is_internal'),
        message: isInternalRes.message,
      });
    }

    const distRes = parsePositiveDecimalCell(getField(raw.values, 'distance_km'), true, {
      max: MAX_DISTANCE_KM,
    });
    if (!distRes.ok) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'distance_km',
        value: getField(raw.values, 'distance_km'),
        message: distRes.message,
      });
    }

    const travelRes = parseIntRangeCell(getField(raw.values, 'travel_min'), 0, 1440);
    if (!travelRes.ok) {
      errors.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'travel_min',
        value: getField(raw.values, 'travel_min'),
        message: travelRes.message,
      });
    }

    const description = getField(raw.values, 'description') || null;
    if (!description) {
      warnings.push({
        sheet: 'amenities',
        row: raw.rowNumber,
        column: 'description',
        value: '',
        message: `Tiện ích "${name}" chưa có mô tả (description)`,
      });
    }

    data.amenities.push({
      rowNumber: raw.rowNumber,
      project_code: projectCode,
      category: getField(raw.values, 'category') || null,
      name,
      description,
      is_internal: isInternalRes.ok ? isInternalRes.value : true,
      distance_km: distRes.ok ? distRes.value : null,
      travel_min: travelRes.ok ? travelRes.value : null,
    });
  }

  // 5. Validate sales_policies
  const seenPolicies = new Set<string>();
  for (const raw of workbook.sales_policies ?? []) {
    const projectCode = getField(raw.values, 'project_code');
    if (isOtherProject(projectCode, projectFilter)) continue;

    if (projectCode.length === 0) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'project_code',
        value: '',
        message: 'Thiếu project_code',
      });
    } else if (!allKnownProjects.has(projectCode)) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'project_code',
        value: projectCode,
        message: `project_code "${projectCode}" không tồn tại trong file hay DB`,
      });
    }

    const policyTypeRaw = getField(raw.values, 'policy_type').toLowerCase();
    if (!POLICY_TYPES.has(policyTypeRaw as PolicyType)) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'policy_type',
        value: policyTypeRaw,
        message: 'policy_type phải thuộc: payment, discount, loan, booking, other',
      });
    }

    const title = getField(raw.values, 'title');
    if (title.length === 0) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'title',
        value: '',
        message: 'Thiếu tiêu đề chính sách (title)',
      });
    } else {
      const key = `${projectCode}::${policyTypeRaw}::${title}`;
      if (seenPolicies.has(key)) {
        errors.push({
          sheet: 'sales_policies',
          row: raw.rowNumber,
          column: 'title',
          value: title,
          message: `Trùng chính sách "${title}" (cùng loại) trong dự án "${projectCode}"`,
        });
      }
      seenPolicies.add(key);
    }

    const content = getField(raw.values, 'content');
    if (content.length === 0) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'content',
        value: '',
        message: 'Thiếu nội dung chính sách (content)',
      });
    }

    const validFromRes = parseDateCell(getField(raw.values, 'valid_from'));
    if (!validFromRes.ok) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'valid_from',
        value: getField(raw.values, 'valid_from'),
        message: validFromRes.message,
      });
    }

    const validToRes = parseDateCell(getField(raw.values, 'valid_to'));
    if (!validToRes.ok) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'valid_to',
        value: getField(raw.values, 'valid_to'),
        message: validToRes.message,
      });
    }

    const validFrom = validFromRes.ok ? validFromRes.value : null;
    const validTo = validToRes.ok ? validToRes.value : null;

    if (validFrom && validTo && validTo < validFrom) {
      errors.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'valid_to',
        value: validTo,
        message: `Ngày hết hạn (${validTo}) nhỏ hơn ngày hiệu lực (${validFrom})`,
      });
    } else if (validTo && validTo < todayIso) {
      warnings.push({
        sheet: 'sales_policies',
        row: raw.rowNumber,
        column: 'valid_to',
        value: validTo,
        message: `Chính sách "${title}" đã hết hạn (valid_to = ${validTo})`,
      });
    }

    data.sales_policies.push({
      rowNumber: raw.rowNumber,
      project_code: projectCode,
      policy_type: (POLICY_TYPES.has(policyTypeRaw as PolicyType)
        ? policyTypeRaw
        : 'other') as PolicyType,
      title,
      content,
      valid_from: validFrom,
      valid_to: validTo,
    });
  }

  // 6. Validate faqs
  const seenExactFaqs = new Set<string>();
  const seenFaqByProject = new Map<string, Set<string>>();
  for (const raw of workbook.faqs ?? []) {
    const projectCode = getField(raw.values, 'project_code');
    if (isOtherProject(projectCode, projectFilter)) continue;

    if (projectCode.length === 0) {
      errors.push({
        sheet: 'faqs',
        row: raw.rowNumber,
        column: 'project_code',
        value: '',
        message: 'Thiếu project_code',
      });
    } else if (!allKnownProjects.has(projectCode)) {
      errors.push({
        sheet: 'faqs',
        row: raw.rowNumber,
        column: 'project_code',
        value: projectCode,
        message: `project_code "${projectCode}" không tồn tại trong file hay DB`,
      });
    }

    const question = getField(raw.values, 'question');
    if (question.length === 0) {
      errors.push({
        sheet: 'faqs',
        row: raw.rowNumber,
        column: 'question',
        value: '',
        message: 'Thiếu câu hỏi (question)',
      });
    }

    const answer = getField(raw.values, 'answer');
    if (answer.length === 0) {
      errors.push({
        sheet: 'faqs',
        row: raw.rowNumber,
        column: 'answer',
        value: '',
        message: 'Thiếu câu trả lời (answer)',
      });
    }

    if (projectCode && question) {
      const normalizedQ = stripVietnamese(question);
      let seen = seenFaqByProject.get(projectCode);
      if (!seen) {
        seen = new Set<string>();
        seenFaqByProject.set(projectCode, seen);
      }
      const exactKey = `${projectCode}::${question}`;
      if (seenExactFaqs.has(exactKey)) {
        errors.push({
          sheet: 'faqs',
          row: raw.rowNumber,
          column: 'question',
          value: question,
          message: `Trùng câu hỏi trong dự án "${projectCode}": mỗi câu hỏi chỉ được có một dòng`,
        });
      } else if (seen.has(normalizedQ)) {
        warnings.push({
          sheet: 'faqs',
          row: raw.rowNumber,
          column: 'question',
          value: question,
          message: `Câu hỏi có thể bị trùng (so không dấu/không hoa thường) trong dự án "${projectCode}"`,
        });
      } else {
        seen.add(normalizedQ);
      }
      seenExactFaqs.add(exactKey);
    }

    data.faqs.push({
      rowNumber: raw.rowNumber,
      project_code: projectCode,
      question,
      answer,
    });
  }

  const allErrors = [
    ...cellErrors,
    ...errors.filter((e) => !brokenCells.has(`${e.sheet}:${e.row}:${e.column}`)),
  ];
  return {
    valid: allErrors.length === 0,
    errors: allErrors,
    warnings,
    data,
  };
}
