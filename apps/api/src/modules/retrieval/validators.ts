import {
  AppError,
  RETRIEVAL_TOP_K,
  type AmenityRow,
  type PolicyRow,
  type ProjectInfo,
  type RetrievedChunk,
  type SourceType,
  type UnitRow,
  type UnitSearchFilter,
} from '@app/shared-types';

export const EXPECTED_EMBEDDING_DIMENSIONS = 768;
export const MAX_PROJECT_IDS = 20;
export const MAX_QUERY_TEXT_CHARS = 300;
export const MIN_SEARCH_TEXT_LIMIT = 1;
export const MAX_SEARCH_TEXT_LIMIT = 12;

export const MIN_UNIT_PRICE_VND = 0;
export const MAX_UNIT_PRICE_VND = 100_000_000_000; // 100 tỷ VND
export const MIN_BEDROOMS = 0;
export const MAX_BEDROOMS = 10;
export const MIN_AREA_M2 = 0;
export const MAX_AREA_M2 = 1_000;
export const MIN_UNIT_LIMIT = 1;
export const MAX_UNIT_LIMIT = 10;
export const DEFAULT_UNIT_LIMIT = 5;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line no-control-regex -- intentionally stripping ASCII control characters
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]+/g;

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function assertUuid(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!isUuid(trimmed)) {
    throw new AppError('VALIDATION_ERROR', 400, `${fieldName} phải là UUID hợp lệ`);
  }
  return trimmed;
}

export function validateProjectIds(projectIds: readonly string[]): string[] {
  if (!Array.isArray(projectIds) || projectIds.length === 0) {
    throw new AppError('VALIDATION_ERROR', 400, 'projectIds không được rỗng');
  }
  if (projectIds.length > MAX_PROJECT_IDS) {
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      `projectIds vượt quá giới hạn tối đa ${MAX_PROJECT_IDS} dự án`,
    );
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of projectIds) {
    const id = assertUuid(raw, 'project_id');
    const key = id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(id);
    }
  }
  return unique;
}

export function validateAndFormatVector(embedding: readonly number[]): string {
  if (!Array.isArray(embedding) || embedding.length !== EXPECTED_EMBEDDING_DIMENSIONS) {
    const actual = Array.isArray(embedding) ? embedding.length : -1;
    throw new AppError(
      'VALIDATION_ERROR',
      400,
      `Vector embedding phải có đúng ${EXPECTED_EMBEDDING_DIMENSIONS} chiều (nhận được ${actual})`,
    );
  }
  const parts = new Array<string>(EXPECTED_EMBEDDING_DIMENSIONS);
  for (let i = 0; i < EXPECTED_EMBEDDING_DIMENSIONS; i += 1) {
    const val = embedding[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        `Phần tử vector tại vị trí ${i} không phải số hữu hạn`,
      );
    }
    const rounded = Math.round(val * 1_000_000) / 1_000_000;
    parts[i] = Object.is(rounded, -0) ? '0' : String(rounded);
  }
  return `[${parts.join(',')}]`;
}

export function normalizeQueryText(raw: string): string {
  return raw
    .replace(CONTROL_CHARS_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_TEXT_CHARS);
}

export function clampSearchTextLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return RETRIEVAL_TOP_K;
  }
  return Math.max(MIN_SEARCH_TEXT_LIMIT, Math.min(MAX_SEARCH_TEXT_LIMIT, Math.trunc(limit)));
}

export function escapeIlikePattern(raw: string): string {
  return raw
    .replace(CONTROL_CHARS_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\%_]/g, '\\$&');
}

export function normalizeUnitCode(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export interface SanitizedUnitSearchFilter {
  projectIds: string[];
  minPrice: number | null;
  maxPrice: number | null;
  bedrooms: number | null;
  minArea: number | null;
  maxArea: number | null;
  direction: string | null;
  buildingId: string | null;
  limit: number;
}

export function sanitizeUnitSearchFilter(filter: UnitSearchFilter): SanitizedUnitSearchFilter {
  const projectIds = validateProjectIds(filter.projectIds);

  let minPrice: number | null = null;
  if (filter.minPrice !== undefined) {
    if (!Number.isFinite(filter.minPrice)) {
      throw new AppError('VALIDATION_ERROR', 400, 'minPrice phải là số hợp lệ');
    }
    minPrice = Math.round(clampNumber(filter.minPrice, MIN_UNIT_PRICE_VND, MAX_UNIT_PRICE_VND));
  }

  let maxPrice: number | null = null;
  if (filter.maxPrice !== undefined) {
    if (!Number.isFinite(filter.maxPrice)) {
      throw new AppError('VALIDATION_ERROR', 400, 'maxPrice phải là số hợp lệ');
    }
    maxPrice = Math.round(clampNumber(filter.maxPrice, MIN_UNIT_PRICE_VND, MAX_UNIT_PRICE_VND));
  }

  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    throw new AppError('VALIDATION_ERROR', 400, 'minPrice không được lớn hơn maxPrice');
  }

  let bedrooms: number | null = null;
  if (filter.bedrooms !== undefined) {
    if (!Number.isFinite(filter.bedrooms)) {
      throw new AppError('VALIDATION_ERROR', 400, 'bedrooms phải là số hợp lệ');
    }
    bedrooms = Math.round(clampNumber(filter.bedrooms, MIN_BEDROOMS, MAX_BEDROOMS));
  }

  let minArea: number | null = null;
  if (filter.minArea !== undefined) {
    if (!Number.isFinite(filter.minArea)) {
      throw new AppError('VALIDATION_ERROR', 400, 'minArea phải là số hợp lệ');
    }
    minArea = clampNumber(filter.minArea, MIN_AREA_M2, MAX_AREA_M2);
  }

  let maxArea: number | null = null;
  if (filter.maxArea !== undefined) {
    if (!Number.isFinite(filter.maxArea)) {
      throw new AppError('VALIDATION_ERROR', 400, 'maxArea phải là số hợp lệ');
    }
    maxArea = clampNumber(filter.maxArea, MIN_AREA_M2, MAX_AREA_M2);
  }

  if (minArea !== null && maxArea !== null && minArea > maxArea) {
    throw new AppError('VALIDATION_ERROR', 400, 'minArea không được lớn hơn maxArea');
  }

  let direction: string | null = null;
  if (filter.direction !== undefined) {
    const escaped = escapeIlikePattern(filter.direction);
    if (escaped.length > 0) {
      direction = escaped;
    }
  }

  let buildingId: string | null = null;
  if (filter.buildingId !== undefined && filter.buildingId.trim() !== '') {
    buildingId = assertUuid(filter.buildingId, 'buildingId');
  }

  const limit =
    filter.limit !== undefined && Number.isFinite(filter.limit)
      ? Math.trunc(clampNumber(filter.limit, MIN_UNIT_LIMIT, MAX_UNIT_LIMIT))
      : DEFAULT_UNIT_LIMIT;

  return {
    projectIds,
    minPrice,
    maxPrice,
    bedrooms,
    minArea,
    maxArea,
    direction,
    buildingId,
    limit,
  };
}

const UNIT_CODE_PREFIX_TOKENS = new Set(['MA', 'SO', 'CAN', 'HO', 'UNIT']);
const BUILDING_PREFIX_REGEX = /^(?:toa nha|toa|block|thap|khoi) (?=.)/;

function foldText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function unitCodeTokens(raw: string): string[] {
  return foldText(raw)
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length > 0);
}

function stripUnitCodePrefix(tokens: readonly string[]): string[] {
  const start = tokens.findIndex((t) => !UNIT_CODE_PREFIX_TOKENS.has(t));
  return start <= 0 ? [...tokens] : tokens.slice(start);
}

/** Normalized codes to look up: as typed, then without a leading "căn", "căn hộ", "mã căn"... */
export function unitCodeCandidates(raw: string): string[] {
  const tokens = unitCodeTokens(raw);
  return [...new Set([tokens.join(''), stripUnitCodePrefix(tokens).join('')])].filter(
    (c) => c.length > 0,
  );
}

/**
 * Keeps the best matches only. Codes split the same way as typed win over codes that merely
 * share the same characters (`A1-1205` must not be confused with `A11-205`).
 */
export function pickUnitCodeMatches<T extends { code: string }>(
  rows: readonly T[],
  raw: string,
): T[] {
  const typed = unitCodeTokens(raw);
  for (const tokens of [typed, stripUnitCodePrefix(typed)]) {
    const sameSplit = rows.filter((r) => unitCodeTokens(r.code).join('-') === tokens.join('-'));
    if (sameSplit.length > 0) return sameSplit;
    const sameChars = rows.filter((r) => normalizeUnitCode(r.code) === tokens.join(''));
    if (sameChars.length > 0) return sameChars;
  }
  return [];
}

function buildingWords(raw: string): string {
  return foldText(raw)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Matches a building name typed by a customer: full name, then the name without
 * "tòa"/"tòa nhà"/"block"/"tháp"/"khối", then whole words contained in the name.
 * "A1" therefore never matches "Tòa A10".
 */
export function pickBuildingMatches<T extends { name: string }>(
  buildings: readonly T[],
  raw: string,
): T[] {
  const full = buildingWords(raw);
  if (full.length === 0) return [];
  const core = full.replace(BUILDING_PREFIX_REGEX, '');
  const coreOf = (b: T): string => buildingWords(b.name).replace(BUILDING_PREFIX_REGEX, '');

  const byFullName = buildings.filter((b) => buildingWords(b.name) === full);
  if (byFullName.length > 0) return byFullName;
  const byCore = buildings.filter((b) => coreOf(b).replace(/ /g, '') === core.replace(/ /g, ''));
  if (byCore.length > 0) return byCore;
  return buildings.filter((b) => ` ${buildingWords(b.name)} `.includes(` ${core} `));
}

export function parsePgNumeric(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parsePgInt(value: string | number | null | undefined): number | null {
  const num = parsePgNumeric(value);
  return num === null ? null : Math.trunc(num);
}

export function formatUtcDateIso(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Vietnam is UTC+7 all year round; policy validity dates are Vietnamese calendar dates. */
const VN_UTC_OFFSET_MS = 7 * 60 * 60 * 1_000;

export function formatVnDateIso(instant: Date): string {
  return formatUtcDateIso(new Date(instant.getTime() + VN_UTC_OFFSET_MS));
}

export interface RawRetrievedChunkRow {
  id: string;
  source_type: SourceType;
  source_id: string;
  title: string | null;
  content: string;
  metadata: Record<string, unknown> | null;
  similarity: string | number;
  score: string | number;
}

export function mapRetrievedChunk(row: RawRetrievedChunkRow): RetrievedChunk {
  const rawSim = parsePgNumeric(row.similarity) ?? 0;
  const similarity = Math.max(0, Math.min(1, rawSim));
  const score = parsePgNumeric(row.score) ?? 0;
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    title: row.title ?? null,
    content: row.content,
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? row.metadata
        : {},
    similarity,
    score,
  };
}

export interface RawUnitRow {
  id: string;
  project_id: string;
  code: string;
  building_name: string | null;
  floor: string | number | null;
  unit_type: string | null;
  bedrooms: string | number | null;
  bathrooms: string | number | null;
  area_gross_m2: string | number | null;
  area_net_m2: string | number | null;
  direction: string | null;
  view: string | null;
  price: string | number | null;
  price_per_m2: string | number | null;
  price_note: string | null;
  status: 'available' | 'reserved' | 'sold';
}

export function mapUnitRow(row: RawUnitRow): UnitRow {
  return {
    id: row.id,
    projectId: row.project_id,
    code: row.code,
    buildingName: row.building_name ?? null,
    floor: parsePgInt(row.floor),
    unitType: row.unit_type ?? null,
    bedrooms: parsePgInt(row.bedrooms),
    bathrooms: parsePgInt(row.bathrooms),
    areaGrossM2: parsePgNumeric(row.area_gross_m2),
    areaNetM2: parsePgNumeric(row.area_net_m2),
    direction: row.direction ?? null,
    view: row.view ?? null,
    price: parsePgNumeric(row.price),
    pricePerM2: parsePgNumeric(row.price_per_m2),
    priceNote: row.price_note ?? null,
    status: row.status,
  };
}

export interface RawProjectInfoRow {
  id: string;
  code: string;
  name: string;
  developer: string | null;
  project_type: string | null;
  address: string | null;
  district: string | null;
  city: string | null;
  handover_date: string | Date | null;
  legal_status: string | null;
  description: string | null;
  highlights: unknown;
  status: string;
}

function normalizeHighlights(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

function normalizeDateString(raw: string | Date | null): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return formatUtcDateIso(raw);
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 10) : null;
}

export function mapProjectInfo(row: RawProjectInfoRow): ProjectInfo {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    developer: row.developer ?? null,
    projectType: row.project_type ?? null,
    address: row.address ?? null,
    district: row.district ?? null,
    city: row.city ?? null,
    handoverDate: normalizeDateString(row.handover_date),
    legalStatus: row.legal_status ?? null,
    description: row.description ?? null,
    highlights: normalizeHighlights(row.highlights),
    status: row.status,
  };
}

export interface RawAmenityRow {
  id: string;
  category: string | null;
  name: string;
  description: string | null;
  is_internal: boolean;
  distance_km: string | number | null;
  travel_min: string | number | null;
}

export function mapAmenityRow(row: RawAmenityRow): AmenityRow {
  return {
    id: row.id,
    category: row.category ?? null,
    name: row.name,
    description: row.description ?? null,
    isInternal: Boolean(row.is_internal),
    distanceKm: parsePgNumeric(row.distance_km),
    travelMin: parsePgInt(row.travel_min),
  };
}

export interface RawPolicyRow {
  id: string;
  policy_type: string;
  title: string;
  content: string;
  valid_from: string | Date | null;
  valid_to: string | Date | null;
}

export function mapPolicyRow(row: RawPolicyRow): PolicyRow {
  return {
    id: row.id,
    policyType: row.policy_type,
    title: row.title,
    content: row.content,
    validFrom: normalizeDateString(row.valid_from),
    validTo: normalizeDateString(row.valid_to),
  };
}
