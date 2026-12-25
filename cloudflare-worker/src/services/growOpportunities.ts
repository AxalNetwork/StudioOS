/**
 * D10640 part 1 (#10640) — a venture's customer opportunities: owner, next action, buyer criterion and date, and an
 * import that merges a repeated row into the opportunity it already made. Nothing here sends a message or records money.
 */
import type { Env, User } from '../types';
import { calendarDay } from './growKpis';
import { channelMembers } from './growChannels';
import { channelOwner, oneOf, Refused, str } from './growWriters';
import { logCycleWriteStatement } from './cycleActivity';
import { opportunityStates, opportunityWork } from './growOpportunityDelivery';
import { collectionDetail, collectionStates } from './growOpportunityCollection';
import { renewalChanged, renewalDecision, renewalHistory, renewalStates } from './growOpportunityRenewals';
import { accessTo, accessToAll, closedToImport, grantsOf, limitDetail, limitItem, type Access } from './growOpportunityAccess';
import { reviewsOf } from './growOpportunityReviews';

type Body = Record<string, unknown>;
export const STAGES = ['lead', 'qualified', 'paid_pilot', 'customer', 'lost'] as const;
type Stage = (typeof STAGES)[number];
/** What a qualified opportunity must hold, in the order a page asks for it. */
const REQUIRED = ['owner_user_id', 'next_action', 'buyer_criterion', 'next_action_on'] as const;
const MISSING_WORDS: Record<(typeof REQUIRED)[number], string> = {
  owner_user_id: 'an owner', next_action: 'a next action', buyer_criterion: 'the buyer’s criterion', next_action_on: 'a date',
};
export const IMPORT_MAX = 200;
const PAGE = 100;

type Fields = {
  name: string; contact_name: string | null; contact_email: string | null; stage: Stage; owner_user_id: number | null;
  next_action: string | null; next_action_on: string | null; buyer_criterion: string | null; lost_reason: string | null; lost_on: string | null;
};
type Row = Fields & { id: number; uid: string; name_key: string; qualified_at: string | null; revision: number; created_at: string; updated_at: string; owner_name: string | null };
const COLUMNS = ['name', 'contact_name', 'contact_email', 'stage', 'owner_user_id', 'next_action', 'next_action_on', 'buyer_criterion', 'lost_reason', 'lost_on'] as const;

const uidOf = () => crypto.randomUUID().replace(/-/g, '');
const today = (now: Date) => now.toISOString().slice(0, 10);
const isUnique = (e: unknown) => String((e as Error).message).toLowerCase().includes('unique');
const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const safeName = (v: unknown) => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);

/** Text that is refused when too long, never cut: a cut criterion would say something the buyer did not. */
function text(v: unknown, max: number, field: string, words: string): string | null {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw new Refused(400, `${words} is text`, field);
  const s = v.trim();
  if (s.length > max) throw new Refused(400, `${words} is at most ${max} characters`, field);
  return s || null;
}
function dayOf(v: unknown, field: string): string | null {
  if (v == null || v === '') return null;
  const d = calendarDay(v);
  if (!d) throw new Refused(400, 'Give a real date, written YYYY-MM-DD', field);
  return d;
}
function emailOf(v: unknown): string | null {
  const e = text(v, 200, 'contact_email', 'An email address')?.toLowerCase() ?? null;
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Refused(400, 'Give a full email address', 'contact_email');
  return e;
}

/** The fields a body sends, checked one by one. A field it leaves out is not in the result. */
async function given(env: Env, pid: number, b: Body): Promise<Partial<Fields>> {
  const f: Partial<Fields> = {};
  if (b.name !== undefined) {
    const name = text(b.name, 160, 'name', 'A customer’s name');
    if (!name) throw new Refused(400, 'Name the customer', 'name');
    f.name = name;
  }
  if (b.contact_name !== undefined) f.contact_name = text(b.contact_name, 160, 'contact_name', 'A contact’s name');
  if (b.contact_email !== undefined) f.contact_email = emailOf(b.contact_email);
  if (b.stage !== undefined) f.stage = oneOf(b.stage, STAGES, 'stage', true)!;
  if (b.owner_user_id !== undefined) f.owner_user_id = await channelOwner(env, pid, b.owner_user_id);
  if (b.next_action !== undefined) f.next_action = text(b.next_action, 300, 'next_action', 'A next action');
  if (b.next_action_on !== undefined) f.next_action_on = dayOf(b.next_action_on, 'next_action_on');
  if (b.buyer_criterion !== undefined) f.buyer_criterion = text(b.buyer_criterion, 300, 'buyer_criterion', 'The buyer’s criterion');
  if (b.lost_reason !== undefined) f.lost_reason = text(b.lost_reason, 500, 'lost_reason', 'A reason');
  if (b.lost_on !== undefined) f.lost_on = dayOf(b.lost_on, 'lost_on');
  return f;
}

const missingOf = (f: Fields) => REQUIRED.filter((k) => f[k] == null);

/** The rules a whole opportunity meets, whatever changed: qualified and later need all four, and a lost one keeps its reason. */
function settle(f: Fields, now: Date): Fields {
  if (f.stage === 'lost') {
    if (!f.lost_reason) throw new Refused(400, 'Say why this opportunity was lost', 'lost_reason');
    return { ...f, lost_on: f.lost_on ?? today(now) };
  }
  const missing = missingOf(f);
  if (f.stage !== 'lead' && missing.length) {
    throw new Refused(400, `Not qualified yet: record ${missing.map((k) => MISSING_WORDS[k]).join(', ')}`, missing[0]);
  }
  return { ...f, lost_reason: null, lost_on: null };
}

// ── Finding the opportunity a row belongs to ────────────────────────────────

type Identity = { name: string; email: string | null; ref: string | null };
const emailKey = (e: string) => `email:${e}`;
const nameKey = (n: string) => `name:${fold(n)}`;
/** A name is a key only for a row that carries nothing better. */
const keysOf = (i: Identity) => {
  const strong = [i.ref, i.email && emailKey(i.email)].filter((k): k is string => !!k);
  return strong.length ? strong : [nameKey(i.name)];
};
type Match = { is: 'none' } | { is: 'one'; id: number } | { is: 'conflict'; reason: string };

/**
 * By the source's id or the email first. Failing that by name, and then only an opportunity that holds no other email,
 * and no other id from the same system: two customers can share a name.
 */
async function find(env: Env, pid: number, i: Identity): Promise<Match> {
  const byKey = (await env.DB.prepare('SELECT DISTINCT opportunity_id AS id FROM grow_opportunity_keys WHERE project_id = ? AND key IN (SELECT value FROM json_each(?))')
    .bind(pid, JSON.stringify(keysOf(i))).all<{ id: number }>()).results ?? [];
  if (byKey.length > 1) return { is: 'conflict', reason: 'Its id and its email belong to two different opportunities.' };
  if (byKey.length) return { is: 'one', id: byKey[0].id };
  const system = i.ref ? i.ref.slice(0, i.ref.lastIndexOf('\n') + 1) : null;
  const byName = (await env.DB.prepare(`SELECT o.id FROM grow_opportunities o WHERE o.project_id = ? AND o.name_key = ?
    AND (? IS NULL OR o.contact_email IS NULL)
    AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM grow_opportunity_keys k WHERE k.opportunity_id = o.id AND substr(k.key, 1, length(?)) = ?)) LIMIT 2`)
    .bind(pid, fold(i.name), i.email, system, system, system).all<{ id: number }>()).results ?? [];
  if (byName.length > 1) return { is: 'conflict', reason: 'Two opportunities have this name. Add an email or an id to say which one it is.' };
  return byName.length ? { is: 'one', id: byName[0].id } : { is: 'none' };
}

// ── Writes ──────────────────────────────────────────────────────────────────

/** What changed, by field. A contact's name and email say that they changed, never what they were. */
function changesOf(before: Partial<Fields>, after: Fields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of COLUMNS) {
    if ((before[k] ?? null) === after[k]) continue;
    out[k] = k === 'contact_name' || k === 'contact_email' ? { changed: true } : { from: before[k] ?? null, to: after[k] };
  }
  return out;
}
const log = (env: Env, pid: number, user: User, uid: string | null, action: string, summary: string) =>
  logCycleWriteStatement(env, { projectId: pid, userId: user.id, cycle: 'grow', module: 'product-improvement', entityId: uid, action, summary });

const keyStatement = (env: Env, pid: number, uid: string, key: string) =>
  env.DB.prepare('INSERT INTO grow_opportunity_keys (project_id, key, opportunity_id) SELECT ?, ?, id FROM grow_opportunities WHERE uid = ?').bind(pid, key, uid);

/** The insert, its keys and its first event, together. A key another row took meanwhile fails all of it. */
function insertStatements(env: Env, pid: number, user: User, uid: string, f: Fields, keys: string[], kind: 'added' | 'imported', now: Date) {
  return [
    env.DB.prepare(`INSERT INTO grow_opportunities (uid, project_id, name, name_key, contact_name, contact_email, stage, owner_user_id, next_action, next_action_on,
      buyer_criterion, qualified_at, lost_reason, lost_on, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(uid, pid, f.name, fold(f.name), f.contact_name, f.contact_email, f.stage, f.owner_user_id, f.next_action, f.next_action_on, f.buyer_criterion,
        f.stage === 'lead' || f.stage === 'lost' ? null : now.toISOString(), f.lost_reason, f.lost_on, user.id, now.toISOString(), now.toISOString()),
    ...keys.map((k) => keyStatement(env, pid, uid, k)),
    env.DB.prepare('INSERT INTO grow_opportunity_events (opportunity_id, revision, kind, changes_json, by_user_id, at) SELECT id, 1, ?, ?, ?, ? FROM grow_opportunities WHERE uid = ?')
      .bind(kind, JSON.stringify(changesOf({}, f)), user.id, now.toISOString(), uid),
  ];
}

/** The change, any new keys and the event of the next revision, together. A save from an older revision fails on that event. */
function updateStatements(env: Env, pid: number, user: User, row: Row, f: Fields, keys: string[], kind: 'merged' | 'changed', now: Date) {
  const qualified = f.stage === 'lead' ? null : row.qualified_at ?? (f.stage === 'lost' ? null : now.toISOString());
  return [
    env.DB.prepare('INSERT INTO grow_opportunity_events (opportunity_id, revision, kind, changes_json, by_user_id, at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(row.id, row.revision + 1, kind, JSON.stringify(changesOf(row, f)), user.id, now.toISOString()),
    env.DB.prepare(`UPDATE grow_opportunities SET name = ?, name_key = ?, contact_name = ?, contact_email = ?, stage = ?, owner_user_id = ?, next_action = ?, next_action_on = ?,
      buyer_criterion = ?, qualified_at = ?, lost_reason = ?, lost_on = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?`)
      .bind(f.name, fold(f.name), f.contact_name, f.contact_email, f.stage, f.owner_user_id, f.next_action, f.next_action_on, f.buyer_criterion, qualified,
        f.lost_reason, f.lost_on, row.revision + 1, now.toISOString(), row.id, row.revision),
    ...keys.map((k) => keyStatement(env, pid, row.uid, k)),
  ];
}

const BLANK: Fields = { name: '', contact_name: null, contact_email: null, stage: 'lead', owner_user_id: null, next_action: null, next_action_on: null, buyer_criterion: null, lost_reason: null, lost_on: null };
const TAKEN = 'This customer already has an opportunity. Open it instead.';

async function rowById(env: Env, id: number): Promise<Row> {
  return (await env.DB.prepare('SELECT o.*, u.name AS owner_name FROM grow_opportunities o LEFT JOIN users u ON u.id = o.owner_user_id WHERE o.id = ?').bind(id).first<Row>())!;
}
/** One of this venture's opportunities; another venture's is not found. */
async function owned(env: Env, pid: number, uid: string): Promise<Row> {
  const row = await env.DB.prepare('SELECT o.*, u.name AS owner_name FROM grow_opportunities o LEFT JOIN users u ON u.id = o.owner_user_id WHERE o.uid = ? AND o.project_id = ?')
    .bind(uid, pid).first<Row>();
  if (!row) throw new Refused(404, 'No such opportunity');
  return row;
}
async function taken(env: Env, id: number) {
  return new Refused(409, TAKEN, 'name', { code: 'opportunity_exists', uid: (await rowById(env, id)).uid });
}

export async function addOpportunity(env: Env, pid: number, user: User, b: Body, now = new Date()): Promise<{ uid: string; revision: number }> {
  const sent = await given(env, pid, b);
  if (!sent.name) throw new Refused(400, 'Name the customer', 'name');
  const f = settle({ ...BLANK, ...sent }, now);
  const who: Identity = { name: f.name, email: f.contact_email, ref: null };
  const match = await find(env, pid, who);
  if (match.is === 'one') throw await taken(env, match.id);
  if (match.is === 'conflict') throw new Refused(409, match.reason, 'name', { code: 'opportunity_ambiguous' });
  const uid = uidOf();
  try {
    await env.DB.batch([...insertStatements(env, pid, user, uid, f, keysOf(who), 'added', now), log(env, pid, user, uid, 'grow_opportunity_added', 'Opportunity added')]);
  } catch (e) {
    if (!isUnique(e)) throw e;
    const again = await find(env, pid, who);
    throw again.is === 'one' ? await taken(env, again.id) : new Refused(409, TAKEN, 'name', { code: 'opportunity_exists' });
  }
  return { uid, revision: 1 };
}

export async function updateOpportunity(env: Env, pid: number, user: User, uid: string, b: Body, now = new Date()): Promise<{ uid: string; revision: number }> {
  const row = await owned(env, pid, uid);
  const stale = () => new Refused(409, 'Someone changed this opportunity after you opened it. Nothing was saved. Reload to see the current one.', 'revision', { code: 'opportunity_changed' });
  if (!Number.isSafeInteger(b.revision)) throw new Refused(400, 'Send the revision you opened', 'revision');
  if (b.revision !== row.revision) throw stale();
  const before = Object.fromEntries(COLUMNS.map((k) => [k, row[k]])) as unknown as Fields;
  const f = settle({ ...before, ...await given(env, pid, b) }, now);
  if (!Object.keys(changesOf(before, f)).length) return { uid, revision: row.revision };
  // A new email joins the old ones. An email that is cleared takes them all with it.
  const held = new Set(((await env.DB.prepare('SELECT key FROM grow_opportunity_keys WHERE opportunity_id = ?').bind(row.id).all<{ key: string }>()).results ?? []).map((k) => k.key));
  const keys = f.contact_email && !held.has(emailKey(f.contact_email)) ? [emailKey(f.contact_email)] : [];
  const cleared = before.contact_email && !f.contact_email;
  try {
    await env.DB.batch([
      ...updateStatements(env, pid, user, row, f, keys, 'changed', now),
      ...(cleared ? [env.DB.prepare("DELETE FROM grow_opportunity_keys WHERE opportunity_id = ? AND key LIKE 'email:%'").bind(row.id)] : []),
      log(env, pid, user, uid, 'grow_opportunity_updated', 'Opportunity updated'),
    ]);
  } catch (e) {
    if (!isUnique(e)) throw e;
    const current = await rowById(env, row.id);
    if (current.revision !== row.revision) throw stale();
    throw new Refused(409, 'Another opportunity already uses that email', 'contact_email', { code: 'opportunity_exists' });
  }
  return { uid, revision: row.revision + 1 };
}

/** Records a renewal decision. Not renewing loses the customer, with the same reason, in the same write. */
export async function recordRenewal(env: Env, pid: number, user: User, uid: string, b: Body, now = new Date()): Promise<{ uid: string; seq: number }> {
  const row = await owned(env, pid, uid);
  if (row.stage === 'lost') throw new Refused(409, 'This opportunity is lost. Reopen it before recording a renewal decision.', 'decision', { code: 'opportunity_lost' });
  const d = await renewalDecision(env, row.id, user, b, now);
  const before = Object.fromEntries(COLUMNS.map((k) => [k, row[k]])) as unknown as Fields;
  const lost = d.decision === 'not_renewing' ? updateStatements(env, pid, user, row, { ...before, stage: 'lost', lost_reason: d.reason, lost_on: d.on }, [], 'changed', now) : [];
  try {
    await env.DB.batch([d.statement, ...lost, log(env, pid, user, uid, `grow_opportunity_renewal_${d.decision}`, 'Renewal decision recorded')]);
  } catch (e) { if (isUnique(e)) throw renewalChanged(); throw e; }
  return { uid: d.uid, seq: d.seq };
}

// ── Import ──────────────────────────────────────────────────────────────────

const IMPORTED = ['contact_name', 'contact_email', 'next_action', 'next_action_on', 'buyer_criterion'] as const;
type Outcome = { row: number; outcome: 'created' | 'merged' | 'unchanged' | 'conflict' | 'refused'; uid?: string; reason?: string; field?: string | null };

/**
 * Each row becomes a new lead, or fills blanks on the opportunity it matches. An import never replaces what a person
 * recorded, never changes a stage or an owner, and never sends a message.
 */
async function importRow(env: Env, pid: number, user: User, raw: unknown, system: string, closed: Set<number>, now: Date): Promise<Omit<Outcome, 'row'>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { outcome: 'refused', reason: 'This row could not be read.', field: null };
  const r = raw as Body;
  let sent: Partial<Fields>; let ref: string | null;
  try {
    sent = await given(env, pid, Object.fromEntries(['name', ...IMPORTED].map((k) => [k, r[k] ?? null])));
    const id = text(typeof r.external_id === 'number' ? String(r.external_id) : r.external_id, 160, 'external_id', 'A source id');
    ref = id && `ref:${system}\n${id}`;
  } catch (e) {
    if (e instanceof Refused) return { outcome: 'refused', reason: e.sentence, field: e.field };
    throw e;
  }
  const f: Fields = { ...BLANK, ...sent };
  const who: Identity = { name: f.name, email: f.contact_email, ref };
  for (let attempt = 0; ; attempt += 1) {
    const match = await find(env, pid, who);
    if (match.is === 'conflict') return { outcome: 'conflict', reason: match.reason };
    if (match.is === 'one' && closed.has(match.id)) return { outcome: 'refused', reason: 'This customer already has an opportunity, and changing it is not part of what you do there.', field: null };
    try {
      if (match.is === 'none') {
        const uid = uidOf();
        await env.DB.batch(insertStatements(env, pid, user, uid, f, keysOf(who), 'imported', now));
        return { outcome: 'created', uid };
      }
      const row = await rowById(env, match.id);
      const next = { ...Object.fromEntries(COLUMNS.map((k) => [k, row[k]])) } as unknown as Fields;
      for (const k of IMPORTED) if (next[k] == null) next[k] = f[k];
      const held = new Set(((await env.DB.prepare('SELECT key FROM grow_opportunity_keys WHERE opportunity_id = ?').bind(row.id).all<{ key: string }>()).results ?? []).map((k) => k.key));
      const keys = keysOf(who).filter((k) => !held.has(k));
      if (Object.keys(changesOf(row, next)).length) await env.DB.batch(updateStatements(env, pid, user, row, next, keys, 'merged', now));
      else if (keys.length) await env.DB.batch(keys.map((k) => keyStatement(env, pid, row.uid, k)));
      else return { outcome: 'unchanged', uid: row.uid };
      return { outcome: 'merged', uid: row.uid };
    } catch (e) {
      // Another import or a save took the key or the revision first: look again, and it is now a match.
      if (!isUnique(e) || attempt >= 2) throw e;
    }
  }
}

export async function importOpportunities(env: Env, pid: number, user: User, b: Body, now = new Date()) {
  if (!Array.isArray(b.rows) || !b.rows.length) throw new Refused(400, 'There are no rows to import', 'rows');
  if (b.rows.length > IMPORT_MAX) throw new Refused(400, `Import at most ${IMPORT_MAX} rows at a time`, 'rows');
  const system = fold(str(b.system, 60) ?? 'file');
  const rows: Outcome[] = []; const closed = await closedToImport(env, pid, user);
  // One at a time: a row repeated inside the file must find the one before it.
  for (const [i, raw] of b.rows.entries()) rows.push({ row: i + 1, ...await importRow(env, pid, user, raw, system, closed, now) });
  const count = (o: Outcome['outcome']) => rows.filter((r) => r.outcome === o).length;
  const matched = count('merged') + count('unchanged');
  await env.DB.batch([log(env, pid, user, null, 'grow_opportunities_imported', `Opportunities imported: ${rows.length} rows, ${count('created')} new, ${matched} matched`)]);
  return { read: rows.length, created: count('created'), matched, conflicts: count('conflict'), refused: count('refused'), messages_sent: 0, rows };
}

// ── Reads ───────────────────────────────────────────────────────────────────

/** Contacts are for the people who can change the venture; an advisor sees that one is recorded, not who. */
function view(r: Row, canWrite: boolean) {
  const lost = r.stage === 'lost';
  return {
    uid: r.uid, name: r.name, stage: r.stage, revision: r.revision,
    owner: r.owner_user_id == null ? null : { user_id: r.owner_user_id, name: safeName(r.owner_name) },
    contact: canWrite ? { name: r.contact_name, email: r.contact_email } : null,
    contact_reason: canWrite ? null : 'Contact details are shown only to people who can change this venture.',
    next_action: lost ? null : r.next_action, next_action_on: lost ? null : r.next_action_on, next_action_reason: lost ? 'No next action: lost' : r.next_action ? null : 'Not recorded',
    buyer_criterion: r.buyer_criterion, qualified_at: r.qualified_at, missing: lost ? [] : missingOf(r),
    lost_reason: r.lost_reason, lost_on: r.lost_on, created_at: r.created_at, updated_at: r.updated_at,
  };
}

/** The five dated states of each opportunity: one read for the people a function limits, and one for everyone else. */
async function statesOf(env: Env, rows: Row[], access: Map<number, Access>, canWrite: boolean) {
  const part = async (some: Row[], can: boolean) => {
    const ids = some.map((r) => r.id);
    const [states, money, renewals] = await Promise.all([opportunityStates(env, ids, can), collectionStates(env, ids, can), renewalStates(env, ids, can)]);
    return some.map((r) => {
      const a = access.get(r.id)!;
      return [r.id, { ...limitItem({ ...view(r, can), ...states.get(r.id)!, collection: money.get(r.id)!, renewal: renewals.get(r.id)! }, a), access: { functions: a.functions, edits: a.edits, can_grant: a.can_grant } }] as const;
    });
  };
  const limited = (r: Row) => access.get(r.id)!.sees !== null;
  return new Map((await Promise.all([part(rows.filter(limited), true), part(rows.filter((r) => !limited(r)), canWrite)])).flat());
}

/** Sorted by next action date, open ones first, then those with no date, then lost. `members` is who may own one, for a reader who can choose. */
export async function opportunityList(env: Env, pid: number, user: User, canWrite: boolean, q: { offset?: string } = {}) {
  const offset = q.offset === undefined ? 0 : Number(q.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Refused(400, 'offset is a whole number, 0 or more', 'offset');
  const [page, total, members] = await Promise.all([
    env.DB.prepare(`SELECT o.*, u.name AS owner_name FROM grow_opportunities o LEFT JOIN users u ON u.id = o.owner_user_id
      WHERE o.project_id = ? ORDER BY o.stage = 'lost', o.next_action_on IS NULL, o.next_action_on, o.id LIMIT ? OFFSET ?`).bind(pid, PAGE, offset).all<Row>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM grow_opportunities WHERE project_id = ?').bind(pid).first<{ n: number }>(),
    canWrite ? channelMembers(env, pid) : null,
  ]);
  const rows = page.results ?? [];
  const items = await statesOf(env, rows, await accessToAll(env, user, rows.map((r) => r.id), canWrite), canWrite);
  const n = total?.n ?? 0;
  return { items: rows.map((r) => items.get(r.id)!), total: n, next_offset: offset + rows.length < n && rows.length ? offset + rows.length : null, can_write: canWrite, members: members?.map(({ user_id, name }) => ({ user_id, name })) ?? null };
}

export async function opportunityDetail(env: Env, pid: number, user: User, uid: string, canWrite: boolean) {
  const [row, access] = await Promise.all([owned(env, pid, uid), accessTo(env, pid, user, uid, canWrite)]);
  const can = canWrite || access.sees !== null;
  const events = (await env.DB.prepare(`SELECT e.revision, e.kind, e.changes_json, e.at, u.name AS by_name FROM grow_opportunity_events e LEFT JOIN users u ON u.id = e.by_user_id
    WHERE e.opportunity_id = ? ORDER BY e.revision DESC LIMIT 100`).bind(row.id).all<{ revision: number; kind: string; changes_json: string; at: string; by_name: string | null }>()).results ?? [];
  // Who may own one or deliver, for a person who can choose.
  const chooses = access.edits.some((p) => p === 'next_action' || p === 'deliverables' || p === 'recovery');
  const [states, work, cash, decisions, grants, reviews, members, founders] = await Promise.all([statesOf(env, [row], new Map([[row.id, access]]), canWrite), opportunityWork(env, row.id, can),
    collectionDetail(env, row.id, can), renewalHistory(env, row.id, can), access.can_grant ? grantsOf(env, row.id) : null, reviewsOf(env, row.id), chooses ? channelMembers(env, pid) : null,
    env.DB.prepare('SELECT u.id FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ?').bind(pid).all<{ id: number }>()]);
  const leads = new Set((founders.results ?? []).map((f) => f.id));
  return limitDetail({ opportunity: states.get(row.id)!, ...work, ...cash, renewals: decisions, reviews,
    history: events.map((e) => ({ revision: e.revision, kind: e.kind, changes: JSON.parse(e.changes_json) as Record<string, unknown>, at: e.at, by: safeName(e.by_name) })), grants,
    // The founder is never limited, so is marked for the page that sets who does what.
    members: members?.map(({ user_id, name }) => ({ user_id, name, founder: leads.has(user_id) })) ?? null, can_write: canWrite }, access);
}
