/**
 * D10448 (#10448) — what work is stuck across the platform, read in one place.
 *
 * Four kinds, each from a table that already exists on main, each read through
 * an index (or a bounded window) and never by scanning a large table:
 *
 *   publish_sends        a send in `unknown`, or left in `sending` past
 *                        STRANDED_MINUTES (services/publishCore.ts). Read
 *                        through `idx_publish_sends_cap (destination_id,
 *                        status, …)`, one seek per destination and one for a
 *                        send whose destination was deleted.
 *   connector_flow_steps a step `running` whose `lease_until` has passed
 *                        (services/flows.ts). `idx_connector_flow_steps_status
 *                        (status, lease_until)`.
 *   job_idempotency      a queue claim with no `result_json` older than
 *                        CLAIM_LEASE_SECONDS (queue-consumer.ts). No index
 *                        holds `result_json`, so only the newest
 *                        JOB_CLAIM_WINDOW claims are read, through
 *                        `idx_job_idem_first_seen`; `complete` says when older
 *                        claims exist that were not read.
 *   orders               a paid order with a line that has no `user_products`
 *                        row (services/orders.ts `fulfilOrder` step 2). The
 *                        lines are JSON, so the newest ORDER_WINDOW orders are
 *                        read by rowid and checked here; a token-pack line
 *                        (`isTokenPackPrice`) grants no row by design and is
 *                        not counted.
 *
 * HONESTY. A kind whose source cannot be read is `blocked` with a reason code
 * and a `count` of null: never zero, because zero means "read and found none".
 * Before any kind is read, the schema catalogue is asked whether the table and
 * the index its read depends on exist; a missing index blocks the kind with
 * `index_missing` instead of letting SQLite fall back to a scan.
 *
 * WHAT LEAVES. Ids, reason codes and timestamps. No payload, no envelope, no
 * member-entered text, no email address and no idempotency key (a key can
 * carry a caller's own string): a job claim is named by its rowid.
 *
 * The reason codes are defined here and in D10448 until the operation-evidence
 * vocabulary (#10392) lands; they are to be aligned with it then.
 */
import type { Env } from '../types';
import { CLAIM_LEASE_SECONDS } from '../queue-consumer';
import { STRANDED_MINUTES } from './publishCore';
import { encodeCursor, trimPage } from '../util/keyset';

export const KINDS = ['publish_sends', 'connector_flow_steps', 'job_idempotency', 'orders'] as const;
export type UnresolvedKind = (typeof KINDS)[number];

/** Why an item is listed. */
export const ITEM_REASONS = {
  publish_sends: ['send_outcome_unknown', 'send_stuck_sending'],
  connector_flow_steps: ['step_lease_expired'],
  job_idempotency: ['claim_without_result'],
  orders: ['paid_line_without_grant', 'order_lines_unreadable'],
} as const satisfies Record<UnresolvedKind, readonly string[]>;

/** Why a kind could not be read. */
export const BLOCKED_REASONS = ['index_missing', 'table_missing', 'source_unreadable'] as const;
export type BlockedReason = (typeof BLOCKED_REASONS)[number];

/** The table and indexes each kind's read depends on. */
export const REQUIRES: Record<UnresolvedKind, { tables: string[]; indexes: string[] }> = {
  publish_sends: { tables: ['publish_sends', 'publish_destinations'], indexes: ['idx_publish_sends_cap'] },
  connector_flow_steps: { tables: ['connector_flow_steps'], indexes: ['idx_connector_flow_steps_status'] },
  job_idempotency: { tables: ['job_idempotency'], indexes: ['idx_job_idem_first_seen'] },
  orders: { tables: ['orders', 'user_products'], indexes: ['idx_user_products_order'] },
};

/** The newest claims a job read looks at. */
export const JOB_CLAIM_WINDOW = 1000;
/** The newest orders an order read looks at. */
export const ORDER_WINDOW = 500;
export const ITEM_PAGE_DEFAULT = 50;
export const ITEM_PAGE_MAX = 100;

/** Rows that use `job_idempotency` as a once-only marker, not as a queue claim: they never get a result. */
export const NON_CLAIM_KEY_PATTERNS = ['deck-ceiling-alert:%', 'deck-error-budget:%'] as const;

export interface ReasonCount { code: string; count: number | null }
export interface KindSummary {
  kind: UnresolvedKind;
  status: 'ok' | 'blocked';
  count: number | null;
  oldest_at: string | null;
  /** False when a bounded window was read and older rows exist beyond it; null when blocked. */
  complete: boolean | null;
  reasons: ReasonCount[];
}
export interface UnresolvedItem { id: number | string; reason: string; age_at: string }
export interface ItemsPage {
  kind: UnresolvedKind;
  status: 'ok' | 'blocked';
  reasons: ReasonCount[];
  complete: boolean | null;
  items: UnresolvedItem[] | null;
  next_cursor: string | null;
  has_more: boolean;
}

export function isKind(raw: unknown): raw is UnresolvedKind {
  return typeof raw === 'string' && (KINDS as readonly string[]).includes(raw);
}

export function itemLimit(raw: string | null | undefined): number {
  const n = parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return ITEM_PAGE_DEFAULT;
  return Math.min(n, ITEM_PAGE_MAX);
}

class Blocked extends Error {
  readonly reason: BlockedReason;
  constructor(reason: BlockedReason) { super(reason); this.reason = reason; }
}

function blockedReasonOf(e: unknown): BlockedReason {
  if (e instanceof Blocked) return e.reason;
  return /no such table/i.test(String((e as Error)?.message ?? e)) ? 'table_missing' : 'source_unreadable';
}

/** The names of the tables and indexes that exist, of those the kinds depend on. One statement. */
async function catalogue(env: Env, kinds: readonly UnresolvedKind[]): Promise<Set<string>> {
  const names = kinds.flatMap((k) => [...REQUIRES[k].tables, ...REQUIRES[k].indexes]);
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(names)).all<{ name: string }>();
  return new Set((results ?? []).map((r) => r.name));
}

function assertReadable(kind: UnresolvedKind, present: Set<string>): void {
  if (REQUIRES[kind].tables.some((t) => !present.has(t))) throw new Blocked('table_missing');
  if (REQUIRES[kind].indexes.some((i) => !present.has(i))) throw new Blocked('index_missing');
}

const nowBind = (now: Date) => now.toISOString();

// ── publish_sends ───────────────────────────────────────────────────────────
// The same predicate twice, once per destination through the index and once for
// a send whose destination was deleted (destination_id NULL): both are index seeks.
const PUBLISH_MATCH = `(
    (status = 'unknown')
    OR (status = 'sending' AND (claimed_at IS NULL OR datetime(claimed_at) < datetime(?1, ?2)))
  )`;
export const PUBLISH_ROWS = `
  SELECT id, status, datetime(COALESCE(claimed_at, created_at)) AS age_at FROM publish_sends
   WHERE destination_id IN (SELECT id FROM publish_destinations) AND status IN ('unknown', 'sending') AND ${PUBLISH_MATCH}
  UNION ALL
  SELECT id, status, datetime(COALESCE(claimed_at, created_at)) AS age_at FROM publish_sends
   WHERE destination_id IS NULL AND status IN ('unknown', 'sending') AND ${PUBLISH_MATCH}`;
const PUBLISH_SUMMARY = `SELECT status, COUNT(*) AS n, MIN(age_at) AS oldest_at FROM (${PUBLISH_ROWS}) GROUP BY status`;
const PUBLISH_PAGE = `SELECT id, status, age_at FROM (${PUBLISH_ROWS})
   WHERE (?3 IS NULL OR age_at > ?3 OR (age_at = ?3 AND id > ?4))
   ORDER BY age_at, id LIMIT ?5`;
const publishReason = (status: string) => (status === 'unknown' ? 'send_outcome_unknown' : 'send_stuck_sending');
const strandedOffset = () => `-${STRANDED_MINUTES} minutes`;

// ── connector_flow_steps ────────────────────────────────────────────────────
export const FLOW_ROWS = `
  SELECT id, datetime(lease_until) AS age_at FROM connector_flow_steps
   WHERE status = 'running' AND lease_until IS NOT NULL AND datetime(lease_until) < datetime(?1)`;
const FLOW_SUMMARY = `SELECT COUNT(*) AS n, MIN(age_at) AS oldest_at FROM (${FLOW_ROWS})`;
const FLOW_PAGE = `SELECT id, age_at FROM (${FLOW_ROWS})
   WHERE (?2 IS NULL OR age_at > ?2 OR (age_at = ?2 AND id > ?3))
   ORDER BY age_at, id LIMIT ?4`;

// ── job_idempotency ─────────────────────────────────────────────────────────
// The window is the newest claims by first_seen_at (the index); it is read as
// one more than the window so `complete` can say whether anything lies beyond.
export const JOB_WINDOW = `
  SELECT rowid AS id, first_seen_at, result_json, idempotency_key FROM job_idempotency
   ORDER BY first_seen_at DESC LIMIT ?1`;
const JOB_MATCH = `result_json IS NULL AND datetime(first_seen_at) <= datetime(?2, ?3)
   AND idempotency_key NOT LIKE ?4 AND idempotency_key NOT LIKE ?5`;
const JOB_SUMMARY = `WITH w AS (${JOB_WINDOW})
  SELECT (SELECT COUNT(*) FROM w) AS window_rows,
         (SELECT COUNT(*) FROM w WHERE ${JOB_MATCH}) AS n,
         (SELECT MIN(datetime(first_seen_at)) FROM w WHERE ${JOB_MATCH}) AS oldest_at`;
const JOB_PAGE = `WITH w AS (${JOB_WINDOW})
  SELECT (SELECT COUNT(*) FROM w) AS window_rows, id, datetime(first_seen_at) AS age_at FROM w
   WHERE ${JOB_MATCH} AND (?6 IS NULL OR datetime(first_seen_at) > ?6 OR (datetime(first_seen_at) = ?6 AND id > ?7))
   ORDER BY age_at, id LIMIT ?8`;
const jobBinds = (now: Date) => [JOB_CLAIM_WINDOW + 1, nowBind(now), `-${CLAIM_LEASE_SECONDS} seconds`, ...NON_CLAIM_KEY_PATTERNS];

// ── orders ──────────────────────────────────────────────────────────────────
// Rowid order is the table's own b-tree, so the window costs ORDER_WINDOW + 1
// rows however large the table grows. Lines are read only for paid orders.
export const ORDER_WINDOW_SQL = `
  SELECT order_ref, status, CASE WHEN status = 'paid' THEN items_json END AS items_json,
         datetime(COALESCE(paid_at, created_at)) AS age_at
    FROM orders ORDER BY rowid DESC LIMIT ?`;
export const ORDER_GRANTS_SQL = `SELECT order_ref, price_id FROM user_products WHERE order_ref IN (SELECT value FROM json_each(?))`;

interface OrderVerdict { id: string; reason: string; age_at: string }

async function unresolvedOrders(env: Env): Promise<{ items: OrderVerdict[]; complete: boolean }> {
  const { results } = await env.DB.prepare(ORDER_WINDOW_SQL).bind(ORDER_WINDOW + 1)
    .all<{ order_ref: string; status: string; items_json: string | null; age_at: string }>();
  const all = results ?? [];
  const complete = all.length <= ORDER_WINDOW;
  const paid = all.slice(0, ORDER_WINDOW).filter((r) => r.status === 'paid');
  if (!paid.length) return { items: [], complete };
  const grants = await env.DB.prepare(ORDER_GRANTS_SQL).bind(JSON.stringify(paid.map((r) => r.order_ref)))
    .all<{ order_ref: string; price_id: string | null }>();
  const granted = new Set((grants.results ?? []).map((g) => `${g.order_ref}\u0000${g.price_id ?? ''}`));
  const { isTokenPackPrice } = await import('./aiCredits');
  const packs = new Map<string, Promise<boolean>>();
  const isPack = (priceId: string) => {
    if (!packs.has(priceId)) packs.set(priceId, isTokenPackPrice(env, priceId));
    return packs.get(priceId)!;
  };
  const items: OrderVerdict[] = [];
  for (const row of paid) {
    let lines: unknown;
    try { lines = JSON.parse(row.items_json ?? ''); } catch { lines = null; }
    if (!Array.isArray(lines)) { items.push({ id: row.order_ref, reason: 'order_lines_unreadable', age_at: row.age_at }); continue; }
    let missing = false;
    for (const line of lines as Array<{ price_id?: unknown }>) {
      const priceId = typeof line?.price_id === 'string' ? line.price_id : '';
      if (priceId && await isPack(priceId)) continue;
      if (!granted.has(`${row.order_ref}\u0000${priceId}`)) { missing = true; break; }
    }
    if (missing) items.push({ id: row.order_ref, reason: 'paid_line_without_grant', age_at: row.age_at });
  }
  items.sort((a, b) => (a.age_at < b.age_at ? -1 : a.age_at > b.age_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items, complete };
}

// ── summary ─────────────────────────────────────────────────────────────────

function tally(codes: readonly string[], counts: Record<string, number>): ReasonCount[] {
  return codes.map((code) => ({ code, count: counts[code] ?? 0 }));
}

async function summarizeKind(env: Env, kind: UnresolvedKind, now: Date): Promise<Omit<KindSummary, 'kind' | 'status'>> {
  if (kind === 'publish_sends') {
    const { results } = await env.DB.prepare(PUBLISH_SUMMARY).bind(nowBind(now), strandedOffset())
      .all<{ status: string; n: number; oldest_at: string | null }>();
    const counts: Record<string, number> = {};
    let count = 0; let oldest: string | null = null;
    for (const r of results ?? []) {
      counts[publishReason(r.status)] = Number(r.n);
      count += Number(r.n);
      if (r.oldest_at && (!oldest || r.oldest_at < oldest)) oldest = r.oldest_at;
    }
    return { count, oldest_at: oldest, complete: true, reasons: tally(ITEM_REASONS.publish_sends, counts) };
  }
  if (kind === 'connector_flow_steps') {
    const r = await env.DB.prepare(FLOW_SUMMARY).bind(nowBind(now)).first<{ n: number; oldest_at: string | null }>();
    if (!r) throw new Blocked('source_unreadable');
    const count = Number(r.n);
    return { count, oldest_at: r.oldest_at ?? null, complete: true, reasons: tally(ITEM_REASONS.connector_flow_steps, { step_lease_expired: count }) };
  }
  if (kind === 'job_idempotency') {
    const r = await env.DB.prepare(JOB_SUMMARY).bind(...jobBinds(now))
      .first<{ window_rows: number; n: number; oldest_at: string | null }>();
    if (!r) throw new Blocked('source_unreadable');
    const count = Number(r.n);
    return {
      count, oldest_at: r.oldest_at ?? null, complete: Number(r.window_rows) <= JOB_CLAIM_WINDOW,
      reasons: tally(ITEM_REASONS.job_idempotency, { claim_without_result: count }),
    };
  }
  const { items, complete } = await unresolvedOrders(env);
  const counts: Record<string, number> = {};
  for (const i of items) counts[i.reason] = (counts[i.reason] ?? 0) + 1;
  return { count: items.length, oldest_at: items[0]?.age_at ?? null, complete, reasons: tally(ITEM_REASONS.orders, counts) };
}

function blockedSummary(kind: UnresolvedKind, reason: BlockedReason): KindSummary {
  return { kind, status: 'blocked', count: null, oldest_at: null, complete: null, reasons: [{ code: reason, count: null }] };
}

/** Every kind, each read on its own: one that throws is `blocked`, and the others still answer. */
export async function summarizeUnresolved(env: Env, now: Date): Promise<KindSummary[]> {
  let present: Set<string>;
  try { present = await catalogue(env, KINDS); } catch {
    console.warn('[unresolved-operations] schema catalogue unreadable');
    return KINDS.map((k) => blockedSummary(k, 'source_unreadable'));
  }
  return Promise.all(KINDS.map(async (kind): Promise<KindSummary> => {
    try {
      assertReadable(kind, present);
      return { kind, status: 'ok', ...(await summarizeKind(env, kind, now)) };
    } catch (e) {
      if (!(e instanceof Blocked)) console.warn('[unresolved-operations] read failed', kind);
      return blockedSummary(kind, blockedReasonOf(e));
    }
  }));
}

// ── items ───────────────────────────────────────────────────────────────────

/**
 * One page of one kind, in (age, id) order after the cursor. A cursor names the
 * last row's keys, so an item that stays stuck at the front is passed, not re-read.
 */
export async function listUnresolved(
  env: Env, kind: UnresolvedKind, now: Date, cursor: [string, string | number] | null, limit: number,
): Promise<ItemsPage> {
  try {
    assertReadable(kind, await catalogue(env, [kind]));
    const [afterAge, afterId] = cursor ?? [null, null];
    let rows: UnresolvedItem[];
    let complete = true;
    if (kind === 'publish_sends') {
      const { results } = await env.DB.prepare(PUBLISH_PAGE)
        .bind(nowBind(now), strandedOffset(), afterAge, afterId, limit + 1)
        .all<{ id: number; status: string; age_at: string }>();
      rows = (results ?? []).map((r) => ({ id: r.id, reason: publishReason(r.status), age_at: r.age_at }));
    } else if (kind === 'connector_flow_steps') {
      const { results } = await env.DB.prepare(FLOW_PAGE).bind(nowBind(now), afterAge, afterId, limit + 1)
        .all<{ id: number; age_at: string }>();
      rows = (results ?? []).map((r) => ({ id: r.id, reason: 'step_lease_expired', age_at: r.age_at }));
    } else if (kind === 'job_idempotency') {
      const { results } = await env.DB.prepare(JOB_PAGE).bind(...jobBinds(now), afterAge, afterId, limit + 1)
        .all<{ window_rows: number; id: number; age_at: string }>();
      const list = results ?? [];
      if (list.length) complete = Number(list[0].window_rows) <= JOB_CLAIM_WINDOW;
      else {
        const s = await env.DB.prepare(JOB_SUMMARY).bind(...jobBinds(now)).first<{ window_rows: number }>();
        complete = Number(s?.window_rows ?? 0) <= JOB_CLAIM_WINDOW;
      }
      rows = list.map((r) => ({ id: r.id, reason: 'claim_without_result', age_at: r.age_at }));
    } else {
      const all = await unresolvedOrders(env);
      complete = all.complete;
      rows = all.items.filter((i) => afterAge === null
        || i.age_at > afterAge || (i.age_at === afterAge && i.id > String(afterId))).slice(0, limit + 1);
    }
    const page = trimPage(rows, limit);
    const last = page.rows[page.rows.length - 1];
    return {
      kind, status: 'ok', reasons: [], complete,
      items: page.rows.map((r) => ({ id: r.id, reason: r.reason, age_at: r.age_at })),
      next_cursor: page.hasMore && last ? encodeCursor([last.age_at, last.id]) : null,
      has_more: page.hasMore,
    };
  } catch (e) {
    if (!(e instanceof Blocked)) console.warn('[unresolved-operations] read failed', kind);
    return { kind, status: 'blocked', reasons: [{ code: blockedReasonOf(e), count: null }], complete: null, items: null, next_cursor: null, has_more: false };
  }
}
