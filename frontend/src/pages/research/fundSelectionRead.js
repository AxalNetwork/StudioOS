/**
 * D7856 (#7856, canvas boards RCF05, RCF05B, RCF05C, RCF06B, RCF07D, RCF08B) — the fund directory's selection, as
 * plain functions: the picks kept across pages and filters, the cap of 50 stated before anything is ticked, the
 * request id one bulk save keeps on a retry, and what each answer of `POST /api/research/fund-shortlist` (#7845)
 * means on screen. No component and no fetch here; `FundSelection.jsx` draws it.
 */

/** #7845's cap (`FUND_SHORTLIST_MAX`): the Worker refuses a larger list, so the page never sends one. */
export const FUND_SELECTION_MAX = 50;
export const LIMIT_LINE = `Save to shortlist takes up to ${FUND_SELECTION_MAX} at a time. Each row keeps its own Save.`;
export const KEPT_LINE = `Kept across pages and filters · up to ${FUND_SELECTION_MAX}`;
export const NOTHING_SELECTED = `Select at least one record to save. Up to ${FUND_SELECTION_MAX} at a time.`;
export const FULL_LINE = `${FUND_SELECTION_MAX} selected, the most one save takes. Save these or remove one to tick another.`;

/** The request id shape #7845 accepts: 8–64 letters, digits or hyphens. */
export const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Tick or untick one record. A pick is `{ uid, name, page }`, in the order ticked. A tick past the cap is refused
 * and changes nothing (`refused: 'full'`); an untick always applies.
 */
export function togglePick(picks, item, page) {
  if (!item?.uid) return { picks, refused: null };
  if (picks.some((p) => p.uid === item.uid)) return { picks: picks.filter((p) => p.uid !== item.uid), refused: null };
  if (picks.length >= FUND_SELECTION_MAX) return { picks, refused: 'full' };
  return { picks: [...picks, { uid: item.uid, name: item.name || item.uid, page: Number.isFinite(page) ? page : null }], refused: null };
}

/** Take records out of the selection (Remove, or "Remove it and save again"). */
export function removePicks(picks, uids) {
  const drop = new Set(uids || []);
  return picks.filter((p) => !drop.has(p.uid));
}

/** "N selected · X on this page, Y on other pages": `pageUids` are the rows on screen. */
export function selectionCounts(picks, pageUids) {
  const here = new Set(pageUids || []);
  const onPage = picks.filter((p) => here.has(p.uid)).length;
  return { count: picks.length, onPage, elsewhere: picks.length - onPage };
}

/** A fresh request id. `rand` is injectable so a test never depends on chance. */
export function newRequestId(rand = () => globalThis.crypto.randomUUID()) {
  return `fsel-${String(rand()).replace(/[^A-Za-z0-9-]/g, '').slice(0, 59)}`;
}

const keyOf = (picks) => picks.map((p) => p.uid).slice().sort().join('\n');

/**
 * The id one save sends. The same selection keeps the same id, so a retry after a lost answer is the same request
 * and #7845 answers it once; a changed selection is a new request, because #7845 refuses an id reused for other
 * records (`request_id_reused`). `prev` is `{ key, id }` or null; the answer is the next `{ key, id }`.
 */
export function requestFor(prev, picks, mint = newRequestId) {
  const key = keyOf(picks);
  if (prev && prev.key === key && REQUEST_ID_RE.test(prev.id)) return prev;
  return { key, id: mint() };
}

/** Whether Save can act now, and the visible reason when it cannot. */
export function saveGate(picks, listState, busy) {
  if (busy) return { can: false, why: null };
  if (!picks.length) return { can: false, why: NOTHING_SELECTED };
  if (listState === 'unreadable') return { can: false, why: 'Your shortlist could not be read, so nothing is saved until it answers.' };
  if (listState === 'loading') return { can: false, why: 'Checking your shortlist…' };
  if (picks.length > FUND_SELECTION_MAX) return { can: false, why: `Remove ${picks.length - FUND_SELECTION_MAX} to save. ${LIMIT_LINE}` };
  return { can: true, why: null };
}

const nameOf = (picks, uid) => picks.find((p) => p.uid === uid)?.name || uid;
const namesOf = (picks, uids) => (uids || []).map((uid) => ({ uid, name: nameOf(picks, uid) }));

/**
 * One answer of the save, or of `GET …/requests/:id`, as what the page shows. `answer` is the JSON on success;
 * `error` is what `request()` threw (`status`, `code`, `data` holding the refusal's extra fields). Every kind but
 * `saved` says nothing was saved, and keeps the selection.
 */
export function saveOutcome({ answer = null, error = null } = {}, picks = []) {
  if (answer?.state === 'saved') {
    const rows = (list, state) => (list || []).map((r) => ({ id: r.id, uid: r.uid || null, name: r.name || null, state: r.state || state }));
    return { kind: 'saved', saved: rows(answer.saved, 'saved'), already: rows(answer.already_saved, 'already_saved'), repeat: Boolean(answer.repeat) };
  }
  if (answer?.state === 'not_found') return { kind: 'not_found' };
  const code = error?.code || null;
  const data = error?.data || {};
  if (error?.status === 410 || code === 'source_withdrawn') {
    const withdrawals = Array.isArray(data.withdrawals) ? data.withdrawals : [];
    const ids = [...new Set(withdrawals.flatMap((w) => (Array.isArray(w.ids) ? w.ids : [])))];
    return { kind: 'withdrawn', records: namesOf(picks, ids), sources: withdrawals.map((w) => w.removed || null).filter(Boolean) };
  }
  if (code === 'not_in_directory') return { kind: 'not_in_directory', records: namesOf(picks, data.ids) };
  if (code === 'record_kind_refused') return { kind: 'kind_refused', records: namesOf(picks, data.ids) };
  if (code === 'request_id_reused') return { kind: 'reused' };
  if (code === 'save_outcome_unknown' || (error && !error.status)) return { kind: 'unknown' };
  return { kind: 'failed', message: error?.message || null };
}

/** The records an outcome names that the founder can take out and save the rest. */
export function removableOf(outcome) {
  return ['withdrawn', 'not_in_directory', 'kind_refused'].includes(outcome?.kind) ? outcome.records.map((r) => r.uid) : [];
}

/** "Bayside Fund I", "A and B", "A, B and 3 more". */
export function listNames(records, max = 2) {
  const names = (records || []).map((r) => r.name || r.uid);
  if (names.length <= 1) return names[0] || '';
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

/**
 * One bulk save, start to answer: the id (kept for the same selection), the POST, and its outcome. `api` is
 * `{ save }` from `researchFundShortlist.js`; nothing here holds state. Answers `{ outcome, request }`, where
 * `request` is what the next attempt passes as `prev`: null after a save, or after an id the Worker would refuse.
 */
export async function runSave(api, list, prev, mint = newRequestId) {
  const request = requestFor(prev, list, mint);
  let outcome;
  try {
    outcome = saveOutcome({ answer: await api.save({ catalogue_ids: list.map((p) => p.uid), request_id: request.id }) }, list);
  } catch (e) {
    outcome = saveOutcome({ error: e }, list);
  }
  return { outcome, request: outcome.kind === 'saved' || outcome.kind === 'reused' ? null : request };
}

/**
 * "Check save status": asks #7845 about the same request id. A request it never committed is "Not saved" (Try
 * again then sends that same id); a read that fails leaves the outcome unknown.
 */
export async function runCheck(api, list, request) {
  try {
    const outcome = saveOutcome({ answer: await api.getSave(request.id) }, list);
    if (outcome.kind === 'not_found') return { outcome: { kind: 'failed', message: null }, request };
    return { outcome, request: outcome.kind === 'saved' ? null : request };
  } catch {
    return { outcome: { kind: 'unknown' }, request };
  }
}
