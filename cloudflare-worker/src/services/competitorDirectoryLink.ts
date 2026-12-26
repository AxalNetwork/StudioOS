/**
 * D593 — a saved competitor links to its company directory profile when one
 * exists (the C0 board of "Pages · Founder Research Analysis").
 *
 * A competitor row holds what the run or the founder typed: a name, and a
 * domain or URL when one is known. The directory (`research_company_directory`,
 * migration 228) holds a name and a website per company. Nothing joins the two,
 * so the link is worked out on each read, and it is made only when it is
 * unambiguous:
 *
 *   1. by site: the competitor's host equals exactly one directory row's host
 *      (`www.` ignored). Two rows on one host link neither;
 *   2. by name, only when no row matched by site: the competitor's name equals
 *      exactly one directory row's name, ignoring case and spacing.
 *
 * Anything else stays unlinked — a hand-typed name with no profile reads as
 * plain text, which is what the canvas draws. Nothing is written: the link is
 * not stored, so a directory row that changes moves the link with it.
 *
 * D7836 (#7836) replaces that unstored link for every row written from then on.
 * `resolveNames` settles a name once, when the row is written, on the record
 * identity of D7825, and the row stores the uid and how it was resolved.
 * `identityForRead` checks a stored uid against the served rows on each read.
 * The functions above it stay as they are: rows stored before D7836 still use
 * them, and so does the price reader (#7723).
 */
import { REACHABLE_COMPANIES } from './researchCompanyRead';
import { normalizeUrl } from './webFetch';

type CandidateLike = { id?: unknown; name?: unknown; domain?: unknown; url?: unknown };
type DirectoryRow = { uid?: unknown; name?: unknown; website?: unknown };

/** The host of a URL or a bare domain, lower-case and without `www.`; null when there is none. */
export function hostOf(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

/** A name compared without case or repeated spacing; null when blank. */
export function nameKey(value: unknown): string | null {
  const key = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  return key || null;
}

/**
 * Candidate id → directory uid, for every candidate. A candidate the rows do
 * not settle maps to null.
 */
export function matchDirectory(candidates: CandidateLike[], rows: DirectoryRow[]): Map<string, string | null> {
  const byHost = new Map<string, string[]>();
  const byName = new Map<string, string[]>();
  for (const row of rows) {
    const uid = typeof row.uid === 'string' ? row.uid : null;
    if (!uid) continue;
    const host = hostOf(row.website);
    if (host) byHost.set(host, [...(byHost.get(host) || []), uid]);
    const key = nameKey(row.name);
    if (key) byName.set(key, [...(byName.get(key) || []), uid]);
  }
  const out = new Map<string, string | null>();
  for (const c of candidates) {
    const id = String(c.id ?? '');
    const host = hostOf(c.domain) || hostOf(c.url);
    const onHost = host ? byHost.get(host) || [] : [];
    if (onHost.length) {
      out.set(id, onHost.length === 1 ? onHost[0] : null);
      continue;
    }
    const key = nameKey(c.name);
    const named = key ? byName.get(key) || [] : [];
    out.set(id, named.length === 1 ? named[0] : null);
  }
  return out;
}

/**
 * The directory rows that could match these candidates: an exact name, or a
 * website containing one of their hosts (the host test proper is
 * `matchDirectory`'s). Both lists are bound as JSON arrays, never interpolated.
 *
 * D7823 (#7823): the rows come from the served company rows (REACHABLE_COMPANIES), so an excluded or withdrawn
 * record never links and a held one still does, as its profile still opens.
 */
export const DIRECTORY_CANDIDATE_ROWS_SQL = `SELECT uid, name, website FROM ${REACHABLE_COMPANIES} c
  WHERE lower(trim(name)) IN (SELECT value FROM json_each(?))
     OR EXISTS (SELECT 1 FROM json_each(?) AS h WHERE instr(lower(website), h.value) > 0)`;

export type DirectoryLinkRead = { status: 'read' | 'unreadable'; byId: Map<string, string | null> };

/** Reads the directory for these candidates. A failed read links nothing and says so. */
export async function linkCandidatesToDirectory(db: D1Database, candidates: CandidateLike[]): Promise<DirectoryLinkRead> {
  const names = [...new Set(candidates.map((c) => nameKey(c.name)).filter((v): v is string => !!v))];
  const hosts = [...new Set(candidates.map((c) => hostOf(c.domain) || hostOf(c.url)).filter((v): v is string => !!v))];
  if (!names.length && !hosts.length) return { status: 'read', byId: matchDirectory(candidates, []) };
  try {
    const res = await db.prepare(DIRECTORY_CANDIDATE_ROWS_SQL).bind(JSON.stringify(names), JSON.stringify(hosts)).all();
    return { status: 'read', byId: matchDirectory(candidates, (res.results || []) as DirectoryRow[]) };
  } catch {
    return { status: 'unreadable', byId: new Map(candidates.map((c) => [String(c.id ?? ''), null])) };
  }
}

// ---------------------------------------------------------------------------
// D7836: the stored identity
// ---------------------------------------------------------------------------

/** How a stored uid was resolved. `unresolved` is a row that was checked and settles on no one record. */
export type Resolution = 'identifier' | 'reviewed_domain' | 'match_key' | 'name' | 'member' | 'unresolved';
/** Where a stored site came from. Null on a row with no site, and on a row stored before D7836. */
export type SiteOrigin = 'record' | 'reviewed_domain' | 'member';
export type DirectorySite = { host: string; url: string; origin: 'record' | 'reviewed_domain' };
/** `reviewed_hosts` are the record's reviewed domains, without `www.`. */
export type DirectoryRecord = { uid: string; name: string; site: DirectorySite | null; reviewed_hosts: string[] };
export type NameResolution =
  | { state: 'resolved'; how: Exclude<Resolution, 'member' | 'unresolved'>; record: DirectoryRecord }
  | { state: 'ambiguous' | 'none' | 'unreadable' };

type DomainRow = { record_uid: string; host: string; review_state: string };

/**
 * The one site the directory records for a company: a reviewed domain first (the recorded website's own host when that
 * is reviewed), else the recorded website. A host a reviewer rejected is never the site.
 */
function siteFor(website: unknown, domains: DomainRow[]): DirectorySite | null {
  const host = hostOf(website);
  const reviewed = domains.filter((d) => d.review_state === 'reviewed').map((d) => d.host).sort();
  const url = typeof website === 'string' ? normalizeUrl(website) : null;
  if (host && url && reviewed.some((h) => hostOf(h) === host)) return { host, url, origin: 'reviewed_domain' };
  if (reviewed.length) return { host: reviewed[0], url: `https://${reviewed[0]}`, origin: 'reviewed_domain' };
  if (!host || !url || domains.some((d) => d.review_state === 'rejected' && hostOf(d.host) === host)) return null;
  return { host, url, origin: 'record' };
}

const RECORD_ROWS_SQL = `SELECT uid, name, website FROM ${REACHABLE_COMPANIES} c WHERE uid IN (SELECT value FROM json_each(?))`;

/** The served records among `uids`, each with its site. Errors propagate. */
export async function readRecords(db: D1Database, uids: readonly string[]): Promise<Map<string, DirectoryRecord>> {
  const list = JSON.stringify([...new Set(uids)]);
  if (list === '[]') return new Map();
  const [rows, domains] = await Promise.all([
    db.prepare(RECORD_ROWS_SQL).bind(list).all<DirectoryRow>(),
    db.prepare("SELECT record_uid, host, review_state FROM research_record_domains WHERE record_kind = 'company' AND record_uid IN (SELECT value FROM json_each(?))").bind(list).all<DomainRow>(),
  ]);
  const byUid = new Map<string, DomainRow[]>();
  for (const d of domains.results || []) byUid.set(d.record_uid, [...(byUid.get(d.record_uid) || []), d]);
  return new Map((rows.results || []).map((r) => {
    const uid = String(r.uid);
    const own = byUid.get(uid) || [];
    const reviewed_hosts = own.filter((d) => d.review_state === 'reviewed').map((d) => hostOf(d.host)).filter((h): h is string => !!h);
    return [uid, { uid, name: String(r.name || ''), site: siteFor(r.website, own), reviewed_hosts }];
  }));
}

// Both read the served company rows (D7823), so a withdrawn record is never a hit.
const IDENTIFIER_HITS_SQL = `SELECT record_uid AS uid, value AS hit FROM research_record_identifiers WHERE record_kind = 'company' AND upper(value) IN (SELECT upper(value) FROM json_each(?1))
  UNION SELECT uid, uid AS hit FROM ${REACHABLE_COMPANIES} c WHERE uid IN (SELECT value FROM json_each(?1) UNION SELECT lower(value) FROM json_each(?1))`;
const DIRECTORY_NAME_HITS_SQL = `SELECT uid, name AS hit FROM ${REACHABLE_COMPANIES} c WHERE lower(trim(name)) IN (SELECT value FROM json_each(?))`;

/** A name that could be a native identifier or a uid: at least five characters and a digit, with no space. */
const IDENTIFIER_LIKE = /^(?=.*\d)[A-Za-z0-9_.:-]{5,64}$/;

/**
 * Settles each name on one served directory record, or on none. In this order, and the first that finds any record decides:
 *
 *   1. identifier       the name is a record's uid or one of its native identifiers;
 *   2. reviewed_domain  the site the member typed, or a name that is itself a host ("monday.com"), is a record's
 *                       reviewed domain;
 *   3. match_key, name  the name equals a record's match key, or its directory, legal, alias, brand or former name.
 *
 * Two records at the step that decides is ambiguous and settles nothing. A name whose record has a different site from
 * the one the member typed settles nothing either: it is another company of that name. `site` is only ever the
 * member's own; a site a model suggested is no evidence and callers never pass it.
 */
export async function resolveNames(db: D1Database, items: ReadonlyArray<{ name: string; site?: string | null }>): Promise<NameResolution[]> {
  const asked = items.map((i) => {
    const name = i.name.trim();
    const typed = hostOf(i.site);
    return { key: nameKey(name), id: IDENTIFIER_LIKE.test(name) ? name : null, typed, host: typed || (/\s/.test(name) ? null : hostOf(name)) };
  });
  const uniq = (v: Array<string | null>) => JSON.stringify([...new Set(v.filter((x): x is string => !!x))]);
  const keys = uniq(asked.map((a) => a.key));
  if (keys === '[]') return items.map(() => ({ state: 'none' }));
  try {
    const [ids, hosts, names, own] = await Promise.all([
      db.prepare(IDENTIFIER_HITS_SQL)
        .bind(uniq(asked.map((a) => a.id))).all<{ uid: string; hit: string }>(),
      db.prepare("SELECT record_uid AS uid, host AS hit FROM research_record_domains WHERE record_kind = 'company' AND review_state = 'reviewed' AND host IN (SELECT value FROM json_each(?1) UNION SELECT 'www.' || value FROM json_each(?1))")
        .bind(uniq(asked.map((a) => a.host))).all<{ uid: string; hit: string }>(),
      db.prepare("SELECT record_uid AS uid, name AS hit, name_type FROM research_record_names WHERE record_kind = 'company' AND lower(trim(name)) IN (SELECT value FROM json_each(?))")
        .bind(keys).all<{ uid: string; hit: string; name_type: string }>(),
      db.prepare(DIRECTORY_NAME_HITS_SQL)
        .bind(keys).all<{ uid: string; hit: string }>(),
    ]);
    const index = (rows: Array<{ uid: string; hit: string }>, key: (v: string) => string | null) => {
      const out = new Map<string, Set<string>>();
      for (const r of rows) {
        const k = key(r.hit);
        if (k) out.set(k, (out.get(k) || new Set()).add(r.uid));
      }
      return out;
    };
    const byId = index(ids.results || [], (v) => v.toUpperCase());
    const byHost = index(hosts.results || [], hostOf);
    const byKey = index((names.results || []).filter((r) => r.name_type === 'match_key'), nameKey);
    const byName = index([...(names.results || []).filter((r) => r.name_type !== 'match_key'), ...(own.results || [])], nameKey);
    const every = [byId, byHost, byKey, byName].flatMap((m) => [...m.values()].flatMap((s) => [...s]));
    const records = await readRecords(db, every);
    return asked.map((a): NameResolution => {
      const served = (s: Set<string> | undefined) => [...(s || [])].filter((uid) => records.has(uid));
      const steps: Array<[Exclude<Resolution, 'member' | 'unresolved'>, string[]]> = [
        ['identifier', served(a.id ? byId.get(a.id.toUpperCase()) : undefined)],
        ['reviewed_domain', served(a.host ? byHost.get(a.host) : undefined)],
      ];
      for (const [how, found] of steps) {
        if (found.length > 1) return { state: 'ambiguous' };
        if (found.length) return { state: 'resolved', how, record: records.get(found[0])! };
      }
      // A match key and a name are one step: a key on one record and the same name on another is ambiguous.
      const keyed = served(a.key ? byKey.get(a.key) : undefined);
      const named = [...new Set([...keyed, ...served(a.key ? byName.get(a.key) : undefined)])];
      if (named.length > 1) return { state: 'ambiguous' };
      if (!named.length) return { state: 'none' };
      const record = records.get(named[0])!;
      if (a.typed && record.site && record.site.host !== a.typed) return { state: 'none' };
      return { state: 'resolved', how: keyed.length ? 'match_key' : 'name', record };
    });
  } catch {
    return items.map(() => ({ state: 'unreadable' }));
  }
}

/** What a read says about a row's directory record. */
export type DirectoryState = 'linked' | 'matched_on_read' | 'none' | 'no_longer_available' | 'unreadable';
type RowIdentity = { directory_uid: string | null; directory_state: DirectoryState; site_origin: unknown; site_state: 'verified' | 'not_verified' | null };
type IdentityRow = Record<string, unknown> & CandidateLike;

/**
 * Adds a row's identity to a read of it: `directory_uid` (null unless the record is served now), `directory_state`,
 * `directory_resolution`, `site_origin` and `site_state` ('verified' only when the row's site is a reviewed domain of
 * its record, else 'not_verified', null with no site).
 *
 * A row stored before D7836 (no `directory_resolution`) is matched on this read, as D593 does. A stored uid whose
 * record is no longer served reads `no_longer_available`, and the site that came from the record goes with it. The row
 * may already carry a `directory_state`: a saved version holds the answer of its day, and its uid is checked again.
 */
export async function identityForRead<T extends IdentityRow>(db: D1Database, rows: T[]): Promise<{ status: 'read' | 'unreadable'; rows: Array<T & RowIdentity> }> {
  const isLegacy = (r: T) => r.directory_state === undefined && r.directory_resolution == null && r.directory_uid == null;
  const legacy = rows.filter(isLegacy);
  const matched = await linkCandidatesToDirectory(db, legacy);
  const uidOf = (r: T): string | null => (isLegacy(r) ? matched.byId.get(String(r.id ?? '')) ?? null : typeof r.directory_uid === 'string' && r.directory_uid ? r.directory_uid : null);
  let status = matched.status;
  let served = new Map<string, DirectoryRecord>();
  let read = true;
  try {
    served = await readRecords(db, rows.map(uidOf).filter((u): u is string => !!u));
  } catch {
    read = false;
    status = 'unreadable';
  }
  return {
    status,
    rows: rows.map((r) => {
      const uid = uidOf(r);
      const legacyRow = isLegacy(r);
      const fromRecord = r.site_origin === 'record' || r.site_origin === 'reviewed_domain';
      const record = uid && read ? served.get(uid) : undefined;
      const here = !!record;
      let state: DirectoryState;
      if (!uid) state = legacyRow && matched.status === 'unreadable' ? 'unreadable' : (r.directory_state as DirectoryState | undefined) ?? 'none';
      else if (!read) state = 'unreadable';
      else if (!here) state = 'no_longer_available';
      else state = legacyRow || r.directory_state === 'matched_on_read' || r.directory_resolution == null ? 'matched_on_read' : 'linked';
      const gone = fromRecord && state !== 'linked' && state !== 'matched_on_read';
      const site = gone ? { domain: null, url: null } : { domain: r.domain ?? null, url: r.url ?? null };
      const host = hostOf(site.domain) || hostOf(site.url);
      return {
        ...r, ...('domain' in r || 'url' in r ? site : {}),
        directory_uid: here ? uid : null,
        directory_state: state,
        directory_resolution: r.directory_resolution ?? null,
        site_origin: r.site_origin ?? null,
        site_state: !host ? null : record?.reviewed_hosts.includes(host) ? 'verified' : 'not_verified',
      };
    }),
  };
}
