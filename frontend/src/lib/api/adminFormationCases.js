/**
 * D6697 (#6697) — HQ's formation case reads (routes/admin_formation_cases.ts):
 * the queue with its saved views, one case, and the filings board. HQ admins
 * only; a branch is refused.
 *
 * `list({ view, country, partner, route, track, limit, offset })` → `{ items, total, views, … }`:
 * each item carries ages, party clocks and bands, never people or documents.
 * `get(uid)` → the case; `access` is `full` (people, documents and answers; the
 * read is written to the case's access log) for its assigned HQ owner and
 * Super Admins, else `counts`.
 * `filings({ state })` → `{ by_state, total }`, each filing with days since it was submitted.
 *
 * D6701 (#6701) — the case actions of D6698 and D6710, and the screening
 * decision of #6705. Each posts to one case; `expected_revision` is the
 * revision the screen read, and a stale one answers 409 `case_moved`.
 * `confirmRegistration`, `reassign` and the two screening decisions are step-up:
 * `request` asks for the authenticator code itself.
 *
 * D10171 (#10171), the case's HQ owner and Super Admins only:
 * `notices(uid)` → `{ wording: 'approved' | 'pending', notices }`, the deletion and return requests to partner firms.
 * `previewNotice(uid, notice)` → the exact text and its `wording_ref`, or `wording: 'pending'` with no text.
 * `sendNotice(uid, notice, wordingRef)` sends it once, after a step-up; `wordingRef` is the one previewed.
 */
import { request } from '../api.js';

const qs = (params = {}) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

const post = (body) => ({ method: 'POST', body: JSON.stringify(body || {}) });

export const adminFormationCasesApi = {
  list: (params) => request(`/admin/formation/cases${qs(params)}`),
  get: (uid) => request(`/admin/formation/cases/${encodeURIComponent(uid)}`),
  filings: (params) => request(`/admin/formation/filings${qs(params)}`),
  assign: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/assign`, post(body)),
  openRequest: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/requests`, post(body)),
  addNote: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/notes`, post(body)),
  recordFilingEvent: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/filing-events`, post(body)),
  confirmRegistration: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/confirm-registration`, post(body)),
  hold: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/hold`, post(body)),
  release: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/release`, post(body)),
  cancel: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/cancel`, post(body)),
  refundReview: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/refund-review`, post(body)),
  recordRegistryFacts: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/legacy-correction`, post(body)),
  eligiblePartners: (uid, service = 'formation') => request(`/admin/formation/cases/${encodeURIComponent(uid)}/eligible-partners?service=${encodeURIComponent(service)}`),
  offer: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/offer`, post(body)),
  reassign: (uid, body) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/reassign`, post(body)),
  clearScreening: (uid, id, reason) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/screenings/${encodeURIComponent(id)}/clear`, post({ reason })),
  declineScreening: (uid, id, reason) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/screenings/${encodeURIComponent(id)}/decline`, post({ reason })),
  notices: (uid) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/notices`),
  previewNotice: (uid, notice) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/notices/${encodeURIComponent(notice)}/preview`),
  sendNotice: (uid, notice, wordingRef) => request(`/admin/formation/cases/${encodeURIComponent(uid)}/notices/${encodeURIComponent(notice)}/send`, {
    method: 'POST', body: JSON.stringify({ wording_ref: wordingRef }),
  }),
};
