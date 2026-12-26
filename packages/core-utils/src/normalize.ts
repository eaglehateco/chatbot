/**
 * Active Vietnam mobile subscriber first-digits after country code `+84` (or leading `0`).
 * Maintained as a single constant array for easy future updates.
 */
export const VN_MOBILE_PREFIXES = ['3', '5', '7', '8', '9'] as const;

const ALLOWED_PHONE_CHARS = /^[0-9+\s.()-]+$/;
const EMAIL_LOCAL_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const EMAIL_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const EMAIL_TLD_REGEX = /^[a-z]{2,63}$/;

function normalizeSpaces(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u00A0\u202F]/g, ' ')
    .trim();
}

/**
 * Normalizes a Vietnam mobile phone number to E.164 format (`+84XXXXXXXXX`).
 * Returns `null` if invalid (wrong length, non-mobile prefix, landlines, letters, malformed).
 */
export function normalizePhoneVN(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = normalizeSpaces(raw);
  if (cleaned.length === 0 || !ALLOWED_PHONE_CHARS.test(cleaned)) {
    return null;
  }

  // Only allow optional parentheses around a leading country code such as (+84) or (84)
  let work = cleaned;
  if (work.includes('(') || work.includes(')')) {
    const parenMatch = /^\((\+?84)\)(.*)$/.exec(work);
    if (!parenMatch) {
      return null;
    }
    const prefix = parenMatch[1] ?? '';
    const rest = parenMatch[2] ?? '';
    if (rest.includes('(') || rest.includes(')') || rest.includes('+')) {
      return null;
    }
    work = `${prefix}${rest}`;
  }

  // Plus sign is only valid at position 0
  if (work.indexOf('+', 1) !== -1) {
    return null;
  }

  const compact = work.replace(/[\s.-]/g, '');

  let subscriber: string;
  if (compact.startsWith('+84')) {
    subscriber = compact.slice(3);
  } else if (compact.startsWith('84')) {
    subscriber = compact.slice(2);
  } else if (compact.startsWith('0')) {
    subscriber = compact.slice(1);
  } else {
    return null;
  }

  // Must be exactly 9 digits after country code, starting with an active mobile prefix
  if (!/^\d{9}$/.test(subscriber)) {
    return null;
  }

  const firstDigit = subscriber[0];
  if (!firstDigit || !(VN_MOBILE_PREFIXES as readonly string[]).includes(firstDigit)) {
    return null;
  }

  return `+84${subscriber}`;
}

export function isVietnamMobile(raw: string): boolean {
  return normalizePhoneVN(raw) !== null;
}

/**
 * Trims and lowercases an email address and validates structure without trying to "fix" typos.
 * Returns `null` if invalid.
 */
export function normalizeEmail(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = normalizeSpaces(raw).toLowerCase();
  if (normalized.length === 0 || normalized.length > 254 || /\s/.test(normalized)) {
    return null;
  }

  const atParts = normalized.split('@');
  if (atParts.length !== 2) {
    return null;
  }

  const local = atParts[0] ?? '';
  const domain = atParts[1] ?? '';

  if (
    local.length === 0 ||
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !EMAIL_LOCAL_REGEX.test(local)
  ) {
    return null;
  }

  if (
    domain.length < 3 ||
    domain.length > 253 ||
    !domain.includes('.') ||
    domain.startsWith('.') ||
    domain.endsWith('.') ||
    domain.includes('..')
  ) {
    return null;
  }

  const labels = domain.split('.');
  if (labels.length < 2) {
    return null;
  }

  for (const label of labels) {
    if (!EMAIL_LABEL_REGEX.test(label)) {
      return null;
    }
  }

  const tld = labels[labels.length - 1] ?? '';
  if (!EMAIL_TLD_REGEX.test(tld)) {
    return null;
  }

  return normalized;
}

/** Extracts the last 4 digits of a normalized phone number for masked display. */
export function phoneLast4(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  if (digits.length < 4) {
    throw new RangeError('Phone number must contain at least 4 digits');
  }
  return digits.slice(-4);
}
