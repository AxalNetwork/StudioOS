// D6866 part 4 (#6866) — Eadwyn's drafts on Deals › Closing. Worker: routes/closing_rail_run.ts (D5918).
//   POST /api/ai/rail/run { page, option, deal_id, item_uid?, condition_uid? }
//     → { proposals: [{ uid, …payload }] }, or none with { refusal: { code, message } },
//       { reason: 'no_envelopes', message } or { dropped: [{ why }] }
//   POST /api/ai/rail/closing/proposals/:uid { decision: 'accept'|'edit'|'discard', edited? }
//     an owner and due date only: keeping writes the item and its event in one batch.
//     409 closing_proposal_stale (still open, discard it) | proposal_decided
// The paper summary and the condition note are decided through railProposalsApi: a kept one stays with
// Eadwyn's drafts and no closing record is written.
import { request } from '../api.js';

export const CLOSING_DRAFT_PAGE = 'Investor · Deals · Closing';
const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const closingDraftsApi = {
  run: (option, ids) => post('/ai/rail/run', { page: CLOSING_DRAFT_PAGE, option, ...ids }),
  decideOwnerDue: (uid, decision, edited) =>
    post(`/ai/rail/closing/proposals/${encodeURIComponent(uid)}`, edited ? { decision, edited } : { decision }),
};
