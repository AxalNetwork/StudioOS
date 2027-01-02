/**
 * #11236 (D11236): when a member's notification digest is due. The slot is 09:00 on their own clock, every day or on
 * Mondays. It opens at 09:00 and stays open until midnight, so a tick that is late, skipped or whose send failed does
 * not cost them the day. A digest is due when something was waiting before its slot opened.
 */
const SLOT = '09:00';

/** `at` on the clock of `tz` as `YYYY-MM-DDTHH:MM`, which sorts as text. A zone the runtime does not know reads as UTC. */
function localStamp(tz: string, at: Date): string {
  const parts = (timeZone: string) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((p) => [p.type, p.value]));
  let p: Record<string, string>;
  try { p = parts(tz || 'UTC'); } catch { p = parts('UTC'); }
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * The zone a member's 09:00 is read in. Every settings row is created with `quiet_hours_tz` UTC, so UTC with no quiet
 * hours set is nobody's choice and the profile's timezone is used.
 */
export function digestTimeZone(s: { quiet_hours_tz: string | null; quiet_hours_start: string | null; quiet_hours_end: string | null; timezone: string | null }): string {
  const chosen = s.quiet_hours_tz && (s.quiet_hours_tz !== 'UTC' || (s.quiet_hours_start && s.quiet_hours_end));
  return (chosen ? s.quiet_hours_tz : s.timezone) || 'UTC';
}

/** The local date whose 09:00 slot is open at `now`, or null before 09:00. Weekly: this week's Monday, on any day after it. */
export function openDigestSlot(tz: string, cadence: 'daily' | 'weekly', now: Date): string | null {
  const [day, time] = localStamp(tz, now).split('T');
  if (time < SLOT) return null;
  if (cadence === 'daily') return day;
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** True when a row stored at `createdAt` (SQLite's UTC text) was already waiting when `slot` opened. */
export function waitedForSlot(tz: string, slot: string, createdAt: string): boolean {
  const at = new Date(`${createdAt.slice(0, 19).replace(' ', 'T')}Z`);
  return !Number.isFinite(at.getTime()) || localStamp(tz, at) < `${slot}T${SLOT}`;
}
