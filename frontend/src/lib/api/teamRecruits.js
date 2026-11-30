// D7078 (#7078, D7075's routes) — requests for an agent: the roles an accepted plan asked a team to add.
// Worker: routes/agent_recruits.ts, mounted at /api/team-recruits. Every route answers 404 `team_agents_off`
// until TEAM_AGENTS_ENABLED is on. Read: the team's readers; approve and decline: its managers (owner decision D1).
//   GET  /api/team-recruits/:scope/:id?status=open|all  → { can_manage, requests: [{ uid, role: { key, name }, status: 'open'|'approved'|'declined',
//                                                          plan, plan_title | null (D9454), asked_by: { uid, persona: { key, name } | null } | null,
//                                                          requested_by: { uid, name } | null, tasks: [{ uid, title, module, status }], modules: [{ key, label }],
//                                                          decided_by, decided_at, decline_reason, agent: { uid, persona } | null, created_at }] };
//                                                        403 not_member
//   POST /api/team-recruits/:uid/approve  { model_id, monthly_cap_microusd, persona_key?, first_name?, last_name? }
//                                         → 201 { request, agent, assigned: [uid], left_unassigned: [uid], admission: { ok, code? } | null };
//                                         every refusal of the add path (role_taken, persona_on_team, model_not_offered, invalid_persona,
//                                         invalid_cap, cap_over_platform_max, cap_above_max, plan_required, persona_unavailable,
//                                         503 policy_unreadable), 403 not_manager, 409 recruit_decided
//   POST /api/team-recruits/:uid/decline  { reason? (≤ 500 characters) } → { request }; 400 invalid_reason, 409 recruit_decided
// `:scope` is 'company' (its uid) or 'project' (its id). A person is { uid, name }, never an email.
import { request } from '../api.js';

const enc = encodeURIComponent;

export const teamRecruitsApi = {
  list: (scope, id, { status } = {}) => request(`/team-recruits/${enc(scope)}/${enc(id)}${status === 'all' ? '?status=all' : '?status=open'}`),
  approve: (uid, body) => request(`/team-recruits/${enc(uid)}/approve`, { method: 'POST', body: JSON.stringify(body) }),
  decline: (uid, reason) => request(`/team-recruits/${enc(uid)}/decline`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
};
