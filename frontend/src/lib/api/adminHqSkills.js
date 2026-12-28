// D4160 (#4160, H2 of #4137) — HQ › AI agents › Skills library › From Axal:
// the lifecycle of Axal's own skills. Worker: routes/admin_hq_skills.ts
// (/api/admin/ai-agents/skills), Super Admin only (403 otherwise). Creating,
// editing and the single publish stay on /teams/skills (teamAgents.js); publish
// answers 409 needs_approval | golden_cases_failing { pass, total } for an Axal skill,
// and every save answers 400 tool_not_read_only { tool } for a write-capable tool. D4533: publish also answers
// 409 evaluation_incomplete { not_evaluated, total }, and every refusal carries `freshness`, the release decision
// GET /:uid answers too.
//   GET  /admin/ai-agents/skills                    → { skills: [{ uid, name, area, level, status: draft|in_review|published|retired,
//                                                        version | null, agents, tokens_per_run: null, golden: { pass, total, meets_bar }, last_eval }], pass_bar }
//   D4537: each row also has slug, roles: [{ key, label }], tools: [name]
//   D5970: list(options, filters) passes { scope, status, uid, version, category, tag, role, model, from, to } through
//                                                    as query parameters; they narrow coverage and published_evaluation
//                                                    (never skills), the Worker checks each one (400 with a code) and
//                                                    answers filters: { applied, window, coverage, published_evaluation }
//   GET  /admin/ai-agents/skills/library            D4225: the source library files → { skills: [{ slug, name, area, level, cases,
//                                                        check: { ok } | { ok: false, code, message }, in_store: status | null }] }
//                                                    D4574 H3: 503 library_unreadable when the library's static asset cannot be read
//   GET  /admin/ai-agents/skills/:uid               → { skill, review: { open, approved, history }, cases, evals, versions, retired }
//                                                    D4533 (B1): versions[].release_note, the publisher's note, null when none was written
//                                                    D4533 part 5: timeline { rows: [{ id, kind: publish|review|draft_restore|retirement, at, actor,
//                                                    version | null, … }], truncated, unreadable }, newest first, from the existing rows
//   GET  /admin/ai-agents/skills/:uid/diff?from=source|vN&to=draft|vM → { from, to, frontmatter: [{ field, from, to }], steps: [{ op, text }] }
//   POST /admin/ai-agents/skills/:uid/review         { reviewer_uid } → 201 { status: 'in_review', review };
//                                                    422 reviewer_invalid | reviewer_is_author; 409 review_open | retired
//   POST /admin/ai-agents/skills/:uid/review/approve { comment? } → { status, review }; 403 self_approval | not_reviewer; 409 no_review | review_stale
//   POST /admin/ai-agents/skills/:uid/review/request-changes { comment } → { status, review }; 400 comment_required
//   PUT  /admin/ai-agents/skills/:uid/cases          { cases: [{ uid?, name, input: { records }, expect }], reason } → { evals };
//                                                    400 reason_required | case_invalid | case_has_email
//   PUT  /admin/ai-agents/skills/:uid/models         D4533: { models: [id] | null, reason } → { models: { required, source }, evals };
//                                                    400 reason_required | models_invalid; 409 retired
//   POST /admin/ai-agents/skills/:uid/evals          { models? } → { evals }; 400 models_invalid; 409 no_cases (no models: the required set)
//   POST /admin/ai-agents/skills/:uid/retire         { replacement_uid, reason } → { status: 'retired', pinned_agents, replacement };
//                                                    422 replacement_required | replacement_invalid; 409 retired
//   POST /admin/ai-agents/skills/:uid/restore        D4537 part 2: { from_version, reason, discard_draft? } → { from_version, current_version,
//                                                    next_version, definition_hash, discarded, freshness }; publishes nothing, moves no pin;
//                                                    400 reason_required | version_unknown | checkDraft codes { tool? };
//                                                    409 retired | already_restored | draft_has_changes { draft_hash }
//   POST /admin/ai-agents/skills/:uid/restore/proposals   D4537 part 6 (routes/admin_hq_skill_restore_proposals.ts):
//                                                    { kind: version | reason, from_version? } with { estimate: true } → { estimate, basis },
//                                                    or with { quote } → { basis, proposal: { version, why } | { reason }, receipt }; writes nothing
//   POST /admin/ai-agents/skills/bulk                { action: publish|retire|evals, uids, reason, replacement_uid?, models? }
//                                                    → { action, results: [{ uid, ok, code?, message? }] }, each item on its own
import { request } from '../api.js';

const enc = encodeURIComponent;
const BASE = '/admin/ai-agents/skills';
const send = (path, method, body) => request(`${BASE}${path}`, { method, body: JSON.stringify(body ?? {}) });

export const adminHqSkillsApi = {
  list: (options, filters) => {
    const q = new URLSearchParams(Object.entries(filters ?? {}).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
    return request(q ? `${BASE}?${q}` : BASE, options);
  },
  library: (options) => request(`${BASE}/library`, options),
  get: (uid) => request(`${BASE}/${enc(uid)}`),
  pins: (uid, options) => request(`${BASE}/${enc(uid)}/pins`, options),
  diff: (uid, { from, to } = {}) => {
    const q = new URLSearchParams(Object.entries({ from, to }).filter(([, v]) => v)).toString();
    return request(`${BASE}/${enc(uid)}/diff${q ? `?${q}` : ''}`);
  },
  requestReview: (uid, reviewerUid) => send(`/${enc(uid)}/review`, 'POST', { reviewer_uid: reviewerUid }),
  approve: (uid, comment) => send(`/${enc(uid)}/review/approve`, 'POST', { comment }),
  requestChanges: (uid, comment) => send(`/${enc(uid)}/review/request-changes`, 'POST', { comment }),
  setCases: (uid, cases, reason) => send(`/${enc(uid)}/cases`, 'PUT', { cases, reason }),
  setModels: (uid, models, reason) => send(`/${enc(uid)}/models`, 'PUT', { models, reason }),
  runEvals: (uid, models) => send(`/${enc(uid)}/evals`, 'POST', models ? { models } : {}),
  restore: (uid, { fromVersion, reason, discardDraft = false } = {}) =>
    send(`/${enc(uid)}/restore`, 'POST', { from_version: fromVersion, reason, ...(discardDraft ? { discard_draft: true } : {}) }),
  restoreProposals: (uid, body) => send(`/${enc(uid)}/restore/proposals`, 'POST', body),
  retire: (uid, replacementUid, reason) => send(`/${enc(uid)}/retire`, 'POST', { replacement_uid: replacementUid, reason }),
  bulk: (action, uids, { reason, replacementUid, models } = {}) => send('/bulk', 'POST', { action, uids, reason, replacement_uid: replacementUid, models }),
};
