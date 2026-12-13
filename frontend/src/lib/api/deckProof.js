// D9786 (#9786, D4839-p2 PS-14) — "See the proof" behind a shared figure, as the investor's share viewer asks for it.
// Worker: routes/deck_proof.ts, mounted at /api/decks.
//   GET /api/decks/share/:token/proof/:ref → { url, expires_at, name, page }: a two-minute signed download of the
//   data-room file a figure cites, and the cited page (null when the citation has none). Minting it records the
//   opening in the venture's data-room activity. Refusals carry a code (`forwarding_off`, `no_evidence`,
//   `nda_required`, `support_read_required`, `not_the_investor`, `no_grant`, `not_found`, `file_nda_required`,
//   `storage_not_configured`, `link_closed`); the share page maps each to its words (`proofModel.js`).
import { request } from '../api.js';

export const deckProofApi = {
  open: (token, ref) => request(`/decks/share/${encodeURIComponent(token)}/proof/${encodeURIComponent(ref)}`),
};
