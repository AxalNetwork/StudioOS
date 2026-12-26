/**
 * D10660 part 2 (#10660) — a handbook's editions, the claims its items rest on, and what one correction touches.
 *
 * An item with no link to any claim was never checked, so it is counted apart and never read as "not affected". Every
 * write lands with its `admin_audit_log` row in one batch. The adult assessment pilot, `admin_publications` and
 * `articles` are not read or written here, and a claim's source version stays Not recorded until #10614 supplies it.
 */
import type { Env, User } from '../types';
import { ensureAdminAuditLogTable } from '../routes/admin';
import { adminAuditStatement, logAdminAction } from './adminAudit';

export const AUDIENCES = ['kids', 'beginner', 'expert'] as const;
export type Audience = typeof AUDIENCES[number];
export const ITEM_KINDS = ['chapter', 'passage', 'exercise', 'solution', 'objective', 'transcript', 'rendition'] as const;
export type ItemKind = typeof ITEM_KINDS[number];
/** Answer keys and solutions are for staff. */
export const STAFF_ONLY: readonly ItemKind[] = ['solution'];
/** Items or links in one call. */
export const BATCH_MAX = 200;

export type Refused = { ok: false; status: 400 | 404 | 409; code: string; extra?: Record<string, unknown> };
export type Done<T> = { ok: true } & T;
type Out<T> = Promise<Refused | Done<T>>;
const no = (status: Refused['status'], code: string, extra?: Record<string, unknown>): Refused => ({ ok: false, status, code, ...(extra ? { extra } : {}) });

/** Trimmed text of 1 to `max` characters, or null. */
const words = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= max ? s : null;
};
const uid = () => crypto.randomUUID();

/**
 * One or more changes and their audit row, together or not at all; a last change that changed nothing is not audited.
 * A name already taken is a 409. Any other failure is thrown, two writers racing for one reading position included.
 */
async function commit(env: Env, user: User, action: string, details: Record<string, unknown>, changes: D1PreparedStatement[], taken: string): Promise<Refused | D1Result[]> {
  await ensureAdminAuditLogTable(env);
  let results: D1Result[];
  try {
    results = await env.DB.batch([...changes, adminAuditStatement(env, Number(user.id), action, details, { onlyIfChanged: true })]);
  } catch (e) {
    const why = String((e as Error)?.message);
    if (/UNIQUE constraint failed: handbook/i.test(why) && !/\.position/.test(why)) return no(409, taken);
    throw e;
  }
  if (Number(results[results.length - 1].meta?.changes)) await logAdminAction(env, Number(user.id), user.email, action, details, { adminAuditAlreadyRecorded: true });
  return results;
}

type Row = { id: number; uid: string };
const handbookOf = (env: Env, book: string) => env.DB.prepare('SELECT id, uid, title, created_at FROM handbooks WHERE uid = ?').bind(book).first<Row & { title: string; created_at: string }>();
const claimOf = (env: Env, book: string, claim: string) => env.DB.prepare(
  'SELECT c.id, c.uid, c.ref, c.statement, h.id AS handbook_id FROM handbook_claims c JOIN handbooks h ON h.id = c.handbook_id WHERE c.uid = ? AND h.uid = ?',
).bind(claim, book).first<Row & { ref: string; statement: string; handbook_id: number }>();

export async function createHandbook(env: Env, user: User, body: any): Out<{ handbook: { uid: string; title: string } }> {
  const title = words(body.title, 200);
  if (!title) return no(400, 'invalid_title');
  const id = uid();
  const r = await commit(env, user, 'handbook_created', { handbook: id, title },
    [env.DB.prepare('INSERT INTO handbooks (uid, title, created_by_user_id) VALUES (?, ?, ?)').bind(id, title, user.id)], 'already_exists');
  return Array.isArray(r) ? { ok: true, handbook: { uid: id, title } } : r;
}

export async function addEdition(env: Env, user: User, book: string, body: any): Out<{ edition: { uid: string; audience: Audience; supervised: boolean; paper_first: boolean } }> {
  if (!AUDIENCES.includes(body.audience)) return no(400, 'invalid_audience');
  const h = await handbookOf(env, book);
  if (!h) return no(404, 'handbook_not_found');
  const id = uid(), audience = body.audience as Audience, kids = audience === 'kids';
  const r = await commit(env, user, 'handbook_edition_added', { handbook: book, edition: id, audience },
    [env.DB.prepare('INSERT INTO handbook_editions (uid, handbook_id, audience, supervised, paper_first, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, h.id, audience, kids ? 1 : 0, kids ? 1 : 0, user.id)], 'edition_exists');
  return Array.isArray(r) ? { ok: true, edition: { uid: id, audience, supervised: kids, paper_first: kids } } : r;
}

/** Items in reading order: each goes after the last of its kind in the edition. All are added, or none. */
export async function addItems(env: Env, user: User, book: string, edition: string, body: any): Out<{ items: Array<{ uid: string; kind: ItemKind; ref: string }> }> {
  const list = Array.isArray(body.items) ? body.items : [];
  if (!list.length || list.length > BATCH_MAX) return no(400, 'invalid_items');
  const items: Array<{ uid: string; kind: ItemKind; ref: string; title: string | null }> = [];
  for (const it of list) {
    const ref = words(it?.ref, 80), title = it?.title === undefined || it?.title === null ? null : words(it.title, 200);
    if (!ITEM_KINDS.includes(it?.kind) || !ref || (it.title != null && !title)) return no(400, 'invalid_items', { at: items.length + 1 });
    items.push({ uid: uid(), kind: it.kind, ref, title });
  }
  const e = await env.DB.prepare('SELECT e.id, e.uid FROM handbook_editions e JOIN handbooks h ON h.id = e.handbook_id WHERE e.uid = ? AND h.uid = ?').bind(edition, book).first<Row>();
  if (!e) return no(404, 'edition_not_found');
  const r = await commit(env, user, 'handbook_items_added', { handbook: book, edition, count: items.length }, items.map((it) => env.DB.prepare(
    `INSERT INTO handbook_items (uid, edition_id, kind, ref, title, position, created_by_user_id)
     SELECT ?1, ?2, ?3, ?4, ?5, COALESCE(MAX(position), 0) + 1, ?6 FROM handbook_items WHERE edition_id = ?2 AND kind = ?3`,
  ).bind(it.uid, e.id, it.kind, it.ref, it.title, user.id)), 'item_exists');
  return Array.isArray(r) ? { ok: true, items: items.map(({ uid: u, kind, ref }) => ({ uid: u, kind, ref })) } : r;
}

export async function addClaim(env: Env, user: User, book: string, body: any): Out<{ claim: { uid: string; ref: string; statement: string } }> {
  const ref = words(body.ref, 80), statement = words(body.statement, 1000);
  if (!ref || !statement) return no(400, 'invalid_claim');
  const h = await handbookOf(env, book);
  if (!h) return no(404, 'handbook_not_found');
  const id = uid();
  const r = await commit(env, user, 'handbook_claim_added', { handbook: book, claim: id, ref },
    [env.DB.prepare('INSERT INTO handbook_claims (uid, handbook_id, ref, statement, created_by_user_id) VALUES (?, ?, ?, ?, ?)').bind(id, h.id, ref, statement, user.id)], 'claim_exists');
  return Array.isArray(r) ? { ok: true, claim: { uid: id, ref, statement } } : r;
}

/** Links items to a claim. An item outside this handbook refuses the whole call; one already linked stays as it is. */
export async function linkItems(env: Env, user: User, book: string, claim: string, body: any): Out<{ linked: number; already_linked: number }> {
  const raw: unknown[] = Array.isArray(body.items) ? body.items : [];
  const items = [...new Set(raw)];
  if (!items.length || items.length > BATCH_MAX || !items.every((i) => typeof i === 'string')) return no(400, 'invalid_links');
  const c = await claimOf(env, book, claim);
  if (!c) return no(404, 'claim_not_found');
  const list = JSON.stringify(items);
  const { results: found } = await env.DB.prepare(
    'SELECT i.uid FROM handbook_items i JOIN handbook_editions e ON e.id = i.edition_id WHERE e.handbook_id = ? AND i.uid IN (SELECT value FROM json_each(?))',
  ).bind(c.handbook_id, list).all<{ uid: string }>();
  const known = new Set(found.map((f) => f.uid));
  const unknown = items.filter((i) => !known.has(i as string));
  if (unknown.length) return no(404, 'item_not_found', { items: unknown });
  const r = await commit(env, user, 'handbook_claim_linked', { handbook: book, claim, items }, [env.DB.prepare(
    'INSERT OR IGNORE INTO handbook_claim_items (claim_id, item_id, linked_by_user_id) SELECT ?, id, ? FROM handbook_items WHERE uid IN (SELECT value FROM json_each(?))',
  ).bind(c.id, user.id, list)], 'already_exists');
  if (!Array.isArray(r)) return r;
  const linked = Number(r[0].meta?.changes ?? 0);
  return { ok: true, linked, already_linked: items.length - linked };
}

/** Takes back a link made by mistake. */
export async function unlinkItem(env: Env, user: User, book: string, claim: string, item: string): Out<{ unlinked: true }> {
  const c = await claimOf(env, book, claim);
  if (!c) return no(404, 'claim_not_found');
  const link = await env.DB.prepare('SELECT l.item_id FROM handbook_claim_items l JOIN handbook_items i ON i.id = l.item_id WHERE l.claim_id = ? AND i.uid = ?').bind(c.id, item).first<{ item_id: number }>();
  if (!link) return no(404, 'link_not_found');
  const r = await commit(env, user, 'handbook_claim_unlinked', { handbook: book, claim, item },
    [env.DB.prepare('DELETE FROM handbook_claim_items WHERE claim_id = ? AND item_id = ?').bind(c.id, link.item_id)], 'already_exists');
  if (!Array.isArray(r)) return r;
  return Number(r[0].meta?.changes) ? { ok: true, unlinked: true } : no(404, 'link_not_found');
}

export async function addCorrection(env: Env, user: User, book: string, claim: string, body: any): Out<{ correction: { uid: string; ref: string; change_note: string } }> {
  const ref = words(body.ref, 80), note = words(body.change_note, 1000);
  if (!ref || !note) return no(400, 'invalid_correction');
  const c = await claimOf(env, book, claim);
  if (!c) return no(404, 'claim_not_found');
  const id = uid();
  const r = await commit(env, user, 'handbook_correction_recorded', { handbook: book, claim, correction: id, ref },
    [env.DB.prepare('INSERT INTO handbook_corrections (uid, claim_id, ref, change_note, created_by_user_id) VALUES (?, ?, ?, ?, ?)').bind(id, c.id, ref, note, user.id)], 'correction_exists');
  return Array.isArray(r) ? { ok: true, correction: { uid: id, ref, change_note: note } } : r;
}

/** Marks a mistaken correction as withdrawn, once and with a reason. It stays in the history and its impact stays readable. */
export async function withdrawCorrection(env: Env, user: User, book: string, correction: string, body: any): Out<{ withdrawn: true }> {
  const reason = words(body.reason, 1000);
  if (!reason) return no(400, 'invalid_reason');
  const k = await env.DB.prepare('SELECT k.id FROM handbook_corrections k JOIN handbook_claims c ON c.id = k.claim_id JOIN handbooks h ON h.id = c.handbook_id WHERE k.uid = ? AND h.uid = ?').bind(correction, book).first<{ id: number }>();
  if (!k) return no(404, 'correction_not_found');
  const r = await commit(env, user, 'handbook_correction_withdrawn', { handbook: book, correction, reason },
    [env.DB.prepare("UPDATE handbook_corrections SET withdrawn_at = datetime('now'), withdrawn_by_user_id = ?, withdrawn_reason = ? WHERE id = ? AND withdrawn_at IS NULL").bind(user.id, reason, k.id)], 'already_exists');
  if (!Array.isArray(r)) return r;
  return Number(r[0].meta?.changes) ? { ok: true, withdrawn: true } : no(409, 'already_withdrawn');
}

export async function listHandbooks(env: Env): Out<{ handbooks: unknown[] }> {
  const { results } = await env.DB.prepare('SELECT uid, title, created_at FROM handbooks ORDER BY id').all();
  return { ok: true, handbooks: results };
}

type EditionRow = Row & { audience: Audience; supervised: number; paper_first: number };
type ItemRow = Row & { edition_id: number; kind: ItemKind; ref: string; title: string | null; position: number };
const EDITIONS_SQL = "SELECT id, uid, audience, supervised, paper_first FROM handbook_editions WHERE handbook_id = ? ORDER BY CASE audience WHEN 'kids' THEN 1 WHEN 'beginner' THEN 2 ELSE 3 END";
const ITEMS_SQL = 'SELECT i.id, i.uid, i.edition_id, i.kind, i.ref, i.title, i.position FROM handbook_items i JOIN handbook_editions e ON e.id = i.edition_id WHERE e.handbook_id = ? ORDER BY i.edition_id, i.kind, i.position';
const editionOut = (e: EditionRow) => ({ uid: e.uid, audience: e.audience, supervised: !!e.supervised, paper_first: !!e.paper_first });

/** One handbook: its editions with their items in reading order, its claims and their corrections. */
export async function readHandbook(env: Env, book: string): Out<{ handbook: unknown; editions: unknown[]; claims: unknown[] }> {
  const h = await handbookOf(env, book);
  if (!h) return no(404, 'handbook_not_found');
  const [ed, it, cl, co] = await env.DB.batch<any>([
    env.DB.prepare(EDITIONS_SQL).bind(h.id), env.DB.prepare(ITEMS_SQL).bind(h.id),
    env.DB.prepare('SELECT c.id, c.uid, c.ref, c.statement, (SELECT COUNT(*) FROM handbook_claim_items l WHERE l.claim_id = c.id) AS linked_items FROM handbook_claims c WHERE c.handbook_id = ? ORDER BY c.id').bind(h.id),
    env.DB.prepare('SELECT k.uid, k.claim_id, k.ref, k.change_note, k.created_at, k.withdrawn_at, k.withdrawn_reason, (SELECT COUNT(*) FROM handbook_correction_items t WHERE t.correction_id = k.id) AS items_when_recorded FROM handbook_corrections k JOIN handbook_claims c ON c.id = k.claim_id WHERE c.handbook_id = ? ORDER BY k.id').bind(h.id),
  ]);
  const items = it.results as ItemRow[];
  return {
    ok: true, handbook: { uid: h.uid, title: h.title, created_at: h.created_at },
    editions: (ed.results as EditionRow[]).map((e) => ({ ...editionOut(e), items: items.filter((i) => i.edition_id === e.id).map((i) => ({ uid: i.uid, kind: i.kind, ref: i.ref, title: i.title, position: i.position, staff_only: STAFF_ONLY.includes(i.kind) })) })),
    claims: cl.results.map(({ id, ...c }: any) => ({ ...c, source_version: null, corrections: co.results.filter((k: any) => k.claim_id === id).map(({ claim_id: _, ...k }: any) => k) })),
  };
}

type Named = { uid: string; ref: string; title: string | null; position: number };
export type Cell = {
  /** Not recorded: no item of this kind in this edition has a link to any claim, so nothing can be said. */
  state: 'recorded' | 'not_recorded';
  /** Items that rest on this claim; null when not recorded, never 0 in its place. */
  affected: number | null;
  /** True when every item of the kind has a link to some claim, so the count is the whole answer. */
  complete: boolean;
  items: number; linked: number; never_linked: number;
  resting: Named[];
  /** The items nobody has linked to any claim: what an incomplete count leaves out. */
  unlinked: Named[];
};

/** One kind in one edition. `any` holds the items with a link to some claim, `here` those that rest on this one. */
export function cellOf(items: readonly ItemRow[], any: ReadonlySet<number>, here: ReadonlySet<number>): Cell {
  const linked = items.filter((i) => any.has(i.id)).length;
  const named = (keep: (i: ItemRow) => boolean) => items.filter(keep).map(({ uid: u, ref, title, position }) => ({ uid: u, ref, title, position }));
  const resting = named((i) => here.has(i.id)), unlinked = named((i) => !any.has(i.id));
  return {
    state: linked ? 'recorded' : 'not_recorded', affected: linked ? resting.length : null, complete: linked > 0 && linked === items.length,
    items: items.length, linked, never_linked: items.length - linked, resting, unlinked,
  };
}

/**
 * What one correction touches, per kind and edition (board PCE-01), and the passages not linked to its claim. The
 * figures are today's links; `since_recorded` names each item linked or unlinked after the correction was recorded. All the
 * reads are one batch, so the counts agree with each other; a failed read throws and the route says Unavailable.
 */
export async function impactOf(env: Env, book: string, correction: string): Out<Record<string, unknown>> {
  const k = await env.DB.prepare(
    `SELECT k.uid, k.ref, k.change_note, k.created_at, k.id, k.withdrawn_at, k.withdrawn_reason, c.id AS claim_id, c.uid AS claim_uid, c.ref AS claim_ref, c.statement, h.id AS handbook_id
     FROM handbook_corrections k JOIN handbook_claims c ON c.id = k.claim_id JOIN handbooks h ON h.id = c.handbook_id WHERE k.uid = ? AND h.uid = ?`,
  ).bind(correction, book).first<any>();
  if (!k) return no(404, 'correction_not_found');
  const [ed, it, ln, was] = await env.DB.batch<any>([
    env.DB.prepare(EDITIONS_SQL).bind(k.handbook_id), env.DB.prepare(ITEMS_SQL).bind(k.handbook_id),
    env.DB.prepare('SELECT l.item_id, MAX(l.claim_id = ?) AS here FROM handbook_claim_items l JOIN handbook_claims c ON c.id = l.claim_id WHERE c.handbook_id = ? GROUP BY l.item_id').bind(k.claim_id, k.handbook_id),
    env.DB.prepare('SELECT item_id FROM handbook_correction_items WHERE correction_id = ?').bind(k.id),
  ]);
  const editions = ed.results as EditionRow[], items = it.results as ItemRow[];
  const any = new Set<number>(ln.results.map((l: any) => Number(l.item_id)));
  const here = new Set<number>(ln.results.filter((l: any) => Number(l.here) === 1).map((l: any) => Number(l.item_id)));
  const audience = new Map(editions.map((e) => [e.id, e.audience]));
  const rows = ITEM_KINDS.map((kind) => {
    const cells = editions.map((e) => ({ edition: e.audience, ...cellOf(items.filter((i) => i.edition_id === e.id && i.kind === kind), any, here) }));
    const known = cells.filter((c) => c.state === 'recorded');
    return {
      kind, staff_only: STAFF_ONLY.includes(kind), cells,
      total: { affected: known.length ? known.reduce((n, c) => n + (c.affected ?? 0), 0) : null, not_recorded_editions: cells.length - known.length, complete: cells.length > 0 && cells.every((c) => c.complete) },
    };
  });
  const then = new Set<number>(was.results.map((l: any) => Number(l.item_id)));
  const changed = (from: ReadonlySet<number>, to: ReadonlySet<number>) => items.filter((i) => to.has(i.id) && !from.has(i.id)).map((i) => ({ uid: i.uid, edition: audience.get(i.edition_id), kind: i.kind, ref: i.ref, title: i.title }));
  const byEdition = editions.map((e) => { const { resting: _, unlinked: __, ...c } = cellOf(items.filter((i) => i.edition_id === e.id), any, here); return { edition: e.audience, ...c }; });
  const apart = items.filter((i) => i.kind === 'passage' && !here.has(i.id));
  return {
    ok: true,
    correction: { uid: k.uid, ref: k.ref, change_note: k.change_note, recorded_at: k.created_at, reviewer: null, withdrawn: k.withdrawn_at ? { at: k.withdrawn_at, reason: k.withdrawn_reason } : null },
    claim: { uid: k.claim_uid, ref: k.claim_ref, statement: k.statement, source_version: null },
    editions: editions.map(editionOut), by_edition: byEdition, rows,
    since_recorded: { items_when_recorded: then.size, linked: changed(then, here), unlinked: changed(here, then) },
    passages_not_linked: {
      count: apart.length, linked_to_another_claim: apart.filter((i) => any.has(i.id)).length, never_linked: apart.filter((i) => !any.has(i.id)).length,
      passages: apart.map((i) => ({ uid: i.uid, edition: audience.get(i.edition_id), ref: i.ref, title: i.title, linked_to_another_claim: any.has(i.id) })),
    },
  };
}
