import { performance } from 'node:perf_hooks';
import pino, { type Logger } from 'pino';
import {
  type AmenityRow,
  type Clock,
  type Db,
  type PolicyRow,
  type ProjectInfo,
  type RetrievedChunk,
  type UnitRow,
  type UnitSearchFilter,
} from '@app/shared-types';
import { maskPii } from '@app/core-utils';
import {
  assertUuid,
  clampSearchTextLimit,
  escapeIlikePattern,
  formatVnDateIso,
  mapAmenityRow,
  mapPolicyRow,
  mapProjectInfo,
  mapRetrievedChunk,
  mapUnitRow,
  normalizeQueryText,
  pickBuildingMatches,
  pickUnitCodeMatches,
  sanitizeUnitSearchFilter,
  unitCodeCandidates,
  validateAndFormatVector,
  validateProjectIds,
  type RawAmenityRow,
  type RawPolicyRow,
  type RawProjectInfoRow,
  type RawRetrievedChunkRow,
  type RawUnitRow,
} from './validators';
import type { BuildingMatch, ToolRetrievalService } from './tools/types';

export interface PgRetrievalServiceOptions {
  db: Db;
  clock?: Clock | undefined;
  logger?: Logger | undefined;
}

const DEFAULT_CLOCK: Clock = { now: () => new Date() };
const DEFAULT_LOGGER = pino({ level: 'silent' });

export class PgRetrievalService implements ToolRetrievalService {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly logger: Logger;

  constructor(options: PgRetrievalServiceOptions) {
    this.db = options.db;
    this.clock = options.clock ?? DEFAULT_CLOCK;
    this.logger = options.logger ?? DEFAULT_LOGGER;
  }

  async searchText(p: {
    projectIds: string[];
    queryText: string;
    embedding: number[];
    limit?: number | undefined;
  }): Promise<RetrievedChunk[]> {
    const start = performance.now();
    const projectIds = validateProjectIds(p.projectIds);
    const vectorLiteral = validateAndFormatVector(p.embedding);
    const cleanQuery = normalizeQueryText(p.queryText);
    const limit = clampSearchTextLimit(p.limit);

    const res = await this.db.query<RawRetrievedChunkRow>(
      `SELECT id, source_type, source_id, title, content, metadata, similarity, score
       FROM hybrid_search($1::uuid[], $2::vector(768), $3::text, $4::int)`,
      [projectIds, vectorLiteral, cleanQuery, limit],
    );

    const rows = res.rows.map(mapRetrievedChunk);
    this.logger.debug(
      {
        method: 'searchText',
        projectCount: projectIds.length,
        query: maskPii(cleanQuery),
        limit,
        resultCount: rows.length,
        topSimilarity: rows.length > 0 ? Math.max(...rows.map((c) => c.similarity)) : null,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval searchText completed',
    );
    return rows;
  }

  async searchUnits(filter: UnitSearchFilter): Promise<UnitRow[]> {
    const start = performance.now();
    const s = sanitizeUnitSearchFilter(filter);

    const res = await this.db.query<RawUnitRow>(
      `SELECT id, project_id, code, building_name, floor, unit_type,
              bedrooms, bathrooms, area_gross_m2, area_net_m2,
              direction, view, price, price_per_m2, price_note, status
       FROM search_units(
         (SELECT array_agg(p.id) FROM projects p WHERE p.id = ANY($1::uuid[]) AND p.is_active),
         $2::numeric,
         $3::numeric,
         $4::smallint,
         $5::numeric,
         $6::numeric,
         $7::text,
         $8::uuid,
         $9::int
       )`,
      [
        s.projectIds,
        s.minPrice,
        s.maxPrice,
        s.bedrooms,
        s.minArea,
        s.maxArea,
        s.direction,
        s.buildingId,
        s.limit,
      ],
    );

    const rows = res.rows.map(mapUnitRow);
    this.logger.debug(
      {
        method: 'searchUnits',
        projectCount: s.projectIds.length,
        limit: s.limit,
        resultCount: rows.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval searchUnits completed',
    );
    return rows;
  }

  /** Counts every available unit matching the filter (`searchUnits` returns at most 10). */
  async countUnits(filter: UnitSearchFilter): Promise<number> {
    const start = performance.now();
    const s = sanitizeUnitSearchFilter(filter);

    // Same conditions as the SQL function `search_units`, which cannot return a total
    const res = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM units u
       JOIN projects p ON p.id = u.project_id AND p.is_active
       WHERE u.project_id = ANY($1::uuid[])
         AND u.status = 'available'
         AND ($2::numeric IS NULL OR u.price >= $2::numeric)
         AND ($3::numeric IS NULL OR u.price <= $3::numeric)
         AND ($4::smallint IS NULL OR u.bedrooms = $4::smallint)
         AND ($5::numeric IS NULL OR u.area_net_m2 >= $5::numeric)
         AND ($6::numeric IS NULL OR u.area_net_m2 <= $6::numeric)
         AND ($7::text IS NULL OR immutable_unaccent(u.direction) ILIKE '%' || immutable_unaccent($7::text) || '%')
         AND ($8::uuid IS NULL OR u.building_id = $8::uuid)`,
      [
        s.projectIds,
        s.minPrice,
        s.maxPrice,
        s.bedrooms,
        s.minArea,
        s.maxArea,
        s.direction,
        s.buildingId,
      ],
    );

    const total = res.rows[0]?.total ?? 0;
    this.logger.debug(
      {
        method: 'countUnits',
        projectCount: s.projectIds.length,
        total,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval countUnits completed',
    );
    return total;
  }

  async getUnitByCode(projectIds: string[], code: string): Promise<UnitRow | null> {
    const matches = await this.findUnitsByCode(projectIds, code);
    return matches.length === 1 && matches[0] ? matches[0] : null;
  }

  /** Every unit the typed code may refer to; more than one row means the code is ambiguous. */
  async findUnitsByCode(projectIds: string[], code: string): Promise<UnitRow[]> {
    const start = performance.now();
    const validProjects = validateProjectIds(projectIds);
    const candidates = unitCodeCandidates(code);
    if (candidates.length === 0) {
      return [];
    }

    const res = await this.db.query<RawUnitRow>(
      `SELECT u.id, u.project_id, u.code, b.name AS building_name, u.floor,
              u.unit_type, u.bedrooms, u.bathrooms, u.area_gross_m2, u.area_net_m2,
              u.direction, u.view, u.price, u.price_per_m2, u.price_note, u.status
       FROM units u
       JOIN projects p ON p.id = u.project_id AND p.is_active
       LEFT JOIN buildings b ON b.id = u.building_id
       WHERE u.project_id = ANY($1::uuid[])
         AND regexp_replace(upper(immutable_unaccent(u.code)), '[^A-Z0-9]+', '', 'g') = ANY($2::text[])
       ORDER BY u.code ASC, u.project_id ASC`,
      [validProjects, candidates],
    );

    const units = pickUnitCodeMatches(res.rows.map(mapUnitRow), code);
    this.logger.debug(
      {
        method: 'findUnitsByCode',
        projectCount: validProjects.length,
        matchedRows: units.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval findUnitsByCode completed',
    );
    return units;
  }

  async getUnitsByIds(ids: string[]): Promise<UnitRow[]> {
    const start = performance.now();
    if (ids.length === 0) {
      return [];
    }
    const validIds = ids.map((id) => assertUuid(id, 'unit_id'));

    const res = await this.db.query<RawUnitRow>(
      `SELECT u.id, u.project_id, u.code, b.name AS building_name, u.floor,
              u.unit_type, u.bedrooms, u.bathrooms, u.area_gross_m2, u.area_net_m2,
              u.direction, u.view, u.price, u.price_per_m2, u.price_note, u.status
       FROM units u
       LEFT JOIN buildings b ON b.id = u.building_id
       WHERE u.id = ANY($1::uuid[])`,
      [validIds],
    );

    const rows = res.rows.map(mapUnitRow);
    this.logger.debug(
      {
        method: 'getUnitsByIds',
        requestedCount: validIds.length,
        resultCount: rows.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval getUnitsByIds completed',
    );
    return rows;
  }

  async getProjectInfo(projectId: string): Promise<ProjectInfo | null> {
    const start = performance.now();
    const validId = assertUuid(projectId, 'projectId');

    const res = await this.db.query<RawProjectInfoRow>(
      `SELECT id, code, name, developer, project_type, address, district, city,
              handover_date::text AS handover_date, legal_status, description, highlights, status
       FROM projects
       WHERE id = $1::uuid AND is_active = true
       LIMIT 1`,
      [validId],
    );

    const project = res.rows[0] ? mapProjectInfo(res.rows[0]) : null;
    this.logger.debug(
      {
        method: 'getProjectInfo',
        projectId: validId,
        found: project !== null,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval getProjectInfo completed',
    );
    return project;
  }

  async listAmenities(
    projectId: string,
    opts?: { category?: string | undefined; internal?: boolean | undefined },
  ): Promise<AmenityRow[]> {
    const start = performance.now();
    const validId = assertUuid(projectId, 'projectId');
    const escapedCategory =
      opts?.category !== undefined && opts.category.trim().length > 0
        ? escapeIlikePattern(opts.category)
        : null;
    const internalFilter = opts?.internal !== undefined ? opts.internal : null;

    const res = await this.db.query<RawAmenityRow>(
      `SELECT id, category, name, description, is_internal, distance_km, travel_min
       FROM amenities
       WHERE project_id = $1::uuid
         AND EXISTS (SELECT 1 FROM projects p WHERE p.id = $1::uuid AND p.is_active)
         AND ($2::text IS NULL OR immutable_unaccent(COALESCE(category, '')) ILIKE '%' || immutable_unaccent($2) || '%')
         AND ($3::boolean IS NULL OR is_internal = $3::boolean)
       ORDER BY sort_order ASC, name ASC`,
      [validId, escapedCategory, internalFilter],
    );

    const rows = res.rows.map(mapAmenityRow);
    this.logger.debug(
      {
        method: 'listAmenities',
        projectId: validId,
        resultCount: rows.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval listAmenities completed',
    );
    return rows;
  }

  async getActivePolicies(projectId: string, type?: string, at?: Date): Promise<PolicyRow[]> {
    const start = performance.now();
    const validId = assertUuid(projectId, 'projectId');
    const effectiveDate = formatVnDateIso(at ?? this.clock.now());
    const policyType =
      type !== undefined && type.trim().length > 0 ? type.trim().toLowerCase() : null;

    const res = await this.db.query<RawPolicyRow>(
      `SELECT id, policy_type, title, content,
              valid_from::text AS valid_from, valid_to::text AS valid_to
       FROM sales_policies
       WHERE project_id = $1::uuid
         AND EXISTS (SELECT 1 FROM projects p WHERE p.id = $1::uuid AND p.is_active)
         AND is_active = true
         AND (valid_from IS NULL OR valid_from <= $2::date)
         AND (valid_to IS NULL OR valid_to >= $2::date)
         AND ($3::text IS NULL OR lower(policy_type) = $3)
       ORDER BY policy_type ASC, title ASC`,
      [validId, effectiveDate, policyType],
    );

    const rows = res.rows.map(mapPolicyRow);
    this.logger.debug(
      {
        method: 'getActivePolicies',
        projectId: validId,
        policyType,
        effectiveDate,
        resultCount: rows.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval getActivePolicies completed',
    );
    return rows;
  }

  /**
   * Resolves a building name as typed by a customer ("Tòa A1", "A1", "block a1") within the given
   * projects. An empty array means not found; more than one row means the name is ambiguous.
   */
  async findBuildings(projectIds: string[], buildingName: string): Promise<BuildingMatch[]> {
    const start = performance.now();
    const validProjects = validateProjectIds(projectIds);

    const res = await this.db.query<{ id: string; project_id: string; name: string }>(
      `SELECT b.id, b.project_id, b.name
       FROM buildings b
       JOIN projects p ON p.id = b.project_id AND p.is_active
       WHERE b.project_id = ANY($1::uuid[])
       ORDER BY b.name ASC, b.project_id ASC`,
      [validProjects],
    );

    const matches = pickBuildingMatches(res.rows, buildingName).map((b) => ({
      id: b.id,
      projectId: b.project_id,
      name: b.name,
    }));
    this.logger.debug(
      {
        method: 'findBuildings',
        projectCount: validProjects.length,
        matchedRows: matches.length,
        durationMs: Number((performance.now() - start).toFixed(2)),
      },
      'Retrieval findBuildings completed',
    );
    return matches;
  }
}
