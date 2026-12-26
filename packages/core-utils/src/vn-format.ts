import { normalizePhoneVN } from './normalize';

const BILLION = 1_000_000_000;
const MILLION = 1_000_000;
const HUNDREDTH_BILLION = 10_000_000;
const HUNDREDTH_MILLION = 10_000;

function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/[\u00A0\u202F]/g, ' ');
}

function formatIntegerWithDots(n: number): string {
  return Math.trunc(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Number before `tỷ`/`triệu`/`m2`: dot-grouped thousands (`1.200`, `1.200,5`) or a decimal (`3,2`, `3.2`, `3,205`). */
const GROUPED_OR_DECIMAL = String.raw`\d{1,3}(?:\.\d{3})+(?:,\d{1,9})?|\d+(?:[.,]\d{1,9})?`;

/** Splits a `GROUPED_OR_DECIMAL` match. A dot followed by exactly 3 digits is a thousands separator. */
function splitNumber(raw: string): { int: string; frac: string } {
  const plain = /^\d{1,3}(?:\.\d{3})+(?:,|$)/.test(raw) ? raw.replace(/\./g, '') : raw;
  const [int = '0', frac = ''] = plain.replace(',', '.').split('.');
  return { int, frac };
}

/** Multiplies by 10^`zeros` using integer math only, to prevent IEEE-754 rounding drift. */
function parseScaledDecimal(raw: string, zeros: number): number {
  const { int, frac } = splitNumber(raw);
  return Number.parseInt(int + frac.slice(0, zeros).padEnd(zeros, '0'), 10);
}

/**
 * Formats a non-negative integer VND amount in natural Vietnamese without losing precision:
 * - `0` -> `"0 đồng"`
 * - `>= 1 tỷ`: uses `"X,YZ tỷ đồng"` if exact within 2 decimals, else full dot-grouped `"3.205.000.000 đồng"`
 * - `1 triệu .. < 1 tỷ`: uses `"X,YZ triệu đồng"` if exact within 2 decimals, else full dot-grouped `"1.255.000 đồng"`
 * - `< 1 triệu`: `"500.000 đồng"`
 */
export function formatVndWords(n: number): string {
  if (!Number.isFinite(n) || !Number.isSafeInteger(n) || n < 0) {
    throw new RangeError('VND amount must be a non-negative safe integer');
  }
  if (n === 0) {
    return '0 đồng';
  }

  if (n >= BILLION) {
    if (n % HUNDREDTH_BILLION === 0) {
      const hundredths = n / HUNDREDTH_BILLION;
      const intPart = Math.floor(hundredths / 100);
      const fracPart = hundredths % 100;
      if (fracPart === 0) {
        return `${intPart} tỷ đồng`;
      }
      if (fracPart % 10 === 0) {
        return `${intPart},${fracPart / 10} tỷ đồng`;
      }
      return `${intPart},${String(fracPart).padStart(2, '0')} tỷ đồng`;
    }
    return `${formatIntegerWithDots(n)} đồng`;
  }

  if (n >= MILLION) {
    if (n % HUNDREDTH_MILLION === 0) {
      const hundredths = n / HUNDREDTH_MILLION;
      const intPart = Math.floor(hundredths / 100);
      const fracPart = hundredths % 100;
      if (fracPart === 0) {
        return `${intPart} triệu đồng`;
      }
      if (fracPart % 10 === 0) {
        return `${intPart},${fracPart / 10} triệu đồng`;
      }
      return `${intPart},${String(fracPart).padStart(2, '0')} triệu đồng`;
    }
    return `${formatIntegerWithDots(n)} đồng`;
  }

  return `${formatIntegerWithDots(n)} đồng`;
}

const MONEY_TAIL = String.raw`(?:\s*(?:đồng|dong|vnđ|vnd|đ|₫))?(?:\s*\/\s*(?:căn|can|m2|m²|tháng|thang|năm|nam))?(?![\dA-Za-zÀ-ỹ])`;
const SCALED_BILLION_REGEX = new RegExp(
  String.raw`(?<![\d.,A-Za-z])(${GROUPED_OR_DECIMAL})\s*(?:tỷ|tỉ|ty)${MONEY_TAIL}`,
  'giu',
);
const SCALED_MILLION_REGEX = new RegExp(
  String.raw`(?<![\d.,A-Za-z])(${GROUPED_OR_DECIMAL})\s*(?:triệu|trieu|tr)${MONEY_TAIL}`,
  'giu',
);
const AREA_REGEX = new RegExp(
  String.raw`(?<![\d.,A-Za-z/])(${GROUPED_OR_DECIMAL})\s*(?:m2|m²|mét\s+vuông|met\s+vuong)(?![\dA-Za-zÀ-ỹ])`,
  'giu',
);

function blankSpan(source: string, start: number, length: number): string {
  return source.slice(0, start) + ' '.repeat(length) + source.slice(start + length);
}

/**
 * Extracts all VND money amounts from Vietnamese text (ordered by position).
 * Understands: `3,2 tỷ`, `3.2 tỷ`, `3 tỷ 200 triệu`, `3 tỷ 2`, `3.200.000.000`, `3,200,000,000`, `3200000000`,
 * `3.200.000.000đ`, `3,2 tỷ đồng`, `850 triệu`, `850tr`, `1,5 tỷ/căn`, `60 triệu/m2`, `500.000 đồng`, `0 đồng`.
 * Ignores areas (`68 m2`), floors, bedrooms, years, percentages, unit codes, and phone numbers.
 */
export function extractMoneyVnd(text: string): number[] {
  if (typeof text !== 'string' || text.length === 0) return [];

  let work = normalizeText(text);
  const found: { start: number; value: number }[] = [];

  const collect = (regex: RegExp, calc: (match: RegExpExecArray) => number | null): void => {
    regex.lastIndex = 0;
    const spans: { start: number; length: number; value: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = regex.exec(work)) !== null) {
      const val = calc(m);
      if (val !== null && Number.isSafeInteger(val) && val >= 0) {
        spans.push({ start: m.index, length: m[0].length, value: val });
      }
    }
    for (const s of spans) {
      found.push({ start: s.start, value: s.value });
      work = blankSpan(work, s.start, s.length);
    }
  };

  // 1. Compound "3 tỷ 200 triệu" / "3 tỷ 50tr"
  collect(
    /(?<![\d.,A-Za-z])(\d+)\s*(?:tỷ|tỉ|ty)\s*(\d{1,3})\s*(?:triệu|trieu|tr)(?:\s*(?:đồng|dong|vnđ|vnd|đ|₫))?(?:\s*\/\s*(?:căn|can|m2|m²|tháng|thang|năm|nam))?(?![\dA-Za-zÀ-ỹ])/giu,
    (m) => Number.parseInt(m[1] ?? '0', 10) * BILLION + Number.parseInt(m[2] ?? '0', 10) * MILLION,
  );

  // 2. Shorthand "3 tỷ 2" (= 3,2 tỷ) / "3 tỷ 25" (= 3,25 tỷ), avoiding "3 tỷ 2 phòng ngủ" and dates "3 tỷ 12/2026"
  collect(
    /(?<![\d.,A-Za-z])(\d+)\s*(?:tỷ|tỉ|ty)\s+(\d{1,2})(?!\s*(?:phòng|phong|pn|wc|tầng|tang|m2|m²|mét|met|%|năm|nam|tháng|thang|căn|can|tòa|toa|triệu|trieu|tr|tỷ|tỉ|ty|nghìn|nghin|ngàn|ngan|\d|[/-]\s*\d))(?![\d.,A-Za-zÀ-ỹ])/giu,
    (m) => {
      const billions = Number.parseInt(m[1] ?? '0', 10);
      const fracStr = m[2] ?? '0';
      const divisor = fracStr.length === 1 ? 10 : 100;
      return billions * BILLION + (Number.parseInt(fracStr, 10) * BILLION) / divisor;
    },
  );

  // 3. Scaled tỷ: "3,2 tỷ", "3.2 tỷ", "3,2 tỷ đồng", "1,5 tỷ/căn"
  collect(SCALED_BILLION_REGEX, (m) => parseScaledDecimal(m[1] ?? '0', 9));

  // 4. Scaled triệu: "850 triệu", "850tr", "60 triệu/m2", "1,5 triệu đồng"
  collect(SCALED_MILLION_REGEX, (m) => parseScaledDecimal(m[1] ?? '0', 6));

  // 5. Explicit currency suffix: "3.200.000.000đ", "500.000 đồng", "16.000 đ/m2", "0 đồng"
  collect(
    /(?<![\d.,A-Za-z+-])(\d{1,3}(?:\.\d{3})+|\d{1,3}(?:,\d{3})+|\d+)\s*(?:đồng|dong|vnđ|vnd|đ|₫)(?:\s*\/\s*(?:căn|can|m2|m²|tháng|thang|năm|nam))?(?![\dA-Za-zÀ-ỹ])/giu,
    (m) => Number.parseInt((m[1] ?? '0').replace(/[.,]/g, ''), 10),
  );

  // 6. Bare dot-grouped integer with >= 2 thousand-groups (>= 1,000,000): "3.200.000.000", "850.000.000"
  collect(/(?<![\d.,A-Za-z+-])([1-9]\d{0,2}(?:\.\d{3}){2,})(?![\d.,A-Za-z])/gu, (m) =>
    Number.parseInt((m[1] ?? '0').replace(/\./g, ''), 10),
  );

  // 6b. Bare comma-grouped integer "3,200,000,000". Must end in ",000" so lists of unit numbers
  // such as "101,102,103" are not read as money.
  collect(/(?<![\d.,A-Za-z+-])([1-9]\d{0,2}(?:,\d{3})+,000)(?![\d.,A-Za-z])/gu, (m) =>
    Number.parseInt((m[1] ?? '0').replace(/,/g, ''), 10),
  );

  // 7. Bare plain large integer (8..12 digits, no leading 0, not a VN phone number): "3200000000"
  collect(
    /(?<![\d.,A-Za-z+-])([1-9]\d{7,11})(?!\s*(?:m2|m²|mét|met|%|tầng|tang|phòng|phong|pn|năm|nam))(?![\d.,A-Za-z])/giu,
    (m) => {
      const raw = m[1] ?? '';
      if (normalizePhoneVN(raw) !== null) {
        return null;
      }
      return Number.parseInt(raw, 10);
    },
  );

  found.sort((a, b) => a.start - b.start);
  return found.map((item) => item.value);
}

/**
 * Formats an area in square meters using Vietnamese decimal comma:
 * `68` -> `"68 m2"`, `68.5` -> `"68,5 m2"`, `68.25` -> `"68,25 m2"`.
 */
export function formatAreaM2(n: number): string {
  if (!Number.isFinite(n) || n <= 0) {
    throw new RangeError('Area must be a positive finite number');
  }
  const rounded = Math.round(n * 100) / 100;
  const formatted = rounded.toString().replace('.', ',');
  return `${formatted} m2`;
}

/**
 * Extracts area values in square meters (`68 m2`, `68m2`, `68,5 m²`, `68 mét vuông`, `68.5m2`, `1.200 m2`).
 * Does NOT match unit prices per m2 such as `60 triệu/m2` or `50.000.000đ/m2`.
 */
export function extractAreasM2(text: string): number[] {
  if (typeof text !== 'string' || text.length === 0) return [];

  const normalized = normalizeText(text);
  const areas: number[] = [];
  let m: RegExpExecArray | null;
  AREA_REGEX.lastIndex = 0;
  while ((m = AREA_REGEX.exec(normalized)) !== null) {
    const { int, frac } = splitNumber(m[1] ?? '0');
    const val = Number.parseFloat(`${int}.${frac || '0'}`);
    if (Number.isFinite(val) && val > 0) {
      areas.push(val);
    }
  }
  return areas;
}

/**
 * Checks whether an extracted numeric value matches any value in `allowedSet` within `tolerance`.
 * Default tolerance is `0` (exact match).
 */
export function matchesAny(
  extracted: number,
  allowedSet: Iterable<number>,
  tolerance: number = 0,
): boolean {
  if (!Number.isFinite(extracted) || !Number.isFinite(tolerance) || tolerance < 0) {
    return false;
  }
  for (const allowed of allowedSet) {
    if (Number.isFinite(allowed) && Math.abs(extracted - allowed) <= tolerance) {
      return true;
    }
  }
  return false;
}
