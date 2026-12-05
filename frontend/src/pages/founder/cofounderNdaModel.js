/**
 * D9801 (#9801, split from #9089): the words and choices behind a co-founder connection's mutual NDA (Team › Co-founders, canvas
 * TMN00–TMN09). Pure, so every state is a test of a function. The drawer, the connection cards and the close
 * dialog read their words here; the reads and writes are `cofounderNdaApi` (`frontend/src/lib/api/cofounderNda.js`).
 */

/** The stored title is "Co-founder Mutual Non-Disclosure Agreement — <uid>"; the drawer shows it without the uid. */
export const NDA_TITLE = 'Co-founder Mutual Non-Disclosure Agreement';
export function ndaTitle(title) {
  const t = String(title || '').replace(/\s+—\s+\S+\s*$/, '').trim();
  return t || NDA_TITLE;
}

export const PLAIN = 'This NDA protects what you share with each other while you decide whether to start a company together. You each sign your own copy. Their email is shared only once you have both signed.';
export const SIGN_WHY = 'Tick the box and type your name to sign.';
export const NAME_MAX = 200;
export const REASON_MAX = 200;

/** The viewer's relation to a connection: a party signs and closes; an admin who is not a party only reads. */
export function viewerOf(conn, { admin = false, party = true } = {}) {
  if (!conn) return { party: false, readOnly: true };
  return { party: !!party, readOnly: !party && !!admin };
}

/**
 * Whether the viewer is one of the connection's two founders: true, false, or null when that cannot be told.
 * The Worker's `i_am_party` decides when the reply carries it (#9802). Until then: a viewer who is not an admin is
 * always a party (`loadConnectionOr403` refuses anyone else), and an admin is a party only when the connection is in
 * their own `GET /cofounder/connections` list, which holds only their own rows. `listed` is that list's uids, or
 * null when it could not be read; then an admin's relation is unknown and the drawer stays read only.
 */
export function partyOf(conn, { admin = false, listed = null } = {}) {
  if (!conn) return null;
  if (typeof conn.i_am_party === 'boolean') return conn.i_am_party;
  if (!admin) return true;
  if (!Array.isArray(listed)) return null;
  return listed.includes(conn.uid);
}

/** Which founder's copy an admin who is not a party reads (`?party=a|b`, D4570-p17); B unless `a` is asked for. */
export function partyParam(v) {
  return String(v || '').toLowerCase() === 'a' ? 'a' : 'b';
}

/**
 * The close line on a closed connection. `closed_at` and `closed_reason` come with #9802; a reply without the
 * field has not recorded it, which is not the same as a close with no reason given.
 */
export function closedLine(conn) {
  const has = (k) => !!conn && Object.prototype.hasOwnProperty.call(conn, k);
  const when = has('closed_at') ? (longDay(conn.closed_at) || 'date not recorded') : 'date not recorded';
  const why = has('closed_reason') ? (conn.closed_reason ? conn.closed_reason : 'no reason given') : 'reason not recorded';
  return `Closed · ${when} · ${why}`;
}

/**
 * What a connection card offers. A party who has not signed an open NDA gets the primary "Read and sign the NDA";
 * once they have signed, "View your signed NDA"; with both signed, "View signed NDA"; a closed connection's
 * copy is "View NDA" unless both had signed. Close sits in the card's menu for a party whose connection is open.
 */
export function cardActions(conn, { party = true } = {}) {
  const open = conn?.status !== 'closed';
  const mine = !!conn?.i_signed_at;
  const both = mine && !!conn?.they_signed_at;
  let nda;
  if (open && party && !mine) nda = { key: 'sign', label: 'Read and sign the NDA', primary: true };
  else if (both) nda = { key: 'view', label: 'View signed NDA', primary: false };
  else if (open && mine) nda = { key: 'view', label: 'View your signed NDA', primary: false };
  else nda = { key: 'view', label: 'View NDA', primary: false };
  return { nda, canClose: open && !!party, active: conn?.status === 'active' };
}

/** Whether the sign button is on: the box ticked and a name of 1 to 200 characters typed. */
export function signReady(ticked, name) {
  const n = String(name || '').trim();
  return !!ticked && n.length > 0 && n.length <= NAME_MAX;
}

/** A failed sign, in the canvas's words (TMN06E–G). `field` names the control the message is tied to; `sent` is the body that was posted. */
export function signFailure(e, sent = { accepted: true }) {
  const status = e?.status;
  const code = e?.code || e?.data?.error || null;
  const detail = String(e?.data?.detail || e?.message || '');
  if (code === 'connection_closed') return { kind: 'closed', field: null, text: 'This connection is closed, so its NDA can no longer be signed. The NDA stays readable.' };
  if (code === 'not_a_party' || (status === 403 && /party/i.test(detail))) return { kind: 'not_party', field: null, text: 'Only the two founders in this connection can sign its NDA. Nothing was signed.' };
  // The Worker's two 400s carry no code (cofounder.ts checks `accepted`, then the name), so the
  // request that was sent decides which: unticked → the tick; ticked → the name (D258: no text match).
  if (status === 400 && !code) return sent?.accepted === false
    ? { kind: 'tick', field: 'tick', text: 'Tick the box to accept the NDA before you sign.' }
    : { kind: 'name', field: 'name', text: 'Type your full name (up to 200 characters).' };
  return { kind: 'failed', field: null, text: 'We could not record your signature. Nothing was signed. Try again.' };
}

/** A failed read of one connection or its NDA (TMN06D, G, I). A 404 on the NDA is the copy still being prepared. */
export function readFailure(e, what = 'connection') {
  const status = e?.status;
  const detail = String(e?.data?.detail || e?.message || '');
  if (status === 403 && /founder accounts/i.test(detail)) return { kind: 'no_licence', text: 'Co-founder matching is for founder accounts. This account holds no founder licence, so nothing is shown here.' };
  if (status === 403) return { kind: 'not_party', text: 'This connection is between two other founders. No names, no status and no NDA text are shown.' };
  if (what === 'nda' && status === 404) return { kind: 'preparing', text: 'This NDA is still being prepared. Try again in a moment.' };
  if (status === 404) return { kind: 'missing', text: 'This connection was not found. It may have been removed.' };
  return what === 'nda'
    ? { kind: 'unavailable', text: 'We could not open this NDA. The card and who has signed stay as they were. Nothing was signed.' }
    : { kind: 'unavailable', text: 'We could not load this connection. Nothing was signed.' };
}

/** The reason the close dialog sends: trimmed, at most 200 characters, and nothing when it is empty. */
export function closeReason(text) {
  return String(text || '').trim().slice(0, REASON_MAX);
}

const parseDay = (v) => {
  if (!v) return null;
  const s = String(v);
  const d = new Date(s.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? null : d;
};
/** "26 Nov 2026", read in UTC as the Worker writes it; null when the value is missing or unreadable. */
export function longDay(v) {
  const d = parseDay(v);
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null;
}

/** Whether this viewer may open the Co-founder Agreement: `labRoles(['admin'])` admits admins and Lab members (App.jsx). */
export function canOpenAgreement(user) {
  return String(user?.role || '').toLowerCase() === 'admin' || Number(user?.spinout_lab_active) === 1;
}

export function isAdmin(user) {
  return String(user?.role || '').toLowerCase() === 'admin';
}

/** The projects of the active company the founder can invite into, from `accountCompaniesApi.projects()`. */
export function projectsOf(read, companyUid) {
  const list = Array.isArray(read?.projects) ? read.projects : [];
  return list.filter((p) => p && p.id != null && (!companyUid || p.company_uid === companyUid));
}

/** Where Invite sends a founder: the project's Team with the invite sheet open on this connection. */
export function invitePath(projectId, connectionUid) {
  return `/projects/${encodeURIComponent(projectId)}/settings/team?invite=match&connection=${encodeURIComponent(connectionUid)}`;
}

/** The address that opens one connection's NDA on Team › Co-founders. */
export function connectionPath(uid) {
  return `/build/team?tab=cofounders&connection=${encodeURIComponent(uid)}`;
}

const titleCase = (s) => s.toLowerCase().replace(/(^|\s)(\S)/, (m) => m.toUpperCase());
/**
 * The NDA body (plain text, `renderNda` in cofounder.ts) as sections for the reader: a numbered clause becomes
 * a heading and its text ("1. PURPOSE. The Parties…" → "1. Purpose"); other paragraphs stay as written, and the
 * Signed and Date lines keep their line breaks.
 */
export function ndaSections(body) {
  const paras = String(body || '').replace(/\r\n/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return paras.map((p) => {
    if (/^Signed:/m.test(p)) return { heading: null, text: p.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).join('\n'), lines: true };
    const flat = p.replace(/\s*\n\s*/g, ' ');
    const m = /^(\d+)\.\s+([A-Z][A-Z ;,'’-]+)\.\s+(.*)$/.exec(flat);
    if (m) return { heading: `${m[1]}. ${titleCase(m[2].trim())}`, text: m[3], lines: false };
    return { heading: null, text: flat, lines: false };
  });
}
