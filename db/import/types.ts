export const SHEET_NAMES = [
  'projects',
  'buildings',
  'units',
  'amenities',
  'sales_policies',
  'faqs',
] as const;

export type SheetName = (typeof SHEET_NAMES)[number];

/** Every column the importer understands, per sheet (header names without the `*`). */
export const SHEET_COLUMNS: Record<SheetName, readonly string[]> = {
  projects: [
    'code',
    'name',
    'developer',
    'project_type',
    'address',
    'district',
    'city',
    'total_area_m2',
    'total_units',
    'handover_date',
    'legal_status',
    'description',
    'highlights',
    'status',
  ],
  buildings: ['project_code', 'name', 'total_floors', 'description'],
  units: [
    'project_code',
    'building_name',
    'code',
    'floor',
    'unit_type',
    'bedrooms',
    'bathrooms',
    'area_gross_m2',
    'area_net_m2',
    'direction',
    'balcony_direction',
    'view',
    'price',
    'price_per_m2',
    'price_note',
    'status',
    'floorplan_url',
  ],
  amenities: [
    'project_code',
    'category',
    'name',
    'description',
    'is_internal',
    'distance_km',
    'travel_min',
  ],
  sales_policies: ['project_code', 'policy_type', 'title', 'content', 'valid_from', 'valid_to'],
  faqs: ['project_code', 'question', 'answer'],
};

export interface RawRow {
  /** 1-based row number in the spreadsheet/CSV file */
  rowNumber: number;
  values: Record<string, string>;
}

export type WorkbookData = Partial<Record<SheetName, RawRow[]>>;

export interface ValidationIssue {
  sheet: SheetName | 'file';
  row: number;
  column: string;
  value: string;
  message: string;
}

export type ProjectStatus = 'upcoming' | 'selling' | 'sold_out' | 'handed_over';
export type UnitStatus = 'available' | 'reserved' | 'sold';
export type PolicyType = 'payment' | 'discount' | 'loan' | 'booking' | 'other';

export interface ValidProject {
  rowNumber: number;
  code: string;
  name: string;
  developer: string | null;
  project_type: string | null;
  address: string | null;
  district: string | null;
  city: string | null;
  total_area_m2: number | null;
  total_units: number | null;
  handover_date: string | null;
  legal_status: string | null;
  description: string | null;
  highlights: string[];
  status: ProjectStatus;
}

export interface ValidBuilding {
  rowNumber: number;
  project_code: string;
  name: string;
  total_floors: number | null;
  description: string | null;
}

export interface ValidUnit {
  rowNumber: number;
  project_code: string;
  building_name: string | null;
  code: string;
  floor: number | null;
  unit_type: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  area_gross_m2: number | null;
  area_net_m2: number | null;
  direction: string | null;
  balcony_direction: string | null;
  view: string | null;
  price: number | null;
  price_per_m2: number | null;
  price_note: string | null;
  status: UnitStatus;
  floorplan_url: string | null;
}

export interface ValidAmenity {
  rowNumber: number;
  project_code: string;
  category: string | null;
  name: string;
  description: string | null;
  is_internal: boolean;
  distance_km: number | null;
  travel_min: number | null;
}

export interface ValidPolicy {
  rowNumber: number;
  project_code: string;
  policy_type: PolicyType;
  title: string;
  content: string;
  valid_from: string | null;
  valid_to: string | null;
}

export interface ValidFaq {
  rowNumber: number;
  project_code: string;
  question: string;
  answer: string;
}

export interface ValidatedData {
  presentSheets: Set<SheetName>;
  /** Columns found in each sheet; values of absent columns are never written over DB values */
  presentColumns: Record<SheetName, Set<string>>;
  projects: ValidProject[];
  buildings: ValidBuilding[];
  units: ValidUnit[];
  amenities: ValidAmenity[];
  sales_policies: ValidPolicy[];
  faqs: ValidFaq[];
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  data: ValidatedData;
}

export interface SheetStats {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  pruned: number;
}

export interface PriceChange {
  projectCode: string;
  unitCode: string;
  oldPrice: number | null;
  newPrice: number | null;
}

export interface StatusChange {
  projectCode: string;
  unitCode: string;
  oldStatus: string;
  newStatus: string;
}

export interface MissingDbRecord {
  projectCode: string;
  identifier: string;
  note: string;
}

export interface ImportReport {
  source: string;
  dryRun: boolean;
  prune: boolean;
  projectFilter: string | null;
  success: boolean;
  exitCode: 0 | 1 | 2;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: Record<SheetName, SheetStats>;
  priceChanges: PriceChange[];
  statusChanges: StatusChange[];
  missingDbUnits: MissingDbRecord[];
  missingDbAmenities: MissingDbRecord[];
  durationMs: number;
}

export interface ImportOptions {
  sourceLabel: string;
  dryRun?: boolean | undefined;
  prune?: boolean | undefined;
  projectCode?: string | undefined;
  today?: Date | undefined;
}
