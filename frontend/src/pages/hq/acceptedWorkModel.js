// D10615 (#10615): the Accepted work tab's words and links, pure for the Node test.

/** `2026-12-15` or an ISO stamp, as `15 Dec 2026`, always in UTC. */
export function utcDay(value) {
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00Z` : value);
  return Number.isNaN(d.getTime()) ? 'an unknown day' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
export const cohortLabel = (c) => `Week of ${utcDay(c.id)}`;
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const PANELS = ['exclusions', 'continuation'];
/** What the address says. An unknown panel is the tab itself. */
export function placeOf(params) {
  const panel = params.get('panel');
  return { cutoff: params.get('cutoff') || '', cohorts: (params.get('cohorts') || '').split(',').filter(Boolean), panel: PANELS.includes(panel) ? panel : null };
}
export function hrefOf({ cutoff, cohorts = [], panel } = {}) {
  const q = new URLSearchParams({ view: 'accepted-work', ...(cutoff ? { cutoff } : {}), ...(cohorts.length ? { cohorts: cohorts.join(',') } : {}), ...(panel ? { panel } : {}) });
  return `/admin/analytics?${q}`;
}

/** One figure over its own denominator, or why there is none yet. */
export function measureOf(m, unit) {
  if (m.denominator > 0) return { value: m.numerator, of: m.denominator, note: unit };
  return { value: null, of: null, note: `0 of ${count(m.immature, 'account')} ${m.immature === 1 ? 'has' : 'have'} reached day ${m.window_days[1]}${m.first_mature_on ? ` · first on ${utcDay(m.first_mature_on)}` : ''}` };
}

/** The sentence under a cohort: who is in both windows, and who is left out. */
export function maturityLine(c) {
  const first = c.first_acceptance.immature;
  const second = c.different_packet.immature;
  if (!second) return `Every account has reached day 14, so all ${c.accounts} count in both windows.`;
  return `${first ? `${count(first, 'account')} ${first === 1 ? 'has' : 'have'} not reached day 7 and ` : ''}${second} ${second === 1 ? 'has' : 'have'} not reached day 14. An account that is not mature is left out of a denominator, never counted as no.`;
}

export const resubmitted = (n) => (n === 0 ? 'no resubmissions' : `${count(n, 'resubmission')} counted once`);
export const figure = (f) => (f.value === null ? 'Not recorded' : f.of === null ? String(f.value) : `${f.value} of ${f.of}`);
export const excludedTotal = (cohorts) => cohorts.reduce((n, c) => n + c.excluded, 0);

/** The live region's words once a read lands. */
export function announcement(read) {
  if (!read.available) return '';
  const names = read.compared.map(cohortLabel);
  return `Snapshot ${read.snapshot.id} loaded. Cutoff ${utcDay(read.snapshot.cutoff_utc)}, midnight UTC.${names.length === 2 ? ` Comparing ${names[0]} and ${names[1]}.` : ''}`;
}

/** Whether any compared account has reached day 7. Before that no count is drawn. */
export const anyMature = (read) => read.compared.some((c) => c.first_acceptance.denominator > 0);

/** What the rail may read back: counts this page drew, and nothing when there are none. */
export function acceptedCoverage(read) {
  if (!read?.available || !anyMature(read)) return [];
  return read.compared.flatMap((c) => [
    `${cohortLabel(c)}: ${count(c.accepted_packets, 'accepted packet')} from ${count(c.accounts, 'account')}`,
    c.first_acceptance.denominator ? `${cohortLabel(c)}: ${figure({ value: c.first_acceptance.numerator, of: c.first_acceptance.denominator })} mature accounts had a first acceptance in days 0 to 7` : null,
  ]).filter(Boolean);
}
