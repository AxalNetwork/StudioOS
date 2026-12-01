// D5585 part 23 (#5585, #8608): the release administration page's model — HQ › Platform › Releases, boards WG-21 and
// WG-22 of the "WorkGraph Release Administration and Review" canvas (D5580-p7). Pure functions over what the release
// routes answer, so the page and its test read the same rules. No sample content: every value is the Worker's.

export const BASE_PATH = '/admin/platform/releases';

/** The four tabs (owner answer A, 2026-11-29: Distribution is its own tab). `built` is false for a later slice's tab. */
export const TABS = Object.freeze([
  { key: 'lines', label: 'Lines', path: BASE_PATH, built: true },
  { key: 'outbox', label: 'Outbox', path: `${BASE_PATH}/outbox`, built: false },
  { key: 'authorities', label: 'Authorities', path: `${BASE_PATH}/authorities`, built: false },
  { key: 'distribution', label: 'Distribution', path: `${BASE_PATH}/distribution`, built: false },
]);

/** The audiences, as the service names them, with the canvas's glyph and word (never colour alone). */
export const AUDIENCES = Object.freeze([
  { key: 'internal', label: 'Internal', glyph: '▤' },
  { key: 'investors', label: 'Investors', glyph: '◈' },
  { key: 'partners', label: 'Partners', glyph: '⇄' },
  { key: 'public', label: 'Public', glyph: '◎' },
]);
export const audienceOf = (key) => AUDIENCES.find((a) => a.key === key) || { key, label: String(key || 'Not recorded'), glyph: '?' };

const posInt = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/**
 * The scope the page acts in: the address's `tenant` and `company` when they name a listed scope, else the first listed
 * one, else null (no company has release lines). Every view acts in exactly one tenant and company.
 */
export function scopeFrom(search, scopes) {
  const list = Array.isArray(scopes) ? scopes : [];
  const p = new URLSearchParams(search || '');
  const t = posInt(p.get('tenant')), c = posInt(p.get('company'));
  const hit = t && c ? list.find((s) => s.tenantId === t && s.companyId === c) : null;
  if (hit) return hit;
  if (t && c) return { tenantId: t, companyId: c, companyName: null, companyArchived: false, lines: null, unlisted: true };
  return list[0] || null;
}
export const scopeSearch = (scope) => (scope ? `?tenant=${scope.tenantId}&company=${scope.companyId}` : '');
export const scopeName = (scope) => (scope?.companyName ? scope.companyName : (scope ? `Company ${scope.companyId}` : ''));

/**
 * What a line's row can say from the line list alone: `never` while its pointer names no release, else `published`.
 * Whether a published line is withheld by a takedown is only on the line's own read (WG-22), so the list never guesses.
 */
export const lineStateOf = (line) => (line?.headManifestUid ? 'published' : 'never');
export const LINE_STATES = Object.freeze({
  published: { label: 'Published', glyph: '▶', tone: 'ok' },
  never: { label: 'Never published', glyph: '○', tone: 'muted' },
  serving: { label: 'Serving', glyph: '✓', tone: 'ok' },
  withheld: { label: 'Withheld', glyph: '⊘', tone: 'bad' },
});

/** The summary strip's counts for one company's lines, each counted from the list read. */
export function summaryOf(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const published = list.filter((l) => lineStateOf(l) === 'published').length;
  return { all: list.length, published, never: list.length - published };
}
export const countWords = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What one line serves now, from its read: `serving`, `withheld` (with what withholds it) or `never`. */
export function servingOf(read) {
  if (!read) return null;
  if (read.withheld) return { kind: 'withheld', manifestUid: read.withheld.manifestUid, takedowns: read.withheld.takedowns || [], tombstoned: read.withheld.tombstoned || [] };
  if (read.served) return { kind: 'serving', manifestUid: read.served.manifestUid, digest: read.served.digest, pieces: (read.served.components || []).length };
  return { kind: 'never' };
}

/** The first 8 characters of a digest, for display; the full digest is always copyable beside it. */
export const shortDigest = (d) => (typeof d === 'string' && d ? d.slice(0, 8) : '');

/** A person's name from an answer's `people`, or null when the answer could not name them. */
export const personName = (people, id) => (id != null && people?.[String(id)]?.name) || null;

/** "29 Nov 14:31 UTC" from an ISO instant; '' for none. */
export function stamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${mon} ${hh}:${mm} UTC`;
}

/**
 * A read's state. `off`: release administration is switched off on this deployment (404 `release_admin_off`), its own
 * state, never an empty list. `refused`: not a Super Admin (401/403). `unreadable`: any other failure. `loading`, `read`.
 */
export function readState(read, error) {
  if (error) {
    if (error.status === 404 && error.code === 'release_admin_off') return { kind: 'off' };
    if (error.status === 401 || error.status === 403) return { kind: 'refused', message: error.message || null };
    return { kind: 'unreadable', message: error.message || null };
  }
  if (!read) return { kind: 'loading' };
  return { kind: 'read', read };
}

/** The refusal a write answered: its code, the server's own sentence, and what it carries back (`current`, ids). */
export function refusalOf(error) {
  return {
    code: error?.code || 'unknown',
    message: error?.message || 'The release service refused this request.',
    status: error?.status ?? null,
    current: error?.data?.current ?? null,
    currentHead: error?.data?.current_head ?? null,
  };
}
/** A refusal that means the view is out of date: the sheet offers Reload rather than Try again. */
export const STALE_CODES = Object.freeze(['stale_line_name', 'stale_revision']);
export const isStale = (r) => STALE_CODES.includes(r?.code);

/** One idempotency key per opened sheet, so a retry of the same submission replays rather than acting twice. */
export function newKey(prefix) {
  const rand = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${rand}`.slice(0, 160);
}

/** The name rule the Worker applies (part 16), so the sheet can say so before sending; the Worker still decides. */
export function nameProblem(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (!s) return 'A name needs at least one character that is not a space.';
  if (s.length > 120) return 'A line name is at most 120 characters.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)) return 'A line name cannot hold control or text-direction characters.';
  return null;
}
