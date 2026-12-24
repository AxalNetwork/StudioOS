// D10615 part 5 (#10615): the Follow-up answers page's words and counts, pure for the Node test.
import { cohortLabel, count, utcDay } from './acceptedWorkModel.js';

export const LIST = '/admin/analytics/follow-ups';
export const ANSWERS = [['yes', 'Yes', '✓'], ['no', 'No', '✕'], ['unknown', 'Unknown', '?']];
export const wordOf = (answer) => ANSWERS.find(([key]) => key === answer)?.[1] ?? 'Not recorded';
export const nameOf = (a) => a.name || `Account ${a.id}`;
export const isSettled = (a) => Boolean(a.latest) && a.latest.answer !== 'unknown';

export const VIEWS = ['open', 'answered', 'early'];
export const viewOf = (params) => (VIEWS.includes(params.get('show')) ? params.get('show') : 'open');

/** Which accounts a view lists. `kept` holds the ones answered on this visit, so a saved row stays where it was. */
export function inView(a, view, kept = new Set()) {
  if (!a.reached) return view === 'early';
  if (view === 'open') return !isSettled(a) || kept.has(a.id);
  return view === 'answered' && isSettled(a);
}
export function totals(cohorts) {
  const all = cohorts.flatMap((c) => c.accounts);
  return Object.fromEntries(VIEWS.map((v) => [v, all.filter((a) => inView(a, v)).length]));
}

/** One cohort's progress, counted from its rows so a saved answer moves it at once. */
export function progressOf(c) {
  const asked = c.accounts.filter((a) => a.reached);
  const answered = asked.filter(isSettled).length;
  return { asked: asked.length, answered, complete: asked.length > 0 && answered === asked.length };
}
export const windowLine = (c) => (c.window_closes_utc ? `window ${c.closed ? 'closed' : 'closes'} ${utcDay(c.window_closes_utc)}` : 'no account has reached day 14');

export const sinceLine = (a) => (a.packets_since === 0 ? 'No packet sent' : a.packets_since === 1 ? `1 packet sent, ${utcDay(a.latest_packet_at)}` : `${a.packets_since} packets sent, latest ${utcDay(a.latest_packet_at)}`);
export const byLine = (s) => (s.by_you ? 'you' : s.by || 'an account that was deleted');

/** The first day an account still before day 14 reaches it. */
export const firstDay14 = (cohorts) => cohorts.flatMap((c) => c.accounts).filter((a) => !a.reached).map((a) => a.day14_at).sort()[0] ?? null;

/** Which weekly snapshots an answer counts in. */
export function countsLine({ counts }, next) {
  if (!counts) return 'No weekly snapshot counts it: a newer answer replaced it first, or its cohort had left the list.';
  if (counts.last === counts.first) return `Snapshot ${utcDay(counts.first)}`;
  if (counts.last) return `Snapshots ${utcDay(counts.first)} to ${utcDay(counts.last)}`;
  return counts.first >= next ? `From snapshot ${utcDay(counts.first)}, the next one` : `Every snapshot from ${utcDay(counts.first)}`;
}

/** What the rail may read back: counts and no name. */
export const followUpCoverage = (cohorts) => cohorts.map((c) => [c, progressOf(c)]).filter(([, p]) => p.asked).map(([c, p]) => `${cohortLabel(c)}: ${p.answered} of ${count(p.asked, 'account')} answered`);
