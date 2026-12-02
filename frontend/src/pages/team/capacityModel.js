/**
 * D7078 part 1 (#7078, `design/incoming/Agent Engine Capacity Page.dc.html`,
 * TM20 to TM30): the engine card's capacity, its live line, what it can cost,
 * and requests for an agent, in plain words. Pure: no React, no network.
 *
 * Reads: `GET /api/teams/:scope/:id/engine` (`capacity`, `capacity.offered`,
 * `capacity.in_force`, and D9454's `live` and `offered.per_run_microusd`),
 * the agents list (cap, spend this month), the tasks list (`ready`), the
 * approvals queue (`counts.proposed`) and `GET /api/team-recruits/:scope/:id`.
 * Writes: `PUT …/engine`, `POST /api/team-recruits/:uid/approve|decline`.
 *
 * HQ's ceiling first (owner answer B1): Elastic and sub-agents are offered
 * only when HQ offers them; otherwise "Not offered by the platform", never 0.
 * Sub-agents are lanes minus one: the stored `lanes_per_agent` counts the
 * agent itself. A value that was not read is "Not recorded", never $0.
 */
import { NOT_RECORDED } from '../../lib/absence';
import { agentName, money } from './teamModel.js';
import { REFUSALS, dayWord, refusalSentence } from './engineModel.js';

export { NOT_RECORDED };

// The Worker's own bounds (`agents/capacity.ts`, `agents/runtime.ts`).
export const FIXED_MIN = 1;
export const FIXED_MAX = 5;
export const FIXED_DEFAULT = 2;
export const BACKLOG_MAX = 200;
export const BACKLOG_DEFAULT = 5;
export const DAILY_MAX = 1000;
export const DAILY_DEFAULT = 20;
export const DECLINE_MAX = 500;

/**
 * #9571 (D7078-p2): the two limits a team may hand back to the platform. A saved number can be put back to
 * "Platform default" (null), which `PUT …/engine` accepts for both. The control shows only for a saved number
 * and only to someone who may save; choosing it is an edit like any other: Save sends it, Discard undoes it.
 */
export const PLATFORM_DEFAULT = Object.freeze({ backlog: BACKLOG_DEFAULT, daily: DAILY_DEFAULT });
export const canUseDefault = (field, form, readOnly = false) => !readOnly && field in PLATFORM_DEFAULT && form?.[field] != null;
export const useDefaultLabel = (field) => `Use the platform default (${PLATFORM_DEFAULT[field]})`;

const whole = (v, min, max) => (Number.isSafeInteger(Number(v)) && v !== null && v !== '' && Number(v) >= min && Number(v) <= max ? Number(v) : null);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What HQ offers this team, from the engine read. `subAgents` is the most sub-agents (lanes − 1); null is not offered. */
export function offeredOf(engine) {
  const o = engine?.capacity?.offered || {};
  const elastic = whole(o.elastic_max_runs, 1, 500);
  const lanes = whole(o.lanes_per_agent, 1, 50);
  const perRun = Number.isSafeInteger(Number(o.per_run_microusd)) && Number(o.per_run_microusd) > 0 ? Number(o.per_run_microusd) : null;
  return { elastic, subAgents: lanes != null && lanes > 1 ? lanes - 1 : null, perRun };
}

/** Sub-agents from a stored lane count: the agent itself is lane one. */
export const subAgentsOf = (lanes) => Math.max(0, (whole(lanes, 1, 50) ?? 1) - 1);
/** Lanes to store for a number of sub-agents. */
export const lanesOf = (subAgents) => Math.max(0, Number(subAgents) || 0) + 1;

/** The form as the team saved it. `null` for backlog and daily is "Platform default"; for elastic it is "the platform's most". */
export function capacityForm(engine) {
  const c = engine?.capacity || {};
  return {
    mode: c.mode === 'elastic' ? 'elastic' : 'fixed',
    fixed: whole(engine?.max_parallel_runs, FIXED_MIN, FIXED_MAX) ?? FIXED_DEFAULT,
    elastic: whole(c.elastic_max_runs, 1, 500),
    subAgents: subAgentsOf(c.lanes_per_agent),
    backlog: whole(c.review_backlog_max, 1, BACKLOG_MAX),
    daily: whole(c.daily_runs_per_agent, 1, DAILY_MAX),
  };
}

/** The bounds of each stepper, under HQ's ceilings (B1). */
export function limitsOf(offered) {
  return {
    fixed: { min: FIXED_MIN, max: FIXED_MAX },
    elastic: { min: 1, max: offered?.elastic ?? 1 },
    subAgents: { min: 0, max: offered?.subAgents ?? 0 },
    backlog: { min: 1, max: BACKLOG_MAX },
    daily: { min: 1, max: DAILY_MAX },
  };
}

/** One step of a stepper, held inside its bounds; a null (default) starts from the default it stands for. */
export function stepped(field, value, delta, offered) {
  const { min, max } = limitsOf(offered)[field];
  const base = value ?? (field === 'backlog' ? BACKLOG_DEFAULT : field === 'daily' ? DAILY_DEFAULT : field === 'elastic' ? (offered?.elastic ?? 1) : min);
  return Math.min(max, Math.max(min, base + delta));
}

/** Whether a field's + is at its top: for elastic this is "The platform's most is N". */
export const atMost = (field, value, offered) => value != null && value >= limitsOf(offered)[field].max;

const sameForm = (a, b) => ['mode', 'fixed', 'elastic', 'subAgents', 'backlog', 'daily'].every((k) => a[k] === b[k]);
export const formChanged = (form, saved) => !sameForm(form, saved);

/**
 * The body of `PUT …/engine` for what changed, or the first field that is out of bounds with its sentence.
 * Elastic and sub-agents are refused here, as the Worker would, while HQ offers none.
 */
export function capacityBody(form, saved, offered) {
  const body = {};
  if (form.mode !== saved.mode) {
    if (form.mode === 'elastic' && offered?.elastic == null) return { ok: false, field: 'mode', text: 'Elastic capacity is not offered on the platform yet. This team keeps its fixed number of agents at once.' };
    body.capacity_mode = form.mode;
  }
  if (form.fixed !== saved.fixed) {
    if (whole(form.fixed, FIXED_MIN, FIXED_MAX) == null) return { ok: false, field: 'fixed', text: `A fixed number is ${FIXED_MIN} to ${FIXED_MAX} agents at once.` };
    body.max_parallel_runs = form.fixed;
  }
  if (form.mode === 'elastic' && form.elastic !== saved.elastic) {
    if (form.elastic != null && whole(form.elastic, 1, offered?.elastic ?? 0) == null) return { ok: false, field: 'elastic', text: `The most is ${offered?.elastic ?? 0}.` };
    body.elastic_max_runs = form.elastic;
  }
  if (form.subAgents !== saved.subAgents) {
    if (form.subAgents > 0 && offered?.subAgents == null) return { ok: false, field: 'subAgents', text: 'Sub-agents are not offered on the platform yet. Each agent works on one task at a time.' };
    if (whole(form.subAgents, 0, offered?.subAgents ?? 0) == null) return { ok: false, field: 'subAgents', text: `The most is ${offered?.subAgents ?? 0}.` };
    body.lanes_per_agent = lanesOf(form.subAgents);
  }
  if (form.backlog !== saved.backlog) {
    if (form.backlog != null && whole(form.backlog, 1, BACKLOG_MAX) == null) return { ok: false, field: 'backlog', text: `The most is ${BACKLOG_MAX}.` };
    body.review_backlog_max = form.backlog;
  }
  if (form.daily !== saved.daily) {
    if (form.daily != null && whole(form.daily, 1, DAILY_MAX) == null) return { ok: false, field: 'daily', text: `The most is ${DAILY_MAX.toLocaleString('en-US')}.` };
    body.daily_runs_per_agent = form.daily;
  }
  return { ok: true, body };
}

/** A save the Worker refused, in the board's words (TM23D). `invalid_engine` is "The most is [N]." (D7078's departure note). */
export function saveRefusal(e, offered) {
  const code = String(e?.code || e?.data?.code || (typeof e?.data?.error === 'string' ? e.data.error : '') || '');
  if (code === 'invalid_engine') {
    const n = String(e?.message || '').match(/from \d+ to ([\d,]*\d)/);
    if (n) return `The most is ${n[1]}.`;
    return offered?.elastic != null ? `The most is ${offered.elastic}.` : 'That number is outside what this team may set.';
  }
  if (code === 'elastic_not_offered') return 'Elastic capacity is not offered on the platform yet. This team keeps its fixed number of agents at once.';
  if (code === 'lanes_not_offered') return 'Sub-agents are not offered on the platform yet. Each agent works on one task at a time.';
  return refusalSentence(e, 'The settings were not saved. Your edits are kept. Try again.');
}

/** What admission applies after HQ's ceilings, when it is less than (or other than) what the team saved; else null. */
export function inForceLine(engine) {
  const f = engine?.capacity?.in_force;
  if (!f) return null;
  const s = capacityForm(engine);
  const offered = offeredOf(engine);
  const savedParallel = s.mode === 'elastic' && offered.elastic != null ? (s.elastic ?? offered.elastic) : s.fixed;
  const parallel = Number(f.parallel_runs);
  const sub = subAgentsOf(f.lanes_per_agent);
  const backlog = Number(f.review_backlog);
  const daily = Number(f.daily_runs_per_agent);
  const same = parallel === savedParallel && sub === s.subAgents && backlog === (s.backlog ?? BACKLOG_DEFAULT) && daily === (s.daily ?? DAILY_DEFAULT);
  if (same) return null;
  const note = parallel < savedParallel && offered.elastic === parallel ? ` (the platform’s most is now ${parallel})` : '';
  return `${parallel} at once${note} · ${sub ? plural(sub, 'sub-agent', 'sub-agents') : 'no sub-agents'} · stop at ${backlog} · ${daily.toLocaleString('en-US')} runs per agent per UTC day`;
}

// ── TM21: the live line ──────────────────────────────────────────────────

/**
 * Why the next task is not starting (`live.next_blocked`), one sentence per admission code, with its one action.
 * `action` is a key the card turns into a link: approvals, resume, capacity, or none.
 */
export function blockedReason(code, engine) {
  const f = engine?.capacity?.in_force || null;
  switch (String(code || '')) {
    case '': return null;
    case 'scope_busy': return { code, text: f ? `This team runs at most ${Number(f.parallel_runs) || 1} at once.` : 'This team runs as many agents at once as it allows.', action: 'capacity', label: 'Change how many at once' };
    case 'queue_full': return { code, text: f ? `${Number(f.review_backlog) || BACKLOG_DEFAULT} proposals wait for a decision. Decide one first.` : 'Proposals wait for a decision. Decide one first.', action: 'approvals', label: 'Decide one first' };
    case 'agent_busy': return { code, text: 'Every agent who could take it is working.', action: null };
    case 'lane_budget': return { code, text: 'The agent’s monthly cap does not cover another sub-agent right now.', action: null };
    case 'scope_paused': return { code, text: 'Agents are paused on this team.', action: 'resume', label: 'Resume' };
    case 'engine_paused':
    case 'platform_paused': return { code, text: 'Agents are paused on the platform.', action: null };
    default: return { code, text: REFUSALS[code] || 'The next ready task cannot start right now.', action: null };
  }
}

/** A count's words: a number, or Not recorded when its read failed or could not count. */
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? String(v) : null);

/** The three counts of the live line, each a figure or null (Not recorded); `loading` per count. */
export function liveCounts({ engine, tasks, queue }) {
  const runs = engine?.live && Number.isSafeInteger(engine.live.runs_now) ? count(engine.live.runs_now) : null;
  const ready = Array.isArray(tasks?.tasks) ? String(tasks.tasks.filter((t) => t?.ready === true).length) : null;
  const p = queue?.available ? queue.value?.counts?.proposed : null;
  const n = typeof p === 'number' ? p : p?.available === true ? Number(p.value) : NaN;
  const proposed = count(n);
  return { runs, ready, proposed };
}

/** The sentences for agents paused on their own (TM21C's `paused_reason`), not a start refusal. */
export function pausedAgentLines(agents) {
  return (Array.isArray(agents) ? agents : []).filter((a) => a?.status === 'paused' && a?.source !== 'mcp_client').map((a) => {
    const n = agentName(a);
    if (a.paused_reason === 'cap') {
      const on = shortDay(a.resumes_at);
      return { uid: a.uid, reason: 'cap', text: `${n} reached its monthly cap${on ? `; it resumes on ${on}` : ''}.`, action: 'Raise the cap' };
    }
    if (a.paused_reason === 'daily_limit') return { uid: a.uid, reason: 'daily_limit', text: `${n} reached today’s limit. An editor resumes it after midnight UTC; there is no automatic resume.`, action: null };
    return null;
  }).filter(Boolean);
}

/** "1 Dec" from an ISO day; null when unreadable. */
export function shortDay(iso) {
  const d = dayWord(iso);
  return d ? d.replace(/ \d{4}$/, '') : null;
}

// ── TM22: what it can cost ───────────────────────────────────────────────

/**
 * One row per agent of the team: its cap, spend this month (UTC), what its live runs reserve (D9454), and what is left.
 * Left is cap − spent − reserved, never below $0.00, and Not recorded when any part is.
 */
export function costRows(agents, live) {
  const byUid = new Map((Array.isArray(live?.agents) ? live.agents : []).map((x) => [x.uid, x]));
  return (Array.isArray(agents) ? agents : []).filter((a) => a?.status !== 'removed').map((a) => {
    if (a.source === 'mcp_client') return { uid: a.uid, name: agentName(a), own: true };
    const cap = Number.isSafeInteger(Number(a.monthly_cap_microusd)) && a.monthly_cap_microusd != null ? Number(a.monthly_cap_microusd) : null;
    const spent = a.month_spend?.available === true && Number.isFinite(Number(a.month_spend.value_microusd)) ? Number(a.month_spend.value_microusd) : null;
    const l = byUid.get(a.uid);
    const reserved = l && Number.isFinite(Number(l.reserved_microusd)) && l.reserved_microusd !== null ? Number(l.reserved_microusd) : null;
    const left = cap != null && spent != null && reserved != null ? Math.max(0, cap - spent - reserved) : null;
    const runs = l && Number.isSafeInteger(l.runs_now) ? l.runs_now : 0;
    const atCap = a.status === 'paused' && a.paused_reason === 'cap';
    const on = atCap ? shortDay(a.resumes_at) : null;
    return {
      uid: a.uid, name: agentName(a), own: false,
      cap: money(cap) || NOT_RECORDED,
      spent: spent == null ? NOT_RECORDED : money(spent),
      reserved: reserved == null ? NOT_RECORDED : money(reserved),
      left: left == null ? NOT_RECORDED : money(left),
      leftNone: left === 0,
      note: atCap ? `At its monthly cap${on ? ` · resumes ${on}` : ''}` : runs > 1 ? `${runs} live runs: the agent and ${plural(runs - 1, 'sub-agent', 'sub-agents')}.` : null,
      atCap,
    };
  });
}

/** TM22's footer: what one live run may hold. Null (hidden) while HQ set no per-run ceiling. */
export const perRunFooter = (offered) => (offered?.perRun ? `Each live run reserves up to the platform’s per-run ceiling (${money(offered.perRun)}) until it settles.` : null);

// ── TM24 to TM27: requests for an agent ──────────────────────────────────

/** Who asked: the planning agent's persona, "an agent" when it has none, Eadwyn only when no agent asked. */
export function askedBy(r) {
  if (!r?.asked_by) return 'Asked by Eadwyn';
  const n = String(r.asked_by.persona?.name || '').trim();
  return n ? `Asked by ${n}` : 'Asked by an agent';
}
export const acceptedBy = (r) => (r?.requested_by?.name ? `Plan accepted by ${r.requested_by.name}` : `Plan accepted by: ${NOT_RECORDED}`);
/** "for the plan [title]"; null (hidden) when the plan's title was not found (D9454). */
export const planLine = (r) => (String(r?.plan_title || '').trim() ? `for the plan ${String(r.plan_title).trim()}` : null);

/** "2 hours ago", "Yesterday", "26 Nov": `now` is passed in, never read here. */
export function agoWord(iso, now) {
  const t = Date.parse(String(iso || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso || '')) ? '' : 'Z'));
  if (!Number.isFinite(t) || !Number.isFinite(now)) return shortDay(iso) || NOT_RECORDED;
  const mins = Math.floor((now - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${plural(mins, 'minute', 'minutes')} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${plural(hrs, 'hour', 'hours')} ago`;
  if (hrs < 48) return 'Yesterday';
  return shortDay(iso) || NOT_RECORDED;
}

/** A request as a row: its state, the lines under the role, the waiting tasks, and once decided who decided it. */
export function requestRow(r, now) {
  const status = r?.status === 'approved' || r?.status === 'declined' ? r.status : 'open';
  const tasks = (Array.isArray(r?.tasks) ? r.tasks : []).map((t) => ({ uid: t.uid, title: String(t.title || '').trim() || 'Untitled task', module: moduleLabel(t.module, r?.modules) }));
  const n = tasks.length;
  const who = r?.decided_by?.name ? ` ${r.decided_by.name}` : `: ${NOT_RECORDED}`;
  const when = shortDay(r?.decided_at);
  const decided = status === 'approved'
    ? `Approved by${who}${when ? ` · ${when}` : ''}`
    : status === 'declined'
      ? `Declined by${who}${when ? ` · ${when}` : ''}${String(r?.decline_reason || '').trim() ? ` · “${String(r.decline_reason).trim()}”` : ''}`
      : null;
  return {
    uid: r?.uid,
    role: String(r?.role?.name || '').trim() || 'A role',
    status,
    pill: status === 'approved' ? 'Approved' : status === 'declined' ? 'Declined' : 'Open',
    asked: askedBy(r),
    plan: planLine(r),
    accepted: acceptedBy(r),
    filed: `Filed ${agoWord(r?.created_at, now)}`,
    tasks,
    tasksLead: n ? (status === 'open' ? `${n} ${n === 1 ? 'task waits' : 'tasks wait'}:` : 'On the request:') : 'No tasks wait on it now.',
    decided,
    added: status === 'approved' && r?.agent ? (r.agent.persona?.name || 'The agent added') : null,
    addedUid: status === 'approved' ? r?.agent?.uid || null : null,
  };
}
const moduleLabel = (key, modules) => (Array.isArray(modules) ? modules.find((m) => m?.key === key)?.label : null) || (key ? String(key).replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : 'No module');

/** The count the Open toggle carries. */
export const openCount = (requests) => (Array.isArray(requests) ? requests.filter((r) => r?.status === 'open').length : 0);

/** The most a monthly cap may be: the chosen persona's maximum (micro-dollars), or null when it has none. */
export function capMax(persona) {
  const usd = persona?.defaults?.max_cap_usd;
  return Number.isFinite(Number(usd)) && usd !== null && Number(usd) > 0 ? Math.round(Number(usd) * 1e6) : null;
}

/** Dollars typed as micro-dollars, or null when it is not an amount above zero with at most two decimals. */
export function usdMicro(text) {
  const t = String(text ?? '').trim().replace(/^\$\s*/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const m = Math.round(Number(t) * 1e6);
  return m > 0 ? m : null;
}

/** The approve body from the form, or the field that is wrong. The role is the request's: it is never sent. */
export function approveBody(form, persona) {
  if (!String(form?.model || '').trim()) return { ok: false, field: 'model', text: 'Choose a model from the list.' };
  const cap = usdMicro(form?.cap);
  if (cap == null) return { ok: false, field: 'cap', text: 'The monthly cap is an amount above zero, such as 40.00.' };
  const max = capMax(persona);
  if (max != null && cap > max) return { ok: false, field: 'cap', text: `At most ${money(max)}, ${persona.name}’s maximum.` };
  const body = { model_id: form.model, monthly_cap_microusd: cap };
  if (persona?.key) body.persona_key = persona.key;
  const name = String(form?.name || '').trim().replace(/\s+/g, ' ');
  if (name) {
    const [first, ...rest] = name.split(' ');
    body.first_name = first;
    if (rest.length) body.last_name = rest.join(' ');
  }
  return { ok: true, body };
}

/** Approve's refusals, the Worker's own sentence first (TM27B); the form keeps every edit. */
export const APPROVE_REFUSALS = Object.freeze({
  role_taken: 'This team already has an agent in that role.',
  persona_on_team: 'That agent is already on this team.',
  model_not_offered: 'That model is not offered. Choose one from the list.',
  cap_over_platform_max: 'The platform allows a lower monthly cap per agent. Lower the cap.',
  invalid_cap: 'The monthly cap is a whole number above zero.',
  invalid_persona: 'Choose one of the agents.',
  policy_unreadable: 'The platform’s AI policy could not be read, so the cap was not changed. Try again shortly.',
  recruit_decided: 'This request was already approved or declined.',
  not_manager: 'Only the team’s editors can decide a request for an agent.',
  plan_required: 'Agents come with a paid Founder plan.',
  invalid_reason: `A reason is at most ${DECLINE_MAX} characters.`,
});
export function recruitRefusal(e, fallback = 'That did not go through. Your edits are kept. Try again.') {
  const code = String(e?.code || e?.data?.code || (typeof e?.data?.error === 'string' ? e.data.error : '') || '');
  const message = String(e?.message || '').trim();
  if (message && message !== code && !/^HTTP \d|^Request failed|^[a-z_]+$|^Session expired$|^Failed to fetch/.test(message)) return message;
  return APPROVE_REFUSALS[code] || fallback;
}

/** After approving: which tasks were assigned, which were left, and whether the first one started. */
export function approveResult(out, request) {
  const tasks = new Map((Array.isArray(request?.tasks) ? request.tasks : []).map((t) => [t.uid, t]));
  const pick = (uids) => (Array.isArray(uids) ? uids : []).map((u) => tasks.get(u) || { uid: u, title: 'A task' });
  const assigned = pick(out?.assigned);
  const left = pick(out?.left_unassigned);
  const who = String(out?.agent?.persona?.name || '').trim() || agentName(out?.agent);
  const role = String(request?.role?.name || '').trim() || 'its role';
  const a = out?.admission;
  return {
    joined: `${who} joined the team as ${role}.`,
    assignedLine: `${plural(assigned.length, 'task', 'tasks')} assigned to ${who}`,
    assigned,
    leftLine: left.length ? `${left.length} left unassigned: outside its modules, or taken meanwhile` : null,
    left,
    start: !a ? null : a.ok ? { tone: 'ok', text: `Started ${assigned[0]?.title || 'the first task'}.` } : { tone: 'amb', text: `The first task did not start: ${blockedReason(a.code, null)?.text || 'it could not be admitted.'}` },
  };
}

/** The decline reason: at most 500 characters, optional. */
export function declineProblem(reason) {
  return String(reason ?? '').trim().length > DECLINE_MAX ? `A reason is at most ${DECLINE_MAX} characters.` : null;
}
export const declineCount = (reason) => `${String(reason ?? '').length.toLocaleString('en-US')} / ${DECLINE_MAX}`;
