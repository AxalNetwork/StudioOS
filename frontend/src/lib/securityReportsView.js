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
