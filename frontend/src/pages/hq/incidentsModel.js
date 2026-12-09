/**
 * D9785 (#9785) — the rules behind HQ › Platform › Incidents (PL-17 to PL-20 of
 * `design/incoming/Platform v2 Capacity and Incidents Page.dc.html`). Pure
 * functions, so the console and its tests read one definition.
 *
 * Detected and Published are kept apart and never added together. A failed
 * read is never an empty list. What the preview says about `/status` follows
 * the Worker's own rule in `routes/public.ts` (`GET /status`): an open incident
 * marks the services it names, or every service when it names none; Critical
 * shows them as Outage, Minor or Major as Degraded, and a service that is
 * already down stays Outage.
 */
import { stampDate } from './platformOverviewModel';

export const TEXT_MAX = 4000;
export const TITLE_MAX = 200;
/** What the overview and the console's heading count: the Worker's `INCIDENT_WINDOW_DAYS` (platformSummary.ts). */
export const COUNT_DAYS = 7;
/** The admin read's window and its row limit (`routes/admin_platform_incidents.ts`). */
export const LIST_DAYS = 90;
export const LIST_LIMIT = 50;

export const SEVERITIES = [
  { key: 'minor', word: 'Minor', glyph: '◔', effect: 'Its services show Degraded on /status.' },
  { key: 'major', word: 'Major', glyph: '◑', effect: 'Its services show Degraded on /status.' },
  { key: 'critical', word: 'Critical', glyph: '●', effect: 'Critical marks its services Down: /status shows them as Outage.' },
];
export const STATUSES = [
  { key: 'investigating', word: 'Investigating' },
  { key: 'identified', word: 'Identified' },
  { key: 'monitoring', word: 'Monitoring' },
  { key: 'resolved', word: 'Resolved' },
];
export const OPEN_STATUSES = STATUSES.filter((s) => s.key !== 'resolved');

export const severityOf = (k) => SEVERITIES.find((s) => s.key === k) || SEVERITIES[0];
export const statusWord = (k) => STATUSES.find((s) => s.key === k)?.word || String(k || '').replace(/_/g, ' ');

/**
 * The public severity a detected incident drafts to (D4860-p6): Critical → Critical,
 * High → Major, Medium or Low → Minor. The detected severity is the overview model's word.
 */
export function draftSeverity(detected) {
  const s = String(detected || '').toLowerCase();
  if (s === 'critical') return 'critical';
  if (s === 'high') return 'major';
  return 'minor';
}

/** `29 Nov 14:31 UTC` from a D1 stamp or an ISO time; null when it cannot be read. */
export function fmtStamp(v) {
  const d = stampDate(v);
  if (!d) return null;
  const mon = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  return `${d.getUTCDate()} ${mon} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

/** Open first (newest first, as read), then resolved. */
export function splitIncidents(list) {
  const rows = Array.isArray(list) ? list : [];
  return { open: rows.filter((i) => i.status !== 'resolved'), resolved: rows.filter((i) => i.status === 'resolved') };
}

/**
 * How many were published in the last `days`, from the admin read. The read returns at most
 * `LIST_LIMIT` rows; when it is full and its oldest row is still inside the window, the count
 * is a floor and says so (`atLeast`).
 */
export function publishedCount(list, now, days = COUNT_DAYS) {
  if (!Array.isArray(list)) return null;
  const from = now - days * 86_400_000;
  const inside = list.filter((i) => (stampDate(i.created_at)?.getTime() ?? -Infinity) >= from);
  const oldest = list.length ? stampDate(list[list.length - 1].created_at)?.getTime() : null;
  return { count: inside.length, atLeast: list.length >= LIST_LIMIT && oldest != null && oldest >= from };
}

/** A service's live word on `/status`, from `GET /api/public/status`'s `status`. */
const SERVICE_WORD = { operational: 'Operational', degraded: 'Degraded', down: 'Outage', unknown: 'Unknown' };
export const serviceWord = (s) => SERVICE_WORD[s] || 'Unknown';

/**
 * The service rows an open incident would change on `/status`: each ticked service, or every
 * service when none is ticked. `from` is today's word; `to` is Outage for Critical (or a service
 * already down), else Degraded. A Resolved incident changes nothing.
 */
export function previewRows(services, ticked, severity, status = 'investigating') {
  if (status === 'resolved' || !Array.isArray(services)) return [];
  const names = new Set(ticked || []);
  const hit = names.size ? services.filter((s) => names.has(s.name)) : services;
  return hit.map((s) => ({
    name: s.name,
    from: serviceWord(s.status),
    to: severity === 'critical' || s.status === 'down' ? 'Outage' : 'Degraded',
  }));
}

/** The publish form's own checks, before anything is sent. */
export function publishCheck(form) {
  const errors = {};
  const title = String(form?.title || '').trim();
  if (!title) errors.title = 'Give the incident a title.';
  else if (title.length > TITLE_MAX) errors.title = `Keep the title to ${TITLE_MAX} characters.`;
  if (String(form?.update || '').length > TEXT_MAX) errors.update = 'Keep the update to 4,000 characters.';
  return errors;
}

/** The update form's own checks. */
export function updateCheck(form) {
  const errors = {};
  const text = String(form?.text || '').trim();
  if (!text) errors.text = 'Write the update. It is what the public reads.';
  else if (text.length > TEXT_MAX) errors.text = 'Keep the update to 4,000 characters.';
  return errors;
}

/** The Worker reopens a resolved incident when a non-resolved status is posted on it. */
export const reopens = (incident, status) => incident?.status === 'resolved' && status !== 'resolved';

/**
 * What a failed write says. `verb` is publish, update or resolve. The global StepUpModal has
 * already asked for the check when the 403 is `step_up_required`: arriving here means it was
 * cancelled. A 403 otherwise is the Super Admin gate (or a branch).
 */
export function writeFailure(err, verb) {
  const not = verb === 'publish' ? 'Not published.' : verb === 'resolve' ? 'Not resolved.' : 'Not posted.';
  const status = err?.status;
  if (status === 403 && err?.code === 'step_up_required') return { kind: 'step_up', text: `${not} The two-step check was not completed.` };
  if (status === 403) {
    const who = verb === 'publish' ? 'Publishing to the status page' : verb === 'resolve' ? 'Resolving' : 'Posting to the status page';
    return { kind: 'refused', text: `${not} ${who} is for HQ Super Admins.` };
  }
  if (status === 404) return { kind: 'gone', text: `${not} This incident is no longer listed. Nothing was written.` };
  if (status === 400) {
    if (verb === 'publish') return { kind: 'title', text: 'Give the incident a title.' };
    return { kind: 'text', text: 'Write the update. It is what the public reads.' };
  }
  return {
    kind: 'failed',
    text: verb === 'publish' ? 'Not published. Nothing is on the status page.' : `${not} The status page is unchanged.`,
    detail: verb === 'publish' ? 'Every field is kept.' : 'Your status and text are kept.',
  };
}

/** A refused read: an Admin who is not a Super Admin, or a branch deployment. */
export function refusalOf(err) {
  if (err?.status !== 403) return null;
  if (/hq only/i.test(String(err?.message || '')) || err?.code === 'hq_only') return 'branch';
  return 'admin';
}

/** The services an incident names, as text; none named means every service. */
export const servicesText = (svc) => (Array.isArray(svc) && svc.length ? svc.join(', ') : 'Every service');
