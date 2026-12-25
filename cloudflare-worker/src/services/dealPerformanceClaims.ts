/**
 * D10651 part 2 (#10651) — the rules for reusing a performance claim, as pure functions: what each kind of claim must
 * record, how a reading of its source is compared with it, and what state its events add up to. Nothing here reads D1.
 *
 * THE STATE IS WORKED OUT, NEVER STORED OR SENT. `foldClaim` replays a claim's append-only events in order and
 * answers its wording, reviews, conflict, blockers and placements. Replaying the events up to an earlier one rebuilds
 * that moment. No client can send a state.
 *
 * TWO REVIEWS. Data validation compares the claim with a source record. The sign-off is a named person's, with a
 * recorded qualification, who neither prepared the claim nor recorded its evidence. A passed validation never fills it.
 *
 * WHAT RESTARTS THE REVIEWS. A new version, a changed calculation, a failed validation and a resolved conflict each
 * make both reviews count again from that point. Placements that quote the figure go back for review; a placement
 * that only links the source keeps the permission its last sign-off gave it.
 *
 * NOT HERE: a source's withdrawal, its usage rights and released wordings (#10614), and campaign reuse (#10642).
 * `rights` is recorded as text and decides nothing.
 */
import { RELEASE_AUDIENCES, type ReleaseAudience } from './dealPackageManifest';

export const CLAIM_KINDS = ['personal_experience', 'portfolio_relationship', 'financing_announcement', 'valuation', 'fund_return'] as const;
export type ClaimKind = typeof CLAIM_KINDS[number];

/** The facts of one version. `null` is "Not recorded"; nothing is guessed and a recorded 0 stays 0. */
export type ClaimFacts = {
  wording: string | null;
  subject: string | null;
  role: string | null;
  figure: string | null;
  period_start: string | null;
  period_end: string | null;
  as_of: string | null;
  population_counted: number | null;
  population_total: number | null;
  population_unit: string | null;
  /** How the wording itself says which part of the population it counts. */
  population_selection: string | null;
  basis: string | null;
  gross_net: 'gross' | 'net' | null;
  comparison_source: string | null;
  rights: string | null;
  caveat: string | null;
  /** Words the claim must carry ("committed, not yet closed"). `[]` records that it needs none. */
  qualifiers: string[] | null;
  audiences: ReleaseAudience[] | null;
};
export type FactKey = keyof ClaimFacts;

/** One reading of a source record. It holds only what the source says about the facts below. */
export type SourceReading = Pick<ClaimFacts, 'role' | 'figure' | 'period_start' | 'period_end' | 'as_of' | 'population_counted'
  | 'population_total' | 'basis' | 'gross_net' | 'comparison_source' | 'qualifiers'> & { label: string | null; version: string | null };

type FactType = 'text' | 'date' | 'count' | 'gross_net' | 'phrases' | 'audiences';
const TEXT_MAX: Partial<Record<string, number>> = { wording: 2000, caveat: 2000, label: 200, version: 200 };
const LIST_MAX = 10;

const FACT_TYPES: Record<FactKey, FactType> = {
  wording: 'text', subject: 'text', role: 'text', figure: 'text', period_start: 'date', period_end: 'date', as_of: 'date',
  population_counted: 'count', population_total: 'count', population_unit: 'text', population_selection: 'text',
  basis: 'text', gross_net: 'gross_net', comparison_source: 'text', rights: 'text', caveat: 'text',
  qualifiers: 'phrases', audiences: 'audiences',
};
const READING_TYPES: Record<keyof SourceReading, FactType> = {
  label: 'text', version: 'text', role: 'text', figure: 'text', period_start: 'date', period_end: 'date', as_of: 'date',
  population_counted: 'count', population_total: 'count', basis: 'text', gross_net: 'gross_net', comparison_source: 'text',
  qualifiers: 'phrases',
};
export const FACT_KEYS = Object.keys(FACT_TYPES) as FactKey[];

const PERIOD = ['period_start', 'period_end'] as const;
const POPULATION = ['population_counted', 'population_total'] as const;
/** Every claim records these before it is reused (PCR-01), whatever its kind. `role` has its own blocker. */
const ALWAYS = ['subject', 'basis', 'caveat', 'qualifiers', 'audiences'] as const;

/**
 * Per kind: whose claim it is, which further facts it needs, and which it does not have (so an empty one reads "not
 * applicable", never "Not recorded"). `compares` are the facts a validation checks against the source.
 */
export const KIND_RULES: Record<ClaimKind, {
  subject_kind: 'person' | 'company' | 'fund';
  needs: readonly FactKey[];
  not_applicable: readonly FactKey[];
  compares: readonly (FactKey & keyof SourceReading)[];
}> = {
  personal_experience: {
    subject_kind: 'person', needs: PERIOD, compares: ['role', ...PERIOD],
    not_applicable: ['as_of', ...POPULATION, 'population_unit', 'population_selection', 'gross_net'],
  },
  portfolio_relationship: {
    subject_kind: 'person', needs: [...PERIOD, ...POPULATION], compares: ['role', ...PERIOD, ...POPULATION],
    not_applicable: ['as_of', 'gross_net'],
  },
  financing_announcement: {
    subject_kind: 'company', needs: ['figure', 'as_of'], compares: ['figure', 'as_of', 'basis'],
    not_applicable: [...PERIOD, ...POPULATION, 'population_unit', 'population_selection', 'gross_net'],
  },
  valuation: {
    subject_kind: 'company', needs: ['figure', 'as_of'], compares: ['figure', 'as_of', 'basis'],
    not_applicable: [...PERIOD, ...POPULATION, 'population_unit', 'population_selection', 'gross_net'],
  },
  fund_return: {
    subject_kind: 'fund', needs: ['figure', ...PERIOD, ...POPULATION, 'gross_net'],
    compares: ['figure', ...PERIOD, ...POPULATION, 'gross_net', 'basis', 'comparison_source'],
    not_applicable: ['as_of'],
  },
};

/** The facts on which two different source records hold a claim. Their dates and descriptions differ without conflict. */
const CALCULATION = ['figure', ...PERIOD, ...POPULATION, 'gross_net'] as const;

// ---------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------

export type FieldErrors = Record<string, string>;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function realDate(v: string): boolean {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

/** A trimmed text of at most `max` characters, null when empty, or an error code. */
export function textOf(v: unknown, max = 500): { value: string | null } | { error: string } {
  if (v == null) return { value: null };
  if (typeof v !== 'string') return { error: 'not_text' };
  const t = v.trim();
  return t.length > max ? { error: 'too_long' } : { value: t || null };
}

function readValue(type: FactType, key: string, v: unknown): { value: unknown } | { error: string } {
  if (v === null) return { value: null };
  switch (type) {
    case 'text': return textOf(v, TEXT_MAX[key]);
    case 'date': return typeof v === 'string' && realDate(v) ? { value: v } : { error: 'not_a_date' };
    case 'count': return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? { value: v } : { error: 'not_a_count' };
    case 'gross_net': return v === 'gross' || v === 'net' ? { value: v } : { error: 'not_gross_or_net' };
    case 'phrases': {
      if (!Array.isArray(v) || v.length > LIST_MAX) return { error: 'not_a_list' };
      const texts = v.map((x) => textOf(x));
      return texts.every((t) => 'value' in t && t.value) ? { value: texts.map((t) => (t as { value: string }).value) } : { error: 'not_text' };
    }
    case 'audiences':
      return Array.isArray(v) && v.length > 0 && v.every((x) => (RELEASE_AUDIENCES as readonly unknown[]).includes(x))
        ? { value: RELEASE_AUDIENCES.filter((a) => v.includes(a)) } : { error: 'not_an_audience' };
  }
}

function readFields(types: Record<string, FactType>, raw: unknown): { values: Record<string, unknown>; errors: FieldErrors } {
  const values: Record<string, unknown> = {}, errors: FieldErrors = {};
  if (!isObject(raw)) return { values, errors: { _: 'not_an_object' } };
  for (const [k, v] of Object.entries(raw)) {
    if (!Object.hasOwn(types, k)) { errors[k] = 'unknown_field'; continue; }
    const read = readValue(types[k], k, v);
    if ('error' in read) errors[k] = read.error; else values[k] = read.value;
  }
  return { values, errors };
}

/** The next version's facts: `changes` over `base` (null clears a fact), or the errors that refuse it. */
export function nextFacts(base: ClaimFacts | null, changes: unknown): { facts: ClaimFacts; errors: FieldErrors } {
  const { values, errors } = readFields(FACT_TYPES, changes);
  const facts = { ...Object.fromEntries(FACT_KEYS.map((k) => [k, null])), ...base, ...values } as ClaimFacts;
  if (!facts.wording) errors.wording ??= 'required';
  if (facts.period_start && facts.period_end && facts.period_end < facts.period_start) errors.period_end ??= 'before_start';
  if (overCounted(facts)) errors.population_counted ??= 'over_total';
  // The figure that is compared with the source is the one the reader sees.
  if (facts.wording && facts.figure && !says(facts.wording, facts.figure)) errors.figure ??= 'not_in_wording';
  return { facts, errors };
}

/** One reading of a source record. A value the source does not give is null and is never compared as a match. */
export function sourceReading(raw: unknown): { reading: SourceReading; errors: FieldErrors } {
  const { values, errors } = readFields(READING_TYPES, raw);
  const reading = { ...Object.fromEntries(Object.keys(READING_TYPES).map((k) => [k, null])), ...values } as SourceReading;
  if (!reading.label) errors.label ??= 'required';
  if (overCounted(reading)) errors.population_counted ??= 'over_total';
  return { reading, errors };
}

const overCounted = (f: Pick<ClaimFacts, 'population_counted' | 'population_total'>) =>
  f.population_counted != null && f.population_total != null && f.population_counted > f.population_total;

const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const same = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? plain(a) === plain(b) : a === b);

/** Whether `wording` contains `phrase` as whole words: "1.4x" is not in "11.4x" or "-1.4x", nor "$5" in "$5.2m". */
export function says(wording: string, phrase: string): boolean {
  const w = plain(wording), p = plain(phrase);
  if (!p) return false;
  for (let i = w.indexOf(p); i >= 0; i = w.indexOf(p, i + 1)) {
    const before = w.slice(0, i), after = w.slice(i + p.length);
    const joinedBefore = /^[\p{L}\p{N}]/u.test(p) && /(?:[\p{L}\p{N}]|\p{N}[.,])$/u.test(before);
    const joinedAfter = /[\p{L}\p{N}]$/u.test(p) && /^(?:[\p{L}\p{N}]|[.,]\p{N})/u.test(after);
    const negated = /(?:^|[^\p{L}\p{N}])[-\u2212\u2013]$/u.test(before) && /^[^\p{L}]/u.test(p);
    if (!joinedBefore && !joinedAfter && !negated) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Events and the state they add up to
// ---------------------------------------------------------------------------------------------------------------

export const CLAIM_EVENTS = ['version', 'validation', 'signoff', 'reviewer_named', 'resolution', 'recalculation',
  'placement_added', 'placement_removed', 'note'] as const;
export type ClaimEventName = typeof CLAIM_EVENTS[number];
export type ReviewPurpose = 'signoff' | 'resolution';
export type Quotes = 'figure' | 'link';

export type ClaimEvent = {
  seq: number;
  event: ClaimEventName;
  actor_user_id: number;
  actor_name?: string | null;
  reviewer_user_id?: number | null;
  reviewer_name?: string | null;
  qualification?: string | null;
  payload: any;
  at: string;
};

type By = { user_id: number; name: string | null; at: string; seq: number };
const by = (e: ClaimEvent): By => ({ user_id: e.actor_user_id, name: e.actor_name ?? null, at: e.at, seq: e.seq });

export type CheckResult = 'match' | 'differs' | 'not_compared' | 'not_applicable';
export type ValidationOutcome = 'passed' | 'failed' | 'incomplete' | 'conflict' | 'set_aside';
export type ClaimStateName = 'held' | 'blocked' | 'awaiting_validation' | 'awaiting_signoff' | 'permitted';
export type Blocker = { code: string; reason: string; fields?: string[]; missing?: string[]; sources?: string[] };
export type PlacementState = ClaimStateName | 'back_for_review';
type Placement = { id: number; location: string; audience: ReleaseAudience; quotes: Quotes; revision_uid: string | null; added: By; returned: { reason: string; at: string } | null };
type Named = { user_id: number; name: string | null; qualification: string | null; named: By };

type Fold = {
  kind: ClaimKind;
  revision: number;
  version_no: number;
  facts: ClaimFacts;
  version: By;
  /** Everyone who wrote a version, and everyone who recorded evidence. Neither may review. */
  involved: Set<number>;
  readings: Map<string, SourceReading>;
  /** Readings an independent reviewer ruled out, by source, as they stood. */
  setAside: Map<string, SourceReading>;
  held: { since: string; sources: string[] } | null;
  validation: (By & { outcome: ValidationOutcome; source: SourceReading; checks: Record<string, CheckResult>; stale: boolean }) | null;
  signoff: (By & { qualification: string }) | null;
  /** The audiences of the last wording that was signed off: what a link-only placement keeps. */
  signedAudiences: readonly ReleaseAudience[] | null;
  named: Partial<Record<ReviewPurpose, Named>>;
  resolution: (By & { stands: string; reason: string }) | null;
  change: (By & { source: string; before: Record<string, unknown>; after: Record<string, unknown> }) | null;
  placements: Placement[];
  notes: Array<By & { text: string }>;
};

/** The calculation facts on which two readings both speak and differ, among those this kind compares. */
function differing(kind: ClaimKind, a: SourceReading, b: SourceReading): Array<typeof CALCULATION[number]> {
  return CALCULATION.filter((f) => KIND_RULES[kind].compares.includes(f) && a[f] != null && b[f] != null && !same(a[f], b[f]));
}

const sourceKey = (label: string) => plain(label);

export const claimState = (s: Fold): ClaimStateName => {
  if (s.held) return 'held';
  if (factBlockers(s).length || (s.validation && !s.validation.stale && s.validation.outcome !== 'passed')) return 'blocked';
  if (!s.validation || s.validation.stale) return 'awaiting_validation';
  return s.signoff ? 'permitted' : 'awaiting_signoff';
};

/** Both reviews count again from here, and each permitted placement that quotes the claim goes back for review. */
function restart(s: Fold, e: ClaimEvent, reason: string) {
  for (const p of s.placements) {
    if (p.quotes === 'figure' && placementState(s, p).state === 'permitted') p.returned = { reason, at: e.at };
  }
  s.signoff = null;
  if (s.validation) s.validation = { ...s.validation, stale: true };
}

/** Takes in a reading: a source that changed its own calculation restarts the reviews; two that disagree hold it. */
function takeReading(s: Fold, e: ClaimEvent, reading: SourceReading) {
  const key = sourceKey(reading.label!);
  const ruledOut = s.setAside.get(key);
  if (ruledOut && !differing(s.kind, ruledOut, reading).length) return;
  const before = s.readings.get(key);
  // Within one source, any compared fact it already gave and now gives differently is a changed calculation.
  const changed = before ? KIND_RULES[s.kind].compares.filter((f) => before[f] != null && !same(before[f], reading[f])) : [];
  const others = [...s.readings].filter(([k, r]) => k !== key && differing(s.kind, r, reading).length);
  if (before && changed.length) {
    restart(s, e, 'calculation_changed');
    const pick = (r: SourceReading) => Object.fromEntries(changed.map((f) => [f, r[f]]));
    s.change = { ...by(e), source: reading.label!, before: pick(before), after: pick(reading) };
  }
  if (others.length) {
    if (!s.held) restart(s, e, 'conflicting_figures');
    s.held = {
      since: s.held?.since ?? e.at,
      sources: [...new Set([...(s.held?.sources ?? []), ...others.map(([, r]) => r.label!), reading.label!])],
    };
  }
  s.setAside.delete(key);
  s.readings.set(key, reading);
}

function apply(s: Fold, e: ClaimEvent) {
  s.revision = e.seq;
  const p = e.payload;
  switch (e.event) {
    case 'version':
      restart(s, e, 'wording_changed');
      s.version_no += 1; s.facts = p.facts; s.version = by(e); s.involved.add(e.actor_user_id);
      return;
    case 'validation':
      s.involved.add(e.actor_user_id);
      takeReading(s, e, p.source);
      if (p.outcome !== 'passed') restart(s, e, 'validation_failed');
      s.validation = { ...by(e), outcome: p.outcome, source: p.source, checks: p.checks, stale: false };
      return;
    case 'recalculation':
      s.involved.add(e.actor_user_id);
      takeReading(s, e, p.source);
      return;
    case 'reviewer_named':
      s.named[p.purpose as ReviewPurpose] = { user_id: e.reviewer_user_id!, name: e.reviewer_name ?? null, qualification: e.qualification ?? null, named: by(e) };
      return;
    case 'signoff':
      s.signoff = { ...by(e), qualification: e.qualification! };
      s.signedAudiences = s.facts.audiences;
      for (const x of s.placements) x.returned = null;
      return;
    case 'resolution': {
      const stands = s.readings.get(sourceKey(p.stands))!;
      for (const [k, r] of [...s.readings]) {
        if (differing(s.kind, stands, r).length) { s.readings.delete(k); s.setAside.set(k, r); }
      }
      // Sources that still disagree with each other keep the claim held for the next resolution.
      const rest = [...s.readings.values()];
      const clash = rest.filter((a) => rest.some((b) => differing(s.kind, a, b).length));
      restart(s, e, 'conflict_resolved');
      s.held = clash.length ? { since: s.held!.since, sources: clash.map((r) => r.label!) } : null;
      s.resolution = { ...by(e), stands: p.stands, reason: p.reason };
      return;
    }
    case 'placement_added':
      s.placements.push({ id: e.seq, location: p.location, audience: p.audience, quotes: p.quotes, revision_uid: p.revision_uid, added: by(e), returned: null });
      return;
    case 'placement_removed':
      s.placements = s.placements.filter((x) => x.id !== p.placement);
      return;
    case 'note':
      s.notes.push({ ...by(e), text: p.text });
      return;
  }
}

/** Replays `events` (in `seq` order, the first a version). Null when there are none. */
export function foldClaim(kind: ClaimKind, events: readonly ClaimEvent[]): Fold | null {
  if (!events.length) return null;
  const s: Fold = {
    kind, revision: 0, version_no: 0, facts: events[0].payload.facts, version: by(events[0]), involved: new Set(),
    readings: new Map(), setAside: new Map(), held: null, validation: null, signoff: null, signedAudiences: null,
    named: {}, resolution: null, change: null, placements: [], notes: [],
  };
  for (const e of events) apply(s, e);
  return s;
}

/** Compares a source reading with the current version, as the server records it. */
export function evaluateReading(events: readonly ClaimEvent[], kind: ClaimKind, reading: SourceReading): { outcome: ValidationOutcome; checks: Record<string, CheckResult> } {
  const now = foldClaim(kind, events)!;
  const checks: Record<string, CheckResult> = {};
  for (const f of KIND_RULES[kind].compares) {
    const mine = now.facts[f], theirs = reading[f];
    // A claim that makes no comparison has none to check.
    if (f === 'comparison_source' && mine == null) checks[f] = 'not_applicable';
    else checks[f] = mine == null || theirs == null ? 'not_compared' : same(mine, theirs) ? 'match' : 'differs';
  }
  takeReading(now, { seq: 0, event: 'validation', actor_user_id: 0, payload: null, at: '' }, reading);
  const results = Object.values(checks);
  const outcome = now.held ? 'conflict'
    : now.setAside.has(sourceKey(reading.label!)) ? 'set_aside'
      : results.includes('differs') ? 'failed' : results.includes('not_compared') ? 'incomplete' : 'passed';
  return { outcome, checks };
}

// ---------------------------------------------------------------------------------------------------------------
// Blockers
// ---------------------------------------------------------------------------------------------------------------

const notRecorded = (s: Fold): FactKey[] => [...ALWAYS, ...KIND_RULES[s.kind].needs].filter((f) => s.facts[f] == null);

/** What the version itself lacks, whoever has reviewed it. */
function factBlockers(s: Fold): Blocker[] {
  const f = s.facts, out: Blocker[] = [];
  const missing = notRecorded(s);
  if (missing.length) out.push({ code: 'facts_not_recorded', fields: missing, reason: 'Some facts this claim needs are not recorded.' });
  if (f.role == null) out.push({ code: 'unclear_role', fields: ['role'], reason: 'The subject’s role is not recorded.' });
  const counted = f.population_counted, total = f.population_total;
  if (KIND_RULES[s.kind].needs.includes('population_total') && counted != null && total != null && counted < total) {
    const stated = f.population_selection;
    // The selection is stated only when the wording itself says how many of how many.
    if (!stated || !says(stated, String(counted)) || !says(stated, String(total)) || !says(f.wording!, stated)) {
      out.push({ code: 'selective_population', fields: ['population_counted', 'population_total'], reason: `The wording counts ${counted} of ${total} and does not say so.` });
    }
  }
  const required = [...(f.qualifiers ?? []), ...[...s.readings.values()].flatMap((r) => r.qualifiers ?? [])];
  if (KIND_RULES[s.kind].needs.includes('gross_net') && f.gross_net) required.push(f.gross_net);
  const left = [...new Map(required.map((q) => [plain(q), q])).values()].filter((q) => !says(f.wording!, q));
  if (left.length) out.push({ code: 'omitted_qualifier', missing: left, reason: 'The wording leaves out a qualifier its record or source carries.' });
  return out;
}

const VALIDATION_REASON: Record<Exclude<ValidationOutcome, 'passed' | 'conflict'>, string> = {
  failed: 'The claim does not match its source record.',
  incomplete: 'The source record does not give every figure this claim states, so it was not validated.',
  set_aside: 'The claim was compared with a source record an independent reviewer set aside.',
};

/** Every reason the claim cannot be reused now, in a fixed order. Empty means permitted. */
export function claimBlockers(s: Fold): Blocker[] {
  const out: Blocker[] = [];
  if (s.held) out.push({ code: 'conflicting_figures', sources: s.held.sources, reason: 'Source records disagree. The claim is held until a named independent reviewer records which one stands.' });
  out.push(...factBlockers(s));
  const v = s.validation;
  if (!v) out.push({ code: 'missing_validation', reason: 'The claim has not been compared with its source record.' });
  else if (v.stale) out.push({ code: 'stale_validation', reason: 'The claim or its source changed after the last validation, which no longer counts.' });
  else if (v.outcome !== 'passed' && v.outcome !== 'conflict') {
    out.push({ code: 'validation_not_passed', fields: Object.keys(v.checks).filter((k) => v.checks[k] === 'differs' || v.checks[k] === 'not_compared'), reason: VALIDATION_REASON[v.outcome] });
  }
  if (!s.signoff) out.push({ code: 'missing_signoff', reason: 'The named qualified reviewer has not signed off this wording. No system check stands in for them.' });
  return out;
}

/** Whether one placement may use the claim now. A block on one placement leaves the others as they are. */
export function placementState(s: Fold, p: Placement): { state: PlacementState; blockers: Blocker[] } {
  const claim = claimState(s);
  if (s.facts.audiences && !s.facts.audiences.includes(p.audience)) {
    return { state: 'blocked', blockers: [{ code: 'unapproved_audience', reason: 'This placement reaches an audience the claim is not approved for.' }] };
  }
  if (claim === 'permitted') return { state: 'permitted', blockers: [] };
  // A link quotes nothing that changed, so it keeps its last sign-off. A conflict still holds it.
  if (p.quotes === 'link' && claim !== 'held' && s.signedAudiences?.includes(p.audience)) return { state: 'permitted', blockers: [] };
  const waiting = claim === 'awaiting_validation' || claim === 'awaiting_signoff';
  return { state: p.returned && waiting ? 'back_for_review' : claim, blockers: claimBlockers(s) };
}

// ---------------------------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------------------------

/** The administrator's view of a claim: its facts, reviews, blockers and placements. */
export function claimView(uid: string, s: Fold) {
  const rules = KIND_RULES[s.kind];
  return {
    uid, kind: s.kind, subject_kind: rules.subject_kind, revision: s.revision, version_no: s.version_no,
    facts: s.facts,
    not_applicable: rules.not_applicable.filter((f) => s.facts[f] == null),
    not_recorded: FACT_KEYS.filter((f) => s.facts[f] == null && !rules.not_applicable.includes(f)),
    prepared: s.version,
    state: claimState(s), blockers: claimBlockers(s),
    validation: s.validation,
    signoff: { reviewer: s.named.signoff ?? null, recorded: s.signoff },
    conflict: s.held ? { ...s.held, readings: [...s.readings.values()], reviewer: s.named.resolution ?? null } : null,
    resolution: s.resolution, calculation_change: s.change,
    placements: s.placements.map((p) => ({ ...p, ...placementState(s, p) })),
    private_notes: s.notes,
  };
}

/**
 * What one audience reads: the permitted claims approved for it, field by field. It carries no note, review, reviewer,
 * right, id or state, and nothing says that another claim exists.
 */
export function recipientClaims(claims: readonly Fold[], audience: ReleaseAudience) {
  return claims.filter((s) => claimState(s) === 'permitted' && s.facts.audiences!.includes(audience)).map((s) => {
    const f = s.facts;
    return {
      kind: s.kind, subject: f.subject, wording: f.wording, role: f.role,
      period_start: f.period_start, period_end: f.period_end, as_of: f.as_of,
      population_counted: f.population_counted, population_total: f.population_total, population_unit: f.population_unit,
      basis: f.basis, gross_net: f.gross_net, comparison_source: f.comparison_source, caveat: f.caveat,
      source: s.validation!.source.label,
    };
  });
}
