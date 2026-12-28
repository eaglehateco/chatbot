/**
 * Lỗi xác thực của Gemini. Khóa sai/hết hạn thường trả HTTP 400 (`API_KEY_INVALID`), không phải 401.
 */
export function isGeminiAuthFailure(status: number, bodyText: string): boolean {
  if (status === 401 || status === 403) return true;
  return status === 400 && /API_KEY_INVALID|API key (not valid|expired|not found)/i.test(bodyText);
}
