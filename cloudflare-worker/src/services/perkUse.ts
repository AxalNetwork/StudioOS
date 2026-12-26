/**
 * D10646 part 3 (#10646) — what a venture used of a perk, and what that use was worth.
 *
 * FOUR FIGURES, NEVER ADDED TOGETHER. What the provider headlines (nominal), what the terms let the venture use
 * (eligible), the use a reviewer verified, and the expense that use avoided. None of them is cash, revenue or runway.
 *
 * WHAT COUNTS. Only a verified report. A report waiting for review is shown as `not_verified` with its own figure
 * beside it, a cost the founder does not know is `unknown`, and a claim nobody reported on is `not_recorded`. None of
 * the three is ever a zero.
 *
 * ONCE PER VENTURE. A claim made before ventures were recorded (part 2) names its venture on its first report. If
 * that venture already has another claim of the same offer, the report is a duplicate: it is held, and cannot be
 * verified while both claims stand.
 */
import { isDay } from './perkTerms';

export const MAX_REASON = 1000;

export type UseReport = {
  id: number; uid: string; claim_id: number; project_id: number | null; kind: 'usage' | 'correction';
  asked_field: 'used' | 'avoided' | null; reason: string | null; used_cents: number; used_from: string; used_to: string;
  avoided_cents: number | null; avoided_unknown: number; credits_expire_on: string | null; expiry_unknown: number;
  evidence_url: string | null; status: 'waiting' | 'verified' | 'rejected' | 'superseded';
  created_by_user_id: number | null; created_at: string; decided_at: string | null; decision_note: string | null;
};

/** The claim a report is about, with what bounds it. `cap_cents` is the terms version's own, NULL without terms; `value_cents` the stated value kept on the claim. */
export type ClaimFacts = {
  id: number; uid: string; perk_id: number; user_id: number; project_id: number | null; status: string; created_at: string;
  usage_ends_on: string | null; terms_version_id: number | null; cap_cents: number | null; value_cents: number | null;
};

/** What the claim's own terms let the venture use, or null when it was made under no recorded terms. */
export const claimEligibleCents = (x: Pick<ClaimFacts, 'cap_cents' | 'value_cents'>): number | null =>
  x.cap_cents === null ? null : x.value_cents === null ? x.cap_cents : Math.min(x.cap_cents, x.value_cents);

export function publicReport(r: UseReport) {
  return {
    uid: r.uid, kind: r.kind, status: r.status, asked_field: r.asked_field, reason: r.reason,
    used_cents: r.used_cents, used_from: r.used_from, used_to: r.used_to,
    avoided_cents: r.avoided_cents, avoided_unknown: r.avoided_unknown === 1,
    credits_expire_on: r.credits_expire_on, expiry_unknown: r.expiry_unknown === 1,
    evidence_url: r.evidence_url, sent_at: r.created_at, decided_at: r.decided_at, decision_note: r.decision_note,
  };
}

export type Figures = Pick<UseReport, 'used_cents' | 'used_from' | 'used_to' | 'avoided_cents' | 'avoided_unknown' | 'credits_expire_on' | 'expiry_unknown'>;
export type Bad = { ok: false; field: string; message: string };
const bad = (field: string, message: string): Bad => ({ ok: false, field, message });
const cents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** The rules a report's figures keep, whether they came from the form or from a correction. */
export function checkFigures(f: Figures, claim: ClaimFacts, today: string): Bad | null {
  if (f.used_from > f.used_to) return bad('used_from', 'The first day of use is after the last one.');
  if (f.used_to > today) return bad('used_to', 'Report use up to today, not a later day.');
  if (f.used_from < claim.created_at.slice(0, 10)) return bad('used_from', `This offer was claimed on ${claim.created_at.slice(0, 10)}. Use cannot start before that.`);
  if (claim.usage_ends_on && f.used_to > claim.usage_ends_on) return bad('used_to', `The usage window of this claim ended on ${claim.usage_ends_on}.`);
  const eligible = claimEligibleCents(claim);
  if (eligible !== null && f.used_cents > eligible) return bad('used_cents', 'This is more than the terms of this claim let the venture use.');
  if (f.used_cents === 0 && f.avoided_cents) return bad('avoided_cents', 'No credits were used, so no expense was avoided.');
  return null;
}

/** An https:// address, or null when none was given. */
export function checkEvidence(v: unknown): { ok: true; url: string | null } | Bad {
  if (v === undefined || v === null || v === '') return { ok: true, url: null };
  let u: URL | null = null;
  if (typeof v === 'string' && v.length <= 2000) { try { u = new URL(v.trim()); } catch { u = null; } }
  if (!u || u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) {
    return bad('evidence_url', 'The provider statement is an https:// address a reviewer can open.');
  }
  return { ok: true, url: u.toString() };
}

/** The usage form. A cost and an expiry are each a value or the word `unknown`: leaving one out is refused, never read as zero. */
export function checkUsage(b: any, claim: ClaimFacts, today: string): { ok: true; figures: Figures } | Bad {
  if (!cents(b?.used_cents)) return bad('used_cents', 'Credits used is a whole number of cents, zero or more.');
  if (!isDay(b.used_from)) return bad('used_from', 'Give the first day of use, written YYYY-MM-DD.');
  if (!isDay(b.used_to)) return bad('used_to', 'Give the last day of use, written YYYY-MM-DD.');
  if (b.avoided_cents !== 'unknown' && !cents(b.avoided_cents)) {
    return bad('avoided_cents', 'Say what the venture would otherwise have paid, in cents, or that you do not know (unknown).');
  }
  if (b.credits_expire_on !== 'unknown' && !isDay(b.credits_expire_on)) {
    return bad('credits_expire_on', 'Say when the remaining credits expire, written YYYY-MM-DD, or that you do not know (unknown).');
  }
  const figures: Figures = {
    used_cents: b.used_cents, used_from: b.used_from, used_to: b.used_to,
    avoided_cents: b.avoided_cents === 'unknown' ? null : b.avoided_cents, avoided_unknown: b.avoided_cents === 'unknown' ? 1 : 0,
    credits_expire_on: b.credits_expire_on === 'unknown' ? null : b.credits_expire_on, expiry_unknown: b.credits_expire_on === 'unknown' ? 1 : 0,
  };
  return checkFigures(figures, claim, today) ?? { ok: true, figures };
}

/** A correction: the verified figures with one of them changed, and why. */
export function checkCorrection(b: any, verified: UseReport, claim: ClaimFacts, today: string): { ok: true; figures: Figures; field: 'used' | 'avoided'; reason: string } | Bad {
  const field = b?.field;
  if (field !== 'used' && field !== 'avoided') return bad('field', 'Say which figure is wrong: used or avoided.');
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!reason || reason.length > MAX_REASON) return bad('reason', `Say why, in at most ${MAX_REASON} characters.`);
  const unknown = field === 'avoided' && b.value === 'unknown';
  if (!unknown && !cents(b.value)) return bad('value', 'The correct figure is a whole number of cents, zero or more.');
  const { used_cents, used_from, used_to, avoided_cents, avoided_unknown, credits_expire_on, expiry_unknown } = verified;
  const figures: Figures = { used_cents, used_from, used_to, avoided_cents, avoided_unknown, credits_expire_on, expiry_unknown };
  if (field === 'used') figures.used_cents = b.value;
  else { figures.avoided_cents = unknown ? null : b.value; figures.avoided_unknown = unknown ? 1 : 0; }
  if (figures.used_cents === verified.used_cents && figures.avoided_cents === verified.avoided_cents) return bad('value', 'That is the figure already recorded.');
  const wrong = checkFigures(figures, claim, today);
  return wrong ? { ...wrong, field: wrong.field === 'used_cents' ? 'value' : wrong.field } : { ok: true, figures, field, reason };
}

type Figure = { cents: number | null; state: 'recorded' | 'verified' | 'not_verified' | 'unknown' | 'not_recorded'; reported_cents?: number | null };

/** The four figures of one claim, each with its own state. */
export function claimFigures(claim: ClaimFacts, verified: UseReport | null, waiting: UseReport | null) {
  const plain = (v: number | null): Figure => (v === null ? { cents: null, state: 'not_recorded' } : { cents: v, state: 'recorded' });
  const used: Figure = verified ? { cents: verified.used_cents, state: 'verified' }
    : waiting ? { cents: null, state: 'not_verified', reported_cents: waiting.used_cents } : { cents: null, state: 'not_recorded' };
  const avoided: Figure = verified ? (verified.avoided_unknown ? { cents: null, state: 'unknown' } : { cents: verified.avoided_cents, state: 'verified' })
    : waiting ? (waiting.avoided_unknown ? { cents: null, state: 'unknown' } : { cents: null, state: 'not_verified', reported_cents: waiting.avoided_cents })
      : { cents: null, state: 'not_recorded' };
  return { nominal: plain(claim.value_cents), eligible: plain(claimEligibleCents(claim)), verified_use: used, avoided_expense: avoided };
}
export type ClaimFigures = ReturnType<typeof claimFigures>;

/** Each column's own total, with how many claims it leaves out and why. The columns are never added to each other. */
export function columnTotals(rows: readonly ClaimFigures[]) {
  const total = (key: keyof ClaimFigures) => {
    const counted = rows.filter((x) => x[key].cents !== null);
    const without = (state: Figure['state']) => rows.filter((x) => x[key].state === state).length;
    return {
      cents: counted.length ? counted.reduce((n, x) => n + x[key].cents!, 0) : null, counted: counted.length,
      not_verified: without('not_verified'), unknown: without('unknown'), not_recorded: without('not_recorded'),
    };
  };
  return { nominal: total('nominal'), eligible: total('eligible'), verified_use: total('verified_use'), avoided_expense: total('avoided_expense') };
}
