/**
 * D7847 (#7847): the people of a partnership prospect — suggestions from the member's own book, and the pointers
 * the member confirmed.
 *
 * A pointer is a reference to a book row, never a copy: the name, the Network person uid, the suggestion source and
 * the linked organisation are read on every request and stored nowhere. Suggestions come from one source at a time.
 * With a reviewed link (a `reviewed` bridge row of #7672 whose organisation the entry read of #7674 serves) they are
 * that organisation's people who are linked to the caller's own book, and no clue is computed. Without one they are
 * own-book clues, each with its reasons. Every statement names the owner; a staff account reads its own book only.
 *
 * Nothing here writes a `network_*` table, a bridge row or an organisation record, or contacts anyone. Venture
 * contacts (`contacts`) are left out: the contacts routes' read decision is not exported (#5310).
 */
import type { Env } from '../types';
import { hostOf, nameKey } from './competitorDirectoryLink';
import { ownContact } from './linkedinCsvImport';
import { DirectoryRefusal, readEntry } from './networkDirectory';
import { PUBLIC_MAIL_DOMAINS } from './referrals/handleAttribution';
import { readCompanyByUid } from './researchCompanyRead';
import { ProspectInputError, type ProspectRow } from './researchPartnershipProspects';
import { identityForMatching } from './researchRecordIdentity';

/** The book kinds a pointer may name, as #7672 spells them. `partner_book_contacts` is refused. */
export const POINTER_BOOK_KINDS = Object.freeze(['network_connections', 'contacts'] as const);
export type BookReference = { book_kind: 'network_connections'; book_record_id: string };

export const PEOPLE_LIMITS = Object.freeze({ pointers: 50, suggestions: 100, bookScan: 10_000, body: 2_000 });

export const SOURCE_LABELS = Object.freeze({
  reviewed_link: 'People recorded at the linked organization who are in your book',
  own_book_clues: 'Matching clues from your own book',
});

export const CLUE_LABELS = Object.freeze({
  company_saved_name: 'The company in your book is this prospect’s saved name',
  company_current_name: 'The company in your book is this company’s current name',
  company_match_key: 'The company in your book is another recorded name of this company',
  email_website_host: 'Their email is at this company’s website domain',
  email_reviewed_domain: 'Their email is at a reviewed domain of this company',
});
export type ClueReason = keyof typeof CLUE_LABELS;

export const PERSON_STATE_LABELS = Object.freeze({ in_book: 'In your book', removed: 'Removed from your book', not_available: 'Not available' });

const bad = (code: string, sentence: string, status: 400 | 409 | 422): never => {
  throw new ProspectInputError(code, sentence, status);
};

/** A reference this route can read. The id is canonical, so one book row has one reference. */
export function parseReference(value: unknown): BookReference {
  const b = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  if (b.book_kind === 'contacts')
    return bad('venture_contacts_not_available', 'Venture contacts cannot be linked to a partnership prospect yet. Choose a person from your own book.', 422);
  if (b.book_kind !== 'network_connections')
    return bad('book_kind_refused', 'book_kind must be network_connections: only a person in your own book can be linked.', 422);
  const id = typeof b.book_record_id === 'number' ? String(b.book_record_id) : b.book_record_id;
  if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id)))
    return bad('invalid_book_record', 'book_record_id must name a person in your book.', 400);
  return { book_kind: 'network_connections', book_record_id: id };
}

export const SQL = Object.freeze({
  decisions: `SELECT book_kind, book_record_id, state, decided_by_user_id, decided_at FROM research_partnership_prospect_people
    WHERE prospect_id = ? AND owner_user_id = ? ORDER BY datetime(decided_at), id`,
  one: `SELECT book_kind, book_record_id, state, decided_by_user_id, decided_at FROM research_partnership_prospect_people
    WHERE prospect_id = ? AND owner_user_id = ? AND book_kind = ? AND book_record_id = ?`,
  /** Written only while the prospect and the book row are both the caller's; an existing pointer is left as it is. */
  confirm: `INSERT INTO research_partnership_prospect_people
      (prospect_id, owner_user_id, book_kind, book_record_id, state, decided_by_user_id, decided_at)
    SELECT p.id, p.owner_user_id, 'network_connections', CAST(n.id AS TEXT), 'confirmed', ?2, ?4
      FROM research_partnership_prospects p JOIN network_connections n ON n.user_id = p.owner_user_id
     WHERE p.id = ?1 AND p.owner_user_id = ?2 AND n.id = ?3
       AND (SELECT COUNT(*) FROM research_partnership_prospect_people x WHERE x.prospect_id = p.id AND x.state = 'confirmed') < ?5
    ON CONFLICT (prospect_id, book_kind, book_record_id) DO UPDATE
      SET state = 'confirmed', decided_by_user_id = excluded.decided_by_user_id, decided_at = excluded.decided_at
      WHERE research_partnership_prospect_people.state = 'dismissed'`,
  dismiss: `INSERT INTO research_partnership_prospect_people
      (prospect_id, owner_user_id, book_kind, book_record_id, state, decided_by_user_id, decided_at)
    SELECT p.id, p.owner_user_id, 'network_connections', CAST(n.id AS TEXT), 'dismissed', ?2, ?4
      FROM research_partnership_prospects p JOIN network_connections n ON n.user_id = p.owner_user_id
     WHERE p.id = ?1 AND p.owner_user_id = ?2 AND n.id = ?3
    ON CONFLICT DO NOTHING`,
  remove: `DELETE FROM research_partnership_prospect_people
    WHERE prospect_id = ? AND owner_user_id = ? AND book_kind = ? AND book_record_id = ? AND state = 'confirmed'`,
  /** #7672's bridge row for a company uid. Only 'reviewed' is a link to any reader (D8605). */
  bridge: `SELECT organization_uid FROM network_directory_research_links
    WHERE company_directory_uid = ? AND target_kind = 'company' AND status = 'reviewed'`,
  /** The caller's own book rows linked to a directory person members can open; a merged person is their canonical entry. */
  bookLinks: `SELECT l.book_record_id, e.uid AS person_uid
      FROM network_directory_book_links l
      JOIN network_directory_entries e ON e.uid = COALESCE(
        (SELECT rd.to_uid FROM network_directory_redirects rd WHERE rd.from_uid = l.person_uid), l.person_uid)
     WHERE l.owner_user_id = ? AND l.book_kind = 'network_connections'
       AND e.kind = 'person' AND e.publication_status = 'published' AND e.verification_status <> 'withdrawn'`,
  book: `SELECT id, name, company, title, email FROM network_connections WHERE user_id = ? ORDER BY name COLLATE NOCASE, id LIMIT ?`,
});

type DecisionRow = { book_kind: string; book_record_id: string; state: 'confirmed' | 'dismissed'; decided_by_user_id: number; decided_at: string };
type BookRow = { id: number; name: string; company: string | null; title: string | null; email: string | null };

const person = (r: BookRow) => ({ name: r.name, company: r.company ?? null, title: r.title ?? null });
const reference = (id: unknown): BookReference => ({ book_kind: 'network_connections', book_record_id: String(id) });

async function readBookLinks(env: Env, ownerId: number): Promise<Map<string, string>> {
  const rows = (await env.DB.prepare(SQL.bookLinks).bind(ownerId).all<{ book_record_id: string; person_uid: string }>()).results || [];
  return new Map(rows.map((r) => [String(r.book_record_id), r.person_uid]));
}

async function presentPointer(env: Env, ownerId: number, row: DecisionRow, links: Map<string, string>) {
  const readable = row.book_kind === 'network_connections';
  const found = readable ? ((await ownContact(env, ownerId, Number(row.book_record_id))) as BookRow | null) : null;
  const state: keyof typeof PERSON_STATE_LABELS = found ? 'in_book' : readable ? 'removed' : 'not_available';
  return {
    book_kind: row.book_kind,
    book_record_id: row.book_record_id,
    state,
    state_label: PERSON_STATE_LABELS[state],
    person: found ? person(found) : null,
    directory_person_uid: found ? (links.get(row.book_record_id) ?? null) : null,
    confirmed_by_user_id: row.decided_by_user_id,
    confirmed_at: row.decided_at,
  };
}

type OrganizationRead = Awaited<ReturnType<typeof readEntry>>;

/** The organisation a reviewed bridge row links this company to, as #7674 serves it; null is "no reviewed link". */
async function readLinkedOrganization(env: Env, companyUid: string): Promise<OrganizationRead | null> {
  const bridge = await env.DB.prepare(SQL.bridge).bind(companyUid).first<{ organization_uid: string }>();
  if (!bridge) return null;
  try {
    return await readEntry(env, bridge.organization_uid);
  } catch (e) {
    // Not served to a member: the same answer as no row. Any other failure is a failed read and is not caught here.
    if (e instanceof DirectoryRefusal && e.status === 404) return null;
    throw e;
  }
}

/** The name and date of the source behind a directory person's own record, as #7674 returns them. */
async function personSource(env: Env, uid: string) {
  try {
    return (await readEntry(env, uid)).entry.source;
  } catch (e) {
    if (e instanceof DirectoryRefusal && e.status === 404) return null;
    throw e;
  }
}

async function reviewedSuggestions(env: Env, ownerId: number, org: OrganizationRead, links: Map<string, string>, decided: Set<string>) {
  const byPerson = new Map<string, Record<string, unknown>[]>();
  for (const { person: who, ...affiliation } of org.affiliations as any[]) {
    byPerson.set(who.uid, [...(byPerson.get(who.uid) || []), affiliation]);
  }
  const candidates = [...links].filter(([id, uid]) => byPerson.has(uid) && !decided.has(id));
  const rows = await Promise.all(candidates.map(async ([id, uid]) => ({ id, uid, row: (await ownContact(env, ownerId, Number(id))) as BookRow | null })));
  const inBook = rows.flatMap(({ id, uid, row }) => (row ? [{ id, uid, who: person(row) }] : []))
    .sort((a, b) => a.who.name.localeCompare(b.who.name) || Number(a.id) - Number(b.id));
  const items = await Promise.all(inBook.slice(0, PEOPLE_LIMITS.suggestions).map(async ({ id, uid, who }) => ({
    ...reference(id), person: who, directory_person_uid: uid, affiliations: byPerson.get(uid)!, person_source: await personSource(env, uid), reasons: [],
  })));
  return { items, total: inBook.length, complete: true };
}

export type ClueFacts = { saved: string | null; current: string | null; keys: Set<string>; host: string | null; reviewedHosts: Set<string> };

const emailHost = (email: unknown): string | null => {
  const at = typeof email === 'string' ? email.lastIndexOf('@') : -1;
  const host = at > 0 ? hostOf((email as string).slice(at + 1)) : null;
  return host && !PUBLIC_MAIL_DOMAINS.has(host) ? host : null;
};

/** Why a book row may be someone at the company. A shared name or domain is a clue, never an identity. */
export function clueReasons(row: { company?: unknown; email?: unknown }, facts: ClueFacts): ClueReason[] {
  const out: ClueReason[] = [];
  const company = nameKey(row.company);
  if (company) {
    if (company === facts.saved) out.push('company_saved_name');
    else if (company === facts.current) out.push('company_current_name');
    else if (facts.keys.has(company)) out.push('company_match_key');
  }
  const host = emailHost(row.email);
  if (host) {
    if (host === facts.host) out.push('email_website_host');
    else if (facts.reviewedHosts.has(host)) out.push('email_reviewed_domain');
  }
  return out;
}

/** What the clues compare with. A company no longer served keeps only the name the member saved. */
async function readClueFacts(env: Env, prospect: ProspectRow): Promise<ClueFacts> {
  const saved = nameKey(prospect.company_saved_name);
  const company = (await readCompanyByUid(env, prospect.company_uid)) as Record<string, unknown> | undefined;
  if (!company || typeof company.name !== 'string' || !('id' in company))
    return { saved, current: null, keys: new Set(), host: null, reviewedHosts: new Set() };
  const identity = (await identityForMatching(env, 'company', [prospect.company_uid])).get(prospect.company_uid);
  return {
    saved,
    current: nameKey(company.name),
    keys: new Set((identity?.match_keys ?? []).map(nameKey).filter((k): k is string => !!k)),
    host: hostOf(company.website),
    reviewedHosts: new Set((identity?.reviewed_hosts ?? []).map(hostOf).filter((h): h is string => !!h)),
  };
}

async function clueSuggestions(env: Env, ownerId: number, prospect: ProspectRow, links: Map<string, string>, decided: Set<string>) {
  const facts = await readClueFacts(env, prospect);
  const rows = (await env.DB.prepare(SQL.book).bind(ownerId, PEOPLE_LIMITS.bookScan + 1).all<BookRow>()).results || [];
  const items = [];
  for (const row of rows.slice(0, PEOPLE_LIMITS.bookScan)) {
    const id = String(row.id);
    if (decided.has(id)) continue;
    const reasons = clueReasons(row, facts);
    if (!reasons.length) continue;
    items.push({
      ...reference(id), person: person(row), directory_person_uid: links.get(id) ?? null, affiliations: [], person_source: null,
      reasons: reasons.map((reason) => ({ reason, label: CLUE_LABELS[reason] })),
    });
  }
  return { items: items.slice(0, PEOPLE_LIMITS.suggestions), total: items.length, complete: rows.length <= PEOPLE_LIMITS.bookScan };
}

/** A prospect's confirmed people and its suggestions. Any failed read throws: a failure is never an empty list. */
export async function readProspectPeople(env: Env, ownerId: number, prospect: ProspectRow) {
  const [decisionRead, links, organization] = await Promise.all([
    env.DB.prepare(SQL.decisions).bind(prospect.id, ownerId).all<DecisionRow>(),
    readBookLinks(env, ownerId),
    readLinkedOrganization(env, prospect.company_uid),
  ]);
  const decisions = decisionRead.results || [];
  const people = await Promise.all(decisions.filter((d) => d.state === 'confirmed').map((d) => presentPointer(env, ownerId, d, links)));
  const decided = new Set(decisions.filter((d) => d.book_kind === 'network_connections').map((d) => d.book_record_id));
  const found = organization
    ? await reviewedSuggestions(env, ownerId, organization, links, decided)
    : await clueSuggestions(env, ownerId, prospect, links, decided);
  const source: keyof typeof SOURCE_LABELS = organization ? 'reviewed_link' : 'own_book_clues';
  return {
    prospect_uid: prospect.uid,
    people,
    suggestions: {
      source,
      source_label: SOURCE_LABELS[source],
      organization_uid: organization?.entry.uid ?? null,
      organization_name: organization?.entry.name ?? null,
      items: found.items,
      total: found.total,
      complete: found.complete && found.total === found.items.length,
      dismissed: decisions.filter((d) => d.state === 'dismissed').length,
    },
    not_included: [{ book_kind: 'contacts', reason: 'Venture contacts are not read here.' }],
  };
}

const readDecision = (env: Env, ownerId: number, prospect: ProspectRow, ref: BookReference) =>
  env.DB.prepare(SQL.one).bind(prospect.id, ownerId, ref.book_kind, ref.book_record_id).first<DecisionRow>();

/** Confirms one person. Null when the book row is not the caller's. A second confirm returns the first, unchanged. */
export async function confirmPerson(env: Env, ownerId: number, prospect: ProspectRow, ref: BookReference, now = new Date()) {
  if (!(await ownContact(env, ownerId, Number(ref.book_record_id)))) return null;
  const write = await env.DB.prepare(SQL.confirm)
    .bind(prospect.id, ownerId, Number(ref.book_record_id), now.toISOString(), PEOPLE_LIMITS.pointers).run();
  const row = await readDecision(env, ownerId, prospect, ref);
  if (row?.state !== 'confirmed')
    return bad('too_many_people', `A partnership prospect keeps at most ${PEOPLE_LIMITS.pointers} people.`, 422);
  return { created: Number(write.meta?.changes ?? 0) > 0, person: await presentPointer(env, ownerId, row, await readBookLinks(env, ownerId)) };
}

/** Dismisses one suggestion for good. Null when the book row is not the caller's; a confirmed person is refused. */
export async function dismissPerson(env: Env, ownerId: number, prospect: ProspectRow, ref: BookReference, now = new Date()) {
  if (!(await ownContact(env, ownerId, Number(ref.book_record_id)))) return null;
  await env.DB.prepare(SQL.dismiss).bind(prospect.id, ownerId, Number(ref.book_record_id), now.toISOString()).run();
  const row = await readDecision(env, ownerId, prospect, ref);
  if (!row) return null;
  if (row.state === 'confirmed') return bad('person_confirmed', 'You confirmed this person. Remove them from the prospect instead.', 409);
  return { dismissed: true as const, ...ref, dismissed_at: row.decided_at };
}

/** Removes a confirmed pointer, also one whose person has left the book. A dismissal is not a pointer and stays. */
export async function removePerson(env: Env, ownerId: number, prospect: ProspectRow, ref: BookReference): Promise<boolean> {
  const out = await env.DB.prepare(SQL.remove).bind(prospect.id, ownerId, ref.book_kind, ref.book_record_id).run();
  return Number(out.meta?.changes ?? 0) > 0;
}
