import type { MessengerErrorCode } from '@app/shared-types';

/** Every Messenger Platform detail lives in this file (see docs/meta-assumptions.md). */
export const META_SIGNATURE_HEADER = 'x-hub-signature-256';
export const META_SIGNATURE_PREFIX = 'sha256=';
export const META_MAX_TEXT_CHARS = 2_000;
export const META_MAX_BUTTONS = 3;
export const META_MAX_BUTTON_TITLE_CHARS = 20;
export const META_MAX_BUTTON_TEMPLATE_TEXT_CHARS = 640;
export const DEFAULT_META_GRAPH_VERSION = 'v26.0';

/** Error 10 is a permission error, except with these subcodes: the 24-hour window is closed */
const WINDOW_CLOSED_SUBCODES = new Set([2018278, 2534022]);

/** "Person isn't available" / "can't receive your messages": comes with code 551, 10 or 200 */
const USER_UNAVAILABLE_SUBCODES = new Set([1545041, 2018108]);

export function mapMetaError(
  httpStatus: number,
  code: number | undefined,
  subcode: number | undefined,
): { code: MessengerErrorCode; retryable: boolean } {
  if (subcode !== undefined && WINDOW_CLOSED_SUBCODES.has(subcode)) {
    return { code: 'WINDOW_CLOSED', retryable: false };
  }
  if (code === 551 || (subcode !== undefined && USER_UNAVAILABLE_SUBCODES.has(subcode))) {
    return { code: 'USER_UNAVAILABLE', retryable: false };
  }
  if (code === 190) return { code: 'TOKEN_INVALID', retryable: false };
  if (code === 10 || code === 200) return { code: 'PERMISSION', retryable: false };
  if (code === 4 || code === 613 || httpStatus === 429) {
    return { code: 'RATE_LIMIT', retryable: true };
  }
  if (httpStatus >= 500 || code === 1 || code === 2) return { code: 'UPSTREAM', retryable: true };
  return { code: 'INVALID', retryable: false };
}
