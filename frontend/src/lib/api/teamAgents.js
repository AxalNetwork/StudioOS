// D1496 (#3840, part 1 of #3727) — team agents: the role catalogue, a company's
// or a project's agents, and their rule books. S1's Team page calls these
// through `pages/team/agentsAdapter.js`. Part 2 (#3842) added the run; part 3
// (#3843) the approvals queue.
// Worker: routes/team_agents.ts, migration 712. Every route answers 404
// `team_agents_off` until TEAM_AGENTS_ENABLED is on.
//   GET    /api/teams/roles                               → { roles: [{ key, name, mission, works_in: [{ key, label }], default_rules }],
//                                                           models: [{ id, label, kind, beta, plan_locked, input_usd_per_million, output_usd_per_million }] }
// D4117 (#4117): the 16 personas an agent wears (fixed; no route edits one). Agent DTOs carry `persona`
// and no job title (`role_name` is gone).
//   GET    /api/teams/personas                            → { personas: [{ key, name, gender, tagline, goal, personality, story, risk,
//                                                           values, top_values, natural_fit, avatar }], values: [{ key, label, description }], areas }
//   GET    /api/teams/:scope/:id/agents?include=&module=  → { can_manage, plan_ok, agents: [Agent] }
//   POST   /api/teams/:scope/:id/agents                   { role_key, persona_key?, first_name?, last_name?, model_id, tool_grants?, monthly_cap_microusd }
//                                                         → 201 { agent }; 400 invalid_persona; 403 not_manager | plan_required; 409 role_taken | persona_on_team;
//                                                           422 model_not_offered | tool_not_approved
//   GET    /api/teams/agents/:uid                         → { agent, can_manage, rulebook, matrix, works, cap_microusd, month_spend, proposals, events };
//                                                           works (#8767): [{ module, label, options: [{ key, label }] }], what it may be given
//   PATCH  /api/teams/agents/:uid                         { status?, monthly_cap_microusd?, first_name?, last_name? } → { agent }
//   DELETE /api/teams/agents/:uid                         → { ok: true }
// D4387 (#4387), a manager only (403 not_manager):
//   GET    /api/teams/agents/:uid/sponsors                → { sponsor: { uid, name } | null,
//                                                           candidates: [{ uid, name, current, can_sponsor, code, reason }] }
//   PUT    /api/teams/agents/:uid/sponsor                 { sponsor_uid, reason, drop_tools? } → { agent };
//                                                           400 reason_required; 409 same_sponsor | removed | sponsor_changed_meanwhile;
//                                                           422 sponsor_not_found | sponsor_not_member | sponsor_cannot_manage |
//                                                           sponsor_plan_required | sponsor_no_tokens | sponsor_tools { tools };
//                                                           503 sponsor_balance_unreadable. An Agent carries `resumes_at`
//                                                           (YYYY-MM-DD, UTC) while it is paused at its cap, else null.
//   GET    /api/teams/:scope/:id/rulebooks/:role          → { role_key, default, effective, version, versions, diff, floor }
//   PUT    /api/teams/:scope/:id/rulebooks/:role          { rules } → { effective, version }; 422 rule_floor | invalid_rules
// Part 2 (#3842), the sponsor only (403 not_sponsor):
//   GET    /api/teams/agents/:uid/run/quote?module=&option= → { quote: { available, value_microusd } }, an upper bound
//   POST   /api/teams/agents/:uid/run                     { module, option, record?, prompt } → { proposal, charged: { available, value_microusd } };
//                                                           403 agent_paused | module_not_allowed | option_not_allowed | sponsor_lost_access | plan_required;
//                                                           402 agent_cap_reached; 422 option_not_text; 503 agent_spend_unreadable;
//                                                           and every AI run refusal in its own words (assist_off, guard_*, spend_limit, ai_paused, model_not_offered)
// Part 3 (#3843), the approvals queue. #3727: each Item carries can_decide,
// computed by the Worker for this caller and false after a decision:
//   GET    /api/teams/:scope/:id/queue?role=&module=&option=&status=&cursor=&include=
//                                                         → { items: [Item], counts: { proposed: { available, value } }, next_cursor };
//                                                           403 not_member
//   GET    /api/teams/queue/:proposalUid                  → { item: Item, inputs: [{ source, read_only: true, summary }] }
//   POST   /api/teams/queue/:proposalUid/decide           { decision: 'accept'|'edit'|'discard', payload? } → { item };
//                                                           403 not_manager (the scope's editors or the sponsor decide);
//                                                           409 not_open { decided_by: { uid, name }, decided_at }; 422 never_fill
//   Item = { uid, kind, option, module, headline, payload, status, agent: { uid, role_key, role_name, first_name, last_name },
//            sponsor: { uid, name }, cost: { available, value_microusd }, created_at, decided_by: { uid, name } | null, decided_at }
//   `counts.proposed` is { available: false } when unread: the page draws no badge, never "0".
// Part 5 (#3844): the sponsor's approved read tools (D852), owner Q3 = A:
//   GET    /api/teams/tools                               → { servers: [{ integration_uid, name, status: 'connected'|'disconnected',
//                                                           tools: [{ name, description }] }] }; 404 custom_mcp_off; 403 plan_required
//   POST   …/agents takes tool_grants: [{ integration_uid, tool }] (422 tool_not_approved); an Agent's `tools` are
//           [{ integration_uid, tool, server: { uid, name }, status }]
//   POST   …/agents/:uid/run takes tool_reads: [{ integration_uid, tool, arguments? }], at most five:
//           403 tool_not_granted; 422 too_many_tool_reads; 409 tool_disconnected { server: { uid, name } } (the agent pauses)
// D1612 A2 (#3956), behind the same flag:
//   GET  /api/teams/agents/:uid/skills            → { can_manage, skills: [{ uid, name, pinned_version, current_version, status,
//                                                    tools: [{ key, label, approved }], taxonomy }], radar: { axes } | null, values: null }
//   PUT  /api/teams/agents/:uid/skills            { skills: [{ uid, version? }] } → the same; 403 not_manager; 422
//                                                    tool_not_approved { tool } | version_not_published; 409 skill_retired | skill_suspended
//                                                    (D8768: no role gate; fit only sorts)
//   GET  /api/teams/agents/:uid/skills/available  → { skills: [SkillCard + { eligibility, assigned, pinned_version, blocked }], counts, areas }
//   GET  /api/teams/:scope/:id/skills/eligible    ?role=&persona= → the same for an agent not yet added, each with tools_to_grant (D8768)
//   GET  /api/teams/skills/:uid/agents            → { agents: [{ uid, name, role_key, pinned_version, scope }] }
//   GET  /api/teams/skills/yours?company=<uid>    → D8768 part 4: { agents, skills: { [uid]: counts } }, the directory cards' agent line
//   GET  /api/teams/skills/:uid/assignable        → { agents: [{ uid, name, role_key, skill_count, assigned, blocked, scope }] }
//   POST /api/teams/skills/:uid/assign            { agent_uids } → { added, refused: [{ agent_uid, code }] }, partial
//   GET  /api/teams/:scope/:id/coverage           → { axes: [{ slug, label, people_level, agent_level }] }
//   POST …/agents also takes skills: [{ uid, version? }] through the same gates.
// D4121 (#4121), behind the same flag: what skills cost per run.
//   GET  /api/teams/agents/:uid/cost-estimate?add=&remove=   → { available, skills, tokens_per_run, est_usd_per_run,
//                                                    monthly_at_cap, cap_usd, before, baseline, delta, hint, thresholds }
//                                                    or { available: false, reason }; skill cards carry `context_tokens`, and
//                                                    `…/assignable` rows carry `run_cost_change_microusd` (null when unknown)
//   GET  /api/teams/:scope/:id/cost-estimate?model=&role=&persona=&skills=&cap_microusd=   the same, for an agent not yet added
// D1612 A1 (#3951), read by Team › Skills since #4224:
//   GET  /api/teams/skills?company=<uid>          → { roles, hq: [SkillCard], company: { uid, name, skills, can_write } | null, can_write_hq }
//   GET  /api/teams/skills/:uid                   → { skill: SkillCard + { skill_md }, versions, agents }
//                                                   (D4533: versions[].release_note, null when none was written)
//   POST /api/teams/skills/:uid/extend            { company, reason, version?, name? } → 201 { skill, base } (#5964, D4538 part 2)
//   GET  /api/teams/skills/:uid/base              → { lineage } (null for a standalone skill)
// `:scope` is 'company' (its uid) or 'project' (its id). A person is { uid, name },
// never an email. `month_spend` is { available: false } when it cannot be read:
// the page says "Not recorded", never 0.
import { request } from '../api.js';

const enc = encodeURIComponent;
const base = (scope, id) => `/teams/${enc(scope)}/${enc(id)}`;

// D4422: GET/PUT /api/teams/:scope/:id/allowlists. Null lists retain defaults; [] denies all.
// GET includes model/tool choices, effective scope, inheritance and can_manage. PUT is manage-only and audited.
export const teamAgentsApi = {
  readAllowlists: (scope, id) => request(`${base(scope, id)}/allowlists`),
  saveAllowlists: (scope, id, lists) => request(`${base(scope, id)}/allowlists`, { method: 'PUT', body: JSON.stringify(lists) }),
  roles: () => request('/teams/roles'),
  personas: () => request('/teams/personas'),
  listAgents: (scope, id, { include, module } = {}) => {
    const q = new URLSearchParams();
    if (include) q.set('include', include);
    if (module) q.set('module', module);
    const qs = q.toString();
    return request(`${base(scope, id)}/agents${qs ? `?${qs}` : ''}`);
  },
  addAgent: (scope, id, body) => request(`${base(scope, id)}/agents`, { method: 'POST', body: JSON.stringify(body) }),
  agent: (uid) => request(`/teams/agents/${enc(uid)}`),
  // D9111 (#9111, D8071): the sponsor's read-only view of the agent's budget. GET /api/teams/agents/:uid/budget →
  // { budget: { period, caps, used, set_at, set_by }, halted }; 404 not_found, 403 not_sponsor, 503 budget_unreadable.
  agentBudget: (uid) => request(`/teams/agents/${enc(uid)}/budget`),
  updateAgent: (uid, patch) => request(`/teams/agents/${enc(uid)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  removeAgent: (uid) => request(`/teams/agents/${enc(uid)}`, { method: 'DELETE' }),
  sponsorCandidates: (uid) => request(`/teams/agents/${enc(uid)}/sponsors`),
  changeSponsor: (uid, { sponsorUid, reason, dropTools = false } = {}) =>
    request(`/teams/agents/${enc(uid)}/sponsor`, { method: 'PUT', body: JSON.stringify({ sponsor_uid: sponsorUid, reason, ...(dropTools ? { drop_tools: true } : {}) }) }),
  rulebook: (scope, id, role) => request(`${base(scope, id)}/rulebooks/${enc(role)}`),
  saveRulebook: (scope, id, role, rules) => request(`${base(scope, id)}/rulebooks/${enc(role)}`, { method: 'PUT', body: JSON.stringify({ rules }) }),
  runQuote: (uid, { module, option } = {}) => {
    const q = new URLSearchParams();
    if (module) q.set('module', module);
    if (option) q.set('option', option);
    return request(`/teams/agents/${enc(uid)}/run/quote?${q.toString()}`);
  },
  runAgent: (uid, { module, option, record, prompt, toolReads } = {}) =>
    request(`/teams/agents/${enc(uid)}/run`, { method: 'POST', body: JSON.stringify({ module, option, record: record ?? null, prompt, ...(toolReads ? { tool_reads: toolReads } : {}) }) }),
  toolChoices: () => request('/teams/tools'),
  // D4137 (#4137): the "From Axal" skills, the `hq` list of D1612 A1's
  // `GET /api/teams/skills` (no company), for HQ › AI agents › Skills library.
  // The company-scoped library stays behind `agentsAdapter.skillLibrary`.
  axalSkills: () => request('/teams/skills'),
  // #4224 (D4116, SK-v2): the Team's library — Axal's skills and, with a
  // company, that company's — and one skill's page. Team › Skills reads them
  // through `agentsAdapter.skillLibrary` and `agentsAdapter.skill`.
  skillLibrary: (companyUid) => request(companyUid ? `/teams/skills?company=${enc(companyUid)}` : '/teams/skills'),
  skillsYours: (companyUid) => request(companyUid ? `/teams/skills/yours?company=${enc(companyUid)}` : '/teams/skills/yours'),
  skill: (uid) => request(`/teams/skills/${enc(uid)}`),
  // #4733: writing a skill. The Worker's routes are `POST /teams/skills` (also takes `skill_md`), `PATCH /teams/skills/:uid` and
  // `POST /teams/skills/:uid/publish`; there is no import route, an import is `POST /teams/skills` with `skill_md`.
  createSkill: (body) => request('/teams/skills', { method: 'POST', body: JSON.stringify(body) }),
  updateSkill: (uid, patch) => request(`/teams/skills/${enc(uid)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  // D4533 (B1): an optional release note, kept on the version (400 release_note_invalid | release_note_too_long).
  publishSkill: (uid, { releaseNote } = {}) => request(`/teams/skills/${enc(uid)}/publish`, { method: 'POST', body: JSON.stringify(releaseNote ? { release_note: releaseNote } : {}) }),
  // #5964 (D4538 part 2, D5963): a company extension of an Axal skill. `POST /teams/skills/:uid/extend` takes the HQ skill's
  // uid and `{ company, reason, version?, name? }` → 201 `{ skill, base }`; `GET /teams/skills/:uid/base` → `{ lineage }`,
  // null for a standalone skill.
  extendSkill: (uid, { company, reason, version, name } = {}) =>
    request(`/teams/skills/${enc(uid)}/extend`, { method: 'POST', body: JSON.stringify({ company, reason, ...(version != null ? { version } : {}), ...(name != null ? { name } : {}) }) }),
  skillBase: (uid) => request(`/teams/skills/${enc(uid)}/base`),
  // D4538 part 5 (#5965), SK-20: explicit per-conflict choices create a draft; never publish or change pins.
  rebaseSkill: (uid, body) => request(`/teams/skills/${enc(uid)}/rebase`, { method: 'POST', body: JSON.stringify(body) }),
  // D8827 (#8827): Eadwyn's version summary and per-conflict proposals on Compare with Axal. `{ estimate: true }` quotes;
  // `{ quote }` runs on the approved hold. It writes nothing: an accepted proposal is a rebase choice.
  skillProposals: (uid, body) => request(`/teams/skills/${enc(uid)}/proposals`, { method: 'POST', body: JSON.stringify(body), inlinePaywall: true }),
  // D4538 part 6 (#5967): task-to-skill discovery for an agent the caller manages. Reads only; attaching stays setAgentSkills.
  discoverSkills: (body) => request('/teams/skills/discover', { method: 'POST', body: JSON.stringify(body) }),
  // D1612 A2 (#3956): an agent's skills, assigning a skill, team coverage.
  agentSkills: (uid) => request(`/teams/agents/${enc(uid)}/skills`),
  setAgentSkills: (uid, skills) => request(`/teams/agents/${enc(uid)}/skills`, { method: 'PUT', body: JSON.stringify({ skills }) }),
  availableSkills: (uid) => request(`/teams/agents/${enc(uid)}/skills/available`),
  // D8768 (#8768): the same eligibility answer for an agent not yet added (the Add-an-agent wizard's Skills step).
  eligibleSkills: (scope, id, { role, persona } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ role, persona })) if (v != null && v !== '') q.set(k, String(v));
    return request(`${base(scope, id)}/skills/eligible?${q.toString()}`);
  },
  skillAgents: (skillUid) => request(`/teams/skills/${enc(skillUid)}/agents`),
  assignable: (skillUid) => request(`/teams/skills/${enc(skillUid)}/assignable`),
  assignSkill: (skillUid, agentUids) => request(`/teams/skills/${enc(skillUid)}/assign`, { method: 'POST', body: JSON.stringify({ agent_uids: agentUids }) }),
  coverage: (scope, id) => request(`${base(scope, id)}/coverage`),
  // D4121 (#4121): an agent's cost per run with skills added or removed, and an agent not yet added (AG3).
  costEstimate: (uid, { add = [], remove = [] } = {}) => {
    const q = new URLSearchParams();
    if (add.length) q.set('add', add.join(','));
    if (remove.length) q.set('remove', remove.join(','));
    const qs = q.toString();
    return request(`/teams/agents/${enc(uid)}/cost-estimate${qs ? `?${qs}` : ''}`);
  },
  draftCostEstimate: (scope, id, { model, role, persona, skills = [], capMicro } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ model, role, persona, cap_microusd: capMicro })) if (v != null && v !== '') q.set(k, String(v));
    if (skills.length) q.set('skills', skills.join(','));
    return request(`${base(scope, id)}/cost-estimate?${q.toString()}`);
  },
  queue: (scope, id, { role, module, option, status, cursor, include } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ role, module, option, status, cursor, include })) if (v != null && v !== '') q.set(k, String(v));
    const qs = q.toString();
    return request(`${base(scope, id)}/queue${qs ? `?${qs}` : ''}`);
  },
  queueItem: (proposalUid) => request(`/teams/queue/${enc(proposalUid)}`),
  decide: (proposalUid, { decision, payload } = {}) =>
    request(`/teams/queue/${enc(proposalUid)}/decide`, { method: 'POST', body: JSON.stringify(payload === undefined ? { decision } : { decision, payload }) }),
};
