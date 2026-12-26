/** Vietnam is UTC+7 all year round (no daylight saving time). */
const VN_UTC_OFFSET_MS = 7 * 60 * 60 * 1_000;

/** Calendar date in Vietnam as `YYYY-MM-DD`, regardless of the server timezone. */
export function formatVnDate(instant: Date): string {
  return new Date(instant.getTime() + VN_UTC_OFFSET_MS).toISOString().slice(0, 10);
}
