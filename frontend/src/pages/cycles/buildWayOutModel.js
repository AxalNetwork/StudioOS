// D9103 (#9103) — the way out of Build's model (Build v2 Not Drawn canvas, D6026,
// board BD29: BUX29, BUX29B, BUX29C; BUX34G on a phone, BUX35B dark). Pure: it
// reads nothing and writes nothing. `BuildWayOut.jsx` draws it.
//
// Two conditions finish Build, each from the read that holds it:
//   must-haves  the overview's `must_haves_done` figure ([done, total]), met
//               when done === total and total > 0
//   company     the company-creation module read's `facts.entity`, met when
//               `formed_on.value` is set or the order's status is `filed`
// A fact that could not be read is Unavailable and a refused read is Refused:
// neither is ever met or open, and the card never claims Build is done then.
//
// The stage itself is `GET`/`PUT /api/progress/lifecycle/:projectId`. Only
// Set stage writes. Stay in Build maps to no stage and sends no request, and
// Eadwyn's proposal is wording: accepting it selects a choice and saves nothing.

import { projectSearch } from './founderToolNavigation.js';

/** BD29's three choices, in the canvas's order (STG on Page.dc.html). Q5 (D6026): Go to Grow skips Launch. */
export const STAGE_CHOICES = Object.freeze([
  Object.freeze({ id: 'raise', stage: 'raise', label: 'Go to Raise', name: 'Raise', detail: 'Raise asks for a deck, a data room and a round plan.', phone: 'deck, data room, round plan' }),
  Object.freeze({ id: 'grow', stage: 'grow', label: 'Go to Grow', name: 'Grow', detail: 'Grow asks for revenue, customers and a weekly metric.', phone: 'revenue, customers, a weekly metric' }),
  Object.freeze({ id: 'build', stage: null, label: 'Stay in Build', name: 'Build', detail: 'Keep working on Build; you can move on later.', phone: null }),
]);

/** The canvas draws Go to Raise as the checked radio. */
export const DEFAULT_CHOICE = 'raise';

/** The stage a choice writes, or null for Stay in Build (no request). */
export function stageForChoice(choice) {
  const c = STAGE_CHOICES.find((s) => s.id === choice);
  return c ? c.stage : null;
}

/** The primary's words: "Set stage to Raise", following the selected choice. */
export function primaryLabel(choice) {
  const c = STAGE_CHOICES.find((s) => s.id === choice);
  return !c || c.stage == null ? 'Stay in Build' : `Set stage to ${c.name}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-02" → "2 Dec 2026"; anything else → null. Dates are calendar days, read in UTC. */
export function dayLabel(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${Number(m[3])} ${MONTHS[month - 1]} ${m[1]}`;
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/**
 * The must-haves condition from the overview read (already loaded by the page).
 * `empty` is a venture with no must-haves marked (the Worker's `not_recorded`).
 */
export function mustHavesCondition(raw, search = '') {
  const href = `/build/prototype-mvp${projectSearch(search)}`;
  const fig = Array.isArray(raw?.figures) ? raw.figures.find((f) => f?.key === 'must_haves_done') : null;
  if (!fig || fig.state === 'unreadable') return { key: 'must-haves', state: 'unavailable', title: 'Must-haves done', source: 'Prototype / MVP', href };
  if (fig.state === 'not_recorded') return { key: 'must-haves', state: 'empty', title: 'No must-haves marked', source: 'Prototype / MVP', href };
  const [done, total] = Array.isArray(fig.value) ? fig.value : [];
  if (!isNum(done) || !isNum(total)) return { key: 'must-haves', state: 'unavailable', title: 'Must-haves done', source: 'Prototype / MVP', href };
  if (total <= 0) return { key: 'must-haves', state: 'empty', title: 'No must-haves marked', source: 'Prototype / MVP', href };
  const met = done === total;
  return {
    key: 'must-haves', state: met ? 'met' : 'open', title: 'Must-haves done', value: `${done} of ${total}`, done, total, source: 'Prototype / MVP', href,
    action: met ? null : { label: 'Open must-haves', href },
  };
}

/** The open order step's action, in BUX29B's words ("Complete “File with the state”"). */
const STEP_ACTION = { paid: 'Pay for the order', packet_ready: 'Prepare the formation packet', filed: 'File with the state' };

/**
 * The company condition from the company-creation module read.
 * `read` is `{ status: 'loading' | 'ready' | 'unreadable' | 'refused', data }`.
 */
export function companyCondition(read, search = '') {
  const href = `/build/company-creation${projectSearch(search)}`;
  const base = { key: 'company', title: 'Company filed', source: 'Company creation', href };
  if (!read || read.status === 'loading') return { ...base, state: 'loading' };
  if (read.status === 'refused') return { ...base, state: 'refused' };
  const entity = read.status === 'ready' ? read.data?.facts?.entity : null;
  if (!entity || typeof entity !== 'object' || entity.state !== 'ok') return { ...base, state: 'unavailable' };
  const order = entity.order && typeof entity.order === 'object' ? entity.order : null;
  const filedStep = Array.isArray(order?.steps) ? order.steps.find((s) => s?.key === 'filed') : null;
  const formed = entity.formed_on && typeof entity.formed_on === 'object' ? entity.formed_on.value : null;
  if (formed || order?.status === 'filed') {
    const day = dayLabel(formed) || dayLabel(filedStep?.date);
    return { ...base, state: 'met', value: day ? `Filed with the state on ${day}` : 'Filed with the state', day };
  }
  const steps = Array.isArray(order?.steps) ? order.steps.filter((s) => s && typeof s.key === 'string') : [];
  if (!order || !steps.length) {
    return { ...base, state: 'open', title: 'Company not formed yet', value: 'No incorporation order is recorded', next: null, action: { label: 'Open Company creation', href } };
  }
  const doneCount = steps.filter((s) => Boolean(s.date)).length;
  const nextStep = steps.find((s) => !s.date) || null;
  const nextLabel = nextStep ? STEP_ACTION[nextStep.key] || String(nextStep.label || '') : null;
  return {
    ...base, state: 'open', title: 'Company not formed yet', value: `${doneCount} of ${steps.length} formation steps done`,
    next: nextLabel ? `Next: ${nextLabel.charAt(0).toLowerCase()}${nextLabel.slice(1)}` : null,
    action: { label: nextLabel ? `Complete “${nextLabel}”` : 'Open Company creation', href },
  };
}

/** The lifecycle read's stage label and MRR, for the stage line and Eadwyn's third citation. */
export function lifecycleFacts(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status === 'refused') return { state: 'refused' };
  const d = read.status === 'ready' ? read.data : null;
  if (!d || typeof d.stage !== 'string') return { state: 'unavailable' };
  const stages = Array.isArray(d.stages) ? d.stages : [];
  const label = stages.find((s) => s?.id === d.stage)?.label || d.stage.charAt(0).toUpperCase() + d.stage.slice(1);
  const mrr = isNum(d.signals?.latest_mrr) && d.signals.latest_mrr > 0 ? d.signals.latest_mrr : null;
  return { state: 'ok', stage: d.stage, label, mrr };
}

/**
 * The card as a whole.
 *   loading      a read is still out (a skeleton in the card's shape)
 *   unavailable  a condition could not be read (Try again); never met or open
 *   refused      the company read was refused (BD33's Refused)
 *   hidden       both conditions open: the overview's Next card leads, as before
 *   empty        no must-haves marked: one action, Add a must-have (BD32's pattern)
 *   open         one condition open: that item is the action (BUX29B)
 *   done         both met: the three choices and Set stage (BUX29)
 */
export function wayOutView({ overview, company, lifecycle, search = '' } = {}) {
  const must = mustHavesCondition(overview, search);
  const firm = companyCondition(company, search);
  const life = lifecycleFacts(lifecycle);
  const conditions = [must, firm];
  const out = (state, extra = {}) => ({ state, conditions, must, company: firm, lifecycle: life, ...extra });
  if (must.state === 'empty') return out('empty', { action: { label: 'Add a must-have', href: must.href } });
  if (firm.state === 'loading') return out('loading');
  if (must.state === 'unavailable' || firm.state === 'unavailable') return out('unavailable');
  if (firm.state === 'refused') return out('refused');
  if (must.state === 'met' && firm.state === 'met') return out('done');
  if (must.state === 'open' && firm.state === 'open') return out('hidden');
  const open = must.state === 'open' ? must : firm;
  return out('open', { openItem: open, action: open.action, headline: open === must ? 'Finish the must-haves to finish Build' : 'Form the company to finish Build' });
}

/**
 * Eadwyn's proposal ("Raise next", `eadWay` on Page.dc.html), only when Build is
 * done. Each citation comes from the read that holds it. A suggestion only: it
 * names records, never what the founder should do with their company.
 */
export function eadwynProposal(view) {
  if (!view || view.state !== 'done') return null;
  const life = view.lifecycle;
  // With revenue recorded, the reason the canvas gives ("Grow has nothing to measure") no longer holds: no proposal.
  if (life.state === 'ok' && life.mrr != null) return null;
  const mrr = life.state === 'ok' ? 'MRR · Not recorded' : life.state === 'refused' ? 'MRR · Refused' : life.state === 'loading' ? 'MRR · Loading' : 'MRR · Unavailable';
  return {
    choice: 'raise',
    lead: 'Raise next.',
    text: life.state === 'ok'
      ? 'The MVP is complete and the company exists; no revenue is recorded yet, so Grow has nothing to measure.'
      : 'The MVP is complete and the company exists. The lifecycle signals could not be read, so revenue is not known here.',
    cites: [
      { key: 'must-haves', name: 'Prototype / MVP', value: `${view.must.value} must-haves Done`, href: view.must.href },
      { key: 'company', name: 'Company creation', value: view.company.day ? `Filed with the state ${view.company.day}` : 'Filed with the state', href: view.company.href },
      { key: 'signals', name: 'Lifecycle signals', value: mrr, href: null },
    ],
    note: 'Accepting selects Raise above. The stage changes only when you press Set stage.',
  };
}

/** The line under Set stage: "Your stage changes from Build to Raise. Build stays readable." */
export function changeLine(view, choice) {
  const c = STAGE_CHOICES.find((s) => s.id === choice);
  if (!c || c.stage == null) return 'Nothing is saved. You can move on later.';
  const from = view?.lifecycle?.state === 'ok' ? view.lifecycle.label : null;
  return from ? `Your stage changes from ${from} to ${c.name}. Build stays readable.` : `Your stage changes to ${c.name}. Build stays readable.`;
}

/** Router state for the Raise handoff (BUX29C). Kept in history only, never stored. */
export function handoffState(stage, at = new Date()) {
  return { fromBuild: { stage, day: at instanceof Date && !Number.isNaN(at.getTime()) ? at.toISOString().slice(0, 10) : null } };
}

/** The note on /raise, from router state only: null unless the navigation came from this card. */
export function fromBuildNote(state) {
  const fb = state && typeof state === 'object' ? state.fromBuild : null;
  if (!fb || fb.stage !== 'raise') return null;
  const day = dayLabel(fb.day);
  return { title: 'From Build', text: `Your stage is now Raise${day ? ` (set ${day})` : ''}. Build stays readable under Build › Overview.` };
}

/** A failed PUT: 403 is Refused; anything else keeps the Worker's `detail` (the client's message). */
export function saveFailure(err) {
  if (err?.status === 403) return { state: 'refused', text: 'Only the venture’s founders can set its stage.' };
  return { state: 'failed', text: String(err?.message || 'The stage could not be saved.') };
}
