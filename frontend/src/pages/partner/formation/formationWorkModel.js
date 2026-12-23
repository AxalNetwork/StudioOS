/**
 * D6712 (#6712): the words and rules of the partner Formation workspace. Pure: no React, no request, and the clock is
 * passed in. The Worker decides; these only say, before a button is pressed, what it would refuse.
 */
export const STAGE_WORDS = Object.freeze({
  draft: 'Client intake', options_shown: 'Options shown', chosen: 'Form chosen', structure_review: 'Structure review',
  details: 'Details', quoted: 'Quoted', paid: 'Paid', preparing: 'Preparing', ready_to_file: 'Ready to file',
  submitted: 'Submitted', registry_query: 'Registry question', registered: 'Registered', activating: 'Activating', handed_off: 'Handed off',
});
export const WAITING_WORDS = Object.freeze({
  partner: 'us', founder: 'the founder', hq: 'Axal', counsel: 'counsel', registry: 'the registry', nobody: 'nobody',
});
export const FILING_WORDS = Object.freeze({
  prepared: 'Prepared', submitted: 'Submitted', queried: 'Registry question', accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
});
export const KIND_WORDS = Object.freeze({
  name_reservation: 'Name reservation', incorporation: 'Incorporation', tax_registration: 'Tax registration', vat: 'VAT', payroll: 'Payroll',
  beneficial_owner_register: 'Beneficial owner register', foreign_investment_notice: 'Foreign investment notice', other: 'Other',
});
export const REQUEST_KINDS = Object.freeze([
  ['document', 'Document'], ['answer', 'Answer'], ['signature', 'Signature'], ['identity', 'Identity check'],
]);
export const REQUEST_WORDS = Object.freeze({ open: 'Open', answered: 'Answered', accepted: 'Accepted', returned: 'Sent back', cancelled: 'Cancelled' });
export const VERIFICATION = Object.freeze([['pending', 'Requested'], ['verified', 'Verified'], ['failed', 'Failed']]);
export const DECLINE_REASONS = Object.freeze(['No handler free in time', 'Outside what we can file', 'Conflict of interest', 'Another reason']);

export const words = (code) => String(code ?? '').replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase());
const regions = typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
export function countryWord(code) {
  if (!code) return null;
  try { return regions?.of(String(code).toUpperCase()) ?? code; } catch { return code; }
}
/** D1 writes `YYYY-MM-DD HH:MM:SS` in UTC with no zone; a browser would read that as local time. */
export function stampMs(v) {
  if (!v) return null;
  const s = String(v);
  const ms = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s.length > 10 ? `${s.replace(' ', 'T')}Z` : `${s}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
}
export function fmtDay(v) {
  const ms = stampMs(v);
  return ms == null ? null : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
const HOUR = 3600e3;
/** Whole hours, then whole days: the age a case has been in its stage. */
export function ageWord(since, now) {
  const ms = stampMs(since);
  if (ms == null || ms > now) return null;
  const h = Math.floor((now - ms) / HOUR);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}
/** Under 24h, Over 24h, Over 72h, as HQ's queue bands them. A case with the registry is not banded. */
export function ageBand(row, now) {
  const ms = stampMs(row.stage_entered_at);
  if (ms == null || row.waiting_on === 'registry') return null;
  const h = (now - ms) / HOUR;
  return h > 72 ? 'Over 72h' : h > 24 ? 'Over 24h' : 'Under 24h';
}
/** Time left to answer an offer; null once it has passed. */
export function timeLeft(expiresAt, now) {
  const ms = stampMs(expiresAt);
  if (ms == null || ms <= now) return null;
  const min = Math.floor((ms - now) / 60e3);
  return min < 60 ? `${Math.max(1, min)} min` : min < 48 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

export const VIEWS = Object.freeze([
  ['all', 'All open', () => true], ['partner', 'Waiting on us', (c) => c.waiting_on === 'partner'],
  ['founder', 'Waiting on founder', (c) => c.waiting_on === 'founder'],
  ['axal', 'Waiting on Axal', (c) => c.waiting_on === 'hq' || c.waiting_on === 'counsel'],
  ['registry', 'With the registry', (c) => c.waiting_on === 'registry'],
]);
export const inView = (cases, key) => cases.filter(VIEWS.find(([k]) => k === key)?.[2] ?? (() => true));
export const oldestOnUs = (cases) => inView(cases, 'partner')
  .slice().sort((a, b) => (stampMs(a.stage_entered_at) ?? Infinity) - (stampMs(b.stage_entered_at) ?? Infinity))[0] ?? null;
/** The Worker withholds people and documents as an object, never an empty list. */
export const isWithheld = (v) => !!v && !Array.isArray(v) && !!v.withheld;

/**
 * What still stops "Submitted" on a filing, in words. `unknown` when the gates could not be read: the button stays off,
 * because a check nobody read is not a check that passed.
 */
export function submitGate(filing, kase, gates) {
  if (!gates) return { unknown: true, ready: false, checks: [] };
  const g = gates.filings.find((f) => f.uid === filing.uid);
  const incorporation = filing.kind === 'incorporation';
  const checks = incorporation ? [
    { key: 'approval', ok: !!g?.founder_approved_at, word: g?.founder_approved_at ? `Founder approved the filing pack on ${fmtDay(g.founder_approved_at)}` : g?.pack_set ? 'The founder has not approved the filing pack yet' : 'No filing pack is set yet' },
    { key: 'consent', ok: gates.appointees.without_consent === 0, word: gates.appointees.without_consent === 0
      ? `All appointees consented · ${gates.appointees.total} of ${gates.appointees.total}`
      : `${gates.appointees.total - gates.appointees.without_consent} of ${gates.appointees.total} appointees consented to act` },
  ] : [];
  const stage = !incorporation || kase.stage === 'ready_to_file' || kase.stage === 'submitted';
  return { unknown: false, checks, met: checks.every((c) => c.ok), ready: checks.every((c) => c.ok) && stage, needsReady: incorporation && kase.stage === 'preparing' };
}

/** The filing moves its state allows, each with whether it can be sent now and why not. */
export function filingMoves(filing, kase, gates) {
  const g = submitGate(filing, kase, gates);
  const onHold = kase.on_hold ? 'This case is on hold. Axal has to release it first.' : null;
  const notOurs = gates && !gates.files_this_case ? 'Only the firm that forms the company records its filings.' : null;
  const stop = onHold || notOurs;
  if (filing.state === 'prepared') {
    const why = stop || (g.unknown ? 'What this filing still needs could not be read.' : !g.met ? 'It needs the founder’s approval of the filing pack and every appointee’s consent.' : null);
    return [
      ...(g.needsReady ? [{ event: 'ready_to_file', label: 'Mark ready to file', off: why }] : []),
      { event: 'submitted', label: 'Submitted', off: why || (g.ready ? null : 'Mark the case ready to file first.') },
    ];
  }
  if (filing.state === 'submitted') return [['queried', 'Registry question'], ['accepted', 'Accepted'], ['rejected', 'Rejected']].map(([event, label]) => ({ event, label, off: stop }));
  if (filing.state === 'queried') return [['answered', 'Question answered'], ['accepted', 'Accepted'], ['rejected', 'Rejected']].map(([event, label]) => ({ event, label, off: stop }));
  return [];
}

const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
/** The first thing missing from a filing form, or null. Accepted needs a number, a date and a certificate. */
export function filingProblem(event, f, filing) {
  const incorporation = filing.kind === 'incorporation';
  if (event === 'submitted' && !day(f.submitted_on)) return 'Give the day it was submitted.';
  if (event === 'submitted' && !f.reference?.trim()) return 'Give the registry’s reference.';
  if ((event === 'queried' || event === 'answered') && !day(f.occurred_on)) return 'Give the day.';
  if (event === 'queried' && !f.note?.trim()) return 'Write what the registry asked.';
  if (event === 'accepted' || event === 'rejected') {
    if (!day(f.registry_date)) return 'Give the registry’s date.';
    if (filing.submitted_on && f.registry_date < filing.submitted_on) return 'The registry’s date is before the submission.';
  }
  if (event === 'accepted' && incorporation && !f.registration_number?.trim()) return 'Give the registration number.';
  if (event === 'accepted' && incorporation && !f.certificate_document_uid) return 'Choose the certificate.';
  if (event === 'rejected' && !f.rejection_reason?.trim()) return 'Write the registry’s reason.';
  return null;
}
const FIELDS = {
  ready_to_file: [], submitted: ['submitted_on', 'reference', 'evidence_document_uid'], queried: ['occurred_on', 'note', 'evidence_document_uid'],
  answered: ['occurred_on', 'evidence_document_uid'], accepted: ['registry_date', 'registration_number', 'certificate_document_uid', 'evidence_document_uid'],
  rejected: ['registry_date', 'rejection_reason', 'evidence_document_uid'],
};
export const fieldsOf = (event) => FIELDS[event];
export function filingBody(event, f) {
  const out = { event };
  for (const k of FIELDS[event]) if (f[k]?.trim?.()) out[k] = f[k].trim();
  return out;
}

export const readState = (err) => {
  const code = err?.code ?? err?.data?.error;
  if (code === 'partner_formation_off') return 'off';
  if (code === 'partner_required') return 'not_member';
  if (err?.status === 404) return 'not_ours';
  return err?.status === 401 || err?.status === 403 ? 'refused' : 'unreadable';
};
/** A write's failure in the Worker's own sentence; a conflict asks for a reload. */
export function writeProblem(err) {
  const text = err?.data?.message ?? err?.message ?? 'It could not be saved.';
  return { text, conflict: err?.status === 409 };
}
/** Days until a licence ends, when that is within 30; negative once it has ended. */
export function licenceDays(validUntil, now) {
  const ms = stampMs(validUntil);
  if (ms == null) return null;
  const d = Math.floor(ms / 864e5) - Math.floor(now / 864e5);
  return d <= 30 ? d : null;
}
