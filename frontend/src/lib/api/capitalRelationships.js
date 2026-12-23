import { request } from '../api.js';

// D1190 (#3124) — Capital relationships part 2: the tool's Commitments and
// Match reads, on routes/cycle_raise.ts at /api/cycles/raise. The module's own
// D1191: owners/accepted co-founders work the pipeline; staff use a summary
// or a reasoned, read-only support response, never a persistent read grant.
//   commitments(p)   GET /cycles/raise/capital-relationships/commitments?project=
//                    → { currency, round, totals: { counted_cents, not_counted_cents, by_status, percent_of_target, … },
//                        investors: [{ key, prospect_id, name, chosen, lines: [{ source, status, counted, cents, currency, on, via }] }],
//                        sources: { prospects, round_calls, deals, mercury, closings }, words, basis }
//                    Each investor counts once, by their strongest line; a missing amount is null, never 0.
//                    Mercury's matched credits are read for the venture's founder alone.
//   match(p, q)      GET /cycles/raise/capital-relationships/match?project=&q=&hq_country=&focus=&size_band=&fit=&warm=1&stage=&invests_in=&cheque=&cheque_currency=&sort=&limit=&offset=
//                    → the fund directory's answer, each fund with { fit, warm_paths, in_pipeline, mandate };
//                      verified_investors: { count }, never names. D10475: a mandate filter over fund statements
//                      that cannot be read is a 503 `mandate_unavailable`; a cheque amount without its currency is a 400.
//   matchRank(p, q, query?, uids?)  POST …/match/rank?project=&<the match filters> { query?, uids? }   #3938 RA11, the member's press:
//                    → { job, scope, candidates, top, steps: { retrieved, ranked, written }, rows: [{ uid, position, line }] }; a null line is none given.
//                    D10481: `uids` (up to 25) ranks the member's shortlist instead of the page; one the directory does not serve
//                    is a 400 { field: 'uids', uids: [the ones refused] } and nothing runs.
//   matchRankCount(p, q, uids?)  the same address with { dry_run: true } → { scope: 'page' | 'shortlist', candidates, top }; free, no run.
// D1193 (#3127) — part 5: Outreach, Activity and Eadwyn's proposals (`services/capRelTabs.ts`).
//   activity(p, q)        GET  …/activity?project=&q=&kind=&investor=&page=   → { items, total, page, page_size, kinds, not_here }
//   materials(p)          GET  …/materials?project=   → { items: [{ prospect_id, name, deck, data_room, call }], basis }
//   proposals(p)          GET  …/proposals?project=   → { proposals, drafts }, the caller's own open ones
//   proposeFromNote(p, b) POST …/proposals { prospect_id, event_id? }   one metered run over a logged note
//   acceptProposal(p, uid, edited?)  POST …/proposals/:uid/accept   written through the one prospect writer
//   draft(p, b)           POST …/drafts { prospect_id, purpose, via? }   one metered run; the founder sends it
//   feedbackPattern(p)    POST …/feedback-pattern   CRL11: one metered run over recorded feedback; writes nothing
//   A proposal or draft is edited or dismissed through `railProposalsApi.decide`.
const MATCH_KEYS = ['q', 'hq_country', 'focus', 'size_band', 'fit', 'warm', 'stage', 'invests_in', 'cheque', 'cheque_currency', 'sort', 'limit', 'offset'];
const project = (projectId) => `project=${encodeURIComponent(String(projectId))}`;
const pick = (q = {}, keys) => {
  const p = new URLSearchParams();
  for (const k of keys) if (q[k] != null && q[k] !== '') p.set(k, String(q[k]));
  const s = p.toString();
  return s ? `&${s}` : '';
};
const matchQuery = (q = {}) => pick(q, MATCH_KEYS);
const ACTIVITY_KEYS = ['q', 'kind', 'investor', 'page'];
export const capitalRelationshipsApi = {
  overview: (projectId, part) => request(`/cycles/raise/capital-relationships/overview?${project(projectId)}${pick({ part }, ['part'])}`),
  summary: (projectId, page = 1) => request(`/cycles/raise/capital-relationships/summary?${projectId == null ? '' : project(projectId)}&page=${encodeURIComponent(String(page))}`),
  supportRead: (projectId, reason, { page = 1, prospectId } = {}) => request(`/cycles/raise/capital-relationships/support-read?${project(projectId)}`, {
    method: 'POST', body: JSON.stringify({ reason, page, ...(prospectId == null ? {} : { prospect_id: prospectId }) }),
  }),
  supportReads: (projectId, page = 1) => request(`/cycles/raise/capital-relationships/support-reads?${project(projectId)}&page=${encodeURIComponent(String(page))}`),
  commitments: (projectId) => request(`/cycles/raise/capital-relationships/commitments?${project(projectId)}`),
  match: (projectId, q) => request(`/cycles/raise/capital-relationships/match?${project(projectId)}${matchQuery(q)}`),
  matchRank: (projectId, q = {}, query = '', uids = null) => request(`/cycles/raise/capital-relationships/match/rank?${project(projectId)}${matchQuery(q)}`, {
    method: 'POST', body: JSON.stringify({ ...(query ? { query } : {}), ...(uids ? { uids } : {}) }),
  }),
  matchRankCount: (projectId, q = {}, uids = null) => request(`/cycles/raise/capital-relationships/match/rank?${project(projectId)}${matchQuery(q)}`, {
    method: 'POST', body: JSON.stringify({ dry_run: true, ...(uids ? { uids } : {}) }),
  }),
  activity: (projectId, q = {}) => request(`/cycles/raise/capital-relationships/activity?${project(projectId)}${pick(q, ACTIVITY_KEYS)}`),
  materials: (projectId) => request(`/cycles/raise/capital-relationships/materials?${project(projectId)}`),
  proposals: (projectId) => request(`/cycles/raise/capital-relationships/proposals?${project(projectId)}`),
  proposeFromNote: (projectId, body) => request(`/cycles/raise/capital-relationships/proposals?${project(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
  acceptProposal: (projectId, uid, edited = null) => request(`/cycles/raise/capital-relationships/proposals/${encodeURIComponent(String(uid))}/accept?${project(projectId)}`, {
    method: 'POST', body: JSON.stringify(edited ? { edited } : {}),
  }),
  // CRL11 (#6080): one metered run over recorded feedback → { state: 'ok' | 'too_few', themes, … }; writes nothing.
  feedbackPattern: (projectId) => request(`/cycles/raise/capital-relationships/feedback-pattern?${project(projectId)}`, { method: 'POST', body: '{}' }),
  // D5073: the proposals of one note accepted in one request, one result per proposal (`{ uid, ok, code?, message? }`), at most 50.
  acceptProposals: (projectId, uids) => request(`/cycles/raise/capital-relationships/proposals/accept-batch?${project(projectId)}`, { method: 'POST', body: JSON.stringify({ uids }) }),
  draft: (projectId, body) => request(`/cycles/raise/capital-relationships/drafts?${project(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
};
