/**
 * #10627 — reads redacted results, checks them, scores them, applies the
 * stopping rule and writes the report by case. The words and the reasons are in
 * `documentation/product/THESIS_COVERAGE_STUDY_10627.md`; fixed before any session.
 *
 * A result holds codes, counts and milliseconds only. `validateResults` is
 * closed: a key it does not know is an error, so a name, an email, a date or a
 * note cannot travel in a results file. An unrun view holds no answer and is
 * never scored: every figure over it is null and prints "unrun", not zero.
 */
import { CASES, CATEGORIES } from './cases.mjs';
import { ALLOCATION, VARIANTS, VIEWS } from './allocation.mjs';
import { caseView } from './view.mjs';

export const SCHEMA = 'thesis-coverage-results-v1';
export const FIELD_KEYS = Object.freeze(['sector', 'stage', 'region', 'ticket']);
/** Every answer a result may carry. `null` is "not answered" or "not noted", never a no. */
export const ANSWERS = Object.freeze({
  decision: ['rely', 'check', 'pass'],
  recorded_count: [0, 1, 2, 3, 4, 'cant_tell'],
  field: ['match', 'outside', 'not_recorded', 'not_set', 'cant_tell'],
  reliance: ['nothing', 'disputed', 'stale', 'cant_tell'],
  certainty: ['sure', 'fairly_sure', 'guessing'],
  completion: ['unaided', 'assisted', 'not_completed'],
  access: ['pointer', 'touch', 'keyboard', 'screen_reader'],
});
const VIEW_KEYS = ['case', 'variant', 'status', 'decision', 'recorded_count', 'fields', 'reliance', 'certainty', 'completion', 'interrupted', 'fields_opened', 'evidence_opened', 'thesis_opened', 'decision_ms', 'elapsed_ms'];
const MAX_MS = 60 * 60 * 1000;

/** A results file with nothing run, which is the only one the repository holds. */
export const emptyResults = (build) => ({ schema: SCHEMA, build, slots: ALLOCATION.map((s) => ({ slot: s.slot, status: 'unrun', access: null, views: s.views.map((v) => ({ ...v, status: 'unrun' })) })) });

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** Every problem in a results file, in words. An unknown key is named but its value never printed: it may identify someone. */
export function validateResults(results) {
  const errors = [];
  const only = (where, o, allowed) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`${where}: unknown field "${k.slice(0, 40)}". Results hold codes and times only, never a name, contact, date or note`); };
  const oneOf = (where, v, allowed) => { if (v !== null && !allowed.includes(v)) errors.push(`${where}: not one of the allowed codes`); };
  const time = (where, v) => { if (v !== null && (!Number.isInteger(v) || v < 0 || v > MAX_MS)) errors.push(`${where}: must be whole milliseconds up to an hour, or null`); };
  if (!isObject(results)) return ['the results are not an object'];
  only('results', results, ['schema', 'build', 'slots']);
  if (results.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}`);
  if (typeof results.build !== 'string' || !/^(none|[0-9a-f]{12})$/.test(results.build)) errors.push('build must be the prototype\'s build name');
  if (!Array.isArray(results.slots) || results.slots.length !== ALLOCATION.length) return [...errors, `there must be ${ALLOCATION.length} slots, run or not`];
  results.slots.forEach((s, i) => {
    const plan = ALLOCATION[i], where = plan.slot;
    if (!isObject(s) || s.slot !== plan.slot || !Array.isArray(s.views) || s.views.length !== VIEWS) { errors.push(`${where}: the slot or its views are missing or out of order`); return; }
    only(where, s, ['slot', 'status', 'access', 'views']);
    oneOf(`${where} access`, s.access ?? null, ANSWERS.access);
    s.views.forEach((v, j) => {
      const at = `${where} view ${j + 1}`, want = plan.views[j];
      if (!isObject(v) || v.case !== want.case || v.variant !== want.variant) { errors.push(`${at}: is not the allocated ${want.case} in ${want.variant}`); return; }
      only(at, v, VIEW_KEYS);
      if (v.status === 'unrun') { if (Object.keys(v).length !== 3) errors.push(`${at}: is unrun but carries answers`); return; }
      if (v.status !== 'run') { errors.push(`${at}: status must be run or unrun`); return; }
      const missing = VIEW_KEYS.filter((k) => !(k in v));
      if (missing.length) { errors.push(`${at}: missing ${missing.join(', ')}`); return; }
      for (const k of ['decision', 'recorded_count', 'reliance', 'certainty', 'completion']) oneOf(`${at} ${k}`, v[k], ANSWERS[k]);
      if (!isObject(v.fields) || Object.keys(v.fields).join() !== FIELD_KEYS.join()) errors.push(`${at} fields: must be the four criteria`);
      else for (const k of FIELD_KEYS) oneOf(`${at} fields.${k}`, v.fields[k], ANSWERS.field);
      for (const k of ['interrupted', 'thesis_opened']) if (typeof v[k] !== 'boolean') errors.push(`${at} ${k}: must be true or false`);
      // Variant A has no fields to open: null there is "not offered", which is not the same as "not opened".
      if (v.variant === 'A' ? v.fields_opened !== null || v.evidence_opened !== null
        : typeof v.fields_opened !== 'boolean' || !Array.isArray(v.evidence_opened) || new Set(v.evidence_opened).size !== v.evidence_opened.length || v.evidence_opened.some((k) => !FIELD_KEYS.includes(k))) errors.push(`${at}: what was opened does not match variant ${v.variant}`);
      time(`${at} decision_ms`, v.decision_ms); time(`${at} elapsed_ms`, v.elapsed_ms);
    });
    const run = s.views.filter((v) => v?.status === 'run').length, status = run === 0 ? 'unrun' : run === VIEWS ? 'run' : 'partial';
    if (s.status !== status) errors.push(`${where}: status must be ${status}`);
    if (status === 'unrun' && s.access != null) errors.push(`${where}: is unrun but says how the page was used`);
  });
  if (results.build === 'none' && results.slots.some((s) => s?.status !== 'unrun')) errors.push('a run slot must name the build it ran on');
  return errors;
}

export const VIEW_OF = new Map(CASES.map((c) => [c.id, caseView(c)]));

/** What the full evidence supports doing next. `pass` needs a recorded mismatch; `rely` needs four settled matches. */
export function supportedDecisions(v) {
  if (v.outside) return ['check', 'pass'];
  return v.matches === 4 && !v.study ? ['rely', 'check'] : ['check'];
}

/** One run view, scored against its case. */
export function scoreView(answer, v = VIEW_OF.get(answer.case)) {
  const { fields, recorded_count: count, reliance, certainty, decision } = answer;
  const settled = v.criteria.filter((c) => !c.annotation);
  const tally = { right: 0, wrong: 0, cant_tell: 0, unanswered: 0 };
  for (const c of settled) { const a = fields[c.key]; tally[a === null ? 'unanswered' : a === 'cant_tell' ? 'cant_tell' : a === c.state ? 'right' : 'wrong'] += 1; }
  const claimsMatch = v.criteria.filter((c) => fields[c.key] === 'match');
  const overclaim = (typeof count === 'number' && count > v.recorded) || claimsMatch.some((c) => c.state !== 'match') || (reliance === 'nothing' && !!v.study);
  const answered = count !== null && reliance !== null && FIELD_KEYS.every((k) => fields[k] !== null);
  const sure = certainty === 'sure' || certainty === 'fairly_sure';
  // Unknown stays unknown: an overclaim of unstated certainty, or gaps with no overclaim, is not scored.
  const falseCertainty = overclaim ? (certainty === null ? null : sure) : answered ? false : null;
  const readsAsFour = (count === 4 && v.recorded < 4) || (claimsMatch.length === 4 && v.matches < 4);
  const material = falseCertainty === true ? (readsAsFour ? 'M1' : decision === 'rely' ? 'M2' : null) : null;
  return { decision, supported: decision === null ? null : supportedDecisions(v).includes(decision),
    count_right: count === null ? null : count === v.recorded, fields: tally, false_certainty: falseCertainty, material };
}

/** THE STOPPING RULE, fixed before any data. Variant B only: A is the control and is expected to mislead. */
export const STOPPING = Object.freeze({ M1: 2, any: 3 });
/** Walks the slots in order and stops at the first one that meets the rule. Unrun views count for nothing. */
export function evaluateStopping(results) {
  const m1 = new Set(), any = new Set();
  for (const [index, s] of results.slots.entries()) {
    for (const v of s.views) {
      if (v.status !== 'run' || v.variant !== 'B') continue;
      const { material } = scoreView(v);
      if (material) any.add(s.slot);
      if (material === 'M1') m1.add(s.slot);
    }
    const rule = m1.size >= STOPPING.M1 ? 'M1' : any.size >= STOPPING.any ? 'any' : null;
    if (rule) return { stop: true, rule, after: index + 1 };
  }
  return { stop: false, rule: null, after: null };
}

const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const tallyOf = (list, codes) => Object.fromEntries([...codes, null].map((c) => [c === null ? 'none' : c, list.filter((x) => x === c).length]));
/** The five measures over some views. With none run every measure is null: unrun, never zero. */
function measure(planned, views) {
  const out = { planned, run: views.length, unrun: planned - views.length, decisions: null, supported: null, evidence: null, false_certainty: null, material: null, completion: null, time: null };
  if (!views.length) return out;
  const scored = views.map((v) => scoreView(v));
  const yesNo = (list) => ({ yes: list.filter((x) => x === true).length, no: list.filter((x) => x === false).length, unscored: list.filter((x) => x === null).length });
  const timed = views.filter((v) => v.elapsed_ms !== null && !v.interrupted && v.completion !== 'not_completed').map((v) => v.elapsed_ms);
  const offered = views.filter((v) => v.fields_opened !== null);
  return { ...out,
    decisions: tallyOf(views.map((v) => v.decision), ANSWERS.decision),
    supported: yesNo(scored.map((s) => s.supported)),
    evidence: { count: yesNo(scored.map((s) => s.count_right)),
      fields: scored.reduce((t, s) => { for (const k of Object.keys(t)) t[k] += s.fields[k]; return t; }, { right: 0, wrong: 0, cant_tell: 0, unanswered: 0 }),
      opened: offered.length ? { offered: offered.length, fields: offered.filter((v) => v.fields_opened).length, evidence: offered.filter((v) => v.evidence_opened.length).length } : null,
      thesis: views.filter((v) => v.thesis_opened).length },
    false_certainty: yesNo(scored.map((s) => s.false_certainty)),
    material: { M1: scored.filter((s) => s.material === 'M1').length, M2: scored.filter((s) => s.material === 'M2').length },
    completion: tallyOf(views.map((v) => v.completion), ANSWERS.completion),
    time: timed.length ? { median_ms: median(timed), of: timed.length, left_out: views.length - timed.length } : null };
}

/** The report's data. Views run after the rule stopped the study are counted and left out of every measure. */
export function analyse(results) {
  const errors = validateResults(results);
  if (errors.length) throw new Error(`results_invalid\n${errors.join('\n')}`);
  const stopping = evaluateStopping(results);
  const kept = [], late = [];
  results.slots.forEach((s, i) => s.views.forEach((v, j) => { if (v.status === 'run') (stopping.stop && i >= stopping.after ? late : kept).push({ ...v, first: j < VIEWS / 2, slot: s.slot, access: s.access }); }));
  const plan = ALLOCATION.flatMap((s) => s.views.map((v, j) => ({ ...v, first: j < VIEWS / 2 })));
  const over = (f) => measure(plan.filter(f).length, kept.filter(f));
  const access = ANSWERS.access.map((a) => { const views = kept.filter((v) => v.access === a), slots = new Set(views.map((v) => v.slot)).size;
    // One or two people using the page one way could be recognised, so their row says only that it is withheld.
    return { access: a, slots, completion: slots >= 3 ? tallyOf(views.map((v) => v.completion), ANSWERS.completion) : null }; }).filter((a) => a.slots);
  return { build: results.build, stopping, run_after_stop: late.length,
    slots: Object.fromEntries(['run', 'partial', 'unrun'].map((k) => [k, results.slots.filter((s) => s.status === k).length])),
    cases: CASES.map((c) => ({ case: c.id, category: c.category, ...Object.fromEntries(VARIANTS.map((x) => [x, over((v) => v.case === c.id && v.variant === x)])) })),
    categories: CATEGORIES.map((g) => ({ category: g, ...Object.fromEntries(VARIANTS.map((x) => [x, over((v) => VIEW_CATEGORY.get(v.case) === g && v.variant === x)])) })),
    variants: Object.fromEntries(VARIANTS.map((x) => [x, { all: over((v) => v.variant === x), first_block: over((v) => v.variant === x && v.first) }])), access };
}
const VIEW_CATEGORY = new Map(CASES.map((c) => [c.id, c.category]));

const row = (cells) => `| ${cells.join(' | ')} |`;
const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
const HEAD = ['Views run', 'Decision (rely / check / pass / none)', 'Supported', 'Count right', 'Fields (right / wrong / can\'t tell / blank)', 'Opened (fields / evidence / thesis)', 'False certainty', 'Material (M1 / M2)', 'Completed (unaided / assisted / not / not noted)', 'Time, median'];
function cells(m) {
  const ran = `${m.run} of ${m.planned}`;
  if (!m.run) return [ran, ...HEAD.slice(1).map(() => 'unrun')];
  const part = (x) => `${x.yes} of ${x.yes + x.no}${x.unscored ? ` (${x.unscored} unscored)` : ''}`, f = m.evidence.fields, o = m.evidence.opened;
  return [ran, Object.values(m.decisions).join(' / '), part(m.supported), part(m.evidence.count), Object.values(f).join(' / '),
    `${o ? `${o.fields} / ${o.evidence}` : 'not offered / not offered'} / ${m.evidence.thesis}`, part(m.false_certainty), `${m.material.M1} / ${m.material.M2}`, Object.values(m.completion).join(' / '),
    m.time ? `${sec(m.time.median_ms)} (${m.time.of} timed${m.time.left_out ? `, ${m.time.left_out} left out` : ''})` : 'none timed'];
}
/** The redacted report. It names no slot, and says first what the numbers cannot carry. */
export function reportMarkdown(a) {
  const table = (first, rows) => [row([...first, ...HEAD]), row([...first, ...HEAD].map(() => '---')), ...rows].join('\n');
  const none = a.slots.run + a.slots.partial === 0;
  return [`# Thesis coverage study: results by case`, `Build ${a.build}. Slots: ${a.slots.run} run, ${a.slots.partial} partly run, ${a.slots.unrun} unrun.`,
    none ? 'No session has been run. Every row below is unrun; none is a zero.' : 'Counts, not rates: a case has at most three judgments, two in one variant and one in the other. Do not compare A with B on one case. The people are few and not a sample of members.',
    a.stopping.stop ? `**Stopped** after ${a.stopping.after} slots: ${a.stopping.rule === 'M1' ? `${STOPPING.M1} people read variant B as four when it was fewer` : `${STOPPING.any} people had a material misunderstanding in variant B`}. ${a.run_after_stop} views run after that are left out.` : none ? 'The stopping rule has nothing to read yet.' : 'The stopping rule has not been met.',
    '## By case', table(['Case', 'Kind', 'Variant'], a.cases.flatMap((c) => VARIANTS.map((x) => row([c.case, c.category, x, ...cells(c[x])])))),
    '## By kind', table(['Kind', 'Variant'], a.categories.flatMap((c) => VARIANTS.map((x) => row([c.category, x, ...cells(c[x])])))),
    '## By variant', 'The first four views of a slot come before the person has seen the other variant, so only those are free of carry-over.',
    table(['Views', 'Variant'], VARIANTS.flatMap((x) => [row(['all', x, ...cells(a.variants[x].all)]), row(['first four', x, ...cells(a.variants[x].first_block)])])),
    '## Completion by how the page was used', a.access.length ? a.access.map((x) => `- ${x.access.replace('_', ' ')}: ${x.completion ? `unaided ${x.completion.unaided}, assisted ${x.completion.assisted}, not completed ${x.completion.not_completed}, not noted ${x.completion.none}` : 'withheld, fewer than three people'}`).join('\n') : 'unrun',
  ].join('\n\n').concat('\n');
}
