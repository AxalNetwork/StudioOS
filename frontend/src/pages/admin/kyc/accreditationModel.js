/**
 * D6139 part 2 (#6139) — the Accreditation tab's rules: the letters the fund
 * team reviews, over part 1's routes (`routes/trust_accreditation.ts`). Pure,
 * so `frontend/test/kyc_accreditation_6139.test.mjs` holds each rule.
 *
 * WHAT THE WORKER DECIDES, NOT THIS FILE. The accreditation period an accepted
 * letter runs for is HQ's (`kyc_renewal_periods`, Renewals › How long a check
 * lasts); the dialog names the period the periods read returns and the date
 * comes back from the Worker. How long a letter is kept after its period ends
 * is #5510's figure, still unset (`retention.investor_record_months` is null):
 * the tab says so and never shows a date it does not have.
 */
import { dayLabel } from './peopleModel';

/** The two chips: letters waiting for a decision, and every letter. */
export const CHIPS = Object.freeze([
  { key: 'open', label: 'Waiting' },
  { key: 'all', label: 'All letters' },
]);

/** A letter's state as the reviewer reads it. `expired` is never stored; the Worker reads it. */
export const STATE_WORD = Object.freeze({
  submitted: 'New',
  in_review: 'In review',
  accepted: 'Accepted',
  sent_back: 'Sent back',
  expired: 'Expired',
});
export const stateWord = (s) => STATE_WORD[s] || 'Not recorded';

export const STATE_TONE = Object.freeze({
  submitted: 'warn', in_review: 'info', accepted: 'ok', sent_back: 'neutral', expired: 'danger',
});

/** The send-back reason's bounds, the Worker's (`SEND_BACK_REASON_MIN`/`MAX`). */
export const REASON_MIN = 10;
export const REASON_MAX = 500;

const OPEN = new Set(['submitted', 'in_review']);

/**
 * What the reviewer may do with one letter. Only an open letter is decided; a
 * new one can be marked In review first. A reviewer never decides their own
 * letter (the Worker's `own_letter`), so the buttons are not offered for it.
 */
export function allowed(letter, viewerId) {
  const open = OPEN.has(letter?.status);
  const own = viewerId != null && Number(letter?.member?.id) === Number(viewerId);
  return {
    open: true,
    start: open && !own && letter.status === 'submitted',
    accept: open && !own,
    sendBack: open && !own,
    own,
  };
}

const KB = 1024;
export function sizeLabel(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n < KB) return `${n} B`;
  if (n < KB * KB) return `${Math.round(n / KB)} KB`;
  return `${(n / (KB * KB)).toFixed(1)} MB`;
}

const TYPE_WORD = { 'application/pdf': 'PDF', 'image/png': 'PNG', 'image/jpeg': 'JPEG' };

/**
 * One row of the list. `kept` is only ever the Worker's `kept_until`: with
 * #5510's period unset it is null, and the row says the period is not set.
 */
export function letterRow(l) {
  const member = l?.member || {};
  const status = l?.status;
  let decided = null;
  if (status === 'accepted' || status === 'expired') decided = l.expires_at ? `${status === 'expired' ? 'Expired' : 'Valid until'} ${dayLabel(l.expires_at)}` : null;
  else if (status === 'sent_back') decided = l.reviewed_at ? `Sent back ${dayLabel(l.reviewed_at)}` : 'Sent back';
  else if (status === 'in_review') decided = l.reviewed_at ? `Review started ${dayLabel(l.reviewed_at)}` : null;
  return {
    id: Number(l?.id),
    who: member.name || (member.id != null ? `Account ${member.id}` : 'Account not recorded'),
    memberId: member.id ?? null,
    basis: l?.basis_label || l?.basis || 'Basis not recorded',
    uploaded: dayLabel(l?.uploaded_at) || 'Date not recorded',
    file: [TYPE_WORD[l?.content_type] || 'File', sizeLabel(l?.size_bytes)].filter(Boolean).join(' · '),
    status,
    state: stateWord(status),
    tone: STATE_TONE[status] || 'neutral',
    decided,
    reason: status === 'sent_back' ? (l.review_reason || null) : null,
    kept: status === 'accepted' || status === 'expired'
      ? (l.kept_until ? `Kept until ${dayLabel(l.kept_until)}` : 'Kept for a period not set yet')
      : null,
  };
}

/** The sentence under the list about how long a letter is kept. */
export function retentionLine(retention) {
  const m = retention?.investor_record_months;
  if (m == null) {
    return 'A letter is kept for its accreditation period plus the investor-record period, which is not set yet. No letter is deleted until it is.';
  }
  return `A letter is kept for its accreditation period plus ${m} months.`;
}

/** The lead above the rows. */
export function listLead(items, chip) {
  const n = items.length;
  if (chip === 'open') {
    if (!n) return 'No letter is waiting for a decision.';
    return `${n} ${n === 1 ? 'letter is' : 'letters are'} waiting for a decision, oldest first.`;
  }
  if (!n) return 'No accreditation letter has been uploaded.';
  return `${n} ${n === 1 ? 'letter' : 'letters'}, waiting ones first.`;
}

/** The accreditation period HQ set, from the periods read; null when it was not read. */
export function accreditationMonths(periods) {
  const p = (periods?.periods || []).find((x) => x.key === 'accreditation_v1');
  const m = Number(p?.months);
  return Number.isInteger(m) && m > 0 ? m : null;
}

/** The accept dialog's line: what accepting changes. */
export function acceptLine(row, months) {
  const how = months ? `for ${months} months from today` : 'for the accreditation period HQ sets';
  return `${row.who}’s accreditation requirement is met ${how}. They see it on their Trust page.`;
}

/** A send-back reason, or what is wrong with it. */
export function reasonProblem(reason) {
  const n = String(reason || '').trim().length;
  if (n < REASON_MIN || n > REASON_MAX) return `Say why, in ${REASON_MIN} to ${REASON_MAX} characters. The member reads it as written.`;
  return null;
}

/** The Worker's refusal in words. */
export function refusalWord(e) {
  const code = e?.code || e?.data?.code || e?.data?.error;
  if (code === 'step_up_required') return 'Your authenticator code was not confirmed, so nothing was decided.';
  if (code === 'branch_suspended' || e?.status === 423) return 'A paused studio cannot decide letters. Nothing was changed.';
  if (code === 'own_letter') return 'Another reviewer decides your own letter.';
  if (code === 'letter_decided') return 'This letter is already decided. The list has been read again.';
  if (code === 'letter_not_found') return 'This letter is not on record, or it is not yours to review.';
  if (code === 'accreditation_not_asked') return 'This member is not asked for accreditation evidence, so nothing was accepted.';
  if (code === 'period_unreadable') return 'How long accreditation lasts could not be read, so nothing was accepted. Try again.';
  if (code === 'reason_required') return reasonProblem('');
  return e?.message || 'It could not be saved. Try again.';
}

/** What each decision reads as once the Worker has said yes. */
export function doneLine(result, row) {
  if (result?.status === 'accepted') return `Accepted. ${row.who} is accredited until ${dayLabel(result.expires_at) || 'the date the Worker set'}.`;
  if (result?.status === 'sent_back') return `Sent back to ${row.who} with your reason.`;
  if (result?.status === 'in_review') return 'Marked In review. Other reviewers see that it is being read.';
  return 'Saved.';
}
