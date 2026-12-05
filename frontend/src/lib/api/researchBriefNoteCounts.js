// D9833 (#9833) — how many of the caller's brief notes are still open, per
// client (project uid) and in total, over the clients the caller holds a live
// advisor grant for. Counts only: no note text. A failed read is a 503 with
// `error: 'brief_note_counts_unavailable'`, never a zero.
import { request } from '../api.js';

export const researchBriefNoteCountsApi = {
  openCounts: () => request('/research/brief-notes/open-counts'),
};
