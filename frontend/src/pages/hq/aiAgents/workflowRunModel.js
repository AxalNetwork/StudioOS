/**
 * D4535 part 3 (#4535; canvas D4137-p5, SA25 to SA31) — a skill workflow run in words. Pure: each run status and
 * node state as a word and a glyph, why a node has not started (the Worker's `readiness()` code), an attempt's
 * failure code in words, the plan's budget as a ceiling, and the final brief's state. A value the Worker sends as
 * null is "Not recorded", never 0.
 */
import { NOT_RECORDED } from './aiAgentsModel.js';
import { formatMinor } from '../../../lib/money.js';

export { NOT_RECORDED };

/** agent_skill_workflow_runs.status: eight words. */
export const RUN_STATUS = Object.freeze({
  admitted: { word: 'Admitted', glyph: '◌', tone: 'gray' },
  running: { word: 'Running', glyph: '◔', tone: 'violet' },
  waiting_decision: { word: 'Waiting for a decision', glyph: '⏸', tone: 'amber' },
  finished: { word: 'Finished', glyph: '✓', tone: 'green' },
  partial: { word: 'Partial', glyph: '◑', tone: 'amber' },
  stopped: { word: 'Stopped', glyph: '⯃', tone: 'red' },
  cancelled: { word: 'Cancelled', glyph: '■', tone: 'ink' },
  paused_incompatible: { word: 'Paused: plan changed', glyph: '⏸', tone: 'amber' },
});

/** A node's state: no row is "Not started"; the row's seven states otherwise. */
export const NODE_STATE = Object.freeze({
  not_started: { word: 'Not started', glyph: '○', tone: 'gray' },
  pending: { word: 'Not started', glyph: '○', tone: 'gray' },
  running: { word: 'Running', glyph: '◔', tone: 'violet' },
  waiting_approval: { word: 'Waiting for a decision', glyph: '⏸', tone: 'amber' },
  succeeded: { word: 'Succeeded', glyph: '✓', tone: 'green' },
  failed: { word: 'Failed', glyph: '✕', tone: 'red' },
  skipped: { word: 'Skipped', glyph: '⤼', tone: 'gray' },
  cancelled: { word: 'Cancelled', glyph: '■', tone: 'ink' },
});

const UNKNOWN = { word: NOT_RECORDED, glyph: '?', tone: 'gray' };
export const runStatus = (s) => RUN_STATUS[s] ?? { ...UNKNOWN, word: s ? String(s) : NOT_RECORDED };
export const nodeState = (s) => NODE_STATE[s] ?? { ...UNKNOWN, word: s ? String(s) : NOT_RECORDED };

/** agent_task_runs.status in words. */
const ATTEMPT_STATUS = {
  admitted: 'Admitted', running: 'Running', waiting_decision: 'Waiting for a decision', done: 'Done', refused: 'Refused',
  failed: 'Failed', cancelled: 'Cancelled', halted: 'Halted', scope_moved: 'Scope moved', step_lost: 'Step lost',
};
export const attemptStatus = (s) => ATTEMPT_STATUS[s] ?? (s ? String(s) : NOT_RECORDED);

/** Failure and refusal codes, in words; the code is always shown under them. */
const FAILURE_WORDS = {
  read_unavailable: 'A read the skill needs was unavailable',
  daily_limit: 'The team reached its daily limit',
  budget_exceeded: 'The run’s budget would be exceeded',
  timeout: 'The attempt ran out of time',
  model_error: 'The model answered with an error',
  output_invalid: 'The output did not match the skill’s contract',
  scope_moved: 'The project moved to another company',
  run_cancelled: 'The run was cancelled',
};
export const failureWords = (code) => (code ? FAILURE_WORDS[code] ?? 'Not described here' : null);

/** Why a node has not started, from the Worker's readiness() over the stored states. */
export function whyNot(node, titles = {}) {
  const r = node?.readiness;
  if (!r || node.state !== 'not_started') return null;
  const names = (node.depends_on ?? []).map((k) => titles[k] ?? k);
  switch (r.reason) {
    case 'dependencies': return `Waits for ${names.join(' and ') || 'the nodes it needs'}`;
    case 'concurrency': return 'Waiting for a free slot';
    case 'run_stopped': return 'Will not start: the run stopped';
    case 'prerequisite_failed': return 'Will not start: a node it needs failed';
    case 'run_cancelled': return 'Will not start: the run was cancelled';
    default: return r.status === 'runnable' ? 'Ready to start · runs are not switched on yet' : NOT_RECORDED;
  }
}

/** A charge in micro-dollars as dollars; null stays null ("Not recorded"), never $0.00. */
export const money = (micro) => (Number.isFinite(micro) ? `$${(micro / 1e6).toFixed(2)}` : null);

/** The plan's budget: the ceiling it allows, not spend. */
export function budgetLine(b) {
  if (!b) return null;
  const parts = [];
  // The plan's ceiling is in US cents, like every AI charge; lib/money formats it (D5373).
  const ceiling = Number.isSafeInteger(b.max_total_cost_cents) ? formatMinor(b.max_total_cost_cents, 'USD', { locale: 'en-US' }) : null;
  if (ceiling) parts.push(`up to ${ceiling}`);
  if (Number.isFinite(b.max_total_attempts)) parts.push(`${b.max_total_attempts} attempts`);
  if (Number.isFinite(b.max_concurrency)) parts.push(`${b.max_concurrency} at a time`);
  if (Number.isFinite(b.approval_expiry_hours)) parts.push(`decisions expire after ${b.approval_expiry_hours % 24 === 0 ? `${b.approval_expiry_hours / 24} days` : `${b.approval_expiry_hours} hours`}`);
  return parts.length ? `Budget: ${parts.join(' · ')}` : null;
}

/** The node's failure policy in words. */
export function failurePolicy(policy) {
  const f = policy?.failure;
  if (!f) return NOT_RECORDED;
  const then = f.then === 'stop' ? 'then stops the run' : f.then === 'continue_when_safe' ? 'then continues when safe' : '';
  if (f.on_failure === 'stop') return 'Stops the run';
  if (f.on_failure === 'continue_when_safe') return 'Continues when safe: the brief marks it missing';
  if (f.on_failure === 'fallback') return `Tries its fallback${then ? `, ${then}` : ''}`;
  return NOT_RECORDED;
}

/** "Attempt n of m". */
export const attemptOf = (n, allowed) => `Attempt ${n} of ${Number.isFinite(allowed) ? allowed : NOT_RECORDED}`;

/**
 * An attempt's times in one line. The start is drawn only when it was recorded; without one the line says when
 * the attempt was admitted and that its start is not recorded, never the admission time as a start.
 */
export function attemptTimes(a) {
  const end = a?.ended_at ? `ended ${a.ended_at}` : 'not ended';
  if (a?.started_at) return `${a.started_at} → ${a.ended_at ?? 'not ended'}`;
  return `Admitted ${a?.admitted_at ?? NOT_RECORDED} · start not recorded · ${end}`;
}

export function scopeLine(scope) {
  if (!scope) return NOT_RECORDED;
  if (scope.kind === 'project') return `Project · ${scope.project_name ?? NOT_RECORDED}${scope.company_name ? ` (${scope.company_name})` : ''}`;
  return `Company · ${scope.company_name ?? NOT_RECORDED}`;
}

const TERMINAL_NODE = ['succeeded', 'failed', 'skipped', 'cancelled'];
const ENDED_RUN = ['stopped', 'cancelled'];

/**
 * The final brief's state. A recorded proposal is "assembled", though its sections are not served here. A stopped
 * or cancelled run with none assembles no brief (Q5 drawn as no brief). Otherwise it waits on the nodes still open,
 * and names each failed node so the brief cannot read as complete.
 */
export function briefState(detail) {
  const nodes = detail?.nodes ?? [];
  const failed = nodes.filter((n) => n.state === 'failed').map((n) => n.title);
  if (detail?.brief?.assembled) return { kind: 'assembled', title: 'Brief proposal recorded', line: 'Its sections and decision are not served here yet.', failed };
  if (ENDED_RUN.includes(detail?.run?.status)) {
    return { kind: 'none', title: 'No brief', line: `The run ${detail.run.status === 'cancelled' ? 'was cancelled' : 'stopped'} before the brief was assembled.`, failed };
  }
  const open = nodes.filter((n) => !TERMINAL_NODE.includes(n.state));
  return {
    kind: 'waiting', failed, open: open.map((n) => n.title),
    title: open.length ? `Brief not assembled yet · waits on ${open.length} ${open.length === 1 ? 'assessment' : 'assessments'}` : 'Brief not assembled yet',
    line: 'No Accept, Edit or Discard until it is assembled.',
  };
}

/** A list row's node counts as one line, in plan words; null counts are Not recorded. */
export function countsLine(counts) {
  if (!counts) return NOT_RECORDED;
  const order = ['succeeded', 'running', 'waiting_approval', 'failed', 'skipped', 'cancelled', 'not_started', 'pending'];
  const merged = { ...counts, not_started: (counts.not_started ?? 0) + (counts.pending ?? 0), pending: 0 };
  const parts = order.filter((k) => merged[k] > 0).map((k) => `${merged[k]} ${nodeState(k).word.toLowerCase()}`);
  return parts.join(' · ') || 'No nodes';
}
