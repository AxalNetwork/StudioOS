// D9786 (#9786, D4839-p2 PS-14) — "See the proof" behind a shared figure, as the investor's share viewer asks for it.
// Worker: routes/deck_proof.ts, mounted at /api/decks.
//   GET /api/decks/share/:token/proof/:ref → { url, expires_at, name, page }: a two-minute signed download of the
//   data-room file a figure cites, and the cited page (null when the citation has none). Minting it records the
//   opening in the venture's data-room activity. Refusals carry a code (`forwarding_off`, `no_evidence`,
//   `nda_required`, `support_read_required`, `not_the_investor`, `no_grant`, `not_found`, `file_nda_required`,
//   `storage_not_configured`, `link_closed`); the share page maps each to its words (`proofModel.js`).
// D9790 (#9790):
//   POST /api/decks/share/:token/access-request → { request: { state, source, created_at } | null, has_access, created? }: the
//   investor the link was sent to asks the venture for its data room (one open request per investor and venture; no
//   grant is made). Refusals: `not_the_investor`, `forwarding_off`, `link_closed`, `request_not_recorded`.
//   GET /api/decks/:id/proof-figures?figures=&sources=… → { deck_id, preview: { count, stale, figures }, links: [{ id, proof_on,
//   count, stale }] }: the founder's count of the figures that carry proof, with proof on and per link.
import { request } from '../api.js';

const enc = encodeURIComponent;

export const deckProofApi = {
  open: (token, ref) => request(`/decks/share/${enc(token)}/proof/${enc(ref)}`),
  requestAccess: (token) => request(`/decks/share/${enc(token)}/access-request`, { method: 'POST', body: '{}' }),
  proofFigures: (deckId, include = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(include || {})) if (typeof v === 'boolean') q.set(k, v ? '1' : '0');
    const qs = q.toString();
    return request(`/decks/${enc(deckId)}/proof-figures${qs ? `?${qs}` : ''}`);
  },
};
