/**
 * D7831 (#7831): the Companies export's fixture pack. A synthetic directory, the accounts, and the expected answers for
 * the four questions every export test asks, so the contract test today and the export route's test once #7830 lands
 * read the same world. It imports no router and no route service: a test hands it a Hono app (or any `fetch`), so the
 * pack never touches `routes/research.ts`, which other PRs hold (#9887, #10100, #10133).
 *
 *   directory      41 listed records with deliberate ties (case-only name twins, equal names, no founded year, funding
 *                  in two currencies and none, a leading "=") and seven under review: three held, two withdrawn, two
 *                  excluded. Every reviewed record is named "Sample Co A", so a name filter finds it if a read leaks.
 *   all matches    `FILTER_CASES`: a list query, the predicate it means over `LISTED`, and #7830's criterion names, so
 *                  "every match of the current criteria" has one expected set per case.
 *   selected ids   `SELECTIONS` and `partitionSelection`: what a selection writes (listed and held, in selection order,
 *                  each once) and what it counts as left out (withdrawn, excluded, missing, repeated).
 *   traversal      `walk` reads every page of one query and fails if `total` moves between pages; `walkWithChange`
 *                  does the same with a review placed between two pages, to show why the export reads its rows in one
 *                  statement and never by offset.
 *   cap            `sizedWorld(n)` builds a directory of exactly n listed records, and `capCases(cap)` gives cap - 1,
 *                  cap and cap + 1, so the cap is tested at its edge.
 *   changed        `review`, `unreview` and `insertBehindSummary` change what is visible after the world is built:
 *     visibility   a review added or lifted, and a row added with no marker moved (#7829's stored summary does not see
 *                  it until the admin recompute, so the export counts its own rows).
 *
 * Nothing here is a real company, person or address. Uids start with `exp-`; hosts are `example` and `example.test`.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { toSafeCsv } from '../src/services/csv.ts';

export const SECRET = 'unit-company-export-contract-7831-0123';

export const ACCOUNTS: Record<string, { id: number; role: string }> = {
  admin: { id: 931, role: 'admin' },
  Founder: { id: 932, role: 'founder' },
  'no licence': { id: 933, role: 'exploring' },
};

export type Rec = {
  uid: string; name: string; country: string | null; founded: number | null; funding: number | null; currency: string | null;
};
export type ReviewState = 'held' | 'withdrawn' | 'excluded';

/** The listed records of the standard world. Ties on purpose; see the header. */
export function listedRecords(): Rec[] {
  const out: Rec[] = [];
  for (let i = 0; i < 35; i++) {
    const n = String(i).padStart(2, '0');
    out.push({
      uid: `exp-l${n}`,
      name: `Sample Co ${String.fromCharCode(65 + (i % 9))}`, // nine names shared four times over
      country: i % 3 === 0 ? 'Germany' : i % 3 === 1 ? 'France' : null,
      founded: i % 4 === 0 ? null : 2000 + (i % 5),
      funding: i % 5 === 0 ? null : (i % 6) * 1_000_000,
      currency: i % 5 === 0 ? null : i % 2 ? 'USD' : 'EUR',
    });
  }
  out.push({ uid: 'exp-l35', name: 'alpha twin', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l36', name: 'Alpha Twin', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l37', name: 'ALPHA TWIN', country: 'Germany', founded: 2010, funding: null, currency: null });
  out.push({ uid: 'exp-l38', name: '=Formula Start', country: null, founded: null, funding: null, currency: null });
  out.push({ uid: 'exp-l39', name: 'Zeta', country: 'France', founded: 1999, funding: 5, currency: 'USD' });
  out.push({ uid: 'exp-l40', name: 'Zeta', country: 'France', founded: 1999, funding: 5, currency: 'USD' });
  return out;
}

export const REVIEWED: Record<string, ReviewState> = {
  'exp-h0': 'held', 'exp-h1': 'held', 'exp-h2': 'held',
  'exp-w0': 'withdrawn', 'exp-w1': 'withdrawn',
  'exp-x0': 'excluded', 'exp-x1': 'excluded',
};
export const REASON: Record<ReviewState, string> = { held: 'quality_hold', withdrawn: 'source_withdrawn', excluded: 'out_of_scope' };
export const LISTED = listedRecords();
export const LISTED_UIDS = new Set(LISTED.map((r) => r.uid));
/** A uid that exists nowhere. */
export const MISSING = 'exp-missing';

const INSERT_COMPANY = `INSERT INTO research_company_directory
    (uid, name, website, country, founded_year, sector, funding_total, funding_currency, source_name, source_url, as_of)
    VALUES (?, ?, ?, ?, ?, 'robotics', ?, ?, 'Synthetic Registry A', 'https://example.test/source', '2026-09-30')`;
// As `applyReviews` writes (D7819): one row per uid, replaced in place; the ledger refuses a DELETE.
const INSERT_REVIEW = `INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on)
    VALUES (?, ?, ?, 931, '2026-11-20')
    ON CONFLICT(uid) DO UPDATE SET status = excluded.status, reason_code = excluded.reason_code`;

export type World = {
  /** The Worker env: `DB` over the in-memory database, the JWT secret, development. */
  env: any;
  db: DatabaseSync;
  /** The uids currently listed (counted): the expected rows of an unfiltered export. */
  listed: () => Set<string>;
  /** Place a review on a uid (a listed one stops being listed; held stays readable by uid). */
  review: (uid: string, state: ReviewState) => void;
  /** Lift a uid's review by admitting it (status 'admitted', reason 'verified'), so it is listed again. */
  unreview: (uid: string) => void;
  /** Insert a listed record directly, as a batch import would: no review history, mapping or ledger row moves. */
  insertBehindSummary: (rec: Rec) => void;
  /** Delete a directory row, as a re-import that drops it would (its review, if any, stays: D7819). */
  remove: (uid: string) => void;
};

function build(listed: Rec[], reviewed: Record<string, ReviewState>): World {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory');
  const user = db.prepare('INSERT INTO users (id, email, name, role, spinout_lab_active) VALUES (?, ?, ?, ?, 0)');
  for (const [who, a] of Object.entries(ACCOUNTS)) user.run(a.id, `a${a.id}@example.test`, `Sample ${who}`, a.role);
  const add = db.prepare(INSERT_COMPANY);
  const put = (r: Rec) => add.run(r.uid, r.name, `https://${r.uid}.example`, r.country, r.founded, r.funding, r.currency);
  for (const r of listed) put(r);
  // Records under review share a name with listed ones, so a filter on the name would find them if the list leaked.
  for (const u of Object.keys(reviewed)) add.run(u, 'Sample Co A', `https://${u}.example`, 'Germany', 2001, 1_000_000, 'USD');
  const rev = db.prepare(INSERT_REVIEW);
  for (const [u, s] of Object.entries(reviewed)) rev.run(u, s, REASON[s]);

  const state = new Map<string, ReviewState>(Object.entries(reviewed));
  const all = new Set<string>([...listed.map((r) => r.uid), ...Object.keys(reviewed)]);
  return {
    env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' },
    db,
    listed: () => new Set([...all].filter((u) => !state.has(u))),
    review(uid, s) {
      db.prepare(INSERT_REVIEW).run(uid, s, REASON[s]);
      state.set(uid, s);
    },
    unreview(uid) {
      db.prepare(INSERT_REVIEW).run(uid, 'admitted', 'verified');
      state.delete(uid);
    },
    insertBehindSummary(rec) {
      put(rec);
      all.add(rec.uid);
    },
    remove(uid) {
      db.prepare('DELETE FROM research_company_directory WHERE uid = ?').run(uid);
      all.delete(uid);
    },
  };
}

/** The standard world: `LISTED` plus `REVIEWED`. */
export function exportWorld(): World {
  return build(LISTED, REVIEWED);
}

/** A world of exactly `n` listed records (uids `exp-c00000`...) plus the standard reviewed ones, for the cap's edge. */
export function sizedWorld(n: number): World {
  const recs: Rec[] = Array.from({ length: n }, (_, i) => ({
    uid: `exp-c${String(i).padStart(5, '0')}`, name: `Sample Co ${String.fromCharCode(65 + (i % 26))}`,
    country: i % 2 ? 'France' : 'Germany', founded: 2000 + (i % 20), funding: null, currency: null,
  }));
  return build(recs, REVIEWED);
}

/** The sizes either side of a cap, with whether an export of that many rows is allowed. */
export function capCases(cap: number): Array<{ rows: number; allowed: boolean }> {
  return [{ rows: cap - 1, allowed: true }, { rows: cap, allowed: true }, { rows: cap + 1, allowed: false }];
}

export async function bearer(who: string): Promise<string> {
  const a = ACCOUNTS[who];
  return new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
}

export type Reply = { status: number; headers: Headers; text: string; body: any };
export type Caller = (env: any, path: string, who: string) => Promise<Reply>;

/** A caller over any app with a `fetch(request, env, ctx)`; the test brings the app, so this module imports no router. */
export function caller(app: { fetch: (req: Request, env: any, ctx: any) => Response | Promise<Response> }): Caller {
  return async (env, path, who) => {
    const res = await app.fetch(new Request(`http://t${path}`, { headers: { Authorization: `Bearer ${await bearer(who)}` } }),
      env, { waitUntil() {}, passThroughOnException() {} });
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    return { status: res.status, headers: res.headers, text, body };
  };
}

export const DIRECTORY = '/api/research/company-directory';

/**
 * The list queries an export takes as its criteria, each with what it means over `LISTED`. `criteria` names the
 * parameters #7830's builder reads, so its test and the export's can share a case by name.
 */
export const FILTER_CASES: Array<{ query: string; criteria: string[]; keep: (r: Rec) => boolean }> = [
  { query: 'country=Germany', criteria: ['country'], keep: (r) => r.country === 'Germany' },
  { query: 'q=twin', criteria: ['q'], keep: (r) => r.name.toLowerCase().includes('twin') },
  { query: 'founded_from=2002&founded_to=2003', criteria: ['founded_from', 'founded_to'],
    keep: (r) => r.founded != null && r.founded >= 2002 && r.founded <= 2003 },
  { query: 'has=funding', criteria: ['has'], keep: (r) => r.funding != null },
  { query: 'q=sample%20co%20a', criteria: ['q'], keep: (r) => r.name === 'Sample Co A' },
];

export function expectedMatches(keep: (r: Rec) => boolean, recs: Rec[] = LISTED): Set<string> {
  return new Set(recs.filter(keep).map((r) => r.uid));
}

export type Partition = {
  /** Uids written to the file, in selection order, each once: listed and held. */
  written: string[];
  /** Of `written`, the held ones (the file carries their status). */
  held: string[];
  /** Counted as left out, never written. */
  leftOut: { withdrawn: string[]; excluded: string[]; missing: string[]; repeated: string[] };
};

/** What a selection export must write and count, given the review states in force (default: `REVIEWED`). */
export function partitionSelection(uids: string[], reviewed: Record<string, ReviewState> = REVIEWED,
  exists: (uid: string) => boolean = (u) => LISTED_UIDS.has(u) || Object.hasOwn(REVIEWED, u)): Partition {
  const seen = new Set<string>();
  const p: Partition = { written: [], held: [], leftOut: { withdrawn: [], excluded: [], missing: [], repeated: [] } };
  for (const u of uids) {
    if (seen.has(u)) { p.leftOut.repeated.push(u); continue; }
    seen.add(u);
    if (!exists(u)) { p.leftOut.missing.push(u); continue; }
    const s = reviewed[u];
    if (s === 'withdrawn' || s === 'excluded') { p.leftOut[s].push(u); continue; }
    p.written.push(u);
    if (s === 'held') p.held.push(u);
  }
  return p;
}

/** Named selections, from the plain case to every kind of left-out uid at once. */
export const SELECTIONS: Record<string, string[]> = {
  'listed only': ['exp-l05', 'exp-l00', 'exp-l38'],
  'with held': ['exp-l01', 'exp-h0', 'exp-h2'],
  'every kind': ['exp-l10', 'exp-h1', 'exp-w0', 'exp-x1', MISSING, 'exp-l10', 'exp-l39'],
  'nothing writable': ['exp-w1', 'exp-x0', MISSING],
  'empty': [],
};

/** Every page of one list query at `limit`, as an export reading by offset would. Fails if `total` moves. */
export async function walk(call: Caller, env: any, query: string, limit: number, who = 'Founder') {
  const uids: string[] = [];
  let total = -1;
  for (let offset = 0; ; offset += limit) {
    const r = await call(env, `${DIRECTORY}?${query}&limit=${limit}&offset=${offset}`, who);
    assert.equal(r.status, 200, `page at ${offset}: ${r.text}`);
    if (total < 0) total = r.body.total;
    assert.equal(r.body.total, total, 'total does not change between pages');
    uids.push(...r.body.items.map((i: any) => i.uid));
    if (r.body.items.length < limit) break;
  }
  return { uids, total };
}

/**
 * The same walk, with `change` run after page `afterPage` (0-based) and given the uids read so far. Returns the rows and each page's `total`, without
 * asserting, so a test can show what an offset walk does when visibility changes under it.
 */
export async function walkWithChange(call: Caller, env: any, query: string, limit: number, afterPage: number,
  change: (seen: string[]) => void, who = 'Founder') {
  const uids: string[] = [];
  const totals: number[] = [];
  for (let page = 0, offset = 0; ; page++, offset += limit) {
    const r = await call(env, `${DIRECTORY}?${query}&limit=${limit}&offset=${offset}`, who);
    assert.equal(r.status, 200, `page ${page}: ${r.text}`);
    totals.push(r.body.total);
    uids.push(...r.body.items.map((i: any) => i.uid));
    if (page === afterPage) change([...uids]);
    if (r.body.items.length < limit) break;
  }
  return { uids, totals };
}

// ---------------------------------------------------------------------------------------------------------------------
// The file: words, columns and cells. Sources: #7831's body ("Scope words", "Columns", "Unknowns") and the canvas
// `Research Companies Trust and Coverage`, board RCT-03 (`expMenu`).

/** The three scope words (#7831, decided there; RCT-03 draws them). `n` is the count shown before the click. */
export const SCOPE_WORDS = {
  page: (n: number) => `Export this page · ${n} rows`,
  selection: (n: number) => `Export selection · ${n} ${n === 1 ? 'company' : 'companies'}`,
  filtered: (n: number) => `Export filtered companies · ${n} rows`,
} as const;

/** RCT-03's file name for every match: `companies-filtered-183-rows-2026-11-21.csv`. The selection's is not drawn. */
export const filteredFileName = (rows: number, day: string) => `companies-filtered-${rows}-rows-${day}.csv`;

/** An unknown is written in words, never blank (#7831 "Unknowns", RCT-03). */
export const NOT_RECORDED = 'Not recorded';

/**
 * The export's fourteen columns, each with the field that serves it today (`list`: on every list item; `profile`: on
 * the profile item only; `identity`: #7825's identity store; null: not served yet) and who serves the missing ones. #7831 lists twelve with the uid; RCT-03
 * draws Legal name and Website state and no uid. The owner chose both (2026-12-10, answer "2a"): the uid stays so a
 * re-import or a diff can match rows, and the board's two columns are added. The ten the page export already writes
 * (`COMPANY_CSV_HEADER`, D7813) keep its headings and its order, so the three scopes read alike.
 */
export const EXPORT_COLUMNS: Array<{ heading: string; field: string | null; served: 'list' | 'profile' | 'identity' | null; owner?: string }> = [
  { heading: 'Record uid', field: 'uid', served: 'list' },
  { heading: 'Company', field: 'name', served: 'list' },
  // #7825 (landed): `research_record_names` rows with name_type 'legal', each with its source; read through
  // services/researchRecordIdentity.ts. A record with no such row reads "Not recorded", as that read already words it.
  { heading: 'Legal name', field: 'legal_name', served: 'identity', owner: '#7831 (its own read of #7825\'s store); #7833 (S22) joins the same rows for search' },
  { heading: 'Country', field: 'country', served: 'list' },
  { heading: 'Founded', field: 'founded_year', served: 'list' },
  { heading: 'Website', field: 'website', served: 'list' },
  { heading: 'Website state', field: 'website_status', served: 'profile', owner: '#7831 (its own read; derived at researchCompanyDirectory.ts:442)' },
  { heading: 'Sector label', field: 'sector', served: 'list' },
  { heading: 'Tracked market', field: null, served: null, owner: '#7830' },
  { heading: 'Review status', field: 'review_status', served: 'profile', owner: '#7830 (criteria rows) or #7831 (its own read)' },
  { heading: 'Publisher', field: 'source_name', served: 'list' },
  { heading: 'Source link', field: 'source_url', served: 'list' },
  { heading: 'Licence', field: 'source_license', served: 'list' },
  { heading: 'As of', field: 'as_of', served: 'list' },
];

/** Review fields no export row may carry: only the status and its reason are served (D7823). */
export const INTERNAL_REVIEW_FIELDS = ['admin_note', 'proof_url', 'reviewer', 'reviewed_on', 'next_action', 'next_review_on', 'withdrawn_on', 'run_reference'];

/** What a cell must read once written: the value, or `NOT_RECORDED` for null and empty. */
export const expectedCell = (v: unknown) => (v == null || v === '' ? NOT_RECORDED : String(v));

/** RFC 4180 reader (CRLF, LF or bare CR ends a record; quoted fields keep "" and line breaks), for round trips. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && text[i + 1] === '\n') { /* the \n ends the record */ }
    // A bare CR outside quotes ends a record too, as spreadsheet readers take it (services/csv.ts, its header).
    else if (ch === '\n' || ch === '\r') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* --------------------------------------------------------------------------------------------------------------------
 * The reference export: what the route must answer for one request, worked from served rows alone, and a checker that
 * names each way an answer departs from it. The route's own test calls `exportProblems(reply, referenceExport(...))`,
 * so the expectations are written once, here, before the route exists. Response header names follow the landed
 * exports (`X-Export-Rows`, `X-Export-Omitted` in routes/research_observations.ts, D7716); the cap refusal follows
 * routes/admin_accounts.ts (413 `too_many_rows`, a sentence that states the cap). Scope and criteria headers are new.
 * ------------------------------------------------------------------------------------------------------------------ */

/** A row as the export reads it: the list item's fields, plus the profile's review status and website state. */
export type ServedRow = Record<string, unknown> & { uid: string; review_status?: string | null };

export type ExportRequest =
  | { scope: 'selection'; uids: string[]; criteria: string; day: string }
  | { scope: 'all'; criteria: string; day: string; includeHeld?: false };

export const EXPORT_HEADERS = Object.freeze({
  rows: 'X-Export-Rows', omitted: 'X-Export-Omitted', scope: 'X-Export-Scope', criteria: 'X-Export-Criteria',
});

export type ExpectedExport =
  | { refused: { status: number; code: string; cap?: number; matches?: number } }
  | { fileName: string; headers: Record<string, string>; csv: string; uids: string[] };

/** The served rows of the standard world, in list order (name, then uid), each with its review status. */
export function servedRows(recs: Rec[] = LISTED, reviewed: Record<string, ReviewState> = REVIEWED): ServedRow[] {
  const rows: ServedRow[] = recs.map((r, i) => ({
    uid: r.uid, name: r.name, country: r.country, founded_year: r.founded, website: i % 2 ? `https://${r.uid}.example.test` : null,
    website_status: i % 2 ? 'not_verified' : 'not_recorded', sector: i % 3 ? 'Sample sector' : null,
    source_name: 'Sample register', source_url: 'https://register.example.test/list', source_license: 'Sample licence',
    as_of: '2026-09-30', review_status: null,
    // Register imports write a legal name for some records only (#7825's header); the rest read Not recorded.
    legal_name: i % 4 === 1 ? `${r.name} Limited` : null,
  }));
  for (const [uid, state] of Object.entries(reviewed)) {
    rows.push({ uid, name: 'Sample Co A', country: 'Germany', founded_year: 2001, website: null, website_status: 'not_recorded',
      sector: null, source_name: 'Sample register', source_url: 'https://register.example.test/list', source_license: 'Sample licence',
      as_of: '2026-09-30', review_status: state });
  }
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)) || (a.uid < b.uid ? -1 : 1));
}

/** One row's cells in `EXPORT_COLUMNS` order. A column nobody serves yet reads `NOT_RECORDED`. */
export const exportCells = (row: ServedRow) => EXPORT_COLUMNS.map((c) => expectedCell(c.field ? row[c.field] : null));

/** The file names: RCT-03 draws the filtered one; the selection's follows it (not drawn, asked of S09 on #7848). */
export const exportFileName = (scope: 'selection' | 'all', rows: number, day: string) =>
  scope === 'all' ? filteredFileName(rows, day) : `companies-selection-${rows}-rows-${day}.csv`;

/** The sentence over the cap: the cap and the match count, in words a person reads. */
export const overCapSentence = (cap: number, matches: number) =>
  `${matches.toLocaleString('en-US')} companies match, more than the ${cap.toLocaleString('en-US')} an export can hold. Narrow the filters; nothing was exported.`;

/**
 * What the route answers. `rows` are the served rows in list order; `matches(row)` is the list criteria for scope=all.
 * Every match is written except held records (left out by default and counted); withdrawn and excluded records are
 * never served, so a selection naming one counts it as left out with missing and repeated uids.
 */
export function referenceExport(rows: ServedRow[], req: ExportRequest, cap: number, matches: (r: ServedRow) => boolean = () => true): ExpectedExport {
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  let written: ServedRow[]; const omitted: Record<string, number> = {};
  if (req.scope === 'selection') {
    if (!req.uids.length) return { refused: { status: 400, code: 'selection_empty' } };
    if (req.uids.length > cap) return { refused: { status: 413, code: 'too_many_rows', cap, matches: req.uids.length } };
    const reviewed = Object.fromEntries(rows.filter((r) => r.review_status).map((r) => [r.uid, r.review_status as ReviewState]));
    const p = partitionSelection(req.uids, reviewed, (u) => byUid.has(u));
    written = p.written.map((u) => byUid.get(u)!);
    for (const [k, list] of Object.entries(p.leftOut)) if (list.length) omitted[k] = list.length;
  } else {
    const all = rows.filter((r) => r.review_status !== 'withdrawn' && r.review_status !== 'excluded' && matches(r));
    written = all.filter((r) => r.review_status !== 'held');
    // The cap and its sentence use the count the list shows ("Export filtered companies · N rows"), which leaves held out.
    if (written.length > cap) return { refused: { status: 413, code: 'too_many_rows', cap, matches: written.length } };
    const held = all.length - written.length;
    if (held) omitted.held = held;
  }
  const headers = {
    [EXPORT_HEADERS.rows]: String(written.length),
    [EXPORT_HEADERS.omitted]: JSON.stringify(omitted),
    [EXPORT_HEADERS.scope]: req.scope,
    [EXPORT_HEADERS.criteria]: req.criteria,
  };
  return {
    fileName: exportFileName(req.scope, written.length, req.day), headers,
    csv: toSafeCsv(EXPORT_COLUMNS.map((c) => c.heading), written.map(exportCells)), uids: written.map((r) => r.uid),
  };
}

/** A reply as a test sees it: status, the file name from Content-Disposition (or null), headers, body text. */
export type ExportReply = { status: number; fileName: string | null; headers: Record<string, string | null>; text: string };

/** Each way `reply` departs from `want`, in words; empty when it matches. */
export function exportProblems(reply: ExportReply, want: ExpectedExport): string[] {
  const out: string[] = [];
  if ('refused' in want) {
    if (reply.status !== want.refused.status) out.push(`status ${reply.status}, want ${want.refused.status}`);
    if (reply.fileName) out.push('a refusal names a file');
    let body: any = null; try { body = JSON.parse(reply.text); } catch { out.push('a refusal is not JSON: a cut file may have been sent'); }
    if (body && body.error !== want.refused.code) out.push(`code ${body?.error}, want ${want.refused.code}`);
    if (body && want.refused.cap !== undefined) {
      const words = String(body.detail ?? '');
      for (const n of [want.refused.cap, want.refused.matches!]) if (!words.includes(n.toLocaleString('en-US'))) out.push(`the sentence does not state ${n}`);
    }
    if (/Record uid/.test(reply.text)) out.push('a refusal carries rows');
    return out;
  }
  if (reply.status !== 200) out.push(`status ${reply.status}, want 200`);
  if (reply.fileName !== want.fileName) out.push(`file name ${reply.fileName}, want ${want.fileName}`);
  for (const [k, v] of Object.entries(want.headers)) if (reply.headers[k] !== v) out.push(`${k} ${reply.headers[k]}, want ${v}`);
  const got = parseCsv(reply.text); const exp = parseCsv(want.csv);
  if (JSON.stringify(got[0]) !== JSON.stringify(exp[0])) out.push('the header row is not line 1, or its headings differ');
  if (got.length !== exp.length) out.push(`${got.length - 1} rows, want ${exp.length - 1}`);
  const uidAt = EXPORT_COLUMNS.findIndex((c) => c.field === 'uid');
  const statusAt = EXPORT_COLUMNS.findIndex((c) => c.field === 'review_status');
  const wantByUid = new Map(exp.slice(1).map((r) => [r[uidAt], r]));
  for (const row of got.slice(1)) {
    const w = wantByUid.get(row[uidAt]);
    if (!w) { out.push(`${row[uidAt]} is written but should not be`); continue; }
    if (row[statusAt] !== w[statusAt]) out.push(`${row[uidAt]} reads review status "${row[statusAt]}", want "${w[statusAt]}"`);
    else if (JSON.stringify(row) !== JSON.stringify(w)) out.push(`${row[uidAt]}'s cells differ`);
    if (row.some((c) => c === '')) out.push(`${row[uidAt]} has a blank cell`);
  }
  if (JSON.stringify(got.slice(1).map((r) => r[uidAt])) !== JSON.stringify(exp.slice(1).map((r) => r[uidAt])) && got.length === exp.length) {
    out.push('the rows are not in list order');
  }
  return out;
}

/** A reply built from an expectation, for checking the checker; `mutate` breaks one thing on purpose. */
export function replyOf(want: ExpectedExport, mutate: (r: ExportReply) => void = () => {}): ExportReply {
  const r: ExportReply = 'refused' in want
    ? { status: want.refused.status, fileName: null, headers: {}, text: JSON.stringify({ error: want.refused.code,
        detail: want.refused.cap !== undefined ? overCapSentence(want.refused.cap, want.refused.matches!) : 'Refused; nothing was exported.' }) }
    : { status: 200, fileName: want.fileName, headers: { ...want.headers }, text: want.csv };
  mutate(r);
  return r;
}
