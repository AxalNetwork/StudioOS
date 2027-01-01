/**
 * D10428 (#10428): which funds a typed name finds, by the whole term and whatever its accents.
 *
 * SQL alone cannot say. D1 takes a `LIKE` pattern of at most 50 bytes, so a longer term is cut and finds every name that
 * shares its start; and `LIKE` compares raw letters, so `evora` misses `Évora`. This module settles both before the
 * directory counts anything, so the total, the page and every facet read one answer:
 *
 *  - A term that fits stays in SQL as a `LIKE` on its folded form. The names holding a letter outside ASCII are read and
 *    compared here with the shared fold (D9669), and the funds they find are added by uid.
 *  - A term that was cut is compared here in full, and the funds it finds are the only ones. When its cut form alone
 *    finds more than `NAME_SEARCH_CAP` funds, the search is refused instead of answered in part.
 *
 * The names compared are the ones the search already matched: the fund's name, the name with its fund number, a served
 * manager statement, a name the identity store records, and an organisation the viewer may see.
 */
import type { Env } from '../types';
import { likeCut, likeNeedle } from '../util/likeSearch';
import { foldResearchCompanySearch as fold } from './researchCompanySearchFold';
import { managerNameValues } from './researchFundMandate';
import { orgNameValues, type OrgViewer } from './researchFundOrgRole';

/** The most funds a cut term may still find before the search is refused. */
export const NAME_SEARCH_CAP = 500;

/** The kinds of name a fund can be found by, in the order an answer lists them. */
export const MATCH_FIELDS = ['name', 'fund_number', 'manager', 'recorded_name', 'organization'] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];

/** A cut term whose first 48 bytes still find more than `NAME_SEARCH_CAP` funds. */
export class NameSearchTooBroadError extends Error {}

export interface NameSearch {
  /** The folded term. */
  term: string;
  /** The `LIKE` pattern for SQL, or null when the term was cut and only `uids` may answer. */
  like: string | null;
  /** The funds found here, as a JSON list for `json_each`. */
  uids: string;
}

/** What can be read for this search: the statement, identity and organisation stores. */
export interface NameStores { served: string; store?: boolean; names?: boolean; orgs?: boolean; viewer?: OrgViewer | null }

const OUTSIDE_ASCII = `'*[^' || char(1) || '-' || char(127) || ']*'`;
type Row = { uid: string; v: string | null };

/** One read per kind of name: `(uid, v)` rows. Each SQL text is a literal of this Worker. */
function sources(s: NameStores): Array<{ field: MatchField; sql: string }> {
  const out: Array<{ field: MatchField; sql: string }> = [
    { field: 'name', sql: `SELECT uid, name AS v FROM ${s.served}` },
    { field: 'fund_number', sql: `SELECT uid, name || ' ' || fund_number AS v FROM ${s.served}` },
  ];
  if (s.store) out.push({ field: 'manager', sql: managerNameValues() });
  if (s.names) {
    out.push({
      field: 'recorded_name',
      sql: `SELECT COALESCE(mv.new_uid, n.record_uid) AS uid, n.name AS v FROM research_record_names n
        LEFT JOIN research_fund_directory_uid_moves mv ON mv.old_uid = n.record_uid WHERE n.record_kind = 'fund'`,
    });
  }
  if (s.orgs) out.push({ field: 'organization', sql: orgNameValues(s.viewer) });
  return out;
}

async function read(env: Env, s: NameStores, where: string, binds: unknown[]): Promise<Array<{ field: MatchField; rows: Row[] }>> {
  const from = sources(s);
  // `sql` and `where` are literals of this module; every value is in `binds`.
  return Promise.all(from.map(async ({ field, sql }) => {
    const r = await env.DB.prepare(`SELECT uid, v FROM (${sql}) WHERE ${where}`).bind(...binds).all<Row>();
    if (!Array.isArray(r?.results)) throw new Error('fund names unreadable');
    return { field, rows: r.results };
  }));
}

/** Settle a typed term. A failed read throws; it is never an empty answer. */
export async function resolveNameSearch(env: Env, q: string, s: NameStores): Promise<NameSearch> {
  const term = fold(q);
  // A term that is only a combining mark folds to nothing, and nothing is held by every name: it finds no fund.
  if (!term.trim()) return { term, like: null, uids: '[]' };
  const cut = likeCut(term);
  const like = likeNeedle(term, 0) ?? '%';
  const found = new Set<string>();
  const near = new Set<string>();
  // A cut term also reads the ASCII names its pattern finds, to compare them whole; a term that fits leaves those to SQL.
  const where = cut === null ? `v GLOB ${OUTSIDE_ASCII}` : `(v GLOB ${OUTSIDE_ASCII} OR v LIKE ? ESCAPE '\\')`;
  for (const { rows } of await read(env, s, where, cut === null ? [] : [like])) {
    for (const { uid, v } of rows) {
      const name = fold(String(v ?? ''));
      if (cut !== null && name.includes(cut)) near.add(uid);
      if (name.includes(term)) found.add(uid);
    }
  }
  if (near.size > NAME_SEARCH_CAP) throw new NameSearchTooBroadError();
  return { term, like: cut === null ? like : null, uids: JSON.stringify([...found]) };
}

/** Which kinds of name found each of `uids`. The names themselves are not returned. */
export async function matchedFields(env: Env, search: NameSearch, uids: string[], s: NameStores): Promise<Map<string, MatchField[]>> {
  const out = new Map<string, MatchField[]>(uids.map((uid) => [uid, []]));
  if (!uids.length) return out;
  for (const { field, rows } of await read(env, s, `uid IN (SELECT value FROM json_each(?))`, [JSON.stringify(uids)])) {
    for (const { uid, v } of rows) {
      const fields = out.get(uid);
      if (!fields || fields.includes(field) || !fold(String(v ?? '')).includes(search.term)) continue;
      // The numbered name holds the name, so it is a reason only when the name alone is not.
      if (field === 'fund_number' && fields.includes('name')) continue;
      fields.push(field);
    }
  }
  return out;
}
