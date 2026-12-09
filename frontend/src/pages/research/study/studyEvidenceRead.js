/**
 * D7731 (#7731, canvas D7703-p2 RST-08) — the pure readings the Evidence and
 * findings section and its test share: the five kinds of figure, which kind a
 * study reference is, the observation search's filters and what it lacks, and
 * which question links point at which reference.
 *
 * THE KIND OF FIGURE comes from the reference's type as the Worker returns it
 * (`ref.kind`), and for a market observation from what the observation counts
 * as the Worker stores it (`statistical_unit`, `unit`, `currency`). A metric's
 * key or label is never read to decide it.
 */

/** The five kinds of figure, in the canvas's order, each with its own word. */
export const FIGURE_KINDS = Object.freeze([
  { key: 'companies_listed', glyph: '▦', label: 'Companies Axal lists' },
  { key: 'eligible_customers', glyph: '◉', label: 'Eligible customers' },
  { key: 'observed_spending', glyph: '¤', label: 'Observed spending or revenue' },
  { key: 'modelled', glyph: 'ƒ', label: 'Modelled TAM, SAM or SOM' },
  { key: 'activity_proxy', glyph: '≈', label: 'Activity proxy' },
]);
export const figureKindLabel = (key) => FIGURE_KINDS.find((k) => k.key === key)?.label ?? null;

/** The caveat a business revenue figure carries wherever it is drawn. */
export const REVENUE_CAVEAT = 'Revenue of the enterprises in this activity, not customer spending';

/** The words for each reference type the Worker's registry declares; an unknown one reads Reference. */
const KIND_WORDS = {
  market_observation: 'Observation',
  directory_market: 'Directory market',
  sizing_version: 'Sizing version',
  market_figure: 'Saved market figure',
  market_reading: 'Comparable-price reading',
  price_observation: 'Price observation',
  competitor_analysis: 'Competitor analysis',
  study_alternative: 'Alternative',
  validate_segment: 'Validate segment',
  discovery_interview: 'Interview',
  validate_pain_group: 'Pain theme',
  validate_hypothesis: 'Hypothesis',
  validate_experiment: 'Experiment',
  validate_demand_signal: 'Demand signal',
  validate_payment: 'Deposit or pilot',
  validate_waitlist: 'Venture waitlist',
  grow_channel_month: 'Channel month',
  grow_market_readiness: 'Market readiness',
};
export const refKindWord = (kind) => KIND_WORDS[kind] ?? 'Reference';

/** Statistical units that are businesses: a money figure about them is their revenue. */
const BUSINESS_UNITS = new Set(['enterprise', 'establishment', 'legal_unit']);
const singular = (word) => String(word ?? '').trim().toLowerCase().replace(/_/g, ' ').replace(/s$/, '');

/**
 * Which of the five kinds an observation's provenance is, from what it counts:
 * a money amount is spending or revenue (the revenue of businesses when the
 * unit is a business); a count of the unit the study sells to is eligible
 * customers; anything else (persons employed, a count with no unit) is an
 * activity proxy. Never from the metric's key or label.
 */
export function observationFigure(p) {
  if (!p || typeof p !== 'object') return null;
  const unit = p.statistical_unit;
  if (p.currency) {
    return { kind: 'observed_spending', caveat: BUSINESS_UNITS.has(unit) ? REVENUE_CAVEAT : null };
  }
  if (unit && p.unit && singular(p.unit) === singular(unit)) return { kind: 'eligible_customers', caveat: null };
  // A legal unit is counted as enterprises in the statistical registers.
  if (unit === 'legal_unit' && singular(p.unit) === 'enterprise') return { kind: 'eligible_customers', caveat: null };
  return { kind: 'activity_proxy', caveat: null };
}

/**
 * The kind of figure a resolved reference is, or null for a reference that is
 * not a figure (an interview, an analysis) or that the viewer cannot read: a
 * reference that is not `ok` carries no record fields to place it by.
 */
export function figureOf(ref) {
  if (!ref || ref.state !== 'ok') return null;
  switch (ref.kind) {
    case 'directory_market': return { kind: 'companies_listed', caveat: null };
    case 'sizing_version':
    case 'market_figure': return { kind: 'modelled', caveat: null };
    case 'validate_payment': return { kind: 'observed_spending', caveat: null };
    case 'market_observation': return observationFigure(ref.pinned);
    default: return null;
  }
}

/** The attached references grouped: the five kinds (each listed, even when empty), the rest, and the unreadable. */
export function groupRefs(refs = []) {
  const groups = Object.fromEntries(FIGURE_KINDS.map((k) => [k.key, []]));
  const other = [];
  const states = [];
  for (const ref of refs) {
    if (ref?.state !== 'ok') { states.push(ref); continue; }
    const fig = figureOf(ref);
    if (fig) groups[fig.kind].push({ ref, caveat: fig.caveat });
    else other.push(ref);
  }
  return { groups, other, states };
}

/**
 * What a reference that is not `ok` may show: its state's word and its type's
 * word, and for one gone or unreadable the date it was attached (the study's
 * own field). Never the label, note or anything the record said.
 */
export function refStateView(ref) {
  const kindWord = refKindWord(ref?.kind);
  switch (ref?.state) {
    case 'refused': return { state: 'refused', kindWord, word: 'Refused', sentence: 'The kind only. You can no longer read this record.' };
    case 'gone': return { state: 'gone', kindWord, word: 'No longer available', sentence: 'The record was deleted.', added: ref.added_at ?? null };
    case 'not_available': return { state: 'not_available', kindWord, word: 'Not available yet', sentence: 'This kind cannot be read yet.' };
    default: return { state: 'unavailable', kindWord, word: 'Unavailable', sentence: 'This reference could not be read. The other references still show.', added: ref?.added_at ?? null };
  }
}

/** A figure in the Worker's own value, scale and unit; never rescaled, never 0 for a missing value. */
export function figureWords(p) {
  if (!p || p.value == null || p.value === '') return 'Not recorded';
  const scale = p.scale && p.scale !== 'units' ? p.scale : null;
  if (p.currency) return [p.currency, String(p.value), scale].filter(Boolean).join(' ');
  return [String(p.value), scale, p.unit].filter(Boolean).join(' ');
}

const unitWords = { enterprise: 'Enterprise', establishment: 'Establishment', legal_unit: 'Legal unit', household: 'Household', consumer_unit: 'Consumer unit', person: 'Person' };
/** What an observation counts, in words, with its size band when it has one. */
export function countsWords(p) {
  const unit = unitWords[p?.statistical_unit] ?? null;
  return [unit, p?.size_band ? `size band ${p.size_band}` : null].filter(Boolean).join(' · ') || null;
}

/** The live segments that can be searched, beachhead first: each with its countries and codes as stored. */
export function searchableSegments(data) {
  const segs = Array.isArray(data?.segments) ? data.segments : [];
  return [...segs].sort((a, b) => Number(Boolean(b.beachhead)) - Number(Boolean(a.beachhead))).map((s) => ({
    uid: s.uid, name: s.name,
    countries: Array.isArray(s.customer_countries) ? s.customer_countries.filter(Boolean) : [],
    codes: Array.isArray(s.industry_codes) ? s.industry_codes.filter(Boolean) : [],
    scheme: s.industry_scheme ?? null,
  }));
}

/** The study's own countries and codes the search needs and lacks. Empty when the search can run. */
export function scopeGaps(segment) {
  const gaps = [];
  if (!segment?.countries?.length) gaps.push('geography');
  if (!segment?.codes?.length) gaps.push('activity code');
  return gaps;
}

const PERIOD_RE = /^\d{4}$/;
/** The query for one country, one code and an optional year, passed as stored; null when it cannot run. */
export function searchFilters({ country, code, year } = {}) {
  if (!country || !code) return null;
  const f = { geography: country, industry_code: code, vintages: 'current', limit: 50 };
  const y = String(year ?? '').trim();
  if (y) {
    if (!PERIOD_RE.test(y)) return { error: 'A period is a year, such as 2023.' };
    f.period_from = y; f.period_to = y;
  }
  return f;
}

/**
 * What a search that found nothing lacks, from the Worker's answers to two
 * wider searches: the same country and code with no period, and the same
 * country with no code. The first that holds something names the missing part.
 */
export function missingPart({ year, withoutPeriod, withoutCode }) {
  if (year && withoutPeriod > 0) return 'period';
  if (withoutCode > 0) return 'activity code';
  return 'geography';
}

/**
 * The total of a wider search, or a throw when the Worker's answer cannot be read: what is missing is never worked
 * out from an answer that has no whole-number total.
 */
export function wideTotal(page) {
  if (!page || !Number.isInteger(page.total) || page.total < 0) throw new Error('What is missing could not be read.');
  return page.total;
}

/** The sentence for an empty search: what was searched and what is missing. Never a number. */
export function nothingHeld({ country, code, year, missing }) {
  const where = `${country} and ${code}${year ? ` in ${year}` : ''}`;
  const lack = missing === 'period'
    ? `the period. Axal holds figures for ${country} and ${code} in other years.`
    : missing === 'activity code'
      ? `the activity code. Axal holds figures for ${country}, but none for ${code}.`
      : `the geography. Axal holds no figure for ${country} that matches.`;
  return { head: `No observation is held for ${where}.`, missing: `Missing: ${lack}` };
}

/** Each question's links to references, keyed by the reference's uid. */
export function linksByRef(questions = []) {
  const out = new Map();
  for (const q of questions) {
    for (const l of q.links ?? []) {
      if (l.target_kind !== 'reference' || !l.ref_uid) continue;
      out.set(l.ref_uid, [...(out.get(l.ref_uid) ?? []), { question: q, link: l }]);
    }
  }
  return out;
}

/** The directions, with contradicting drawn beside supporting. */
export const DIRECTIONS = Object.freeze([
  { value: 'supports', label: 'Supports', heading: 'Supporting' },
  { value: 'contradicts', label: 'Contradicts', heading: 'Contradicting' },
  { value: 'context', label: 'Context', heading: 'Context' },
]);

/**
 * One question's evidence as the Worker reports it, by direction. A link to a
 * removed reference reads "Reference removed" and is not counted live.
 */
export function questionEvidence(question, refsByUid = new Map(), findingsByUid = new Map()) {
  const by = Object.fromEntries(DIRECTIONS.map((d) => [d.value, []]));
  for (const l of question?.links ?? []) {
    if (!by[l.direction]) continue;
    let label;
    let live = true;
    if (l.target_kind === 'reference') {
      const ref = refsByUid.get(l.ref_uid);
      if (l.ref_removed) { label = 'Reference removed'; live = false; }
      else if (!ref) label = 'Attached reference';
      else if (ref.state !== 'ok') label = `${refKindWord(ref.kind)} · ${refStateView(ref).word}`;
      else label = ref.source_label || ref.label || refKindWord(ref.kind);
    } else {
      const card = findingsByUid.get(l.finding_uid);
      if (l.finding_removed) { label = 'Finding removed'; live = false; }
      else label = card ? `${card.kindWord?.label ?? 'Finding'} · ${card.text}` : 'Finding unavailable';
    }
    by[l.direction].push({ link: l, label, live });
  }
  return by;
}

/** The body that links a reference or a finding to a question at the question's version. */
export function linkBody(target, direction, note, version) {
  const n = String(note ?? '').trim() || null;
  if (target?.type === 'reference') return { target_kind: 'reference', ref_uid: target.uid, direction, note: n, version };
  return { finding_uid: target?.uid, direction, note: n, version };
}

/** The body that attaches an observation: the Worker reads the record itself; no field of it is sent. */
export function attachBody(observationId, { topic, segment_uid, note, quality_rationale } = {}) {
  return {
    kind: 'market_observation', source_key: String(observationId), topic,
    segment_uid: segment_uid || null,
    note: String(note ?? '').trim() || null,
    quality_rationale: String(quality_rationale ?? '').trim() || null,
  };
}

/** The Worker's needs-review read (D7726), keyed by reference uid; an unrecorded or unread one flags nothing. */
export function reviewByRef(read) {
  const out = new Map();
  if (!read || read.recorded !== true || !Array.isArray(read.references)) return out;
  for (const f of read.references) if (f?.ref_uid) out.set(f.ref_uid, f);
  return out;
}

/**
 * The reasons a reference needs another look, in words, from the Worker's reasons only. A sizing version's superseded
 * inputs are named one by one with the newer observation's period, as the Worker returns them.
 */
export function reviewWords(flag) {
  const words = [];
  for (const r of flag?.reasons ?? []) {
    if (r === 'newer_version') words.push(`A newer version exists: ${flag.current_version ?? 'not recorded'}. This study relies on ${flag.pinned_version ?? 'an earlier one'}.`);
    else if (r === 'replaced') words.push('The pinned version was replaced and no current version is kept. It can be removed.');
    else if (r === 'gone') words.push('The record was deleted. It can be removed.');
    else if (r === 'refused') words.push('You can no longer read this record. It can be removed.');
    else if (r === 'unreadable') words.push('The record could not be read just now.');
    else if (r === 'inputs_superseded') {
      for (const i of flag.superseded_inputs ?? []) {
        words.push(`Input ${i.input_key} (${i.scenario}, estimate ${i.estimate_no}${i.used ? ', used' : ''}) cites observation ${i.observation_id}; a newer one is held${i.newest_observation_id != null ? `: ${i.newest_observation_id}` : ''}${i.newest_period ? `, period ${i.newest_period}` : ''}.`);
      }
    }
  }
  return words;
}
