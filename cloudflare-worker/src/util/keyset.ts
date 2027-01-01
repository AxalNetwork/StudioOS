/**
 * #4701 — keyset paging for capped Pipeline lists.
 *
 * A fixed `LIMIT 200` with nothing after it answers "the first 200" as though
 * it were "all of them". This is the other half: a cursor naming the last row
 * of the page (its sort keys, never an offset, so a row written between two
 * page reads cannot shift a neighbour into the gap), and a `has_more` the
 * caller reads instead of guessing from the length.
 *
 * `scanAll` walks a whole authorized population in chunks so a total can
 * describe every row the caller may see rather than the page it was handed.
 * It reports `complete: false` when it had to stop, so a total is never
 * quietly presented as the whole.
 */

export const LIST_PAGE_DEFAULT = 200;
export const LIST_PAGE_MAX = 200;
/** Chunks one scan reads before it gives up and says so (50,000 rows). */
export const SCAN_MAX_CHUNKS = 250;

export function listLimit(raw: string | null | undefined): number {
  const n = parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return LIST_PAGE_DEFAULT;
  return Math.min(n, LIST_PAGE_MAX);
}

export type CursorKey = string | number;

export function encodeCursor(keys: CursorKey[]): string {
  return btoa(JSON.stringify(keys)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A cursor the caller sent, or null for "from the start". A malformed one is a 400, not a restart. */
export function decodeCursor(raw: string | null | undefined, arity: number): CursorKey[] | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const bad = () => new Response(JSON.stringify({ detail: 'That page cursor is not valid. Reload the list from the start.' }), {
    status: 400, headers: { 'content-type': 'application/json' },
  });
  if (typeof raw !== 'string' || raw.length > 400 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw bad();
  let parsed: unknown;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    parsed = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch { throw bad(); }
  if (!Array.isArray(parsed) || parsed.length !== arity
    || !parsed.every((k) => typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k)))) throw bad();
  return parsed as CursorKey[];
}

/**
 * D10432: a cursor that works only with the query it was issued for.
 *
 * It carries a format version, the sort keys of the last row (`null` for a
 * value the row does not record, so a null-last sort can resume), and a digest
 * of the terms, the filters, the sort and the access scope. The keys are only
 * bound values and the digest is not a signature: a cursor grants nothing, so
 * the route checks access on every request before it reads one (D10394).
 */
export const QUERY_CURSOR_VERSION = 1;
export const QUERY_CURSOR_MAX = 8192;

export interface CursorQuery {
  /** The search text as the query uses it, after trimming and case folding. */
  terms: unknown;
  /** Every filter that changes which rows match. A list whose order means nothing is sorted by the caller. */
  filters: unknown;
  /** The sort, with any value its order depends on (the funds' size sort: its currency). */
  sort: unknown;
  /** What this caller may see: the inputs of the access rule, not the rows. */
  scope: unknown;
}

export type QueryCursorKey = CursorKey | null;
export interface QueryCursorRefusal {
  error: 'cursor_malformed' | 'cursor_version' | 'cursor_query_changed';
  detail: string;
  /** True when the first page of the same request answers it; false when the value was never a cursor. */
  restart: boolean;
}
export type QueryCursorRead =
  | { ok: true; keys: QueryCursorKey[] | null }
  | { ok: false; refusal: QueryCursorRefusal };

const CURSOR_REFUSALS: Readonly<Record<QueryCursorRefusal['error'], QueryCursorRefusal>> = {
  cursor_malformed: { error: 'cursor_malformed', detail: 'That page cursor is not valid.', restart: false },
  cursor_version: { error: 'cursor_version', detail: 'That page cursor is from an older version of this list. Start again from the first page.', restart: true },
  cursor_query_changed: { error: 'cursor_query_changed', detail: 'The search, filters, sort or access changed since that page cursor was issued. Start again from the first page.', restart: true },
};

/** JSON with every object's keys in order, so one query has one text whatever order it was built in. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
}

async function queryDigest(q: CursorQuery): Promise<string> {
  // `?? null`: JSON drops an undefined part, and a dropped part is one the digest does not cover.
  const text = canonical([q.terms ?? null, q.filters ?? null, q.sort ?? null, q.scope ?? null]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const isQueryKey = (k: unknown): k is QueryCursorKey =>
  k === null || typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k));

/** The cursor after a row with these sort keys. Throws on a key it could not read back: that is a bug in the caller. */
export async function encodeQueryCursor(q: CursorQuery, keys: QueryCursorKey[]): Promise<string> {
  if (!keys.length || !keys.every(isQueryKey)) throw new TypeError('A cursor key is a string, a finite number or null');
  const bytes = new TextEncoder().encode(JSON.stringify([QUERY_CURSOR_VERSION, await queryDigest(q), keys]));
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  const cursor = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (cursor.length > QUERY_CURSOR_MAX) throw new RangeError('The sort keys are too long for a cursor');
  return cursor;
}

/**
 * Read a cursor the caller sent for query `q`, whose sort has `arity` keys.
 * `keys: null` is "from the start" (no cursor sent). It never throws on input.
 */
export async function readQueryCursor(raw: string | null | undefined, q: CursorQuery, arity: number): Promise<QueryCursorRead> {
  const refuse = (error: QueryCursorRefusal['error']): QueryCursorRead => ({ ok: false, refusal: CURSOR_REFUSALS[error] });
  if (raw === undefined || raw === null || raw === '') return { ok: true, keys: null };
  if (typeof raw !== 'string' || raw.length > QUERY_CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(raw)) return refuse('cursor_malformed');
  let parsed: unknown;
  try {
    const bin = atob(raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4));
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
  } catch { return refuse('cursor_malformed'); }
  if (!Array.isArray(parsed) || !Number.isInteger(parsed[0])) return refuse('cursor_malformed');
  // The version is read before the shape: another version may have another shape.
  if (parsed[0] !== QUERY_CURSOR_VERSION) return refuse('cursor_version');
  const [, digest, keys] = parsed;
  if (parsed.length !== 3 || typeof digest !== 'string' || !Array.isArray(keys) || !keys.every(isQueryKey)) return refuse('cursor_malformed');
  // Before the arity: another sort has other keys, and that is a changed query.
  if (digest !== await queryDigest(q)) return refuse('cursor_query_changed');
  if (keys.length !== arity) return refuse('cursor_malformed');
  return { ok: true, keys };
}

export interface KeysetPage<T> { rows: T[]; hasMore: boolean }

/** Trim the `limit + 1` row a keyset query reads, and say whether it was there. */
export function trimPage<T>(rows: T[], limit: number): KeysetPage<T> {
  return rows.length > limit ? { rows: rows.slice(0, limit), hasMore: true } : { rows, hasMore: false };
}

/**
 * Read every page of a population, handing each chunk to `each`.
 * `fetchPage(cursor)` returns the chunk and the cursor after it (null at the end).
 */
export async function scanAll<T>(
  fetchPage: (cursor: string | null) => Promise<{ rows: T[]; next: string | null }>,
  each: (rows: T[]) => void | Promise<void>,
  maxChunks = SCAN_MAX_CHUNKS,
): Promise<{ complete: boolean }> {
  let cursor: string | null = null;
  for (let i = 0; i < maxChunks; i += 1) {
    const page = await fetchPage(cursor);
    await each(page.rows);
    if (!page.next) return { complete: true };
    cursor = page.next;
  }
  return { complete: false };
}
