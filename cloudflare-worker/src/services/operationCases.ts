/**
 * D10662 part 2 (#10662) — a case for an operation whose outcome is unknown, so a Super Admin can record what really
 * happened. Orders only.
 *
 * Nothing here contacts a provider, grants, charges or sends. What is stuck is read through `unresolvedOperations.ts`,
 * unchanged. Every change names the revision its author read: a stale one is kept in the history as not applied and
 * changes nothing else. Stored text is codes, ids and days only, so no member detail can enter the history.
 */
import type { Env } from '../types';
import { decodeCursor, encodeCursor } from '../util/keyset';
import { isDay } from './runwayBridge/dates';
import { ITEM_PAGE_MAX, listUnresolved, type UnresolvedItem } from './unresolvedOperations';

export const CASE_KINDS = ['orders'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];
/** The owner's answer to Q3: one short list per action, as the boards draw it for an order. */
export const REASON_CODES = {
  evidence_requested: ['evidence_for_unknown_outcome'],
  outcome_recorded: ['entitlement_receipt_matches'],
  escalated: ['evidence_not_available'],
} as const;
export const OUTCOMES = ['granted_once', 'not_granted'] as const;
export const RECEIPT_SOURCES = ['provider', 'independent'] as const;
const SHOWS = ['granted', 'not_granted'] as const;
type Shows = (typeof SHOWS)[number];
export type CaseAction = keyof typeof REASON_CODES | 'receipt_recorded';
export const ESCALATED_LISTED = 100, HISTORY_LISTED = 200;
/** A reference such as EVR-2291, and a receipt's id. Neither can hold a sentence or an address. */
const REFERENCE = /^[A-Z]{2,6}-\d{1,10}$/, RECEIPT_REF = /^[A-Za-z0-9_-]{4,80}$/;

type Status = 400 | 404 | 409 | 503;
export class CaseRefusal extends Error {
  status: Status; code: string; sentence: string; extra: Record<string, unknown>;
  constructor(status: Status, code: string, sentence: string, extra: Record<string, unknown> = {}) { super(sentence); this.status = status; this.code = code; this.sentence = sentence; this.extra = extra; }
}
const no = (status: Status, code: string, sentence: string, extra?: Record<string, unknown>): never => { throw new CaseRefusal(status, code, sentence, extra); };

type CaseRow = {
  id: number; uid: string; kind: CaseKind; source_id: string; listed_reason: string; listed_age_at: string; revision: number;
  outcome: (typeof OUTCOMES)[number] | null; settled_at: string | null; escalated_at: string | null; opened_at: string;
};
type Receipt = { source: string; receipt_ref: string; shows: Shows; dated: string; recorded_by: number; recorded_at: string };
const CASE_SQL = 'SELECT id, uid, kind, source_id, listed_reason, listed_age_at, revision, outcome, settled_at, escalated_at, opened_at FROM operation_cases';
const rowOf = async (env: Env, uid: string): Promise<CaseRow> =>
  await env.DB.prepare(CASE_SQL + ' WHERE uid = ?').bind(uid).first<CaseRow>() ?? no(404, 'case_not_found', 'There is no such case.');
const publicCase = ({ id: _id, ...c }: CaseRow) => ({ ...c, state: c.outcome ? 'settled' : c.escalated_at ? 'escalated' : 'open' });

/** Whether an order is still listed as unresolved. `null` = the list could not answer, which is never "resolved". */
async function stillListed(env: Env, orderRef: string, ageAt: string, now: Date): Promise<UnresolvedItem | false | null> {
  let cursor: [string, string] = [ageAt, ''];
  for (;;) {
    const page = await listUnresolved(env, 'orders', now, cursor, ITEM_PAGE_MAX);
    if (page.status === 'blocked' || !page.items) return null;
    const hit = page.items.find((i) => i.id === orderRef);
    if (hit) return hit;
    const last = page.items[page.items.length - 1];
    if (!page.has_more || last.age_at > ageAt) return page.complete ? false : null;
    cursor = [last.age_at, String(last.id)];
  }
}

type Stage = { stage: string; state: 'recorded' | 'unknown' | 'not_recorded' | 'unreadable'; at: string | null };
/** The five stages, each from its own evidence. A stage with none is never read as done or as failed. */
async function stages(env: Env, c: CaseRow, receipts: Receipt[], now: Date): Promise<Stage[]> {
  let order: { created_at: string; paid_at: string | null; age_at: string } | null = null;
  let orderRead = true, listed: UnresolvedItem | false | null = null, granted: string | null = null;
  try {
    order = await env.DB.prepare('SELECT created_at, paid_at, datetime(COALESCE(paid_at, created_at)) AS age_at FROM orders WHERE order_ref = ?').bind(c.source_id).first();
    if (order) listed = await stillListed(env, c.source_id, order.age_at, now);
    if (listed === false) granted = (await env.DB.prepare('SELECT MAX(activated_at) AS at FROM user_products WHERE order_ref = ?').bind(c.source_id).first<{ at: string | null }>())?.at ?? null;
  } catch { orderRead = false; }
  const local = (at: string | null | undefined): Stage['state'] => (!orderRead ? 'unreadable' : at ? 'recorded' : 'not_recorded');
  const provider = receipts.find((r) => r.source === 'provider');
  return [
    { stage: 'approved', state: local(order?.created_at), at: order?.created_at ?? null },
    { stage: 'locally_committed', state: local(order?.paid_at), at: order?.paid_at ?? null },
    // For an order this is the grant step. Still listed means a line has no grant row: whether it ran is not known.
    { stage: 'dispatched', state: !orderRead || (order && listed === null) ? 'unreadable' : !order ? 'not_recorded' : listed ? 'unknown' : 'recorded', at: granted },
    { stage: 'provider_confirmed', state: provider ? 'recorded' : 'unknown', at: provider?.dated ?? null },
    { stage: 'independently_verified', state: c.outcome ? 'recorded' : 'not_recorded', at: c.settled_at },
  ];
}

export async function readCase(env: Env, uid: string, now: Date) {
  const c = await rowOf(env, uid);
  const [receipts, events] = await Promise.all([
    env.DB.prepare('SELECT source, receipt_ref, shows, dated, recorded_by, recorded_at FROM operation_case_receipts WHERE case_id = ? ORDER BY id').bind(c.id).all<Receipt>(),
    env.DB.prepare(`SELECT e.revision, e.based_on, e.action, e.detail, e.reason_code, e.reference, e.dated, e.actor_user_id, u.name AS actor_name, e.at
        FROM operation_case_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.case_id = ? ORDER BY e.id DESC LIMIT ?`).bind(c.id, HISTORY_LISTED + 1).all<Record<string, unknown>>(),
  ]);
  const held = receipts.results ?? [], history = events.results ?? [];
  return {
    ...publicCase(c), stages: await stages(env, c, held, now), receipts: held,
    history: history.slice(0, HISTORY_LISTED).map((e) => ({ ...e, applied: e.revision != null })), history_complete: history.length <= HISTORY_LISTED,
    reason_codes: REASON_CODES,
  };
}

/** Opens the case for an unresolved order, or returns the one it has. */
export async function openCase(env: Env, userId: number, input: Record<string, unknown>, now: Date) {
  if (!CASE_KINDS.some((k) => k === input.kind)) no(400, 'unknown_kind', 'Only an order can have a case for now.');
  const id = input.id;
  if (typeof id !== 'string' || !id || id.length > 200) return no(400, 'order_required', 'Name the order.');
  const has = () => env.DB.prepare(CASE_SQL + " WHERE kind = 'orders' AND source_id = ?").bind(id).first<CaseRow>();
  const old = await has();
  if (old) return { opened: false, case: await readCase(env, old.uid, now) };
  const order = await env.DB.prepare('SELECT datetime(COALESCE(paid_at, created_at)) AS age_at FROM orders WHERE order_ref = ?').bind(id).first<{ age_at: string }>();
  if (!order) return no(404, 'order_not_found', 'There is no such order.');
  const item = await stillListed(env, id, order.age_at, now);
  if (item === null) return no(503, 'source_unreadable', 'It could not be read whether this order is unresolved. Nothing was opened. Try again.');
  if (item === false) return no(409, 'not_unresolved', 'This order is not unresolved, so it needs no case.');
  const uid = crypto.randomUUID(), save = crypto.randomUUID(), at = now.toISOString();
  const [ins] = await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO operation_cases (uid, kind, source_id, listed_reason, listed_age_at, revision, save_uid, opened_at) VALUES (?, 'orders', ?, ?, ?, 1, ?, ?)`)
      .bind(uid, id, item.reason, item.age_at, save, at),
    env.DB.prepare(`INSERT INTO operation_case_events (case_id, revision, action, detail, actor_user_id, at) SELECT id, 1, 'opened', listed_reason, ?, ? FROM operation_cases WHERE save_uid = ?`)
      .bind(userId, at, save),
  ]);
  return { opened: Number(ins.meta?.changes ?? 0) === 1, case: await readCase(env, (await has())!.uid, now) };
}

/** The order was granted while its case was open, for example by a late webhook. The case's revision does not show that. */
const grantRecorded = () => no(409, 'grant_recorded', 'This order has access recorded for at least one of its lines, so it cannot settle as Not granted. Escalate the case if a receipt says otherwise.');

const dayIn = (v: unknown, now: Date): string => (isDay(v) && v <= now.toISOString().slice(0, 10) ? v : no(400, 'date_invalid', 'Give the day it is dated, today or earlier.'));

/** One change to a case, against the revision its author read. */
export async function changeCase(env: Env, userId: number, uid: string, action: CaseAction, input: Record<string, unknown>, now: Date) {
  const c = await rowOf(env, uid);
  const based = input.based_on;
  if (typeof based !== 'number' || !Number.isInteger(based) || based < 1) return no(400, 'based_on_required', 'Read the case again, then make your change.');
  let detail: string | null = null, code: string | null = null, reference: string | null = null, receipt: Receipt | null = null;
  const dated = dayIn(input.dated, now);
  if (action === 'receipt_recorded') {
    const source = RECEIPT_SOURCES.find((s) => s === input.source) ?? no(400, 'receipt_source_invalid', 'Say whether the receipt is the provider’s or independent.');
    const shows = SHOWS.find((s) => s === input.shows) ?? no(400, 'receipt_shows_invalid', 'Say whether the receipt shows the access as granted or not granted.');
    const ref = typeof input.receipt_ref === 'string' && RECEIPT_REF.test(input.receipt_ref) ? input.receipt_ref : no(400, 'receipt_ref_invalid', 'Give the receipt’s own id: letters, digits, dashes and underscores.');
    // A receipt settles only the operation it names.
    if (input.operation_key !== c.source_id) no(400, 'receipt_for_another_operation', 'That receipt names another order, so it is not evidence for this one.');
    receipt = { source, shows, receipt_ref: ref, dated, recorded_by: userId, recorded_at: now.toISOString() };
    detail = source + ':' + shows; reference = ref;
  } else {
    code = (REASON_CODES[action] as readonly string[]).find((k) => k === input.reason_code) ?? no(400, 'reason_code_invalid', 'Choose one of the listed reasons.');
    reference = typeof input.reference === 'string' && REFERENCE.test(input.reference) ? input.reference : no(400, 'reference_invalid', 'Give a reference such as EVR-2291.');
    if (action === 'evidence_requested') detail = RECEIPT_SOURCES.find((s) => s === input.source) ?? no(400, 'receipt_source_invalid', 'Say which receipt you ask for.');
    if (action === 'outcome_recorded') detail = OUTCOMES.find((o) => o === input.outcome) ?? no(400, 'outcome_invalid', 'Choose Granted once or Not granted.');
  }
  const at = now.toISOString();
  const stale = async () => {
    await env.DB.prepare(`INSERT INTO operation_case_events (case_id, based_on, action, detail, reason_code, reference, dated, actor_user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(c.id, based, action, detail, code, reference, dated, userId, at).run();
    return no(409, 'revision_conflict', 'Not applied: the case changed after you read it. Reload it and read the newest revision.', { current: await readCase(env, uid, now) });
  };
  if (based !== c.revision) return stale();

  // Read after the revision, so a receipt that lands meanwhile moves the revision and this change is stale.
  const held = (await env.DB.prepare('SELECT source, receipt_ref, shows, dated, recorded_by, recorded_at FROM operation_case_receipts WHERE case_id = ?').bind(c.id).all<Receipt>()).results ?? [];
  if (receipt) {
    const same = held.find((r) => r.source === receipt!.source && r.receipt_ref === receipt!.receipt_ref);
    if (same && (same.shows !== receipt.shows || same.dated !== receipt.dated)) no(409, 'receipt_differs', 'That receipt is on the case already and says something else. Escalate the case.');
    if (same) return { duplicate: true, case: await readCase(env, uid, now) };
  }
  // A settled case takes one change: someone who disagrees escalates it.
  if (c.outcome && action !== 'escalated') no(409, 'already_settled', 'This case is settled. Escalate it if you disagree.');
  if (action === 'outcome_recorded') {
    const claim: Shows = detail === 'granted_once' ? 'granted' : 'not_granted';
    if (held.some((r) => r.shows !== claim)) no(409, 'receipts_disagree', 'A receipt on this case shows something else, so the outcome is not known. Escalate it.');
    if (!held.some((r) => r.source === 'independent')) no(409, 'evidence_missing', 'Record an independent receipt first. Without one the outcome stays unknown.');
  }

  const save = crypto.randomUUID();
  const outcome = action === 'outcome_recorded' ? detail : null, escalated = action === 'escalated' ? at : null;
  const batch = [
    env.DB.prepare(`UPDATE operation_cases SET revision = revision + 1, save_uid = ?1, outcome = COALESCE(?2, outcome), settled_at = CASE WHEN ?2 IS NOT NULL THEN ?3 ELSE settled_at END,
          escalated_at = CASE WHEN ?2 IS NOT NULL THEN NULL ELSE COALESCE(?4, escalated_at) END
        WHERE id = ?5 AND revision = ?6 AND (?2 IS NOT 'not_granted' OR NOT EXISTS (SELECT 1 FROM user_products p WHERE p.order_ref = operation_cases.source_id))`).bind(save, outcome, at, escalated, c.id, based),
    env.DB.prepare(`INSERT INTO operation_case_events (case_id, revision, based_on, action, detail, reason_code, reference, dated, actor_user_id, at)
        SELECT id, revision, ?, ?, ?, ?, ?, ?, ?, ? FROM operation_cases WHERE save_uid = ?`).bind(based, action, detail, code, reference, dated, userId, at, save),
  ];
  if (receipt) {
    batch.push(env.DB.prepare(`INSERT INTO operation_case_receipts (case_id, source, receipt_ref, shows, dated, recorded_by, recorded_at)
        SELECT id, ?, ?, ?, ?, ?, ? FROM operation_cases WHERE save_uid = ?`).bind(receipt.source, receipt.receipt_ref, receipt.shows, dated, userId, at, save));
  }
  const [first] = await env.DB.batch(batch);
  if (!Number(first.meta?.changes ?? 0)) {
    // The revision is the one the author read, so what stopped it is a grant for this order.
    if (outcome === 'not_granted' && (await rowOf(env, uid)).revision === based) grantRecorded();
    return stale();
  }
  return { duplicate: false, case: await readCase(env, uid, now) };
}

const badCursor = () => no(400, 'invalid_cursor', 'That page cursor is not valid. Reload the queue from the start.');
function cursorIn(raw: unknown): [string, string] | null {
  if (raw == null || raw === '') return null;
  try {
    const keys = decodeCursor(String(raw), 2);
    if (keys && typeof keys[0] === 'string' && typeof keys[1] === 'string') return [keys[0], keys[1]];
  } catch { /* refused below */ }
  return badCursor();
}

/**
 * One page of unresolved orders with their cases. Escalated cases are listed on their own, first. A settled case leaves
 * the page. A source that cannot be read answers `blocked` with no items, never an empty queue.
 */
export async function readQueue(env: Env, userId: number, rawCursor: string | null, limit: number, now: Date) {
  const [saved, raised] = await Promise.all([
    env.DB.prepare("SELECT cursor FROM operation_queue_cursors WHERE user_id = ? AND kind = 'orders'").bind(userId).first<{ cursor: string }>(),
    env.DB.prepare(CASE_SQL + " WHERE kind = 'orders' AND escalated_at IS NOT NULL ORDER BY escalated_at, id LIMIT ?").bind(ESCALATED_LISTED + 1).all<CaseRow>(),
  ]);
  const page = await listUnresolved(env, 'orders', now, cursorIn(rawCursor), limit);
  const top = raised.results ?? [];
  const head = {
    kind: 'orders' as const, status: page.status, reasons: page.reasons, complete: page.complete, next_cursor: page.next_cursor, has_more: page.has_more,
    saved_cursor: saved?.cursor ?? null, escalated: top.slice(0, ESCALATED_LISTED).map(publicCase), escalated_complete: top.length <= ESCALATED_LISTED,
  };
  if (!page.items) return { ...head, items: null };
  const cases = page.items.length ? (await env.DB.prepare(CASE_SQL + " WHERE kind = 'orders' AND source_id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(page.items.map((i) => i.id))).all<CaseRow>()).results ?? [] : [];
  const byId = new Map(cases.map((c) => [c.source_id, c]));
  return { ...head, items: page.items.filter((i) => !byId.get(String(i.id))?.outcome).map((i) => {
    const c = byId.get(String(i.id));
    return { ...i, case: c ? publicCase(c) : null };
  }) };
}

/** Keeps the operator's place in the queue: the item they are done with for now, or null to start again. */
export async function saveCursor(env: Env, userId: number, raw: unknown, now: Date) {
  const keys = cursorIn(raw);
  if (!keys) await env.DB.prepare("DELETE FROM operation_queue_cursors WHERE user_id = ? AND kind = 'orders'").bind(userId).run();
  else {
    await env.DB.prepare(`INSERT INTO operation_queue_cursors (user_id, kind, cursor, updated_at) VALUES (?, 'orders', ?, ?)
        ON CONFLICT (user_id, kind) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`).bind(userId, encodeCursor(keys), now.toISOString()).run();
  }
  return { saved_cursor: keys ? encodeCursor(keys) : null };
}
