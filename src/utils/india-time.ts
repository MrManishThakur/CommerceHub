/** Reports use Indian days. India is always 5:30 ahead of UTC, without daylight saving. */
export const INDIA_TIME_ZONE = 'Asia/Kolkata';
const OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar date in India, such as "2026-01-31". */
export function getIndiaDate(at = new Date()): string {
  return new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** 0 to 23. */
export function getIndiaHour(at = new Date()): number {
  return new Date(at.getTime() + OFFSET_MS).getUTCHours();
}

export function getPreviousIndiaDate(at = new Date()): string {
  return getIndiaDate(new Date(at.getTime() - DAY_MS));
}

/** Works on calendar dates such as "2026-01-31". `days` can be negative. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Works on months such as "2026-01". `months` can be negative. */
export function addMonths(month: string, months: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 7);
}

/** `end` is the first moment of the next day, so use "at or after start, and before end". */
export function getIndiaDayRange(date: string): { start: Date; end: Date } {
  const start = new Date(`${date}T00:00:00+05:30`);
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** "2026-01-31" becomes "31 January 2026". */
export function formatIndiaDate(date: string): string {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}
