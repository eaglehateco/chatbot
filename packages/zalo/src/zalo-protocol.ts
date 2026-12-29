import type { ZaloBotErrorCode } from '@app/shared-types';

/**
 * Every Zalo Bot Platform detail lives in this file.
 * Source: https://bot.zaloplatforms.com/docs (sendMessage, setWebhook, webhook, error-code).
 */
export const ZALO_MAX_TEXT_CHARS = 2_000;
export const ZALO_SECRET_HEADER = 'x-bot-api-secret-token';
export const ZALO_SECRET_MIN_CHARS = 8;
export const ZALO_SECRET_MAX_CHARS = 256;
export const ZALO_EVENT_TEXT = 'message.text.received';
export const ZALO_CHAT_PRIVATE = 'PRIVATE';

/**
 * Maps `error_code` from the response body (or the HTTP status when there is no JSON body).
 * Note: Zalo documents 403 as "internal server error, retry later", not as a permission error, and
 * 429 as the monthly message quota, which a retry cannot fix.
 */
export function mapZaloError(code: number): { code: ZaloBotErrorCode; retryable: boolean } {
  switch (code) {
    case 401:
      return { code: 'TOKEN_INVALID', retryable: false };
    case 410:
    case 422:
      return { code: 'RECIPIENT_UNAVAILABLE', retryable: false };
    case 423:
      return { code: 'CONTENT_BLOCKED', retryable: false };
    case 429:
      return { code: 'QUOTA_EXCEEDED', retryable: false };
    case 403:
    case 408:
      return { code: 'UPSTREAM', retryable: true };
    default:
      return code >= 500
        ? { code: 'UPSTREAM', retryable: true }
        : { code: 'INVALID', retryable: false };
  }
}
