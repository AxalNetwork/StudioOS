// D9821 (#9821) — what "Your security reports" (HC17 to HC21) says about each report, kept pure so a test can read
// every state without a browser. The canvas is `design/incoming/Help Center v2 Security Reports Page.dc.html`;
// the read is `securityReportsApi.mine()` (`GET /api/help/security-reports/mine`, D1075 and D9823).

export const SECURITY_EMAIL = 'security@axal.vc';
export const SECTION_ID = 'security-reports';

// D4957-p3 Q4 A: the member sees four words, mapped from HQ's four statuses, each with one sentence.
export const MEMBER_STATUS = Object.freeze({
  open: Object.freeze({ word: 'Received', line: 'HQ’s security team has it and has not looked at it yet.', tone: 'received' }),
  acknowledged: Object.freeze({ word: 'Being looked at', line: 'The security team is looking at it.', tone: 'looking' }),
  resolved: Object.freeze({ word: 'Fixed', line: 'The security team marked it fixed.', tone: 'fixed' }),
  closed: Object.freeze({ word: 'Closed', line: 'Closed without a fix, for example not a security issue.', tone: 'closed' }),
});

/** The member's word for a status HQ recorded. A status this build does not know is said as recorded, never guessed. */
export function memberStatus(status) {
  return MEMBER_STATUS[status] || { word: 'Status not recognised', line: 'HQ recorded a status this page does not know.', tone: 'unknown' };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A recorded D1 date ("2026-11-27 09:14:00" or ISO) as "27 Nov 2026"; anything unreadable is null, never a guess. */
export function dayOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${day} ${MONTHS[month - 1]} ${m[1]}`;
}

/**
 * HC18's timeline, from recorded dates only. A step with no recorded date reads "Not yet" (`date: null`); nothing
 * is inferred from the status, so a report HQ closed straight from Received shows "Looked at" as Not yet.
 */
export function timeline(report) {
  return [
    { key: 'filed', label: 'Filed', date: dayOf(report?.created_at) },
    { key: 'looked', label: 'Looked at', date: dayOf(report?.acknowledged_at) },
    { key: 'done', label: 'Fixed or closed', date: dayOf(report?.resolved_at) },
    { key: 'changed', label: 'Last changed', date: dayOf(report?.updated_at) },
  ];
}

/** The last-changed date a row shows: the update stamp, else the filing date. */
export function lastChanged(report) {
  return dayOf(report?.updated_at) || dayOf(report?.created_at);
}

/** A blank optional field reads "Not given"; it is not an error and not "Not yet". */
export function givenText(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * The section's state from one read of `/mine`. A reply that is not a list is a failed read: it must never become
 * "You have not sent a security report".
 */
export function sectionFromRead(data) {
  if (!data || !Array.isArray(data.items)) return { kind: 'unavailable' };
  const limit = Number.isInteger(data.submission_limit) ? data.submission_limit : null;
  const sent = Number.isInteger(data.submitted_last_24h) ? data.submitted_last_24h : null;
  return {
    kind: data.items.length ? 'list' : 'empty',
    items: data.items,
    capReached: limit !== null && sent !== null && sent >= limit,
    limit,
  };
}

/** The section's state from a refused or failed read, in main's own words. */
export function sectionFromError(e) {
  const status = Number(e?.status);
  if (status === 401) return { kind: 'signed_out' };
  if (e?.code === 'hq_only') return { kind: 'branch', message: e?.message || null };
  if (e?.code === 'support_session_refused') return { kind: 'support_session', message: e?.message || null };
  return { kind: 'unavailable' };
}

/** HC17's "Follow it" address: the section on /help/tickets with the report highlighted. */
export function followHref(uid) {
  const ref = typeof uid === 'string' && /^sec_[A-Za-z0-9]+$/.test(uid) ? uid : null;
  return ref ? `/help/tickets?report=${ref}#${SECTION_ID}` : `/help/tickets#${SECTION_ID}`;
}

/** The report a `?report=` address names, when it is a well-formed reference. */
export function reportFromSearch(search) {
  const v = new URLSearchParams(search || '').get('report');
  return v && /^sec_[A-Za-z0-9]+$/.test(v) ? v : null;
}

// ---------------------------------------------------------------------------
// D9821 part 2 — Eadwyn's follow-up proposal (HC17 A, D to F). It is a rule over status and recorded dates, with no
// model run: Eadwyn reads the status and the dates of the member's reports, never their text, and sends nothing.
// The owner's answers of 2026-12-10: Q1 A, it appears 3 days after filing while the report is still Received;
// Q2 A, a Discard is kept in this browser only, and the proposal returns once the report stays Received one more day.
// ---------------------------------------------------------------------------

export const FOLLOW_UP_AFTER_DAYS = 3;
export const FOLLOW_UP_AGAIN_AFTER_DAYS = 1;
export const FOLLOW_UP_DISMISSED_KEY = 'axal.securityReports.followUpDismissed.v1';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A recorded D1 time ("2026-11-27 09:14:00", stored in UTC, or ISO) in ms; anything unreadable is null. */
export function recordedMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(v);
  if (!m) return null;
  // A stamp without a zone is D1's UTC text; one with a zone is read as written.
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(v);
  const ms = zoned ? Date.parse(v) : Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return Number.isFinite(ms) ? ms : null;
}

/** Still Received: HQ has recorded neither a look nor a status past `open`. */
function stillReceived(report) {
  return report?.status === 'open' && !report?.acknowledged_at;
}

/**
 * The one report Eadwyn proposes a follow-up for, or null. It is the oldest report still Received at least
 * FOLLOW_UP_AFTER_DAYS after it was filed, unless the member discarded the proposal for it in this browser less than
 * FOLLOW_UP_AGAIN_AFTER_DAYS ago. A report whose filing date cannot be read is never proposed: no date is guessed.
 */
export function followUpFor(items, nowMs, dismissed = {}) {
  if (!Array.isArray(items) || !Number.isFinite(nowMs)) return null;
  let best = null;
  let bestFiled = Infinity;
  for (const r of items) {
    if (!stillReceived(r) || typeof r.uid !== 'string') continue;
    const filed = recordedMs(r.created_at);
    if (filed === null || nowMs - filed < FOLLOW_UP_AFTER_DAYS * DAY_MS) continue;
    const at = dismissed && typeof dismissed === 'object' ? Number(dismissed[r.uid]) : NaN;
    if (Number.isFinite(at) && nowMs - at < FOLLOW_UP_AGAIN_AFTER_DAYS * DAY_MS) continue;
    if (filed < bestFiled) { best = r; bestFiled = filed; }
  }
  return best;
}

/**
 * HC17 A's question and HC17 D's draft. The draft names the reference, what is affected and the filed date. It
 * never copies what the member wrote (what happened, how to reproduce).
 */
export function followUpDraft(report) {
  const filed = dayOf(report?.created_at) || 'the day it was filed';
  const subject = `Follow-up on security report ${report.uid}`;
  const body = `Hello, I sent report ${report.uid} about ${report.affected} on ${filed}. It still reads Received. Could you confirm it reached you?`;
  return {
    question: `Your report on ${report.affected} has been Received since ${filed} and not yet looked at. Draft a follow-up to ${SECURITY_EMAIL}?`,
    subject,
    body,
  };
}

/** The address Accept opens: the member's own mail app, with the draft. Eadwyn sends nothing. */
export function followUpMailto(subject, body) {
  return `mailto:${SECURITY_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** The Discard record after one more Discard: the report's reference and when, pruned to references still listed. */
export function withDismissal(dismissed, uid, nowMs, listedUids) {
  const keep = new Set(Array.isArray(listedUids) ? listedUids : []);
  const next = {};
  for (const [k, v] of Object.entries(dismissed && typeof dismissed === 'object' ? dismissed : {})) {
    if (keep.has(k) && Number.isFinite(Number(v))) next[k] = Number(v);
  }
  next[uid] = nowMs;
  return next;
}
