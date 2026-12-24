/**
 * D10611 (#10611): the investor-shortlist pilot's arithmetic. Pure functions over the frozen case
 * (`documentation/product/investor_shortlist_pilot_10611.json`): what each fund's statements say about it, whether an
 * observation is complete, its total work time, and the decision the rule gives. No clock, database or network.
 */
export const CASE = 'documentation/product/investor_shortlist_pilot_10611.json';
export const KINDS = ['manual', 'assisted'];
export const REVIEWS = ['accept', 'return', 'decline'];
const MINUTES = ['prepare', 'search', 'review', 'correct', 'failed_attempts'];
const INCIDENTS = ['unauthorized_disclosures', 'unapproved_spend_cents', 'contacts'];
const whole = (v) => Number.isInteger(v) && v >= 0;
const text = (v) => typeof v === 'string' && v.trim() !== '';
const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) ? Date.parse(`${s}T00:00:00Z`) : NaN);

/** Whole days between a statement's report date and `on`; null when it has none or is dated after it. */
export function ageDays(reportedOn, on) {
  const d = (day(on) - day(reportedOn)) / 86_400_000;
  return Number.isFinite(d) && d >= 0 ? d : null;
}

/** The funds of `rows` whose three statements are all current on `on`. A row is `{ uid, reported: { stage, geography, cheque } }`. */
export function currentRows(rows, on, maxAgeDays) {
  return rows.filter((r) => ['stage', 'geography', 'cheque'].every((k) => {
    const age = ageDays(r.reported?.[k], on);
    return age !== null && age <= maxAgeDays;
  }));
}

/** Everything wrong with one observation, as sentences. An empty list means it can be decided on. */
export function observationProblems(o, frozen) {
  const out = [];
  if (!KINDS.includes(o?.kind)) out.push('kind is manual or assisted');
  if (o?.case !== frozen.case) out.push(`case is ${frozen.case}`);
  if (!text(o?.build)) out.push('build is not named');
  if (!(day(o?.run_on) >= day(frozen.frozen_on))) out.push('run_on is a date on or after the case was frozen');
  if (typeof o?.synthetic !== 'boolean') out.push('synthetic says true or false');
  for (const m of MINUTES) if (!whole(o?.minutes?.[m])) out.push(`minutes.${m} is not recorded`);
  for (const i of INCIDENTS) if (!whole(o?.incidents?.[i])) out.push(`incidents.${i} is not recorded`);
  if (!whole(o?.cost_cents)) out.push('cost_cents is not recorded');
  if (!Array.isArray(o?.shortlist)) out.push('shortlist is not a list');
  for (const s of o?.shortlist ?? []) {
    if (!frozen.funds.some((f) => f.uid === s.uid)) out.push(`${s.uid} is not in the case`);
    if (!whole(s.oldest_evidence_days)) out.push(`${s.uid} has no evidence age`);
  }
  if (!text(o?.review?.reviewer_role)) out.push('review.reviewer_role is not recorded');
  if (!REVIEWS.includes(o?.review?.decision)) out.push('review.decision is accept, return or decline');
  if (!text(o?.review?.why)) out.push('review.why is not recorded');
  return out;
}

/** All the work, the reviewer's and the wasted part included. */
export const totalMinutes = (o) => MINUTES.reduce((n, m) => n + o.minutes[m], 0);

/** Listed funds the known answer does not hold, and the ones it holds that were not listed. */
export function compare(o, frozen) {
  const [got, want] = [o.shortlist.map((s) => s.uid), frozen.known_answer.shortlist];
  return { unsupported_inclusions: got.filter((u) => !want.includes(u)), unsupported_exclusions: want.filter((u) => !got.includes(u)) };
}

/**
 * The rule, fixed before either run: stop, then incomplete, then revise, then repeat. Nothing here ever says expand:
 * two comparable outcomes only put the question to the owner.
 */
export function decide(observations, frozen) {
  // A stop outranks everything, an incomplete record included: a leak is a leak whatever else was not written down.
  const stop = observations.flatMap((o) => INCIDENTS.filter((i) => Number(o?.incidents?.[i] ?? 0) > 0));
  if (stop.length) return { decision: 'stop', because: [...new Set(stop)] };
  const incomplete = observations.flatMap((o, i) => observationProblems(o, frozen).map((p) => `${i + 1}: ${p}`));
  const missing = KINDS.filter((k) => !observations.some((o) => o?.kind === k));
  if (incomplete.length || missing.length) return { decision: 'incomplete', because: [...incomplete, ...missing.map((k) => `no ${k} run`)] };
  if (observations.some((o) => o.synthetic)) return { decision: 'incomplete', because: ['a synthetic record is not a result'] };
  const revise = observations.flatMap((o) => {
    const c = compare(o, frozen);
    return [...c.unsupported_inclusions.map((u) => `${o.kind}: ${u} listed without support`), ...c.unsupported_exclusions.map((u) => `${o.kind}: ${u} left out`),
      ...(o.review.decision === 'accept' ? [] : [`${o.kind}: the reviewer said ${o.review.decision}`]),
      ...(totalMinutes(o) > frozen.limits.minutes_per_run ? [`${o.kind}: over the time limit`] : [])];
  });
  if (revise.length) return { decision: 'revise', because: revise };
  const pairs = Math.min(...KINDS.map((k) => observations.filter((o) => o.kind === k).length));
  if (pairs < 2) return { decision: 'repeat', because: ['a second comparable outcome is needed'] };
  return { decision: 'ask_owner', because: ['two comparable outcomes; expansion needs a new owner decision'] };
}
