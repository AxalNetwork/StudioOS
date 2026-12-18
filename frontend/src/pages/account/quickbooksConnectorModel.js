/**
 * D5836 part 3 (#5836, Raise v2 RA-38 to RA-40, RA-45 A): pure rules for the QuickBooks Online connector page — which
 * state the viewer's one connection is in, which ventures it can be connected to, the move warning (owner's Q4 A), the
 * sign-in's return, the statements read table and the Disconnect steps.
 */
import { REPORT_TITLE, basisWord, periodOf, periodShort, shortDay, stampText } from '../raise/useoffunds/ledgerModel.js';

/** The fixed return tasks the Worker seals into the sign-in's state (`integrations/pilotReturn.ts`). */
export const RETURN_TASK = { connector: 'quickbooks_connector', raise: 'quickbooks_raise' };
/** A connection that needs Intuit's sign-in again, by the code the Worker stored. */
const RECONNECT_CODES = new Set(['quickbooks_grant_revoked', 'quickbooks_code_refused']);
/** The seats that may write to a venture: an advisor's or investor's venture is not listed. */
const SEAT_WORD = { owner: 'Founder', cofounder: 'Team member' };

const id = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const params = (search) => new URLSearchParams(search || '');

/** The venture the address names (`?project_id=`), or null. */
export const ventureParam = (search) => id(params(search).get('project_id'));
/** Opened from Raise › Use of funds (`?from=raise`, which `connectHref` adds). */
export const fromRaise = (search) => params(search).get('from') === 'raise';
/** Back to Use of funds Home, at From your ledger, with the venture. */
export const ledgerHref = (projectId) => `/raise/use-of-funds?project_id=${encodeURIComponent(projectId)}#from-your-ledger`;

/** The ventures the viewer can connect QuickBooks to, with the viewer's seat on each. */
export function editableVentures(projects) {
  return (projects || []).filter((v) => id(v.id) && Object.hasOwn(SEAT_WORD, v.my_seat))
    .map((v) => ({ id: Number(v.id), name: v.name || 'Untitled venture', seat: SEAT_WORD[v.my_seat], company_id: v.company_id ?? null }));
}
/** A venture's name from the viewer's own projects read, or null when it is not one of them. */
export function ventureName(projects, projectId) {
  const v = (projects || []).find((p) => Number(p.id) === Number(projectId));
  return v ? v.name || 'Untitled venture' : null;
}

/**
 * The connection's state, from `GET /api/quickbooks/connection` (`undefined` loading, `{ error }` failed):
 *   loading · unreadable · none (no connection) · reconnect (revoked or not active) · no_venture · no_env · active.
 * `primary` is the one primary action: Sync now only on an active connection bound to a venture, else Connect again.
 */
export function connectionState(read) {
  if (read === undefined) return { state: 'loading' };
  if (read?.error) return { state: 'unreadable' };
  const conn = read?.connection ?? null;
  if (!conn) return { state: 'none', conn: null, primary: 'connect' };
  const failure = conn.last_error ? { code: conn.last_error, sentence: conn.last_error_message || null } : null;
  const base = { conn, failure };
  if (conn.status !== 'active' || RECONNECT_CODES.has(conn.last_error)) return { ...base, state: 'reconnect', primary: 'connect' };
  if (!id(conn.project_id) || !conn.realm_bound) return { ...base, state: 'no_venture', primary: 'connect' };
  if (conn.environment !== 'sandbox' && conn.environment !== 'production') return { ...base, state: 'no_env', primary: 'connect' };
  return { ...base, state: 'active', primary: 'sync' };
}

/** Q4 A: connecting to `chosen` moves the one connection when it is bound to another venture. */
export function moveWarning(conn, chosen) {
  const from = id(conn?.project_id);
  const to = id(chosen);
  return from && to && from !== to ? { from, to } : null;
}

/** The sign-in's query: the venture and where it comes back to. */
export const signInParams = (projectId, raise) => ({ return_to: raise ? RETURN_TASK.raise : RETURN_TASK.connector, project_id: String(Number(projectId)) });

/** QuickBooks' sign-in return on this page: `{ ok, projectId }`, `{ ok: false }`, or null. */
export function signInReturn(search) {
  const q = params(search);
  if (q.get('provider') !== 'quickbooks') return null;
  const outcome = q.get('oauth');
  if (outcome === 'ok') return { ok: true, projectId: id(q.get('project_id')) };
  if (outcome) return { ok: false };
  return null;
}
export const SIGN_IN_FAILED = 'Sign-in was cancelled, denied or could not be completed. Nothing was imported.';

/** "Statements read" rows: the latest revision of each statement, as the ledger reads them. */
export function statementRows(items) {
  return (items || []).map((s) => ({
    uid: s.uid,
    report: REPORT_TITLE[s.report] ?? 'Statement',
    period: periodShort(periodOf(s)) ?? '—',
    basis: basisWord(s.basis),
    revision: s.revisions ? `${s.revision} of ${s.revisions}` : String(s.revision),
    read: stampText(s.imported_at, { year: false }),
    corrected: s.revision > 1 ? `Corrected ${shortDay(s.imported_at) ?? ''}`.trim() : null,
  }));
}

export const ENV_WORD = { sandbox: 'Sandbox', production: 'Production' };
export const DISCONNECT_FAILED = {
  title: 'Intuit did not confirm the disconnection.', other: 'The connection could not be disconnected.', body: 'Try again; the connection stays until it does.',
};
/** The disconnect's 503 when Intuit did not confirm the revoke (`routes/integrations.ts`); the row stays. */
export const revocationFailed = (e) => e?.status === 503 && (e?.code === 'quickbooks_revocation_failed' || e?.data?.error === 'quickbooks_revocation_failed');
