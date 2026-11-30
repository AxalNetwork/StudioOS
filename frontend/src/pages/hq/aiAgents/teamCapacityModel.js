/**
 * D7078 part 1 (#7078; D4137-p7, `design/incoming/HQ AI Agents Team Capacity Page.dc.html`,
 * SA38 to SA43): HQ's team capacity ceilings beside the per-run ceiling, as pure rules.
 *
 * Read: `GET /api/admin/ai-agents/policy` (`policy.elastic_runs_ceiling`, `policy.lanes_ceiling`,
 * `policy.per_run_ceiling_microusd`, and D9454's `elastic_ceiling`). Written:
 * `PUT /api/admin/ai-agents/policy/capacity` with a reason. The stored lane ceiling (1 to 50)
 * counts the agent itself, so the screen shows sub-agents = lanes − 1 (0 to 49) and saves
 * lanes = sub-agents + 1; a stored 1 offers none. Null is not offered, never 0.
 */
import { NOT_RECORDED } from '../../../lib/absence.js';
import { REASON_MAX, REASON_MIN } from './refusals.js';
import { reasonFits } from './policyModel.js';

export const ELASTIC_CEILING_MAX = 500;
export const SUB_AGENTS_CEILING_MAX = 49;

const whole = (v, min, max) => (v !== null && v !== '' && Number.isSafeInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
const usd = (m) => `$${(m / 1e6).toFixed(2)}`;

/** The three figures SA38 draws, each with its words. */
export function ceilingsView(policy) {
  const perRun = Number.isSafeInteger(Number(policy?.per_run_ceiling_microusd)) && Number(policy?.per_run_ceiling_microusd) > 0 ? Number(policy.per_run_ceiling_microusd) : null;
  const elastic = whole(policy?.elastic_runs_ceiling, 1, ELASTIC_CEILING_MAX);
  const lanes = whole(policy?.lanes_ceiling, 1, 50);
  const sub = lanes == null ? null : lanes - 1;
  return {
    perRun,
    perRunText: perRun == null ? NOT_RECORDED : usd(perRun),
    elastic,
    elasticText: elastic == null ? 'Not offered' : String(elastic),
    elasticNote: elastic == null ? 'Teams keep a fixed number of agents at once (1 to 5).' : 'The most a team in Elastic mode may run at once. 1 to 500.',
    subAgents: sub,
    subText: lanes == null ? 'Not offered' : sub === 0 ? 'Not offered: 0 sub-agents' : `up to ${sub}`,
    subNote: lanes == null ? 'Each agent works on one task at a time.' : sub === 0 ? 'Stored as 1, which counts the agent itself.' : 'Extra hands per agent, sharing its monthly cap and sponsor. 0 to 49.',
    nothingOffered: elastic == null && lanes == null,
    // Sub-agents cannot be offered until the per-run ceiling is recorded; amber while it is not.
    runWarning: perRun == null,
  };
}

/** The edit panel's fields from the policy, as text with "Stop offering" ticks. */
export function ceilingsForm(policy) {
  const v = ceilingsView(policy);
  return {
    elastic: v.elastic == null ? '' : String(v.elastic), elasticStop: v.elastic == null,
    sub: v.subAgents == null ? '' : String(v.subAgents), subStop: v.subAgents == null,
  };
}

/** The body of `PUT …/policy/capacity`, or the problem to show first. Edits are never cleared by a problem. */
export function ceilingsPayload(form, reason, policy) {
  let elastic = null;
  if (!form?.elasticStop) {
    elastic = whole(String(form?.elastic ?? '').trim(), 1, ELASTIC_CEILING_MAX);
    if (elastic == null) return { ok: false, field: 'elastic', problem: `Elastic runs per team is a whole number from 1 to ${ELASTIC_CEILING_MAX}, or Stop offering.` };
  }
  let lanes = null;
  if (!form?.subStop) {
    const sub = whole(String(form?.sub ?? '').trim(), 0, SUB_AGENTS_CEILING_MAX);
    if (sub == null) return { ok: false, field: 'sub', problem: `Sub-agents per agent is a whole number from 0 to ${SUB_AGENTS_CEILING_MAX}, or Stop offering.` };
    lanes = sub + 1;
  }
  if (lanes != null && lanes > 1 && ceilingsView(policy).perRun == null) return { ok: false, field: 'sub', code: 'lanes_need_run_ceiling', problem: 'Set the per-run ceiling first.' };
  if (!reasonFits(reason)) return { ok: false, field: 'reason', problem: `Say why, in ${REASON_MIN} to ${REASON_MAX} characters.` };
  return { ok: true, ceilings: { elastic_runs_ceiling: elastic, lanes_ceiling: lanes }, reason: String(reason).trim() };
}

/** Whether the panel differs from what the policy holds. */
export function ceilingsChanged(form, policy) {
  const p = ceilingsForm(policy);
  const norm = (f) => [f.elasticStop ? null : String(f.elastic ?? '').trim(), f.subStop ? null : String(f.sub ?? '').trim()];
  return JSON.stringify(norm(form)) !== JSON.stringify(norm(p));
}

/** D9454's `elastic_ceiling`: the teams that ran at HQ's elastic ceiling. Null is unreadable, never an empty list. */
export function ceilingTeams(block) {
  if (!block || !Array.isArray(block.teams)) return { readable: false, days: null, rows: [] };
  const days = Number(block.days) || 30;
  const rows = block.teams.map((t) => {
    const times = Number(t?.times) || 0;
    const on = Number(t?.days) || 0;
    return {
      key: `${t?.scope_kind}:${t?.scope_id}`,
      name: String(t?.scope_name || '').trim() || (t?.scope_kind === 'company' ? 'A company' : 'A project'),
      line: `${times} time${times === 1 ? '' : 's'} on ${on} day${on === 1 ? '' : 's'} · last ${String(t?.last_day || '').slice(0, 10) || NOT_RECORDED} · at ${Number(t?.ceiling) || NOT_RECORDED}`,
    };
  });
  return { readable: true, days, rows };
}
