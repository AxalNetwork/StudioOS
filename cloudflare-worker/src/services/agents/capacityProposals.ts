/**
 * D9570 (#9570, part of #7078) — Eadwyn's three capacity proposals: what each reads, what it may propose, and the
 * check its answer must pass before it is stored as a rail proposal (`ai_rail_proposals`, D780).
 *
 *   team     `propose:team-capacity`    Team › Settings (TM20C, TM20D): one engine setting to raise, from the engine
 *                                       read's own values: `live.next_blocked`, `capacity.in_force`, what HQ offers,
 *                                       the proposals waiting for a decision, the tasks ready, the agents paused at
 *                                       today's limit and the team's `times_at_ceiling` (D9454) over 30 UTC days.
 *                                       Accepting it is `PUT /api/teams/:scope/:id/engine` with the payload's `body`.
 *   recruit  `propose:recruit`          People and agents (TM24): a request the planner filed (D7075) as a proposal in
 *                                       the rail: the role, the plan's title, who planned it, who accepted the plan
 *                                       and the tasks waiting. Accepting it is `POST /api/team-recruits/:uid/approve`.
 *   ceiling  `propose:capacity-ceiling` HQ › Policies (SA38): a higher `elastic_runs_ceiling`, citing the teams held at
 *                                       the ceiling (`elastic_ceiling`, D9454). Accepting it is
 *                                       `PUT /api/admin/ai-agents/policy/capacity` with the proposal's reason.
 *
 * WHAT EADWYN MAY ANSWER. Which setting (only one the facts make useful) and its new value (a whole number above what
 * is in force, never above its bound or HQ's ceiling), and the reason in words. Every number in the reason must be
 * one the facts carry or the proposed value: a figure Eadwyn made up drops the draft whole. The request body, the
 * path to send it to and the sources are built here from what was read, never from the model.
 *
 * NOTHING HERE WRITES A SETTING, a request or the policy. When no setting can help (nothing is blocked, or the block
 * is one no capacity setting lifts), nothing is proposed and no model is run.
 */
import type { Env } from '../../types';
import type { RunOptions } from '../aiRouter';
import { AI_SURFACE } from '../aiSurfaces';
import { untrustedBlock, withUntrustedRule } from '../ai/untrusted';
import { scopeSettings } from '../../agents/engine';
import {
  DAILY_RUNS_MAX, FIXED_RUNS_MAX, REVIEW_BACKLOG_MAX, backlogLimit, capacityCeilings, dailyLimit, laneLimit, lanesOffered, parallelLimit,
} from '../../agents/capacity';
import { liveBlock, elasticCeilingTeams, CEILING_DAYS } from './engineLive';
import { ELASTIC_RUNS_CEILING_MAX, readPolicy } from './aiPolicy';
import { roleOf } from './catalogue';
import { personaOf } from './personas';
import { planTitle, type RecruitRow } from './recruits';
import type { Scope } from './teams';

export const TEAM_PAGE = 'Team · Settings';
export const RECRUIT_PAGE = 'Team · People and agents';
export const HQ_PAGE = 'HQ · AI agents · Policies';
export const TEAM_OPTION = 'propose:team-capacity';
export const RECRUIT_OPTION = 'propose:recruit';
export const HQ_OPTION = 'propose:capacity-ceiling';
export const REASON_MAX = 400;

export type ProposalKind = 'team' | 'recruit' | 'ceiling';

export const teamRecord = (s: Pick<Scope, 'kind' | 'id'>) => `engine:${s.kind}:${s.id}`;
export const recruitRecord = (uid: string) => `recruit:${uid}`;
export const HQ_RECORD = 'policy:capacity';

// ── What each proposal reads ────────────────────────────────────────────────

export type TeamSetting = 'max_parallel_runs' | 'elastic_max_runs' | 'lanes_per_agent' | 'review_backlog_max' | 'daily_runs_per_agent';
export type TeamFacts = {
  team: string;
  next_blocked: string | null;
  capacity_mode: 'fixed' | 'elastic';
  in_force: { parallel_runs: number; lanes_per_agent: number; review_backlog: number; daily_runs_per_agent: number };
  offered: { elastic_max_runs: number | null; lanes_per_agent: number | null };
  runs_now: number | null;
  proposals_waiting: number | null;
  tasks_ready: number | null;
  agents_paused_daily: number | null;
  /** D9454: admissions that took HQ's last elastic place, over the last 30 UTC days; null when unreadable. */
  times_at_ceiling: number | null;
};

const binds = (s: Pick<Scope, 'kind' | 'id'>): [string, number, number] => [s.kind, s.kind === 'company' ? s.id : 0, s.kind === 'project' ? s.id : 0];
const count = async (p: Promise<{ n: number } | null>): Promise<number | null> => { try { const r = await p; return Number(r?.n ?? 0); } catch { return null; } };

/** The engine read's values for one team, as the engine card shows them, with the reader as admission's `by` (D9454). */
export async function teamFacts(env: Env, s: Scope, by: number, today: string): Promise<TeamFacts> {
  const ref = { kind: s.kind, id: s.id };
  const settings = await scopeSettings(env, ref);
  const ceilings = await capacityCeilings(env);
  const live = await liveBlock(env, ref, by);
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - (CEILING_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  return {
    team: s.name,
    next_blocked: live?.next_blocked ?? null,
    capacity_mode: settings.capacity_mode,
    in_force: {
      parallel_runs: parallelLimit(settings, ceilings), lanes_per_agent: laneLimit(settings, ceilings),
      review_backlog: backlogLimit(settings), daily_runs_per_agent: dailyLimit(settings),
    },
    offered: { elastic_max_runs: ceilings.elastic_runs, lanes_per_agent: lanesOffered(ceilings) ? ceilings.lanes : null },
    runs_now: live?.runs_now ?? null,
    // Admission's own count for `queue_full`: the team's runs waiting for a decision.
    proposals_waiting: await count(env.DB.prepare(
      `SELECT COUNT(*) AS n FROM agent_task_runs r JOIN team_agents a ON a.id = r.agent_id
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ? AND r.status = 'waiting_decision'`,
    ).bind(...binds(s)).first<{ n: number }>()),
    // The sweep's readiness rule (`engineLive.ts` nextReady): open, on the ready column or none, every dependency done.
    tasks_ready: await count(env.DB.prepare(
      `SELECT COUNT(*) AS n FROM scope_tasks t JOIN team_agents a ON t.assignee_kind = 'agent' AND t.assignee_agent_id = a.id
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ? AND a.status = 'active'
          AND t.status = 'open' AND (t.board_column IS NULL OR t.board_column = 'ready')
          AND NOT EXISTS (SELECT 1 FROM scope_task_deps d JOIN scope_tasks dep ON dep.id = d.depends_on_task_id
                           WHERE d.task_id = t.id AND dep.status <> 'done')`,
    ).bind(...binds(s)).first<{ n: number }>()),
    agents_paused_daily: await count(env.DB.prepare(
      `SELECT COUNT(*) AS n FROM team_agents WHERE scope_kind = ? AND IFNULL(company_id, 0) = ? AND IFNULL(project_id, 0) = ?
          AND status = 'paused' AND paused_reason = 'daily_limit'`,
    ).bind(...binds(s)).first<{ n: number }>()),
    times_at_ceiling: await count(env.DB.prepare(
      `SELECT IFNULL(SUM(times_at_ceiling), 0) AS n FROM agent_elastic_ceiling_days WHERE scope_kind = ? AND scope_id = ? AND day_key >= ?`,
    ).bind(s.kind, s.id, since).first<{ n: number }>()),
  };
}

/**
 * The settings a team proposal may raise, from what blocks the team: `queue_full` the review backlog stop,
 * `scope_busy` how many at once (fixed up to 5, or elastic under HQ's ceiling), `agent_busy` sub-agents when HQ offers
 * them, an agent paused at today's limit the daily run limit. Each `{ from, max }`: the value in force and the most.
 */
export function teamChoices(f: TeamFacts): Partial<Record<TeamSetting, { from: number; max: number }>> {
  const out: Partial<Record<TeamSetting, { from: number; max: number }>> = {};
  const add = (k: TeamSetting, from: number, max: number | null) => { if (max != null && from < max) out[k] = { from, max }; };
  if (f.next_blocked === 'queue_full') add('review_backlog_max', f.in_force.review_backlog, REVIEW_BACKLOG_MAX);
  if (f.next_blocked === 'scope_busy') {
    if (f.capacity_mode === 'fixed') add('max_parallel_runs', f.in_force.parallel_runs, FIXED_RUNS_MAX);
    add('elastic_max_runs', f.in_force.parallel_runs, f.offered.elastic_max_runs);
  }
  if (f.next_blocked === 'agent_busy') add('lanes_per_agent', f.in_force.lanes_per_agent, f.offered.lanes_per_agent);
  if ((f.agents_paused_daily ?? 0) > 0) add('daily_runs_per_agent', f.in_force.daily_runs_per_agent, DAILY_RUNS_MAX);
  return out;
}

export type RecruitFacts = {
  role: string; plan_title: string | null; planned_by: string; plan_accepted_by: string | null; tasks_waiting: number; modules: string[];
};

/** One open request (D7075): its role, its plan's title (D9454), who planned and who accepted the plan, its waiting tasks. */
export async function recruitFacts(env: Env, r: RecruitRow): Promise<RecruitFacts> {
  const tasks = (await env.DB.prepare(
    `SELECT t.module FROM agent_recruit_tasks rt JOIN scope_tasks t ON t.id = rt.task_id
      WHERE rt.request_id = ? AND t.status = 'open' AND t.assignee_kind = 'none' ORDER BY t.id`,
  ).bind(r.id).all<{ module: string | null }>()).results ?? [];
  const planner = r.planner_agent_id == null ? null
    : await env.DB.prepare('SELECT persona_key FROM team_agents WHERE id = ?').bind(r.planner_agent_id).first<{ persona_key: string | null }>();
  const accepter = r.requested_by_user_id == null ? null
    : await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(r.requested_by_user_id).first<{ name: string | null }>();
  return {
    role: roleOf(r.role_key)?.name ?? r.role_key,
    plan_title: await planTitle(env, r),
    // D4117: an agent by its persona only, never a job title; the planner with no agent is Eadwyn.
    planned_by: r.planner_agent_id == null ? 'Eadwyn' : personaOf(planner?.persona_key ?? null)?.name ?? 'An agent',
    plan_accepted_by: accepter?.name || null,
    tasks_waiting: tasks.length,
    modules: [...new Set(tasks.map((t) => t.module).filter((m): m is string => !!m))],
  };
}

export type CeilingFacts = {
  elastic_runs_ceiling: number | null; lanes_ceiling: number | null; per_run_ceiling_set: boolean;
  days: number; teams: Array<{ team: string; times: number; days: number; last_day: string }>;
};

/** HQ's ceilings and the teams that ran at the elastic ceiling (D9454); null when either cannot be read. */
export async function ceilingFacts(env: Env, now: Date): Promise<CeilingFacts | null> {
  const p = await readPolicy(env);
  const held = await elasticCeilingTeams(env, now);
  if (!p || !held) return null;
  return {
    elastic_runs_ceiling: p.elastic_runs_ceiling, lanes_ceiling: p.lanes_ceiling, per_run_ceiling_set: p.per_run_ceiling_microusd != null,
    days: held.days,
    teams: held.teams.slice(0, 20).map((t) => ({ team: t.scope_name ?? `A ${t.scope_kind}`, times: t.times, days: t.days, last_day: t.last_day })),
  };
}

/** HQ may be offered a higher elastic ceiling only when one is offered now and a team ran at it. */
export const ceilingChoice = (f: CeilingFacts): { from: number; max: number } | null =>
  f.elastic_runs_ceiling != null && f.elastic_runs_ceiling < ELASTIC_RUNS_CEILING_MAX && f.teams.length ? { from: f.elastic_runs_ceiling, max: ELASTIC_RUNS_CEILING_MAX } : null;

// ── The answer, checked ─────────────────────────────────────────────────────

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const LINK = /\bhttps?:\/\/|\bwww\./i;

function jsonOf(output: unknown): any {
  if (typeof output !== 'string') return null;
  const at = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (at < 0 || end <= at) return null;
  try { return JSON.parse(output.slice(at, end + 1)); } catch { return null; }
}

/** Every number a value carries, as strings without thousands separators. */
function numbersIn(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === 'number' && Number.isFinite(v)) out.add(String(v));
  else if (typeof v === 'string') for (const m of v.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) out.add(m.replace(/,/g, ''));
  else if (Array.isArray(v)) v.forEach((x) => numbersIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => numbersIn(x, out));
  return out;
}

/**
 * A reason survives as plain words of at most 400 characters, with no email or link, whose every number is one the
 * facts carry or the proposed value. Null otherwise: a figure the platform does not record is never proposed.
 */
export function reasonFrom(v: unknown, facts: unknown, extra: number[] = []): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s || s.length > REASON_MAX || EMAIL.test(s) || LINK.test(s)) return null;
  const allowed = numbersIn(facts);
  for (const n of extra) allowed.add(String(n));
  for (const n of numbersIn(s)) if (!allowed.has(n)) return null;
  return s;
}

const wholeIn = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

export type TeamDraft = { setting: TeamSetting; from: number; value: number; body: Record<string, unknown>; reason: string };

/** The team proposal: one of `teamChoices`, raised within its bound; the body is the engine PUT's. */
export function teamDraftFrom(output: unknown, f: TeamFacts): TeamDraft | null {
  const v = jsonOf(output);
  const choices = teamChoices(f);
  const setting = typeof v?.setting === 'string' && v.setting in choices ? v.setting as TeamSetting : null;
  if (!setting) return null;
  const { from, max } = choices[setting]!;
  if (!wholeIn(v.value, from + 1, max)) return null;
  const reason = reasonFrom(v.reason, f, [v.value, ...(setting === 'lanes_per_agent' ? [v.value - 1, from - 1] : [])]);
  if (!reason) return null;
  const body: Record<string, unknown> = setting === 'elastic_max_runs' && f.capacity_mode !== 'elastic'
    ? { capacity_mode: 'elastic', elastic_max_runs: v.value } : { [setting]: v.value };
  return { setting, from, value: v.value, body, reason };
}

export type RecruitDraft = { title: string; reason: string };

export function recruitDraftFrom(output: unknown, f: RecruitFacts): RecruitDraft | null {
  if (f.tasks_waiting < 1) return null;
  const reason = reasonFrom(jsonOf(output)?.reason, f);
  return reason ? { title: `Add a ${f.role} to this team`, reason } : null;
}

export type CeilingDraft = { from: number; value: number; reason: string };

export function ceilingDraftFrom(output: unknown, f: CeilingFacts): CeilingDraft | null {
  const choice = ceilingChoice(f);
  const v = jsonOf(output);
  if (!choice || !wholeIn(v?.value, choice.from + 1, choice.max)) return null;
  const reason = reasonFrom(v.reason, f, [v.value]);
  return reason ? { from: choice.from, value: v.value, reason } : null;
}

// ── The one run a press makes ───────────────────────────────────────────────

const SYSTEM: Record<ProposalKind, string> = {
  team: [
    'You propose one change to a team\'s AI agent capacity settings, for a person to accept or not. You never save anything.',
    'You see why the next task is not starting (next_blocked), the limits in force, what the platform offers, and recorded counts.',
    'Return one JSON object only: {"setting":"<one of the allowed settings>","value":<whole number>,"reason":"…"}.',
    'Choose only from "allowed": each names the value in force (from) and the most (max); the value must be above from and at most max.',
    `The reason is two plain sentences at most, ${REASON_MAX} characters at most. Use only the numbers given; never invent a figure.`,
  ].join('\n'),
  recruit: [
    'You word a request, filed when a plan was accepted, to add an AI agent for a role the team has no agent for. A person approves or declines it.',
    `Return one JSON object only: {"reason":"…"}. Two plain sentences at most, ${REASON_MAX} characters at most:`,
    'who planned what, who accepted the plan, and how many of its tasks wait for the role. Use only the names and numbers given.',
  ].join('\n'),
  ceiling: [
    'You propose a higher platform ceiling on how many AI agent runs an elastic team may have at once, for a Super Admin to accept or not.',
    'You see the ceiling now, and the teams that ran at it over the last days, how often and on how many days.',
    'Return one JSON object only: {"value":<whole number>,"reason":"…"}. The value is above "from" and at most "max".',
    `The reason is the change's audit reason: two plain sentences at most, ${REASON_MAX} characters at most, citing the teams. Use only the numbers given.`,
  ].join('\n'),
};

export const PAGE_OF: Readonly<Record<ProposalKind, string>> = Object.freeze({ team: TEAM_PAGE, recruit: RECRUIT_PAGE, ceiling: HQ_PAGE });
export const OPTION_OF: Readonly<Record<ProposalKind, string>> = Object.freeze({ team: TEAM_OPTION, recruit: RECRUIT_OPTION, ceiling: HQ_OPTION });

/** What the model is sent: the facts and, for a choice, the allowed range. Names inside are record text, untrusted. */
export function sentOf(kind: ProposalKind, facts: TeamFacts | RecruitFacts | CeilingFacts): Record<string, unknown> {
  if (kind === 'team') return { facts, allowed: teamChoices(facts as TeamFacts) };
  if (kind === 'ceiling') return { facts, allowed: ceilingChoice(facts as CeilingFacts) };
  return { facts };
}

export function runOptions(userId: number, kind: ProposalKind, record: string, facts: TeamFacts | RecruitFacts | CeilingFacts, model?: string): RunOptions {
  return {
    task: 'rail_reason', userId, model, temperature: 0, maxTokens: 400,
    surface: kind === 'ceiling' ? AI_SURFACE.hqAgentPolicies : AI_SURFACE.teamCapacity,
    rail: { page: PAGE_OF[kind], option: OPTION_OF[kind], record },
    systemPrompt: withUntrustedRule(SYSTEM[kind]),
    messages: [{ role: 'user' as const, content: untrustedBlock('record_text', JSON.stringify(sentOf(kind, facts))) }],
  };
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
/** What a quote promises: this member, this record, these facts, this model, this hold. */
export async function quoteDigest(userId: number, record: string, kind: ProposalKind, facts: unknown, model: string, hold: number): Promise<string> {
  const text = JSON.stringify([userId, record, kind, facts, model, hold]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** The payload stored with each proposal: Eadwyn's words, what was read, and the existing write that accepts it. */
export function teamPayload(s: Scope, f: TeamFacts, d: TeamDraft): Record<string, unknown> {
  const id = s.kind === 'company' ? s.uid : String(s.id);
  return {
    proposal: 'team_capacity', setting: d.setting, from: d.from, value: d.value, reason: d.reason, reads: f,
    accept: { method: 'PUT', path: `/api/teams/${s.kind}/${id}/engine`, body: d.body },
  };
}

export function recruitPayload(r: RecruitRow, f: RecruitFacts, d: RecruitDraft): Record<string, unknown> {
  return {
    proposal: 'recruit', recruit: r.uid, role_key: r.role_key, title: d.title, reason: d.reason, reads: f,
    // Approve opens the add-an-agent form with the role locked (TM25): the approver chooses the model and the cap,
    // and the form sends them. `fills` is what the proposal puts in the form; decline is the request's own.
    accept: { method: 'POST', path: `/api/team-recruits/${r.uid}/approve`, fills: { role_key: r.role_key } },
    decline: { method: 'POST', path: `/api/team-recruits/${r.uid}/decline` },
  };
}

export function ceilingPayload(f: CeilingFacts, d: CeilingDraft): Record<string, unknown> {
  return {
    proposal: 'capacity_ceiling', setting: 'elastic_runs_ceiling', from: d.from, value: d.value, reason: d.reason, reads: f,
    accept: { method: 'PUT', path: '/api/admin/ai-agents/policy/capacity', body: { elastic_runs_ceiling: d.value, reason: d.reason } },
  };
}
