/**
 * D7732 (#7732) — the pure readings behind the study's Customers and demand and Entry strategy and risks sections.
 * They take the Worker's `GET …/study/venture/demand` and `…/entry-plan` reads (D7722) as they come and pick out
 * only the fields the sections draw. Nothing here adds, divides or ranks a figure: a count, a total or a payback is
 * the Worker's, and a figure the read does not carry stays Not recorded with its reason.
 *
 * Privacy: an interview reaches the page only as its status, date, fit, segment, the hypotheses it is linked to and
 * the phrases the Worker returns, which it projects only when the interview agreed to be quoted. Each entry is
 * rebuilt from an allow-list of fields, so a name, a company, a note or an unconsented quote that a read might also
 * carry is never handed to a section.
 */

/** A module block of a read: `ok`, `refused` or `unavailable` (a failed or missing read is never "none"). */
export function blockState(block) {
  if (block?.state === 'ok') return 'ok';
  if (block?.state === 'refused') return 'refused';
  return 'unavailable';
}

/** The whole read: no venture, a venture that is gone, or a read with its module blocks. */
export function ventureReadState(read) {
  if (!read) return 'unavailable';
  if (read.state === 'not_recorded') return 'none';
  if (read.state === 'gone') return 'gone';
  return read.state === 'ok' ? 'ok' : 'unavailable';
}

/** A thrown read: a 4xx other than 429 is a refusal in the Worker's words; anything else failed and can be retried. */
export function errorState(error) {
  const s = Number(error?.status);
  return s >= 400 && s < 500 && s !== 429 ? 'refused' : 'unavailable';
}

/** The direction words Validate records on a link, or `not_recorded`; supporting and contradicting stay together. */
export function directionOf(e) {
  const d = Array.isArray(e?.direction) ? e.direction : [];
  if (!d.length) return 'not_recorded';
  const sup = d.includes('supports');
  const con = d.includes('contradicts');
  if (sup && con) return 'mixed';
  if (con) return 'contradicts';
  if (sup) return 'supports';
  return 'not_recorded';
}
export const DIRECTION_WORDS = {
  supports: 'Supports', contradicts: 'Contradicts', mixed: 'Supports and contradicts', not_recorded: 'Direction not recorded',
};

/** Validate's own demand kinds, in its words. "Would pay" is stated, never committed. */
export const DEMAND_KIND_WORDS = {
  waitlist: 'Waitlist', need_to_have: 'Need to have', would_pay: 'Would pay (stated, not committed)', loi: 'Letter of intent',
  pre_sale: 'Pre-sale', deposit: 'Deposit', pilot: 'Pilot',
};

/** The stages the Worker groups by, in order, with the owner's stage words (D7703-p2 Q6, answer A). */
export const STAGES = [
  ['waitlist', 'Waitlist', 'Interest'], ['need', 'Need to have', 'Interest'], ['stated_willingness', 'Would pay (stated)', 'Intent'],
  ['letter_of_intent', 'Letter of intent', 'Intent'], ['pre_sale', 'Pre-sale, deposits and pilots', 'Payment'],
  ['trial', 'Unpaid trial', null], ['repeat', 'Repeat use', null],
];
const UNRECORDED_STAGES = { trial: 'Validate records no unpaid trial.', repeat: 'Validate records no repeat use.' };

/** One segment's stage row: the Worker's count, "none attached", or Not recorded where no store records the stage. */
export function stageRows(stages) {
  return STAGES.map(([key, label, word]) => {
    if (UNRECORDED_STAGES[key]) return { key, label, word, state: 'not_recorded', reason: UNRECORDED_STAGES[key], value: null };
    const v = stages?.[key];
    return Number.isInteger(v) ? { key, label, word, state: 'value', value: v } : { key, label, word, state: 'none', value: null };
  });
}

const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);

/** An attached record, rebuilt from the fields its kind may show. Anything else in the read is dropped here. */
export function evidenceEntry(e) {
  const kind = e?.reference_kind;
  const base = { uid: String(e?.uid ?? ''), kind, direction: directionOf(e), counted: e?.counted === true };
  if (kind === 'discovery_interview') {
    return { ...base, group: 'interview', status: str(e.status), date: str(e.date), fit: str(e.fit), quotes: strings(e.phrases) };
  }
  if (kind === 'validate_experiment') {
    return { ...base, group: 'measured', title: str(e.title), method: str(e.method), result: str(e.result), status: str(e.status) };
  }
  if (kind === 'validate_demand_signal' || kind === 'validate_payment') {
    return { ...base, group: 'demand', demand: str(e.kind), status: str(e.status), stage: str(e.stage), amount_cents: Number.isSafeInteger(e.amount_cents) ? e.amount_cents : null,
      currency: str(e.currency), period: str(e.period), date: str(e.date), method: str(e.method) };
  }
  if (kind === 'validate_waitlist') return { ...base, group: 'waitlist', count: Number.isInteger(e.count) ? e.count : null };
  if (kind === 'validate_pain_group') return { ...base, group: 'theme', title: str(e.title) };
  if (kind === 'validate_hypothesis') return { ...base, group: 'theme', title: [str(e.code), str(e.claim)].filter(Boolean).join(' ') || null };
  return { ...base, group: 'other' };
}

/**
 * The Worker's demand groups, one per study segment (or Validate segment, or "No segment recorded"), each with its
 * study segment (for the sample note and limits) when the read names one.
 */
export function demandSegments(validate, studySegments = []) {
  if (blockState(validate) !== 'ok' || !Array.isArray(validate.segments)) return [];
  return validate.segments.map((g, i) => {
    const study = g.segment ? studySegments.find((s) => s.uid === g.segment) || null : null;
    const evidence = (Array.isArray(g.evidence) ? g.evidence : []).map(evidenceEntry);
    const interviews = evidence.filter((e) => e.group === 'interview');
    const held = interviews.filter((e) => e.counted && e.date).map((e) => e.date).sort();
    return {
      key: g.segment || (g.validate_segment_id != null ? `validate:${g.validate_segment_id}` : `none:${i}`),
      name: str(g.name) || 'No segment recorded',
      unsegmented: g.segment == null && g.validate_segment_id == null,
      study,
      validate_segment_id: Number.isInteger(g.validate_segment_id) ? g.validate_segment_id : null,
      interviews_held: Number.isInteger(g.interviews_held) ? g.interviews_held : null,
      experiments_with_results: Number.isInteger(g.experiments_with_results) ? g.experiments_with_results : null,
      held_from: held[0] ?? null,
      held_to: held[held.length - 1] ?? null,
      interviews,
      quotes: interviews.flatMap((e) => e.quotes.map((q) => ({ text: q, date: e.date }))),
      themes: evidence.filter((e) => e.group === 'theme'),
      measured: evidence.filter((e) => e.group === 'measured'),
      demand: evidence.filter((e) => e.group === 'demand'),
      waitlist: evidence.filter((e) => e.group === 'waitlist'),
      stages: stageRows(g.stages),
      contradicted: evidence.some((e) => e.direction === 'contradicts' || e.direction === 'mixed'),
    };
  });
}

/** How many attached records the read held back, by why: refused or could not be read. Never folded into a count. */
export function withheldWords(block) {
  const w = Array.isArray(block?.withheld) ? block.withheld : [];
  if (!w.length) return null;
  const refused = w.filter((x) => x.state === 'refused').length;
  const gone = w.filter((x) => x.state === 'gone').length;
  const failed = w.length - refused - gone;
  const parts = [];
  if (refused) parts.push(`${refused} refused under its module’s rule`);
  if (failed) parts.push(`${failed} could not be read`);
  if (gone) parts.push(`${gone} removed at the source`);
  return `${w.length} attached ${w.length === 1 ? 'record is' : 'records are'} not shown: ${parts.join(', ')}.`;
}

// ---- Entry strategy ---------------------------------------------------------------------------------------------

const reading = (r) => (r && typeof r === 'object' ? {
  month: str(r.month), currency: str(r.currency),
  spend_cents: Number.isSafeInteger(r.spend_cents) ? r.spend_cents : null,
  customers: Number.isInteger(r.customers) ? r.customers : null,
  cac_cents: Number.isSafeInteger(r.cac_cents) ? r.cac_cents : null,
  cac_reason: str(r.cac_reason),
} : null);

/** A payback cell: the Worker's months, or Not recorded naming what is missing, with both inputs named either way. */
export function paybackCell(p) {
  const inputs = p?.inputs || {};
  const cac = { cents: Number.isSafeInteger(inputs.channel_cac_cents) ? inputs.channel_cac_cents : null, currency: str(inputs.cac_currency), month: str(p?.month) };
  const revenue = { amount: typeof inputs.annual_revenue_per_account === 'number' ? inputs.annual_revenue_per_account : null, currency: str(inputs.revenue_currency) };
  if (p?.state === 'recorded' && typeof p.months === 'number' && Number.isFinite(p.months)) {
    return { state: 'recorded', months: p.months, sizing_ref: str(p.sizing_ref), cac, revenue };
  }
  return { state: 'not_recorded', reason: str(p?.reason) || 'Payback not recorded', months: null, sizing_ref: str(p?.sizing_ref), cac, revenue };
}

/** The referenced channels: what the reference pinned ("assumed then") beside Grow's current month ("measured now"). */
export function channelRows(plan) {
  const list = Array.isArray(plan?.channels) ? plan.channels : [];
  return list.map((c, i) => ({
    uid: String(c.uid ?? i), n: i + 1,
    assumed: reading(c.attached), measured: reading(c.current),
    is_current: c.is_current === true,
    payback: (Array.isArray(c.payback) ? c.payback : []).map(paybackCell),
  }));
}

/** The referenced sizing versions' capacity, sales cycle, horizon and retention, as each version records them. */
export function sizingRows(plan) {
  const list = Array.isArray(plan?.sizing) ? plan.sizing : [];
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return list.map((s) => ({
    uid: String(s.uid ?? ''), version: Number.isInteger(s.version) ? s.version : null, is_current: s.is_current === true,
    capacity: num(s.capacity_deals_per_month), sales_cycle: num(s.sales_cycle_months), horizon: num(s.horizon_months),
    retention: num(s.retention_pct), revenue: num(s.annual_revenue_per_account), currency: str(s.currency),
  }));
}

/** Market readiness as Grow records it: each part with its source, an unscored part Not recorded, a total only as given. */
export function readinessRows(grow) {
  if (blockState(grow) !== 'ok') return [];
  const list = Array.isArray(grow.readings) ? grow.readings.filter((r) => r.kind === 'grow_market_readiness') : [];
  return list.map((r) => ({
    uid: String(r.uid ?? ''), name: str(r.name) || 'Market', decision: str(r.decision),
    parts: (Array.isArray(r.parts) ? r.parts : []).map((p) => ({
      part: str(p.part), source: str(p.source), out_of: Number.isInteger(p.out_of) ? p.out_of : null,
      score: p.state === 'recorded' && typeof p.score === 'number' ? p.score : null,
    })),
    total: typeof r.score === 'number' ? r.score : null, out_of: Number.isInteger(r.out_of) ? r.out_of : null,
  }));
}

/** The study's open questions on risks, from the questions store, in its order. */
export function openRiskQuestions(read) {
  const list = Array.isArray(read?.questions) ? read.questions : [];
  return list.filter((q) => q.topic === 'risks' && q.status === 'open')
    .map((q) => ({ uid: String(q.uid ?? ''), text: str(q.text) || 'Untitled question', gap: str(q.gap_note), next: str(q.next_validation_action) }));
}
