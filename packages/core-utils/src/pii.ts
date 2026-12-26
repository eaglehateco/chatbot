import { normalizePhoneVN } from './normalize';

export const MASK_PHONE = '[SĐT đã ẩn]';
export const MASK_EMAIL = '[email đã ẩn]';
export const MASK_ID_NUMBER = '[số giấy tờ đã ẩn]';

const EMAIL_IN_TEXT_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

/**
 * Matches potential Vietnam mobile numbers in free text, including spaces, dots, dashes, (+84), (091)
 * and numbers glued to words (`zalo0912345678`). Only a neighbouring digit rules a candidate out.
 * Each candidate is verified with `normalizePhoneVN` before replacing to avoid false positives on prices/codes.
 */
const PHONE_CANDIDATE_REGEX =
  /(?<!\d)(?:(?:\(\+?84\)|\+?84)(?:\s*\(0\))?(?:[\s.-]*\d){9}|\(0\d{1,3}\)(?:[\s.-]*\d){6,8}|0(?:[\s.-]*\d){9})(?!\d)/g;

/**
 * Matches 9-digit CMND or 12-digit CCCD consecutive numbers not adjacent to decimals/thousand separators
 * and not followed by VND currency units.
 */
const ID_NUMBER_REGEX =
  /(?<![\d.,A-Za-z+-])(\d{12}|\d{9})(?![\d.,A-Za-z])(?!\s*(?:đ|₫|đồng|vnd|vnđ|tỷ|ty|tỉ|triệu|trieu|tr)(?![A-Za-zÀ-ỹ\d]))/giu;

const CURRENCY_FOLLOWING_REGEX =
  /^\s*(?:đ|₫|đồng|vnd|vnđ|tỷ|ty|tỉ|triệu|trieu|tr)(?![A-Za-zÀ-ỹ\d])/iu;

/**
 * Masks Vietnam phone numbers, emails, and 9/12-digit ID numbers (CMND/CCCD) in free text
 * while preserving prices (e.g. `3.200.000.000`), areas (`68,5 m2`), unit codes (`A1-1205`),
 * floors (`tầng 12`), and years (`2027`).
 */
export function maskPii(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return '';

  const normalized = text.normalize('NFC').replace(/[\u00A0\u202F]/g, ' ');

  // 1. Mask emails
  let out = normalized.replace(EMAIL_IN_TEXT_REGEX, MASK_EMAIL);

  // 2. Mask Vietnam mobile phone numbers (verified via normalizePhoneVN)
  out = out.replace(PHONE_CANDIDATE_REGEX, (match, offset: number, full: string) => {
    const trailing = full.slice(offset + match.length);
    if (CURRENCY_FOLLOWING_REGEX.test(trailing)) {
      return match;
    }
    const digits = match.replace(/\D/g, '').replace(/^840(?=\d{9}$)/, '84');
    return normalizePhoneVN(digits) !== null ? MASK_PHONE : match;
  });

  // 3. Mask 9-digit CMND or 12-digit CCCD
  out = out.replace(ID_NUMBER_REGEX, MASK_ID_NUMBER);

  return out;
}

/** Standard Pino redact configuration for API and Worker loggers. */
export const pinoRedactConfig = {
  paths: [
    '*.phone',
    '*.email',
    '*.phone_enc',
    '*.email_enc',
    'req.headers.authorization',
    'req.headers.cookie',
    '*.access_token',
    '*.refresh_token',
    '*.password',
    '*.token',
  ],
  censor: '[REDACTED]',
} as const;

const SENSITIVE_KEYS = new Set([
  'phone',
  'email',
  'phone_enc',
  'email_enc',
  'authorization',
  'cookie',
  'access_token',
  'refresh_token',
  'password',
  'token',
]);

/**
 * Deep-clones an object/array and replaces sensitive key values with `[REDACTED]`.
 * Safe against circular references and preserves Buffer/Date instances.
 */
export function redactObject<T>(input: T): T {
  const seen = new WeakMap<object, unknown>();

  function clone(value: unknown): unknown {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Buffer.isBuffer(value)) {
      return Buffer.from(value);
    }
    if (value instanceof Date) {
      return new Date(value.getTime());
    }
    if (seen.has(value)) {
      return seen.get(value);
    }
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      seen.set(value, arr);
      for (const item of value) {
        arr.push(clone(item));
      }
      return arr;
    }

    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = pinoRedactConfig.censor;
      } else {
        out[k] = clone(v);
      }
    }
    return out;
  }

  return clone(input) as T;
}
