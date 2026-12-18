/**
 * D5836 part 4 (#5836, Raise v2 RA-42, RA-42 B, RA-45 D): Use as evidence, from the Reconcile sheet, on D5837's
 * `/api/raise-ledger-evidence`. Pure, so `frontend/test/ledger_evidence_5836.test.mjs` holds each rule.
 *
 * WHO. Only the venture's founder reads the route. A 403 or 404 means the viewer is not the founder (a team member, or
 * anyone else who can read the ledger): the sheet shows the lock box and no button. Any other failure is Unreadable,
 * never the lock box and never an enabled button.
 *
 * WHAT MAY BE CHOSEN. The Worker's `options` are the only lines that may back a claim: the latest revisions the
 * founder's own active connection imported, and only their cash, income and net income totals. The fact the pin sends
 * is the option's, field by field; nothing is typed, parsed or corrected here.
 */

/** The Worker's own sentences (`services/raiseLedgerEvidence.ts` SENTENCES), for a refusal shown before any request. */
export const REFUSAL = Object.freeze({
  superseded: 'A newer revision of this statement exists. Choose the figure from the latest revision.',
  unsupported_line: 'Only the statement’s own cash, income or net income total can back a claim, and only when it holds an amount.',
  source_unavailable: 'That statement is not readable through your own active connection. Reconnect it, then choose again.',
});
export const LOCKED = 'Only the founder can use a ledger figure as evidence.';
export const UNREADABLE = 'Whether this figure can be used as evidence could not be read.';
export const PRIVATE_FIRST = 'Private first. You choose the claim next (D5837).';
export const UNCHANGED = 'Nothing here changes QuickBooks or the plan.';

/** What the ledger evidence read's failure means: the founder's route refused (not the founder), or it failed. */
export const accessOf = (error) => ([403, 404].includes(Number(error?.status)) ? 'locked' : 'unreadable');

/** The option for this revision's line, if the Worker offers it. */
export const optionFor = (read, snapshotUid, sourceKey) => (Array.isArray(read?.options) ? read.options : [])
  .find((o) => o?.snapshot_uid === snapshotUid && o?.line?.source_key === sourceKey) ?? null;

/** Whether the line is one of the statement's own totals (a `figures` entry names its source key). */
const isTotal = (statement, sourceKey) => Object.values(statement?.figures || {}).some((f) => f?.source_key === sourceKey);

/**
 * The evidence state of the revision and line on screen:
 *   { kind: 'loading' | 'locked' | 'unreadable' } before or without the founder's read;
 *   { kind: 'refused', code, reason } the button is drawn disabled with this sentence;
 *   { kind: 'ready', option } the button opens the claim picker.
 */
export function evidenceState({ access, read, chosen, line }) {
  if (access === 'loading' || access === 'locked' || access === 'unreadable') return { kind: access };
  if (chosen?.superseded_by) return { kind: 'refused', code: 'superseded', reason: REFUSAL.superseded };
  if (!chosen || !line) return { kind: 'refused', code: 'unsupported_line', reason: REFUSAL.unsupported_line };
  const option = optionFor(read, chosen.uid, line.source_key);
  if (option) return option.pinnable ? { kind: 'ready', option } : { kind: 'refused', code: 'unsupported_line', reason: REFUSAL.unsupported_line };
  if (!isTotal(chosen, line.source_key)) return { kind: 'refused', code: 'unsupported_line', reason: REFUSAL.unsupported_line };
  return { kind: 'refused', code: 'source_unavailable', reason: REFUSAL.source_unavailable };
}

/** The option's own fact, field by field, as D5837 checks it against the revision. */
export const factOf = (option) => ({
  snapshot_uid: option.snapshot_uid, source_key: option.line.source_key, amount: option.amount, currency: option.currency,
  basis: option.basis, observed_on: option.observed_on,
});
/** The pin's body: the option's fact and the claim the founder chose. */
export const pinBody = (option, claimUid) => ({ ...factOf(option), claim_id: claimUid });

/**
 * The selections made from this line, on any revision of this statement the sheet holds, newest first as the Worker
 * sends them.
 */
export function linePins(read, revisions, sourceKey) {
  const uids = new Set((revisions || []).map((s) => s?.uid).filter(Boolean));
  return (Array.isArray(read?.selections) ? read.selections : [])
    .filter((s) => s?.fact?.line?.source_key === sourceKey && uids.has(s.fact.snapshot_uid));
}

/** Re-review's body: the latest revision's option for the same line, or null when the Worker does not offer it. */
export function reviewBody(read, selection) {
  const c = selection?.correction;
  if (selection?.status !== 'current' || selection?.source !== 'corrected' || !c?.snapshot_uid) return null;
  const option = optionFor(read, c.snapshot_uid, selection.fact.line.source_key);
  if (!option?.pinnable) return null;
  return { body: factOf(option), option };
}

/** A selection in words: its status, then where its source stands. */
const STATUS = { current: 'Pinned', replaced: 'Replaced', withdrawn: 'Withdrawn' };
const SOURCE = {
  current: null,
  corrected: 'Corrected since: re-review it on the latest revision',
  access_revoked: 'Your connection no longer reads it: not shown to anyone',
  deleted: 'The revision was deleted: the pinned value is kept',
};
export function pinWords(sel) {
  const status = STATUS[sel?.status] ?? 'Not recorded';
  const source = sel?.status === 'current' ? SOURCE[sel?.source] ?? null : null;
  return { status, source };
}
const VISIBILITY = { private: 'Private', summary: 'Summary', after_nda: 'After NDA' };
export const visibilityWord = (v) => VISIBILITY[v] ?? 'Private';

/** The venture's claims from the founder's evidence read (`claims.rows`), or why there are none. */
export function claimChoices(evidenceRead) {
  const block = evidenceRead?.claims;
  if (!block || block.state !== 'recorded' || !Array.isArray(block.rows)) return { ok: false, rows: [] };
  return { ok: true, rows: block.rows.filter((c) => typeof c?.uid === 'string' && c.uid), more: !!block.has_more };
}
