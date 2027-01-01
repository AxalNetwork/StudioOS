// D10631 part 2 (#10631) — the "Who can act" card of an assistant, for the signed-in member.
// Worker: routes/team_agent_identity.ts, under /api/teams. Every route answers 404 `team_agents_off` until TEAM_AGENTS_ENABLED is on.
//   GET /teams/agents/:uid/identity    → { card }   one team agent; 404 not_found also when the caller cannot open its team
//   GET /teams/:scope/:id/identity     → { card }   Eadwyn in the caller's own chat; `scope` is 'company' (uid) or 'project' (id)
// card: { as_of, who: { kind, label, name, uid, role_key, outside }, venture: { kind, id, name }, acts_for, may_read, can_step_in, state }.
// Each of the last four is { read: 'ok', … }, { read: 'unreadable' } or { read: 'not_recorded' }. Check `read` first: a part
// that could not be read is never an empty list.
//   acts_for     { person: { uid, name }, can_act: true } | { person: null, can_act: false, reason: 'sponsor_cannot_act' }
//   may_read     { basis: 'member' } | { basis: 'grants', tools: [{ tool, server, state: 'ready' | 'disconnected' | 'not_allowed' }] }
//   can_step_in  { people: [{ uid, name }], more }
//   state        { status, paused_reason }
import { request } from '../api.js';

const enc = encodeURIComponent;

export const teamAgentIdentityApi = {
  agent: (uid) => request(`/teams/agents/${enc(uid)}/identity`),
  chat: (scope, id) => request(`/teams/${enc(scope)}/${enc(id)}/identity`),
};
