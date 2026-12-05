/**
 * D9805 (#9805, D7039-p3) — the brief notes a Client prep draft read (`GET /api/research/drafts/:uid/notes`,
 * routes/research.ts).
 *
 * `notes(uid)` → `{ draft_uid, recorded: true, count, notes: [{ position, uid, section, body, open, now }] }`:
 * the notes exactly as the draft read them, in its order (oldest first), each with `now` = `unchanged`, `edited` or
 * `removed` against today's note. A draft written before notes were recorded answers `{ recorded: false, reason,
 * notes: null }`. Refusals: 404 `not_found` (not the caller's draft), 400 `not_client_prep` (another surface),
 * 403 `grant_not_live` (the caller's access to the client has ended).
 */
import { request } from '../api.js';

export const researchDraftNotesApi = {
  notes: (uid) => request(`/research/drafts/${encodeURIComponent(uid)}/notes`),
};
