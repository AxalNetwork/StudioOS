/**
 * D10639 part 2 (#10639): the runway bridge's calendar. Every date is a plain
 * ISO day ("2026-11-30") read as UTC, so a reader's time zone never moves a
 * month end. Pure: no clock.
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}
export const isMonth = (v: unknown): v is string => typeof v === 'string' && MONTH.test(v);
export const monthOf = (day: string) => day.slice(0, 7);

/** The last day of a month: "2028-02" → "2028-02-29". */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The last calendar month that is over on `today`: on 2026-12-31 it is still November. */
export const lastClosedMonth = (today: string) => addMonths(monthOf(today), -1);

/**
 * The day `months` after `from`, for a runway of one decimal: whole months by
 * the calendar (a month end stays a month end; any other day is clamped to the
 * month it lands in), then the tenth as that share of the next month's days.
 * Null past 100 years, where a date would say more than the figure knows.
 */
export function dateAfterMonths(from: string, months: number): string | null {
  if (!isDay(from) || !Number.isFinite(months) || months < 0 || months > 1200) return null;
  const tenths = Math.round(months * 10);
  const whole = Math.floor(tenths / 10), rest = tenths % 10;
  const target = addMonths(monthOf(from), whole), end = monthEnd(target);
  const landed = from === monthEnd(monthOf(from)) ? end : [`${target}-${from.slice(8)}`, end].sort()[0];
  if (!rest) return landed;
  const next = Number(monthEnd(addMonths(monthOf(landed), landed === end ? 1 : 0)).slice(8));
  return addDays(landed, Math.round((rest * next) / 10));
}

/** "early Oct 2027": a runway of one decimal does not know the day. */
export function aroundText(day: string | null): string | null {
  if (!day) return null;
  const d = Number(day.slice(8));
  const part = d <= 10 ? 'early' : d <= 20 ? 'mid' : 'late';
  return `${part} ${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
}
