/**
 * #4739 (D4160, H2 of #4137) — the From Axal lifecycle as pure rules: which
 * actions a skill offers in its status, a golden case as a form and as the
 * Worker's body, and the diff as rows. `SkillLifecycle.jsx` draws them and
 * calls `adminHqSkillsApi`; nothing here reads or writes.
 */
import { NOT_RECORDED } from '../../../lib/absence.js';
import { REASON_MIN, REASON_MAX, SKILL_REFUSALS } from './refusals.js';

export const CASES_MAX = 20;
export const OUTPUT_KINDS = Object.freeze([
  { key: 'draft', label: 'A draft' },
  { key: 'record_change', label: 'A record change' },
  { key: 'brief', label: 'A brief' },
]);
export const PHRASES_MAX = 20;

/** A reason the Worker accepts: 10 to 500 characters once trimmed. */
export const reasonFits = (r) => {
  const n = String(r ?? '').replace(/\s+/g, ' ').trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
};

/**
 * What a skill offers in its status. A draft asks for a review; a draft in
 * review is decided by the reviewer; an approved draft is published (Publish…
 * refuses with needs_approval otherwise, and the page says so); a published
 * skill re-runs evals and retires; a retired skill offers nothing.
 */
export function actionsFor(skill) {
  const status = skill?.status;
  if (status === 'retired') return { review: false, decide: false, publish: false, evals: false, retire: false, cases: false };
  return {
    review: status === 'draft' || status === 'in_review',
    decide: status === 'in_review',
    publish: status === 'draft' || status === 'in_review',
    evals: true,
    retire: status === 'published' || status === 'draft' || status === 'in_review',
    cases: true,
  };
}

/** Whether the person viewing is the reviewer who was asked (`review.open.reviewer.uid`). Unknown reads as no. */
export const isAskedReviewer = (review, viewerUid) => !!viewerUid && review?.open?.reviewer?.uid === viewerUid;

// ─── Golden cases ───────────────────────────────────────────────────────────

const lines = (v) => (Array.isArray(v) ? v.join('\n') : '');
/**
 * #4531: the assertions beyond the three phrase lists, in the Worker's order
 * (`ASSERTION_KEYS` in `services/agents/skillAssertions.ts`). The editor does
 * not edit them; a save keeps each as it was, so an unchanged case keeps its uid.
 */
export const ASSERTION_KEYS = Object.freeze(['numbers', 'output_schema', 'structure', 'evidence', 'refusal', 'claims']);
const assertionsOf = (expect) => Object.fromEntries(ASSERTION_KEYS.filter((k) => expect?.[k] != null).map((k) => [k, expect[k]]));
const phrases = (text) => String(text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);

/** A case from the Worker as the editor's form. A case that was saved keeps its `uid` until its text changes. */
export function caseToForm(c) {
  return {
    uid: c?.uid ?? null,
    name: c?.name ?? '',
    records: JSON.stringify(c?.input?.records ?? {}, null, 2),
    output: c?.expect?.output ?? 'draft',
    must_include: lines(c?.expect?.must_include),
    must_say_not_recorded: lines(c?.expect?.must_say_not_recorded),
    must_not_include: lines(c?.expect?.must_not_include),
    assertions: assertionsOf(c?.expect),
    saved: c ? JSON.stringify({ n: c.name, i: c.input, e: c.expect }) : null,
  };
}

export const blankCase = () => caseToForm(null);

/** The form as the Worker's case, or what is wrong with it. */
export function formToCase(f) {
  let records;
  try { records = JSON.parse(f.records); } catch { return { ok: false, field: 'records', problem: 'The input records must be valid JSON, such as {"stripe.read": {"mrr": 12000}}.' }; }
  if (!records || typeof records !== 'object' || Array.isArray(records) || !Object.keys(records).length) {
    return { ok: false, field: 'records', problem: 'Give the case its input records, keyed by the read each stands in for.' };
  }
  const name = String(f.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 120) return { ok: false, field: 'name', problem: 'Name the case in up to 120 characters.' };
  const expect = {
    output: f.output,
    must_include: phrases(f.must_include),
    must_say_not_recorded: phrases(f.must_say_not_recorded),
    must_not_include: phrases(f.must_not_include),
    ...assertionsOf(f.assertions),
  };
  if (!OUTPUT_KINDS.some((k) => k.key === expect.output)) return { ok: false, field: 'output', problem: 'Say what the case expects: a draft, a record change or a brief.' };
  for (const k of ['must_include', 'must_say_not_recorded', 'must_not_include']) {
    if (expect[k].length > PHRASES_MAX || expect[k].some((p) => p.length > 200)) return { ok: false, field: k, problem: `Each expectation is up to ${PHRASES_MAX} phrases of up to 200 characters.` };
  }
  if (!expect.must_include.length && !expect.must_say_not_recorded.length && !expect.must_not_include.length && !ASSERTION_KEYS.some((k) => k in expect)) {
    return { ok: false, field: 'must_include', problem: 'Give the case at least one phrase it must or must not contain.' };
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(JSON.stringify({ name, records, expect }))) {
    return { ok: false, field: 'records', problem: 'A golden case never holds an email address. Use made-up records.' };
  }
  const value = { name, input: { records }, expect };
  // An unchanged saved case keeps its uid (it keeps its results); a changed one is a new case.
  const same = f.uid && f.saved === JSON.stringify({ n: name, i: { records }, e: expect });
  return { ok: true, value: same ? { uid: f.uid, ...value } : value };
}

/** The body of `PUT …/cases`: every form, or the first problem with its index. */
export function casesPayload(forms, reason) {
  if (forms.length > CASES_MAX) return { ok: false, problem: `A skill has up to ${CASES_MAX} golden cases.` };
  const cases = [];
  for (const [index, f] of forms.entries()) {
    const c = formToCase(f);
    if (!c.ok) return { ok: false, index, field: c.field, problem: c.problem };
    cases.push(c.value);
  }
  if (!reasonFits(reason)) return { ok: false, problem: `Say why, in ${REASON_MIN} to ${REASON_MAX} characters.` };
  return { ok: true, cases, reason: String(reason).trim() };
}

// ─── The diff ───────────────────────────────────────────────────────────────

const show = (v) => (v == null ? NOT_RECORDED : Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' · ') : 'None') : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** `GET …/diff` as rows a person reads: changed fields, then the steps kept, added and removed. */
export function diffRows(diff) {
  const fields = (diff?.frontmatter ?? []).map((f) => ({ kind: 'field', label: String(f.field).replaceAll('_', ' '), from: show(f.from), to: show(f.to) }));
  const steps = (diff?.steps ?? []).map((s) => ({ kind: s.op === 'add' ? 'added' : s.op === 'remove' ? 'removed' : 'kept', text: String(s.text ?? '') }));
  return { fields, steps, changed: fields.length > 0 || steps.some((s) => s.kind !== 'kept') };
}

/** The versions a diff can compare: every published version and the draft. */
export const diffChoices = (versions = []) => [...versions.map((v) => `v${v.version}`), 'draft'];

/**
 * The evaluation summary as a line. Nothing run reads "Not recorded", never "0 of 0".
 *
 * D4537 part 3: "below the bar" is said only when every required run has a result. With a run missing the bar is not
 * decided: the line counts what passed and what is not evaluated, and none evaluated is not a failure either.
 */
export function evalLine(evals) {
  if (!evals || !Number.isFinite(evals.total) || evals.total === 0) return NOT_RECORDED;
  const missing = Number.isFinite(evals.not_evaluated) ? evals.not_evaluated : 0;
  if (missing >= evals.total) return `Not evaluated: none of the ${evals.total} required runs has a result`;
  if (missing > 0) return `Partly evaluated: ${evals.pass} of ${evals.total} passed, ${missing} not evaluated yet`;
  return `${evals.pass} of ${evals.total} passed${evals.meets_bar ? ', at or above the bar' : ', below the bar'}`;
}

/**
 * D4537 part 4 (SK-03): the words for a cell of the golden case × model matrix. Only `pass` counts to the bar.
 * `not_run` is a run that was asked for and gave no answer; `not_evaluated` is a required run with no result.
 */
export const CELL_WORDS = Object.freeze({ pass: 'Pass', fail: 'Fail', not_run: 'Not run', not_evaluated: 'Not evaluated' });

const runAt = (at) => (typeof at === 'string' && at ? `${at.replace('T', ' ').slice(0, 16)} UTC` : null);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The Worker's evaluation as the matrix SK-03 draws: a row per golden case and a cell per required model, matched by
 * the model's name, never by position. A model the case has no entry for is not evaluated, and a result this page does
 * not know reads "Not recorded": neither is ever a pass. Null when the Worker sent no matrix.
 */
export function evalMatrix(evals) {
  if (!Array.isArray(evals?.cases) || !Array.isArray(evals.models)) return null;
  const rows = evals.cases.map((c) => {
    const cells = evals.models.map((model) => {
      const hit = (c.results ?? []).find((r) => r.model === model);
      const state = hit ? hit.result : 'not_evaluated';
      const known = Object.hasOwn(CELL_WORDS, state);
      return { model, state: known ? state : 'unknown', label: known ? CELL_WORDS[state] : NOT_RECORDED, detail: hit?.detail || null, at: runAt(hit?.run_at) };
    });
    // The evidence: why each run that did not pass did not, then when the case last ran.
    const problems = cells.filter((x) => x.state === 'fail' || x.state === 'not_run')
      .map((x) => ({ model: x.model, text: x.detail ?? 'The reason is not recorded.' }));
    const last = cells.reduce((a, x) => (x.at && (!a || x.at > a) ? x.at : a), null);
    return { uid: c.uid, name: c.name, cells, problems, last };
  });
  return {
    models: evals.models, rows,
    line: `${plural(rows.length, 'case')} × ${plural(evals.models.length, 'model')} · last run ${runAt(evals.last_run) ?? NOT_RECORDED}`,
  };
}

// ─── Publishing and release notes (D4533, B1) ───────────────────────────────

/** The longest release note a version keeps (`RELEASE_NOTE_MAX` in the Worker's `skillPublish.ts`). */
export const RELEASE_NOTE_MAX = 2000;

/** The publish body's note: blank is no note (null), never an empty string; too long is told before sending. */
export function releaseNotePayload(text) {
  const note = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (note.length > RELEASE_NOTE_MAX) return { ok: false, problem: `Keep the release note to ${RELEASE_NOTE_MAX} characters.` };
  return { ok: true, note: note || null };
}

/** A version's note as written, or "Not recorded" for one published without a note (every version before D4533 B1). */
export const releaseNoteText = (version) => (typeof version?.release_note === 'string' && version.release_note.trim() ? version.release_note : NOT_RECORDED);

/**
 * D4533 A3: when the results the decision counts are the ones a published version was released on (a restore onto that
 * version's evidence, or an unchanged draft), say so: those runs were not made again. Null when none are reused, or no
 * decision was read: never a guess.
 */
export function reusedLine(freshness) {
  const r = freshness?.evaluation?.reused;
  if (!r || !Number.isInteger(r.version) || !Number.isInteger(r.results) || r.results < 1) return null;
  const total = Number.isInteger(freshness.evaluation.total) ? freshness.evaluation.total : null;
  const runs = total != null ? `${r.results} of ${total}` : `${r.results}`;
  return `Results reused from v${r.version}: ${runs} required runs were recorded for v${r.version}’s release and were not run again.`;
}

/**
 * What the server's release decision (`freshness`, D4533 §4) says about publishing now: ready, or
 * the first blocking reason in the refusal's own sentence. No decision read is "unknown", never
 * "ready": the button stays and the Worker decides.
 */
export function publishState(freshness) {
  if (!freshness || typeof freshness.ready !== 'boolean') return { known: false, ready: false, why: null };
  if (freshness.ready) return { known: true, ready: true, why: null };
  const code = Array.isArray(freshness.blocking) ? freshness.blocking[0] : null;
  const own = code ? SKILL_REFUSALS[code] : null;
  const why = typeof own === 'function' ? own(freshness.evaluation) : own;
  return { known: true, ready: false, why: why || 'The release decision does not allow publishing yet.' };
}
