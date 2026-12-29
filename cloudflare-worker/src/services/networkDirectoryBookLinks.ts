/**
 * D11297 (#11297): a member's private link from a contact in their own book to a person in the shared Network
 * directory, and My relationships, the people they linked. The table is #7672's `network_directory_book_links`.
 *
 * THE MEMBER'S OWN BOOK is two stores, read by the rules their own pages use: `network_connections` rows whose
 * `user_id` is the caller, and `contacts` of the ventures the caller founded, narrowed to the active company. Staff
 * have no venture contacts here: their wider support read never becomes a book of their own. `partner_book_contacts`
 * (a firm's shared book) is refused.
 *
 * EVERY STATEMENT BINDS THE CALLER as the link's owner and joins the link to a book row the caller can still read, so
 * a deleted contact's link is neither listed nor counted. A link to a merged-away person is read as the entry it was
 * merged into (redirects are one hop); nothing is rewritten. A link writes this table only: no tie, message or
 * notice, and neither the contact nor the directory entry changes.
 */
import type { Env, User } from '../types';
import { holdsLicence } from './accountLicences';
import { projectInActiveCompany } from './tenancyScope';
import {
  DirectoryRefusal, ENTRY_COLUMNS, VISIBLE, canonicalUid, decodeCursor, encodeCursor, likeTerm, pageSize, projectPerson,
} from './networkDirectory';

export const BOOK_KINDS = ['network_connections', 'contacts'] as const;
export type BookKind = typeof BOOK_KINDS[number];
/** The contacts one search in the link picker lists; `total` says how many match. */
export const PICK_MAX = 20;
/** The links listed whose person can no longer be shown; `total` says how many there are. */
export const UNAVAILABLE_MAX = 50;

const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  new DirectoryRefusal(status, code, message, extra);

/** `owner` is the caller; `ventures` is a JSON list of the project ids whose contacts are the caller's own. */
export type Book = { owner: number; ventures: string };

export async function bookOfMember(env: Env, user: User, companyId: number | null): Promise<Book> {
  const founder = String(user.role).toLowerCase() !== 'admin' && holdsLicence(user, 'founder') ? user.founder_id : null;
  const rows = founder ? (await env.DB.prepare('SELECT id, company_id FROM projects WHERE founder_id = ? AND deleted_at IS NULL')
    .bind(founder).all<{ id: number; company_id: number | null }>()).results ?? [] : [];
  return { owner: user.id, ventures: JSON.stringify(rows.filter(p => projectInActiveCompany(companyId, p)).map(p => Number(p.id))) };
}

/** ?1 is the owner and ?2 the ventures in every statement below. */
const BOOK = `book AS (
  SELECT 'network_connections' AS kind, CAST(n.id AS TEXT) AS rid, n.name AS name, n.company AS organization
    FROM network_connections n WHERE n.user_id = ?1
  UNION ALL
  SELECT 'contacts', CAST(c.id AS TEXT), COALESCE(NULLIF(TRIM(c.name), ''), c.email), c.organization
    FROM contacts c WHERE c.project_id IN (SELECT value FROM json_each(?2)))`;
const LINKS = `links AS (
  SELECT b.kind, b.rid, b.name, b.organization, l.linked_at,
         COALESCE((SELECT rd.to_uid FROM network_directory_redirects rd WHERE rd.from_uid = l.person_uid), l.person_uid) AS person
    FROM network_directory_book_links l JOIN book b ON b.kind = l.book_kind AND b.rid = l.book_record_id
   WHERE l.owner_user_id = ?1)`;
const SHOWN_PERSON = `e.kind = 'person' AND ${VISIBLE}`;
const LINKED = `WITH ${BOOK}, ${LINKS}`;
const MINE = `FROM network_directory_entries e JOIN network_directory_sources s ON s.uid = e.source_uid
   WHERE ${SHOWN_PERSON} AND e.uid IN (SELECT person FROM links)
     AND (?3 IS NULL OR e.display_name LIKE ?3 ESCAPE '\\' OR EXISTS (
       SELECT 1 FROM links k WHERE k.person = e.uid AND k.name LIKE ?3 ESCAPE '\\'))`;

const MINE_TOTAL_SQL = `${LINKED} SELECT COUNT(*) AS n ${MINE}`;
const MINE_PAGE_SQL = `${LINKED} SELECT ${ENTRY_COLUMNS} ${MINE}
     AND (?4 IS NULL OR e.display_name > ?4 OR (e.display_name = ?4 AND e.uid > ?5))
   ORDER BY e.display_name, e.uid LIMIT ?6`;
/** The linked contacts of the people on a page (?3, a JSON list), with each contact's own follow-ups and last activity. */
const CONTACTS_SQL = `${LINKED} SELECT k.kind, k.rid, k.name, k.organization, k.linked_at, k.person,
    CASE k.kind WHEN 'contacts' THEN (SELECT COUNT(*) FROM contact_tasks t WHERE t.contact_id = CAST(k.rid AS INTEGER) AND t.done = 0)
      ELSE (SELECT COUNT(*) FROM network_contact_tasks t WHERE t.owner_user_id = ?1 AND t.contact_id = CAST(k.rid AS INTEGER) AND t.done_at IS NULL) END AS open_tasks,
    CASE k.kind WHEN 'contacts' THEN (SELECT MIN(NULLIF(TRIM(t.due_date), '')) FROM contact_tasks t WHERE t.contact_id = CAST(k.rid AS INTEGER) AND t.done = 0)
      ELSE (SELECT MIN(t.due_on) FROM network_contact_tasks t WHERE t.owner_user_id = ?1 AND t.contact_id = CAST(k.rid AS INTEGER) AND t.done_at IS NULL) END AS next_due_on,
    CASE k.kind WHEN 'contacts' THEN (SELECT MAX(r.created_at) FROM contact_replies r WHERE r.contact_id = CAST(k.rid AS INTEGER))
      ELSE NULLIF(MAX(
        COALESCE((SELECT MAX(x.created_at) FROM network_contact_notes x WHERE x.owner_user_id = ?1 AND x.contact_id = CAST(k.rid AS INTEGER)), ''),
        COALESCE((SELECT MAX(t.done_at) FROM network_contact_tasks t WHERE t.owner_user_id = ?1 AND t.contact_id = CAST(k.rid AS INTEGER)), '')), '') END AS last_activity_at
   FROM links k WHERE k.person IN (SELECT value FROM json_each(?3)) ORDER BY k.name COLLATE NOCASE, k.kind, k.rid`;
const NOT_SHOWN = `FROM links k WHERE NOT EXISTS (SELECT 1 FROM network_directory_entries e WHERE e.uid = k.person AND ${SHOWN_PERSON})`;
const UNAVAILABLE_TOTAL_SQL = `${LINKED} SELECT COUNT(*) AS n ${NOT_SHOWN}`;
const UNAVAILABLE_SQL = `${LINKED} SELECT k.kind, k.rid, k.name, k.organization, k.linked_at ${NOT_SHOWN} ORDER BY k.name COLLATE NOCASE, k.kind, k.rid LIMIT ?3`;
const PICK_WHERE = `(?3 IS NULL OR b.name LIKE ?3 ESCAPE '\\' OR b.organization LIKE ?3 ESCAPE '\\')`;
const PICK_TOTAL_SQL = `WITH ${BOOK} SELECT COUNT(*) AS n FROM book b WHERE ${PICK_WHERE}`;
const PICK_SQL = `${LINKED} SELECT b.kind, b.rid, b.name, b.organization, k.linked_at, k.person, e.display_name AS person_name
   FROM book b LEFT JOIN links k ON k.kind = b.kind AND k.rid = b.rid
   LEFT JOIN network_directory_entries e ON e.uid = k.person AND ${SHOWN_PERSON}
  WHERE ${PICK_WHERE} ORDER BY b.name COLLATE NOCASE, b.kind, b.rid LIMIT ?4`;
const ONE_SQL = `${LINKED} SELECT b.kind, b.rid, b.name, b.organization, k.linked_at, k.person, e.display_name AS person_name
   FROM book b LEFT JOIN links k ON k.kind = b.kind AND k.rid = b.rid
   LEFT JOIN network_directory_entries e ON e.uid = k.person AND ${SHOWN_PERSON}
  WHERE b.kind = ?3 AND b.rid = ?4`;
/** One contact holds one link (the primary key), and both sides are re-checked in the statement that writes it. */
const LINK_SQL = `WITH ${BOOK} INSERT INTO network_directory_book_links (book_kind, book_record_id, owner_user_id, person_uid, person_kind, linked_by_user_id, linked_at)
  SELECT b.kind, b.rid, ?1, e.uid, 'person', ?1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
    FROM book b JOIN network_directory_entries e ON e.uid = ?5
   WHERE b.kind = ?3 AND b.rid = ?4 AND ${SHOWN_PERSON}
  ON CONFLICT (book_kind, book_record_id, owner_user_id) DO NOTHING`;

const contactOf = (r: any) => ({ book_kind: r.kind as BookKind, book_record_id: String(r.rid), name: r.name ?? null, organization: r.organization ?? null });
const linkedContact = (r: any) => ({
  ...contactOf(r), linked_at: r.linked_at, open_follow_ups: Number(r.open_tasks ?? 0),
  next_due_on: r.next_due_on ?? null, last_activity_at: r.last_activity_at ?? null,
});
/** What a book row is linked to: null, or a person who is named only while the directory still shows them. */
const linkOf = (r: any) => r.person ? { available: r.person_name != null, uid: r.person_name != null ? r.person : null, name: r.person_name ?? null } : null;

async function contactsOf(env: Env, book: Book, people: string[]) {
  if (!people.length) return [];
  return (await env.DB.prepare(CONTACTS_SQL).bind(book.owner, book.ventures, JSON.stringify(people)).all<any>()).results ?? [];
}

/** My relationships: one row per directory person, however many contacts link to them, and the true total. */
export async function myRelationships(env: Env, book: Book, opts: { q?: string | null; cursor?: string | null; limit?: string | null }) {
  const term = likeTerm(opts.q);
  const limit = pageSize(opts.limit);
  const cursor = decodeCursor(opts.cursor);
  const [total, hidden] = await Promise.all([
    env.DB.prepare(MINE_TOTAL_SQL).bind(book.owner, book.ventures, term).first<{ n: number }>(),
    env.DB.prepare(UNAVAILABLE_TOTAL_SQL).bind(book.owner, book.ventures).first<{ n: number }>(),
  ]);
  const rows = (await env.DB.prepare(MINE_PAGE_SQL)
    .bind(book.owner, book.ventures, term, cursor?.n ?? null, cursor?.u ?? null, limit + 1).all<any>()).results ?? [];
  const page = rows.slice(0, limit);
  const contacts = await contactsOf(env, book, page.map(r => r.uid));
  const hiddenTotal = Number(hidden?.n ?? 0);
  const unavailable = hiddenTotal
    ? (await env.DB.prepare(UNAVAILABLE_SQL).bind(book.owner, book.ventures, UNAVAILABLE_MAX).all<any>()).results ?? [] : [];
  const last = page[page.length - 1];
  return {
    entries: page.map(r => ({ ...projectPerson(r), contacts: contacts.filter(k => k.person === r.uid).map(linkedContact) })),
    total: Number(total?.n ?? 0),
    next_cursor: rows.length > limit && last ? encodeCursor({ n: last.display_name, u: last.uid }) : null,
    unavailable: { total: hiddenTotal, contacts: unavailable.map(r => ({ ...contactOf(r), linked_at: r.linked_at })) },
  };
}

/** The caller's own contacts for the link picker, each with what it is linked to now. */
export async function pickContacts(env: Env, book: Book, q?: string | null) {
  const term = likeTerm(q);
  const total = await env.DB.prepare(PICK_TOTAL_SQL).bind(book.owner, book.ventures, term).first<{ n: number }>();
  const rows = (await env.DB.prepare(PICK_SQL).bind(book.owner, book.ventures, term, PICK_MAX).all<any>()).results ?? [];
  return { contacts: rows.map(r => ({ ...contactOf(r), linked: linkOf(r) })), total: Number(total?.n ?? 0) };
}

/** The visible person a link is kept on, after following a merge redirect. */
async function shownPerson(env: Env, requested: string): Promise<string> {
  const uid = await canonicalUid(env, requested);
  const row = await env.DB.prepare('SELECT e.uid, e.kind FROM network_directory_entries e WHERE e.uid = ? AND ' + VISIBLE)
    .bind(uid).first<{ uid: string; kind: string }>();
  if (!row) throw refuse(404, 'entry_not_found', 'There is no published directory entry with that reference.');
  if (row.kind !== 'person') throw refuse(409, 'link_person_only', 'A contact is linked to a person, not to an organization.');
  return row.uid;
}

/** The caller's own contacts linked to one person. */
export async function personContacts(env: Env, book: Book, requested: string) {
  const uid = await shownPerson(env, requested);
  return { person_uid: uid, contacts: (await contactsOf(env, book, [uid])).map(linkedContact) };
}

export function bookRef(kind: unknown, id: unknown): { kind: BookKind; id: string } {
  if (!BOOK_KINDS.includes(kind as BookKind)) throw refuse(400, 'invalid_book_kind', 'Choose a contact from your own book.');
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,14}$/.test(id)) throw refuse(400, 'invalid_contact', 'That is not a contact reference.');
  return { kind: kind as BookKind, id };
}

export function linkInput(body: Record<string, unknown>) {
  const ref = bookRef(body.book_kind, body.book_record_id);
  if (typeof body.person_uid !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(body.person_uid)) throw refuse(400, 'invalid_uid', 'That is not a directory reference.');
  if (body.confirmed !== true) throw refuse(400, 'confirmation_required', 'Confirm that this contact and this person are the same. Nothing was linked.');
  return { ...ref, person: body.person_uid };
}

const oneContact = (env: Env, book: Book, kind: BookKind, id: string) =>
  env.DB.prepare(ONE_SQL).bind(book.owner, book.ventures, kind, id).first<any>();

/** Links one of the caller's contacts to a person. The same link again changes nothing; another person's is refused. */
export async function linkContact(env: Env, book: Book, input: { kind: BookKind; id: string; person: string }) {
  const uid = await shownPerson(env, input.person);
  const wrote = await env.DB.prepare(LINK_SQL).bind(book.owner, book.ventures, input.kind, input.id, uid).run();
  const row = await oneContact(env, book, input.kind, input.id);
  if (!row) throw refuse(404, 'contact_not_found', 'That contact is not in your book.');
  if (!row.person) throw refuse(409, 'link_not_saved', 'The link was not saved. Try again.');
  if (row.person !== uid) {
    throw refuse(409, 'contact_already_linked', 'That contact is linked to someone else. Remove that link first.', { linked: linkOf(row) });
  }
  return { created: Number(wrote.meta?.changes ?? 0) > 0, person_uid: uid, contact: { ...contactOf(row), linked_at: row.linked_at } };
}

/** Removes the caller's own link from a contact, whether or not the contact or the person can still be read. */
export async function unlinkContact(env: Env, owner: number, ref: { kind: BookKind; id: string }) {
  const r = await env.DB.prepare('DELETE FROM network_directory_book_links WHERE owner_user_id = ? AND book_kind = ? AND book_record_id = ?')
    .bind(owner, ref.kind, ref.id).run();
  return { removed: Number(r.meta?.changes ?? 0) > 0 };
}
