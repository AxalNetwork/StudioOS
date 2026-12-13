// D9266 (#9266) — My tasks' words and rules, shared by every home that mounts
// the card (HQ, Founder, Investor, Advisor, Operating partner, Work › My items).
// Canvas: design/incoming/Studio Home My Tasks Page.dc.html, boards MTU-01 to
// MTU-09; the copy, the live-region lines and who sees Operator details are
// MTU-09's tables. The owner chose option A for Q1, Q2 and Q3.
//
// Four states never share a word: Reading (loading), None (a list that came
// back empty), Not switched on (the feature answered that it is off) and
// Unavailable (the read failed). Issue numbers, switch names and the route's
// code appear only in OPERATOR_DETAILS, which only platform staff are shown.

/** Unavailable, for everyone, on every home (⚑ Q3 A: replaces HQ_WORK_OFF and, in this card, WORK_OFF). */
export const TASKS_OFF = 'Tasks aren’t available in this workspace yet.';

export const MY_TASKS_COPY = Object.freeze({
  loading: 'Reading your tasks…',
  emptyOpen: 'No open tasks are assigned to you.',
  emptyOpenNote: 'A task assigned to you on a Team you belong to appears here.',
  failed: 'Your tasks could not be read.',
  failedAgain: 'Your tasks still could not be read.',
  failedNote: 'That is not the same as having none.',
  filtersKept: 'Your filters are kept.',
  staffOnly: 'Shown to platform staff only.',
  more: 'More tasks are given to you than this list shows; narrow it by date.',
});

/** The state chip's word for each state (MTU-01). */
export const MY_TASKS_CHIP = Object.freeze({
  loading: 'Reading', retrying: 'Reading again', none: 'None', off: 'Not switched on', failed: 'Unavailable',
});

/** The literal announcements of MTU-09. One polite region per card; a failed retry is an alert in the card. */
export const MY_TASKS_SAY = Object.freeze({
  reading: 'Reading your tasks…',
  failed: 'Your tasks could not be read.',
  retrying: 'Reading your tasks again.',
});

/**
 * Operator details (⚑ Q1 A): the route's answer, the switches, their reach and
 * the rollout issues. Constants, because the route answers one code for the
 * whole platform; the read time is added by the card.
 */
export const OPERATOR_DETAILS = Object.freeze([
  ['Answer', 'GET /api/teams/me/tasks → agent_engine_off'],
  ['Switches', 'AGENT_ENGINE and TEAM_AGENTS_ENABLED, Worker variables set at deploy. Not thrown from HQ.'],
  ['Reach', 'Platform-wide: every workspace and every licence gets the same answer.'],
  ['Rollout', 'Work board W1 #3969 · My tasks W8 #3994'],
]);

/** Platform staff: an HQ admin or Super Admin, including one previewing another licence's shell. */
export function isPlatformStaff(user) {
  const role = String(user?.role || '');
  return role === 'admin' || role === 'super_admin' || Number(user?.is_super_admin ?? 0) === 1;
}

const STATE_WORD = Object.freeze({ open: 'open', closed: 'done', all: '' });
const DUE_WORDS = Object.freeze({ overdue: 'overdue', today: 'due today', week: 'due this week', none: 'without a date' });

/** The count beside the heading: "1 open", "0 done", "3 tasks". Only after a read answered with a list. */
export function countLabel(n, state = 'open') {
  const w = STATE_WORD[state];
  return w ? `${n} ${w}` : `${n} ${n === 1 ? 'task' : 'tasks'}`;
}

/** "1 open task." / "3 done tasks." / "No open tasks." */
export function countSentence(n, state = 'open') {
  const w = STATE_WORD[state];
  const noun = w ? `${w} task` : 'task';
  if (!n) return `No ${noun}s.`;
  return `${n} ${noun}${n === 1 ? '' : 's'}.`;
}

/**
 * The empty list's words (MTU-05): what is empty, why, and the one action that
 * can change it. A date filter that empties the list offers Clear date filter;
 * the default Open list offers Show done tasks; anything else has no action.
 */
export function emptyWords(state = 'open', due = '') {
  const w = STATE_WORD[state];
  const noun = w ? `${w} tasks` : 'tasks';
  if (due) {
    return { narrowed: true, title: `No ${noun} are ${DUE_WORDS[due] || 'in this date range'}.`, note: null, action: { key: 'clear-due', label: 'Clear date filter' } };
  }
  if (state === 'open') return { narrowed: false, title: MY_TASKS_COPY.emptyOpen, note: MY_TASKS_COPY.emptyOpenNote, action: { key: 'show-done', label: 'Show done tasks' } };
  return { narrowed: false, title: `No ${noun} are assigned to you.`, note: MY_TASKS_COPY.emptyOpenNote, action: null };
}

/** What the polite region says when a read answers (MTU-09): nothing on the first read. */
export function answeredSay(kind, n, state, due) {
  if (kind === 'first') return '';
  const words = n ? countSentence(n, state) : (due ? emptyWords(state, due).title : countSentence(0, state));
  return kind === 'retry' ? `Tasks read. ${words}` : words;
}

/** "Tried at 09:14 UTC" / "Tried at 09:14 and 09:16 UTC": the first try and the latest. */
export function triedAt(times) {
  const hm = (ms) => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const t = (Array.isArray(times) ? times : []).filter(Number.isFinite);
  if (!t.length) return '';
  if (t.length === 1) return `Tried at ${hm(t[0])} UTC`;
  return `Tried at ${hm(t[0])} and ${hm(t[t.length - 1])} UTC`;
}
