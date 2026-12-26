export type SourceType =
  'project' | 'building' | 'unit' | 'amenity' | 'policy' | 'faq' | 'document';

export interface RetrievedChunk {
  id: string;
  sourceType: SourceType;
  sourceId: string;
  title: string | null;
  content: string;
  metadata: Record<string, unknown>;
  /** Cosine similarity in range [0, 1] */
  similarity: number;
  /** Hybrid Reciprocal Rank Fusion (RRF) score */
  score: number;
}

/**
 * NOTE for repositories: `pg` returns PostgreSQL `numeric` columns (`area_gross_m2`,
 * `area_net_m2`, `price`, `price_per_m2`) as strings. Always convert to `number` in the
 * repository layer before returning `UnitRow`.
 */
export interface UnitRow {
  id: string;
  projectId: string;
  code: string;
  buildingName: string | null;
  floor: number | null;
  unitType: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  areaGrossM2: number | null;
  areaNetM2: number | null;
  direction: string | null;
  view: string | null;
  price: number | null;
  pricePerM2: number | null;
  priceNote: string | null;
  status: 'available' | 'reserved' | 'sold';
}

export interface UnitSearchFilter {
  projectIds: string[];
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  bedrooms?: number | undefined;
  minArea?: number | undefined;
  maxArea?: number | undefined;
  direction?: string | undefined;
  buildingId?: string | undefined;
  limit?: number | undefined;
}

export interface ProjectInfo {
  id: string;
  code: string;
  name: string;
  developer: string | null;
  projectType: string | null;
  address: string | null;
  district: string | null;
  city: string | null;
  handoverDate: string | null;
  legalStatus: string | null;
  description: string | null;
  highlights: string[];
  status: string;
}

/**
 * NOTE for repositories: `pg` returns `numeric` (`distance_km`) as string; convert to `number`.
 */
export interface AmenityRow {
  id: string;
  category: string | null;
  name: string;
  description: string | null;
  isInternal: boolean;
  distanceKm: number | null;
  travelMin: number | null;
}

export interface PolicyRow {
  id: string;
  policyType: string;
  title: string;
  content: string;
  validFrom: string | null;
  validTo: string | null;
}

export interface RetrievalService {
  searchText(p: {
    projectIds: string[];
    queryText: string;
    embedding: number[];
    limit?: number | undefined;
  }): Promise<RetrievedChunk[]>;
  /** Only available units, maximum 10 results */
  searchUnits(f: UnitSearchFilter): Promise<UnitRow[]>;
  /** All statuses */
  getUnitByCode(projectIds: string[], code: string): Promise<UnitRow | null>;
  /** All statuses (used by grounding validator) */
  getUnitsByIds(ids: string[]): Promise<UnitRow[]>;
  getProjectInfo(projectId: string): Promise<ProjectInfo | null>;
  listAmenities(
    projectId: string,
    o?: { category?: string | undefined; internal?: boolean | undefined },
  ): Promise<AmenityRow[]>;
  /** Excludes expired policies */
  getActivePolicies(projectId: string, type?: string, at?: Date): Promise<PolicyRow[]>;
}
