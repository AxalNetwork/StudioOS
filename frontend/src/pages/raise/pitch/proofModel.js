/**
 * D9786 (#9786, D4839-p2 PS-14 and PS-15): proof behind a shared figure, kept pure so the tests read
 * it without a browser.
 *
 * THE FOUNDER'S SWITCH (PS-15): "Proof from the data room", the seventh "What is included" row. It
 * writes the link's `include.evidence`, which the Worker already stores and reads
 * (`services/decks/shareInclude.ts`, D1586). It starts off, and it can be turned on only where the
 * proof route could ever answer: a link that asks for the NDA, made for a prospect with an email on
 * record (`routes/deck_proof.ts` refuses every other link with `no_evidence` or `not_the_investor`).
 *
 * THE INVESTOR'S SHEET (PS-14): "See the proof" sits beside a figure only when the share read sent that
 * figure's binding with a `proof_ref`, which the Worker does only for a data-room citation on a link with
 * evidence on. The sheet names the cited page before anything is asked; "Open at page N" asks
 * `GET /api/decks/share/:token/proof/:ref`, which checks the NDA, the account's email and the data-room
 * grant, mints a two-minute download of that one file, and records the opening in the venture's
 * data-room activity. A refusal replaces the sheet's body with its own words and next step (PPV20D).
 */

/** The data-room citation the Worker sends as `proof_ref` (`DATAROOM_REF` in `shareInclude.ts`). */
export const PROOF_REF = /^dataroom:([A-Za-z0-9_-]{1,64}):v(\d{1,9}):p(\d{1,6})$/;
/** How long the proof route's link lasts (`deck_proof.ts`, 120 seconds). */
export const PROOF_LINK_SECONDS = 120;

// ── PS-15: the Share dialog's switch ─────────────────────────────────────────

export const PROOF_ROW = Object.freeze({ key: 'evidence', label: 'Proof from the data room' });
export const PROOF_WHY = 'The investor can open the data-room file behind a figure, once they accept the NDA, sign in with their email and hold a data-room grant. Each opening shows in your data-room activity.';
export const PROOF_NEEDS_NDA = 'Needs the NDA on this link.';
export const PROOF_NEEDS_PROSPECT = 'Proof opens only for an investor from your prospects with an email on record.';
export const PICK_PROSPECT = 'Pick from your prospects';
export const PROOF_PREVIEW_ON = '“See the proof” on figures that carry it · no grade';
export const PROOF_PREVIEW_OFF = 'Off · no figure offers proof';

/**
 * Whether the switch can be turned on, and why not. `prospects` are the form's options
 * (`{ value, label, email_recorded }`); a prospect whose flag the read did not send is treated as
 * having none, since the switch must never promise a proof the route will refuse.
 */
export function proofRowState(state, prospects, typed = 'typed') {
  if (!state?.ndaRequired) return { disabled: true, kind: 'nda', reason: PROOF_NEEDS_NDA };
  const inv = state?.investor;
  if (inv && inv !== typed) {
    const p = (Array.isArray(prospects) ? prospects : []).find((x) => String(x?.value) === String(inv));
    if (p?.email_recorded === true) return { disabled: false, kind: null, reason: null };
  }
  if (!inv) return { disabled: true, kind: 'investor', reason: PROOF_NEEDS_PROSPECT };
  return { disabled: true, kind: 'prospect', reason: PROOF_NEEDS_PROSPECT };
}

/** What the link is written with: on only when the owner turned it on and the switch could be on. */
export function proofIncluded(state, prospects, typed = 'typed') {
  return Boolean(state?.include?.evidence) && !proofRowState(state, prospects, typed).disabled;
}

// ── PS-14: "See the proof" on a shared figure ────────────────────────────────

/** The `proof_ref` the share read sent on a figure's binding, or null. Only the field's own binding: that is the one the Worker vetted. */
export function proofRefOf(field) {
  const ref = field?.binding?.proof_ref;
  return typeof ref === 'string' && PROOF_REF.test(ref) ? ref : null;
}

/** The cited page, from the reference itself (`:p<N>`), or null when the citation names no page (`:p0`). */
export function proofPage(ref) {
  const m = PROOF_REF.exec(String(ref ?? ''));
  if (!m) return null;
  const n = Number(m[3]);
  return n > 0 ? n : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "30 Sep 2026" from an ISO day, or null. */
export function asOfDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** The pill's accessible name: "See the proof for ARR, $1.2M, as of 30 Sep 2026". */
export function proofPillLabel(fig) {
  const day = asOfDay(fig?.asOf);
  return ['See the proof for ' + (fig?.label || 'this figure'), fig?.value, day ? `as of ${day}` : null].filter(Boolean).join(', ');
}

export const PROOF_TITLE = 'Proof behind this figure';
export const PROOF_PILL = 'See the proof';
export const PROOF_CHECKING = 'Checking your access to this file…';
export const PROOF_EXPIRED = 'This link to the file has run out.';
export const PROOF_EXPIRED_LINE = `It opened for 2 minutes. Open again asks for a new one, with the same checks.`;
export const PROOF_OPEN_AGAIN = 'Open again';
export const PROOF_LINK_LINE = 'Opens for 2 minutes';
export const PROOF_LINK_LINE_WHOLE = 'Opens the whole file · for 2 minutes';
export const PROOF_NO_PAGE = 'No page';
export const PROOF_UNAVAILABLE = 'Files are not available right now.';
export const PROOF_DECK_STAYS = 'The deck stays open.';

export const proofFrom = (venture) => `From ${venture || 'the venture'}’s data room`;
export const proofLogLine = (venture) => `${venture || 'The venture'} sees in its data room that you opened this file.`;
export const proofOpenLabel = (page) => (page ? `Open at page ${page}` : 'Open the file');
export const proofPageLine = (page) => (page ? `Page ${page}` : PROOF_NO_PAGE);

/**
 * A refusal from the proof route, as PPV20D words it: the sentence, the next step, and the one action
 * the sheet can offer (`sign_in`, `accept_nda`), or none. 503 / 5xx / no answer is "unavailable": the
 * files cannot be reached, the deck stays open. Never the Worker's raw text for a code it does not know.
 */
export function proofFailure(error, venture) {
  const v = venture || 'The venture';
  const code = error?.data?.code ?? error?.code ?? null;
  const status = Number(error?.status ?? 0);
  if (status === 401) return { kind: 'sign_in', line: 'Sign in with the email this link was sent to.', next: null, action: 'sign_in' };
  switch (code) {
    case 'not_the_investor': return { kind: 'sign_in', line: 'Sign in with the email this link was sent to.', next: null, action: 'sign_in' };
    case 'nda_required': return { kind: 'nda', line: 'Accept the NDA on this link first.', next: null, action: 'accept_nda' };
    case 'no_grant': return { kind: 'no_grant', line: `${v} has not opened its data room to you.`, next: `Ask ${v}.`, action: null };
    case 'file_nda_required': return { kind: 'file_nda', line: `This file needs a signed NDA with ${v}.`, next: `Ask ${v}.`, action: null };
    case 'forwarding_off': return { kind: 'forwarded', line: 'This link was sent to someone else.', next: 'Ask the founder who sent it for your own link.', action: null };
    case 'no_evidence':
    case 'not_found': return { kind: 'no_proof', line: 'There is no proof for this figure on this link.', next: null, action: null };
    case 'link_closed': return { kind: 'closed', line: 'This link is no longer open.', next: null, action: null };
    case 'support_read_required': return { kind: 'staff', line: 'Use an audited support read to open this room.', next: null, action: null };
    case 'forbidden':
    case 'bad_token_scope': return { kind: 'forbidden', line: 'This share link is not valid.', next: null, action: null };
    default: break;
  }
  if (status === 410) return { kind: 'closed', line: 'This link is no longer open.', next: null, action: null };
  return { kind: 'unavailable', line: PROOF_UNAVAILABLE, next: PROOF_DECK_STAYS, action: null };
}

/** The file link the proof route minted, with the cited page as a PDF fragment; null for anything but the route's own download path. */
export function proofHref(result, page) {
  const url = result?.url;
  if (typeof url !== 'string' || !/^\/api\/files\/dl\/[A-Za-z0-9._~-]+$/.test(url)) return null;
  return page ? `${url}#page=${page}` : url;
}

/** Seconds left on a minted link, never below 0; 0 when it carries no expiry. */
export function secondsLeft(expiresAt, now = Date.now()) {
  const t = Date.parse(String(expiresAt ?? ''));
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - Number(now)) / 1000)) : 0;
}
