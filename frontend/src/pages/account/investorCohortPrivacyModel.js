/**
 * D9814 (#9814) — Account › Privacy › Investors and your cohort, the rules
 * (D4955-p2, boards AC-12 to AC-19). Pure: no React, no fetch of its own; the
 * client is passed in, so a test drives every outcome with a stub.
 *
 * Each list is read on its own and keeps its own state (AC-16): `ready` with
 * its items, `refused` on a 401, or `unreadable`. A failed read is never an
 * empty list. A save never changes a row until the Worker answers with the
 * new list (AC-14B, AC-16): a hide that failed keeps the row as it was.
 */
import { toUtcInstant } from '../../lib/notices';

/** One list read: the Worker's `{ items }`, or why there is none. */
export async function readList(load) {
  try {
    const r = await load();
    if (!Array.isArray(r?.items)) return { status: 'unreadable', items: null };
    return { status: 'ready', items: r.items };
  } catch (e) {
    return { status: Number(e?.status) === 401 ? 'refused' : 'unreadable', items: null };
  }
}

/**
 * Where an investor stands with this founder, from one `/founder/access` row.
 * The Worker computes why an investor cannot see the founder and drops it
 * (D4955-p2, Corrections), so `cannot` carries no reason here: the page
 * draws that reason as ◇ until the Worker serves it.
 */
export function accessStateOf(item) {
  if (item?.can_see) return 'see';
  if (item?.hidden_at) return 'hidden';
  if (item?.ended_at) return 'ended';
  return 'cannot';
}

/** "5 investors · 2 can see now": hiding is per investor, so people are counted once. */
export function accessSummary(items) {
  const all = new Set();
  const seeing = new Set();
  for (const it of items || []) {
    all.add(it.investor_user_id);
    if (it.can_see) seeing.add(it.investor_user_id);
  }
  const n = all.size;
  return `${n} ${n === 1 ? 'investor' : 'investors'} · ${seeing.size} can see now`;
}

/** Waiting requests first, then newest (AC-13). The Worker sends newest first; the sort is stable. */
export function sortIntros(items) {
  const at = (i) => Date.parse(toUtcInstant(i?.created_at) || '') || 0;
  return [...(items || [])].sort((a, b) => {
    const wa = (a?.state ?? 'pending') === 'pending' ? 0 : 1;
    const wb = (b?.state ?? 'pending') === 'pending' ? 0 : 1;
    return wa - wb || at(b) - at(a);
  });
}

export const waitingCount = (items) => (items || []).filter((i) => (i?.state ?? 'pending') === 'pending').length;

/** The investor's email, only on a request the founder accepted (O-SEE A): never before, whatever the row holds. */
export function emailOf(intro) {
  if (intro?.state !== 'accepted') return null;
  const e = intro?.investor?.email;
  return typeof e === 'string' && e.trim() ? e.trim() : null;
}

/** A blank message is "No message", never an empty quote. */
export function messageOf(intro) {
  const m = intro?.message;
  return typeof m === 'string' && m.trim() ? m : null;
}

/** "12 Nov 2026". A date-only value (`ends_at`) is a calendar day, so both are read in UTC. */
export function dayLabel(v) {
  if (!v) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? `${v}T12:00:00Z` : toUtcInstant(v);
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Hide from one investor, or show again. On success the rows are the
 * Worker's new list. On 400 or 404 the list is read again (AC-16 note); on
 * any other failure the rows are returned exactly as they were.
 */
export async function saveVisibility(api, items, investorUserId, visible) {
  try {
    const r = await api.setVisible(investorUserId, visible);
    if (!Array.isArray(r?.items)) return { items, outcome: { kind: 'failed', visible } };
    return { items: r.items, outcome: { kind: 'saved', visible } };
  } catch (e) {
    const status = Number(e?.status);
    if (status === 400 || status === 404) return { items, outcome: { kind: 'reread', visible, code: e?.code || null } };
    return { items, outcome: { kind: 'failed', visible } };
  }
}

/**
 * Answer one request, once. On success the list is read again, which is
 * where the investor's email address comes from after an Accept; if that
 * read fails the row still shows the answer the Worker recorded. 409
 * `already_decided` and 404 `intro_not_found` read the list again. Any other
 * failure returns the rows exactly as they were: the request keeps
 * "Waiting for you".
 */
export async function decideIntro(api, intros, uid, accepted) {
  let state;
  try {
    const r = await api.decide(uid, accepted);
    state = r?.intro?.state;
    if (state !== 'accepted' && state !== 'declined') return { intros, outcome: { kind: 'failed', uid, accepted } };
  } catch (e) {
    const code = e?.code;
    const status = Number(e?.status);
    if (status === 409 && code === 'already_decided') return reread(api, intros, { kind: 'already_decided', uid });
    if (status === 404 && code === 'intro_not_found') return reread(api, intros, { kind: 'not_found', uid });
    return { intros, outcome: { kind: 'failed', uid, accepted } };
  }
  const fresh = await readList(api.intros);
  if (fresh.status === 'ready') return { intros: fresh.items, outcome: { kind: 'saved', uid, state } };
  return {
    intros: intros.map((i) => (i.uid === uid ? { ...i, state } : i)),
    outcome: { kind: 'saved', uid, state, emailUnread: state === 'accepted' },
  };
}

async function reread(api, intros, outcome) {
  const fresh = await readList(api.intros);
  return { intros: fresh.status === 'ready' ? fresh.items : intros, outcome: { ...outcome, reread: fresh.status } };
}

/** The `mailto:` for Write to them; nothing for a request not accepted. */
export function mailtoOf(intro) {
  const e = emailOf(intro);
  return e ? `mailto:${encodeURIComponent(e).replace(/%40/g, '@')}` : null;
}
