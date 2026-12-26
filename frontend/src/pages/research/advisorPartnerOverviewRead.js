/**
 * D9832 (#9832) — the read model of the advisor and partner Research Overview
 * (canvas RS-23 to RS-28, D8822 Q1-Q4 all A). Pure functions, so each card's
 * state can be tested without a browser.
 *
 * ONE READ PER CARD, AND EACH CARD FAILS ALONE. A card is `loading`, `ready`,
 * `empty` or `unreadable`; a failed read is never zero, never an empty list,
 * and never "Not recorded". A measured 0 (Saved answers) is a value.
 *
 * WHAT EACH LICENCE READS (RSV-H). The partner has no client grant (grants are
 * founder to advisor only, `advisor_grants.ts`), so the partner Overview makes
 * neither the grants read nor the open-items read, and draws no Companies card.
 */

/** The reads each licence makes, by card. The partner never reads grants, counts or companies. */
export const OVERVIEW_READS = Object.freeze({
  advisor: Object.freeze(['continue', 'saved', 'grants', 'counts', 'library', 'readings', 'readingsCount', 'companies']),
  partner: Object.freeze(['continue', 'saved', 'library', 'readings', 'readingsCount']),
});

export const readsFor = (role) => OVERVIEW_READS[role === 'partner' ? 'partner' : 'advisor'];

// ── Destinations (the parameters agreed in #9832 comment 7450861571) ───────

/** Client prep on one client: `?project=<granted project uid>`. */
export const clientPrepHref = (projectUid) => (projectUid
  ? `/research/client-prep?project=${encodeURIComponent(projectUid)}`
  : '/research/client-prep');
/**
 * Ask history. A history row carries no session uid, and the read's top-level
 * session can be a newer thread than the question shown, so no thread link is
 * claimed: Continue opens the history, where the question is listed.
 */
export const ASK_HISTORY_HREF = '/research/ask?view=all';
/** Ask's Saved tab. */
export const ASK_SAVED_HREF = '/research/ask?view=saved';
/** Library, with its upload in focus. */
export const LIBRARY_UPLOAD_HREF = '/research/library?upload=1';

const ASK_VIEWS = new Set(['session', 'all', 'saved', 'discarded', 'cleared']);
const param = (search, key) => {
  try { return new URLSearchParams(String(search || '').replace(/^\?/, '')).get(key); } catch { return null; }
};
/** The Ask view a URL names, or null. Only a view Ask has. */
export function askViewFrom(search) {
  const v = param(search, 'view');
  return v && ASK_VIEWS.has(v) ? v : null;
}
/** The client a URL names for Client prep, or null. A uid is never longer than 64 characters. */
export function clientPrepProjectFrom(search) {
  const v = param(search, 'project');
  return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}
/** Whether a URL asks Library to put its upload in focus. */
export const libraryUploadFrom = (search) => param(search, 'upload') === '1';

// ── Card states ─────────────────────────────────────────────────────────────

/** How an Ask answer ended, in the canvas's three words. A failed Ask is never "No passage to cite". */
export function askOutcome(reason) {
  if (reason === 'answered') return { word: 'Answered', why: 'Answered from your library', tone: 'ok' };
  if (reason === 'no_source') return { word: 'No passage to cite', why: 'Ask found no passage in your library to cite', tone: 'none' };
  if (reason === 'model_unavailable' || reason === 'retrieval_unavailable') {
    return { word: 'Ask could not run', why: 'The model or the search was unavailable. This is not “no passage found”.', tone: 'failed' };
  }
  return { word: 'Not recorded', why: 'How this question ended is not recorded.', tone: 'none' };
}

/** Continue: the newest question in the history (`GET /api/research/ask/sessions?scope=all`). */
export function continueCard(payload) {
  const newest = Array.isArray(payload?.items) ? payload.items[0] : null;
  if (!newest) return { state: 'empty' };
  return { state: 'ready', question: newest.question || '', at: newest.created_at || null, outcome: askOutcome(newest.reason) };
}

/** Saved answers: the all-time count and the three most recently asked (`?scope=saved`). */
export function savedCard(payload) {
  const total = payload?.totals?.saved;
  const items = (Array.isArray(payload?.items) ? payload.items : []).slice(0, 3)
    .map((i) => ({ uid: i.uid, question: i.question || '', asked: i.created_at || null }));
  if (!Number.isSafeInteger(total)) {
    // The scope's total is its own aggregate; without it the count is not known, never 0.
    return items.length ? { state: 'ready', total: null, items } : { state: 'empty' };
  }
  if (total === 0) return { state: 'empty', total: 0 };
  return { state: 'ready', total, items };
}

const SCOPES = [['scope_project', 'Project record'], ['scope_data_room', 'Data room'], ['scope_sessions', 'Other sessions']];

/**
 * Clients open to you (advisor): one row per grant (`GET /api/advisor-grants/shared/list`).
 * The list answers 200 with no rows and "Only an advisor holds client grants" when the
 * Advisor licence has lapsed: that is Refused, not an empty client list.
 */
export function clientsCard(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (!items.length && /only an advisor/i.test(String(payload?.detail || ''))) return { state: 'lapsed' };
  if (!items.length) return { state: 'empty' };
  return {
    state: 'ready',
    rows: items.map((g) => ({
      grant: g.grant_uid,
      project: g.project_uid,
      name: g.project_name || null,
      scopes: SCOPES.map(([key, label]) => ({ label, open: g[key] === true })),
      withheld: g.scope_data_room !== true && g.scope_sessions !== true,
      until: g.expires_at || null,
      opened: g.created_at || null,
    })),
  };
}

/**
 * Open items across clients (#9885, `GET /api/research/brief-notes/open-counts`).
 * A failed read is `unreadable`, never 0 and never "no client". A client the
 * count did not name is `null` (not counted), never 0.
 */
export function openCounts(payload) {
  if (!payload || !Array.isArray(payload.clients) || !Number.isSafeInteger(payload.total)) return { state: 'unreadable' };
  const byProject = new Map(payload.clients.filter((c) => c && Number.isSafeInteger(c.open)).map((c) => [c.project, c.open]));
  return { state: 'ready', total: payload.total, of: (project) => (byProject.has(project) ? byProject.get(project) : null) };
}

const newestFirst = (key) => (a, b) => String(b?.[key] || '').localeCompare(String(a?.[key] || ''));

/** Library: answerable and not answerable (D4610's `in_ask`), and the three newest. */
export function libraryCard(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  if (!items.length) return { state: 'empty' };
  const count = (n) => (Number.isSafeInteger(n) ? n : null);
  return {
    state: 'ready',
    answerable: count(payload.answerable),
    notAnswerable: count(payload.not_answerable),
    fromClients: count(payload.from_clients),
    docs: [...items].sort(newestFirst('created_at')).slice(0, 3).map((d) => ({
      uid: d.uid,
      title: d.title || 'Untitled document',
      client: d.source === 'client',
      // `source_label` is the route's "From [Venture]"; a client file is read-only and never in Ask.
      from: d.source === 'client' ? (d.source_label || 'From client') : null,
      added: d.created_at || null,
      indexState: d.index_state || null,
      inAsk: d.source === 'client' ? false : d.in_ask === true,
    })),
  };
}

/** The stored readings count (`GET /api/research/market-readings/summary`), or `unreadable`. */
export function storedReadings(summary) {
  const n = summary?.summary?.readings;
  return Number.isSafeInteger(n) ? { state: 'ready', n } : { state: 'unreadable' };
}

/**
 * Market readings: the three newest stored readings (the newest per service
 * line, `GET /api/research/market-readings`) and the first catalogued line with
 * none ("No reading yet"). The stored count is its own read (`storedReadings`),
 * so a failed count is Unreadable beside readings that did load.
 *
 * The list leaves out a reading whose service line was archived, so an empty
 * list is not "none recorded": only the stored count can say that
 * (`readingsAbsence`).
 */
export function readingsCard(list) {
  const items = Array.isArray(list?.items) ? list.items : [];
  const read = items.filter((r) => r && r.uid);
  const noReading = items.find((r) => r && !r.uid && r.offering_uid) || null;
  if (!read.length && !noReading) return { state: 'empty' };
  return {
    state: 'ready',
    rows: [...read].sort(newestFirst('ran_at')).slice(0, 3).map((r) => ({
      uid: r.uid, metric: r.metric || 'Untitled reading', low: r.range_low_cents, high: r.range_high_cents,
      comparables: Number.isSafeInteger(r.comparable_count) ? r.comparable_count : null, ran: r.ran_at || null,
    })),
    noReading: noReading ? { metric: noReading.metric || 'A service line' } : null,
  };
}

/**
 * What an empty readings list means, from the stored count: `none` (a measured
 * 0), `retired` (`n` stored, none on a current service line), or the count's
 * own `loading` / `unreadable`, which claims nothing.
 */
export function readingsAbsence(stored) {
  if (stored?.state !== 'ready') return { state: stored?.state === 'loading' ? 'loading' : 'unreadable' };
  return stored.n > 0 ? { state: 'retired', n: stored.n } : { state: 'none' };
}

const STATUS_WORD = { complete: 'Complete', running: 'Running', pending: 'Running', queued: 'Running', failed: 'Failed', error: 'Failed' };

/**
 * An analysis's recorded subject, by the Worker's own states (`SubjectState` in `routes/competitors.ts`). A subject
 * that was withdrawn or left the directory has no name to serve, but it was recorded: never "No subject recorded".
 */
function subjectOf(a) {
  if (a.subject_name) return { name: a.subject_name };
  if (a.subject_state === 'withdrawn') return { gone: 'Subject withdrawn from the directory' };
  if (a.subject_state === 'removed') return { gone: 'Subject no longer in the directory' };
  return { unreadable: true };
}

/** Companies (advisor only): the advisor's own analyses, the three most recently updated. */
export function companiesCard(payload) {
  const items = Array.isArray(payload?.analyses) ? payload.analyses : [];
  if (!items.length) return { state: 'empty' };
  return {
    state: 'ready',
    rows: [...items].sort(newestFirst('updated_at')).slice(0, 3).map((a) => ({
      id: a.id,
      title: a.title || 'Untitled analysis',
      subject: a.subject_uid ? subjectOf(a) : null,
      status: STATUS_WORD[a.status] || 'Not recorded',
      updated: a.updated_at || null,
    })),
  };
}

// ── Formatting ──────────────────────────────────────────────────────────────

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
const instant = (s) => {
  if (!s) return null;
  const t = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(String(s)) ? String(s) : `${String(s).replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? new Date(t) : null;
};
/** "26 Nov 2026", or null. */
export const dayOf = (s) => { const d = instant(s); return d ? DAY.format(d) : null; };
/** "26 Nov 2026, 17:12 UTC", or null. */
export const whenOf = (s) => { const d = instant(s); return d ? `${DAY.format(d)}, ${TIME.format(d)} UTC` : null; };
/** "$4,500" from whole cents, or null. */
export const money = (cents) => (Number.isSafeInteger(cents)
  ? `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: cents % 100 ? 2 : 0, minimumFractionDigits: cents % 100 ? 2 : 0 })}`
  : null);
