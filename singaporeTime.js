// Singapore uses UTC+8 without daylight-saving changes. Shift once, then use
// UTC accessors so the host timezone (including Workers' UTC) never participates.
export const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

export function sgtDateParts(date = new Date()) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  const shifted = new Date(date.getTime() + SGT_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

export function sgtDateStamp(date = new Date()) {
  const parts = sgtDateParts(date);
  if (!parts) return null;
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}
