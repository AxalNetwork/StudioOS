/** D9070 (#9070) and D10090 (#10090): the shared Network directory's operator routes (`/api/network/directory/admin/*`, D7674), for Admin › Network sources. Organisations only on the write side: the people apply is not called from here. */
import { request } from '../api.js';

/** `{ status, kind, cursor, limit, after }` as a query string; an empty value is left out, so the Worker applies its own default. */
function adminQuery(params = {}) {
  const out = new URLSearchParams();
  for (const key of ['status', 'kind', 'cursor', 'limit', 'after']) {
    const v = params[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') out.set(key, String(v).trim());
  }
  const s = out.toString();
  return s ? `?${s}` : '';
}

const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
const ref = (uid) => encodeURIComponent(uid);

export const networkDirectoryAdminApi = {
  /** Entries under a publication status, each with its readiness: `{ entries, total, next_cursor }`. Super Admin. */
  entries: (params) => request(`/network/directory/admin/entries${adminQuery(params)}`),
  /** One entry's state, readiness, merges, observations, reviews, aliases and preserved counts. Super Admin. */
  entry: (uid) => request(`/network/directory/admin/entries/${ref(uid)}`),
  /** Identity review items with both source rows' kind, disposition and date: `{ reviews, total, next_after }`. */
  reviews: (params) => request(`/network/directory/admin/reviews${adminQuery(params)}`),
  /**
   * Import runs, newest first (D10090): `{ runs, total, next_after }`. Each run has its mapping version, plan and
   * checkpoint counts and sources, and names in `not_recorded` what it does not store. Super Admin, HQ only.
   */
  importRuns: (params) => request(`/network/directory/admin/import-runs${adminQuery(params)}`),
  /** `{ idempotency_key, reason }`; write bar (TOTP and step-up). */
  publish: (uid, body) => post(`/network/directory/admin/entries/${ref(uid)}/publish`, body),
  suppress: (uid, body) => post(`/network/directory/admin/entries/${ref(uid)}/suppress`, body),
  /** `{ into_uid, idempotency_key, reason, review_uid? }`; the same kind only. */
  merge: (uid, body) => post(`/network/directory/admin/entries/${ref(uid)}/merge`, body),
  /** `{ decision: 'kept_separate' | 'dismissed', idempotency_key, reason }`. */
  decideReview: (reviewUid, body) => post(`/network/directory/admin/reviews/${ref(reviewUid)}/decision`, body),
  /** `{ alias, idempotency_key, reason }`; organisations only. */
  addAlias: (uid, body) => post(`/network/directory/admin/entries/${ref(uid)}/aliases`, body),
  withdrawAlias: (aliasUid, body) => post(`/network/directory/admin/aliases/${ref(aliasUid)}/withdraw`, body),
  /**
   * The reviewed organisation upload, sent as the offline planner wrote it. The server re-plans, applies in
   * resumable batches and reads back: `{ status: 'complete' | 'in_progress', applied_batches, pending_batches, … }`.
   */
  organisationApply: (upload) => post('/network/directory/admin/organisation-apply', upload),
};

export { adminQuery };
