// D9570 (#9570) — Eadwyn's capacity proposals: a team's engine setting (TM20C/D), a request for an agent in the
// People and agents rail (TM24) and HQ's elastic ceiling (SA38). Worker: routes/capacity_proposals.ts, mounted at
// /api/capacity-proposals. Each is metered: quote first, then run with the quote's confirm_quote.
//   POST /api/capacity-proposals/team/:scope/:id/quote | /run   a team's editors; 404 agent_engine_off, 403 not_member | not_manager
//   GET  /api/capacity-proposals/team/:scope/:id                → { capacity: [proposal], recruits: [proposal] } (the caller's own, open)
//   POST /api/capacity-proposals/recruits/:uid/quote | /run      who may decide the request; 404 team_agents_off | not_found, 403 not_manager, 409 recruit_decided
//   POST /api/capacity-proposals/hq/quote | /run                 Super Admin
//   GET  /api/capacity-proposals/hq                              → { proposals } (the caller's own, open)
// quote → { quote: { hold_microusd, model, confirm_quote } }; run { confirm_quote } → { proposal | null, cost }.
// Refusals: 402 quote_required, 403 assist_off, 402 budget_*, 409 nothing_to_propose (no model run).
// A proposal is the rail's row; its payload.accept names the existing write that applies it. Accept or Discard it
// through aiRailProposals' decide (`POST /api/ai/rail/proposals/:uid/decide`), which writes no setting.
import { request } from '../api.js';

const enc = encodeURIComponent;
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const capacityProposalsApi = {
  teamQuote: (scope, id) => post(`/capacity-proposals/team/${enc(scope)}/${enc(id)}/quote`),
  teamRun: (scope, id, confirmQuote) => post(`/capacity-proposals/team/${enc(scope)}/${enc(id)}/run`, { confirm_quote: confirmQuote }),
  teamOpen: (scope, id) => request(`/capacity-proposals/team/${enc(scope)}/${enc(id)}`),
  recruitQuote: (uid) => post(`/capacity-proposals/recruits/${enc(uid)}/quote`),
  recruitRun: (uid, confirmQuote) => post(`/capacity-proposals/recruits/${enc(uid)}/run`, { confirm_quote: confirmQuote }),
  hqQuote: () => post('/capacity-proposals/hq/quote'),
  hqRun: (confirmQuote) => post('/capacity-proposals/hq/run', { confirm_quote: confirmQuote }),
  hqOpen: () => request('/capacity-proposals/hq'),
};
