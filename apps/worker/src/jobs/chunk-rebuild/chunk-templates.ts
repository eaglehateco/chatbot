import type { SourceType } from '@app/shared-types';
import { formatAreaM2, formatVndWords, sha256Hex } from '@app/core-utils';
import { estimateVietnameseTokens, splitDocumentChunks } from './document-chunker';

export interface DesiredChunk {
  sourceType: SourceType;
  sourceId: string;
  chunkIndex: number;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  contentHash: string;
  tokenCount: number;
}

export interface ProjectSourceRow {
  id: string;
  name: string;
  developer: string | null;
  project_type: string | null;
  address: string | null;
  district: string | null;
  city: string | null;
  handover_date: string | null;
  legal_status: string | null;
  description: string | null;
  highlights: unknown;
}

export interface BuildingSourceRow {
  id: string;
  name: string;
  total_floors: number | null;
  description: string | null;
}

export interface UnitSourceRow {
  id: string;
  code: string;
  building_name: string | null;
  floor: number | null;
  unit_type: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  area_gross_m2: string | number | null;
  area_net_m2: string | number | null;
  direction: string | null;
  balcony_direction: string | null;
  view: string | null;
  price: string | number | null;
  price_note: string | null;
  status: 'available' | 'reserved' | 'sold';
}

export interface AmenitySourceRow {
  id: string;
  category: string | null;
  name: string;
  description: string | null;
  is_internal: boolean;
  distance_km: string | number | null;
  travel_min: number | null;
}

export interface PolicySourceRow {
  id: string;
  policy_type: string;
  title: string;
  content: string;
  valid_from: string | null;
  valid_to: string | null;
}

export interface FaqSourceRow {
  id: string;
  question: string;
  answer: string;
}

export interface DocumentSourceRow {
  id: string;
  title: string;
  doc_type: string | null;
  version: string | null;
  extracted_text: string | null;
}

function cleanStr(val: string | null | undefined): string | null {
  if (typeof val !== 'string') return null;
  const cleaned = val
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function toNum(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function formatDateVN(isoDate: string | null | undefined): string | null {
  const s = cleanStr(isoDate);
  if (!s) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!match) return s;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatDecimalVN(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return rounded.toString().replace('.', ',');
}

function ensureSentenceEnding(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return '';
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Drops a leading label the template already prints, so "Tòa A1" does not become "tòa Tòa A1". */
function stripLabel(value: string, label: RegExp): string {
  const stripped = value.replace(label, '').trim();
  return stripped.length > 0 ? stripped : value;
}

const BUILDING_LABEL = /^(?:tòa|toà)\s+/iu;
/** Names that already say what kind of building they are: "Tháp B", "Block C", "Phân khu 1". */
const OTHER_BUILDING_KIND = /^(?:tháp|block|khu|phân khu)\s/iu;

function formatBuildingName(name: string): string {
  return OTHER_BUILDING_KIND.test(name) ? name : `tòa ${stripLabel(name, BUILDING_LABEL)}`;
}

function capitalizeFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase('vi') + text.slice(1);
}

function finalizeContent(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

export function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJsonStringify(v)}`).join(',')}}`;
}

function makeChunk(
  sourceType: SourceType,
  sourceId: string,
  chunkIndex: number,
  title: string,
  content: string,
  metadata: Record<string, unknown>,
): DesiredChunk {
  const finalContent = finalizeContent(content);
  const finalTitle = finalizeContent(title).slice(0, 120);
  return {
    sourceType,
    sourceId,
    chunkIndex,
    title: finalTitle,
    content: finalContent,
    metadata,
    contentHash: sha256Hex(finalContent),
    tokenCount: estimateVietnameseTokens(finalContent),
  };
}

export function buildProjectChunk(project: ProjectSourceRow): DesiredChunk {
  const name = cleanStr(project.name) ?? '';
  const developer = cleanStr(project.developer);
  const projectType = cleanStr(project.project_type);
  const locationParts = [
    cleanStr(project.address),
    cleanStr(project.district),
    cleanStr(project.city),
  ].filter((x): x is string => x !== null);

  let intro = `Dự án ${name}`;
  if (developer) intro += ` do ${developer} phát triển`;
  if (projectType) intro += `, loại hình ${projectType}`;
  if (locationParts.length > 0) intro += `, tại ${locationParts.join(', ')}`;

  const handover = formatDateVN(project.handover_date) ?? 'chưa công bố';
  const legal = cleanStr(project.legal_status) ?? 'chưa công bố';
  const description = cleanStr(project.description);
  const highlights = Array.isArray(project.highlights)
    ? project.highlights
        .map((h) => (typeof h === 'string' ? cleanStr(h) : null))
        .filter((h): h is string => h !== null)
    : [];

  const sentences = [
    ensureSentenceEnding(intro),
    `Bàn giao dự kiến ${handover}.`,
    `Tình trạng pháp lý: ${ensureSentenceEnding(legal)}`,
  ];
  if (description) sentences.push(ensureSentenceEnding(description));
  if (highlights.length > 0) {
    sentences.push(`Điểm nổi bật: ${highlights.join('; ')}.`);
  }

  return makeChunk('project', project.id, 0, `Dự án ${name}`, sentences.join(' '), {
    type: 'project',
  });
}

export function buildBuildingChunk(building: BuildingSourceRow, projectName: string): DesiredChunk {
  const bName = cleanStr(building.name) ?? '';
  const pName = cleanStr(projectName) ?? '';
  const floors = toNum(building.total_floors);
  const description = cleanStr(building.description);

  let intro = `${capitalizeFirst(formatBuildingName(bName))} của dự án ${pName}`;
  if (floors !== null) {
    intro += ` có ${floors} tầng`;
  }
  const parts = [ensureSentenceEnding(intro)];
  if (description) parts.push(ensureSentenceEnding(description));

  return makeChunk('building', building.id, 0, bName, parts.join(' '), {
    building: bName,
    ...(floors !== null ? { total_floors: floors } : {}),
  });
}

const UNIT_STATUS_VN: Record<UnitSourceRow['status'], string> = {
  available: 'còn trống',
  reserved: 'đã đặt chỗ',
  sold: 'đã bán',
};

export function buildUnitChunk(unit: UnitSourceRow): DesiredChunk {
  const code = cleanStr(unit.code) ?? '';
  const building = cleanStr(unit.building_name);
  const floor = toNum(unit.floor);
  const unitType = cleanStr(unit.unit_type);
  const bedrooms = toNum(unit.bedrooms);
  const bathrooms = toNum(unit.bathrooms);
  const areaNet = toNum(unit.area_net_m2);
  const areaGross = toNum(unit.area_gross_m2);
  const direction = cleanStr(unit.direction);
  const balconyDirection = cleanStr(unit.balcony_direction);
  const view = cleanStr(unit.view);
  const price = toNum(unit.price);
  const priceNote = cleanStr(unit.price_note);

  const attrs: string[] = [`Căn ${code}`];
  if (building) attrs.push(formatBuildingName(building));
  if (floor !== null) attrs.push(`tầng ${floor}`);
  if (unitType) attrs.push(unitType);
  if (bedrooms !== null) attrs.push(`${bedrooms} phòng ngủ`);
  if (bathrooms !== null) attrs.push(`${bathrooms} phòng tắm`);
  if (areaNet !== null && areaNet > 0) attrs.push(`diện tích thông thủy ${formatAreaM2(areaNet)}`);
  if (areaGross !== null && areaGross > 0) {
    attrs.push(`diện tích tim tường ${formatAreaM2(areaGross)}`);
  }
  if (direction) attrs.push(`hướng ${stripLabel(direction, /^hướng\s+/iu)}`);
  if (balconyDirection) {
    attrs.push(`ban công hướng ${stripLabel(balconyDirection, /^(?:ban công\s+)?hướng\s+/iu)}`);
  }
  if (view) attrs.push(`view ${stripLabel(view, /^view\s+/iu)}`);

  const priceText =
    price !== null && Number.isSafeInteger(price) && price >= 0
      ? formatVndWords(price)
      : 'chưa công bố giá';
  const priceSentence = priceNote
    ? ensureSentenceEnding(`Giá ${priceText}; ${priceNote}`)
    : `Giá ${priceText}.`;
  const statusText = UNIT_STATUS_VN[unit.status];

  // PostgreSQL full-text reads "A1-1102" as "a1" and the negative number "-1102", so a search for
  // "1102" never matches. Repeating the code with spaces makes each part searchable.
  const spacedCode = code.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const codeSentence = spacedCode !== '' && spacedCode !== code ? ` Mã căn: ${spacedCode}.` : '';

  const content = `${attrs.join(', ')}. ${priceSentence} Trạng thái: ${statusText}.${codeSentence}`;

  const metadata: Record<string, unknown> = {
    status: unit.status,
    ...(bedrooms !== null ? { bedrooms } : {}),
    ...(price !== null ? { price } : {}),
    ...(areaNet !== null ? { area_net_m2: areaNet } : {}),
    ...(building ? { building } : {}),
    ...(floor !== null ? { floor } : {}),
    ...(direction ? { direction } : {}),
  };

  return makeChunk('unit', unit.id, 0, `Căn ${code}`, content, metadata);
}

export function buildAmenityChunk(amenity: AmenitySourceRow): DesiredChunk {
  const name = cleanStr(amenity.name) ?? '';
  const category = cleanStr(amenity.category);
  const description = cleanStr(amenity.description);
  const distanceKm = toNum(amenity.distance_km);
  const travelMin = toNum(amenity.travel_min);

  const scopeLabel = amenity.is_internal ? 'nội khu' : 'xung quanh';
  const header = category
    ? `Tiện ích ${scopeLabel} - ${category}: ${name}.`
    : `Tiện ích ${scopeLabel}: ${name}.`;

  const parts = [header];
  if (description) parts.push(ensureSentenceEnding(description));

  if (!amenity.is_internal || (distanceKm !== null && distanceKm > 0)) {
    const distParts: string[] = [];
    if (distanceKm !== null && distanceKm > 0) {
      distParts.push(`Cách dự án ${formatDecimalVN(distanceKm)} km`);
    }
    if (travelMin !== null && travelMin > 0) {
      distParts.push(
        distParts.length > 0
          ? `khoảng ${travelMin} phút di chuyển`
          : `Khoảng ${travelMin} phút di chuyển`,
      );
    }
    if (distParts.length > 0) {
      parts.push(`${distParts.join(', ')}.`);
    }
  }

  return makeChunk('amenity', amenity.id, 0, name, parts.join(' '), {
    internal: amenity.is_internal,
    ...(category ? { category } : {}),
  });
}

const POLICY_TYPE_VN: Record<string, string> = {
  payment: 'thanh toán',
  discount: 'ưu đãi chiết khấu',
  loan: 'hỗ trợ vay vốn',
  booking: 'đặt chỗ',
  other: 'bán hàng khác',
};

export function buildPolicyChunk(policy: PolicySourceRow): DesiredChunk {
  const typeLabel = POLICY_TYPE_VN[policy.policy_type] ?? policy.policy_type;
  const title = cleanStr(policy.title) ?? '';
  const contentBody = cleanStr(policy.content) ?? '';
  const validFrom = formatDateVN(policy.valid_from);
  const validTo = formatDateVN(policy.valid_to);

  const shortTitle = stripLabel(title, /^chính sách\s+/iu);
  const heading = shortTitle.toLocaleLowerCase('vi').startsWith(typeLabel)
    ? `Chính sách ${shortTitle}`
    : `Chính sách ${typeLabel}: ${shortTitle}`;
  const parts = [ensureSentenceEnding(heading), ensureSentenceEnding(contentBody)];
  if (validFrom && validTo) {
    parts.push(`Hiệu lực từ ${validFrom} đến ${validTo}.`);
  } else if (validFrom) {
    parts.push(`Hiệu lực từ ${validFrom}.`);
  } else if (validTo) {
    parts.push(`Hiệu lực đến ${validTo}.`);
  }

  return makeChunk('policy', policy.id, 0, title, parts.join(' '), {
    policy_type: policy.policy_type,
    ...(policy.valid_to ? { valid_to: policy.valid_to } : {}),
  });
}

export function buildFaqChunk(faq: FaqSourceRow): DesiredChunk {
  const question = cleanStr(faq.question) ?? '';
  const answer = cleanStr(faq.answer) ?? '';
  return makeChunk('faq', faq.id, 0, question, `Câu hỏi: ${question} Trả lời: ${answer}`, {
    type: 'faq',
  });
}

export function buildDocumentChunks(doc: DocumentSourceRow): DesiredChunk[] {
  // Line breaks must survive until the text is split: they are the paragraph boundaries
  const text = doc.extracted_text;
  if (!text || !cleanStr(text)) return [];

  const title = cleanStr(doc.title) ?? 'Tài liệu dự án';
  const version = cleanStr(doc.version);
  const docType = cleanStr(doc.doc_type);
  const texts = splitDocumentChunks(title, version, text);

  return texts.map((chunkText, idx) =>
    makeChunk('document', doc.id, idx, `${title} (#${idx + 1})`, chunkText, {
      chunk_index: idx,
      ...(docType ? { doc_type: docType } : {}),
      ...(version ? { version } : {}),
    }),
  );
}
