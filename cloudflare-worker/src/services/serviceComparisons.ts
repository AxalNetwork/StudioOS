/**
 * D10654 part 2 (#10654): service comparisons. The only file that reads or writes the `service_comparison*` tables.
 *
 * A write that depends on what the caller saw is one INSERT that re-checks it as it runs: the latest version is still
 * the one named and no decision was recorded since. Zero rows written means somebody else got there first.
 *
 * The buyer preview is built from `buyerVersion`, whose query does not join the cost table.
 */
import type { Env } from '../types';
import { toCents } from './engagementInvoices';
import { evaluate, type AllCosts, type Inputs } from './serviceQualification';

export const EVENT_KINDS = ['requested', 'withdrawn', 'approved', 'refused', 'declined'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
/** Where one version stands: its newest decision, or open when it has none or its request was withdrawn. */
export type VersionState = 'open' | 'requested' | 'approved' | 'refused' | 'declined';

export type ComparisonRow = { id: number; uid: string; partner_id: number; service_name: string; buyer_name: string; created_at: string };
export type VersionRow = { id: number; version: number; currency: string; inputs: Inputs; saved_by: string | null; saved_at: string };
export type EventRow = { id: number; uid: string; version: number; kind: EventKind; price_cents: number | null; reason: string | null;
  approver_user_id: number | null; approver_name: string | null; actor_user_id: number | null; actor_name: string | null; recorded_at: string };

const rows = async <T>(stmt: D1PreparedStatement) => ((await stmt.all<T>()).results ?? []) as T[];
const wrote = (r: D1Result | undefined) => Number(r?.meta?.changes ?? 0) === 1;
const newUid = () => crypto.randomUUID().replace(/-/g, '');

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const stateAfter = (kind: string | null | undefined): VersionState => (!kind || kind === 'withdrawn' ? 'open' : kind as VersionState);

/* ------------------------------------------------------------------ reads */

export const comparisonByUid = (env: Env, partnerId: number, uid: string) => env.DB.prepare(
  'SELECT id, uid, partner_id, service_name, buyer_name, created_at FROM service_comparisons WHERE uid = ? AND partner_id = ?',
).bind(uid, partnerId).first<ComparisonRow>();

type RawVersion = Omit<VersionRow, 'inputs'> & { inputs_json: string };
const asVersion = ({ inputs_json, ...v }: RawVersion): VersionRow => ({ ...v, inputs: JSON.parse(inputs_json) });

export const versionsOf = async (env: Env, comparisonId: number) => (await rows<RawVersion>(env.DB.prepare(`SELECT v.id, v.version, v.currency,
    v.inputs_json, u.name AS saved_by, v.saved_at FROM service_comparison_versions v LEFT JOIN users u ON u.id = v.saved_by
  WHERE v.comparison_id = ? ORDER BY v.version DESC`).bind(comparisonId))).map(asVersion);

/** One version for the buyer's side. No cost is read here. */
export async function buyerVersion(env: Env, comparisonId: number, version: number): Promise<VersionRow | null> {
  const r = await env.DB.prepare(`SELECT v.id, v.version, v.currency, v.inputs_json, NULL AS saved_by, v.saved_at
    FROM service_comparison_versions v WHERE v.comparison_id = ? AND v.version = ?`).bind(comparisonId, version).first<RawVersion>();
  return r ? asVersion(r) : null;
}

export async function costsOf(env: Env, versionId: number): Promise<AllCosts | null> {
  const r = await env.DB.prepare('SELECT costs_json FROM service_comparison_costs WHERE version_id = ?').bind(versionId).first<{ costs_json: string }>();
  return r ? JSON.parse(r.costs_json) : null;
}

export const eventsOf = (env: Env, comparisonId: number) => rows<EventRow>(env.DB.prepare(`SELECT e.id, e.uid, v.version, e.kind, e.price_cents, e.reason,
    e.approver_user_id, a.name AS approver_name, e.actor_user_id, u.name AS actor_name, e.recorded_at
  FROM service_comparison_events e JOIN service_comparison_versions v ON v.id = e.version_id
  LEFT JOIN users a ON a.id = e.approver_user_id LEFT JOIN users u ON u.id = e.actor_user_id
 WHERE e.comparison_id = ? ORDER BY e.id DESC`).bind(comparisonId));

/** The firm's comparisons, newest first, each with its latest version worked out. One read. */
export async function listFor(env: Env, partnerId: number, viewerId: number, limit: number) {
  const all = await rows<any>(env.DB.prepare(`SELECT c.uid, c.service_name, c.buyer_name, v.version, v.currency, v.inputs_json, v.saved_at, k.costs_json,
      e.kind, e.price_cents, e.approver_user_id
    FROM service_comparisons c
    JOIN service_comparison_versions v ON v.comparison_id = c.id AND v.version = (SELECT MAX(version) FROM service_comparison_versions WHERE comparison_id = c.id)
    JOIN service_comparison_costs k ON k.version_id = v.id
    LEFT JOIN service_comparison_events e ON e.id = (SELECT MAX(id) FROM service_comparison_events WHERE version_id = v.id)
   WHERE c.partner_id = ? ORDER BY v.saved_at DESC, c.id DESC LIMIT ?`).bind(partnerId, limit + 1));
  return {
    truncated: all.length > limit,
    comparisons: all.slice(0, limit).map((r) => {
      const inputs: Inputs = JSON.parse(r.inputs_json);
      const e = evaluate(inputs, JSON.parse(r.costs_json), r.currency);
      const state = stateAfter(r.kind);
      const shown = e.verdict === 'narrow_scope' ? e.narrow! : e;
      return { uid: r.uid, service_name: r.service_name, buyer_name: r.buyer_name, version: Number(r.version), currency: r.currency,
        cases: inputs.case_count.cases, verdict: e.verdict, faults: e.faults.length, scope_label: e.verdict === 'narrow_scope' ? e.narrow!.label : null,
        ceiling_cents: shown.figures?.ceiling_cents ?? null, full_cost_cents: shown.full_cost_cents, room: shown.room, saved_at: r.saved_at, state,
        awaiting_you: state === 'requested' && Number(r.approver_user_id) === viewerId };
    }),
  };
}

/** People in this firm who can be asked to approve: everyone active but the person asking. */
export const approversFor = (env: Env, partnerId: number, askerId: number) => rows<{ id: number; name: string | null }>(env.DB.prepare(
  'SELECT id, name FROM users WHERE partner_id = ? AND id <> ? AND is_active = 1 ORDER BY name, id LIMIT 200').bind(partnerId, askerId));

/* ------------------------------------------------------------------ writes */

export type NewVersion = { currency: string; inputs: Inputs; costs: AllCosts };

/** The new comparison with its first version, or null, with nothing written, when this person already used the request id. */
export async function createComparison(env: Env, partnerId: number, userId: number, names: { service_name: string; buyer_name: string }, v: NewVersion,
  request: { id: string; sha256: string }): Promise<string | null> {
  const uid = newUid(), versionUid = newUid();
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO service_comparisons (uid, partner_id, service_name, buyer_name, created_by, request_id, request_sha256) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (created_by, request_id) DO NOTHING`).bind(uid, partnerId, names.service_name, names.buyer_name, userId, request.id, request.sha256),
    env.DB.prepare(`INSERT INTO service_comparison_versions (uid, comparison_id, version, currency, inputs_json, saved_by)
      SELECT ?, id, 1, ?, ?, ? FROM service_comparisons WHERE uid = ?`).bind(versionUid, v.currency, JSON.stringify(v.inputs), userId, uid),
    costsInsert(env, versionUid, v.costs),
  ]);
  return wrote(r[0]) ? uid : null;
}
/** The comparison this person created with this request id, for a replay. */
export const comparisonByRequest = (env: Env, creatorId: number, requestId: string) => env.DB.prepare(
  'SELECT uid, request_sha256 FROM service_comparisons WHERE created_by = ? AND request_id = ?',
).bind(creatorId, requestId).first<{ uid: string; request_sha256: string }>();
const costsInsert = (env: Env, versionUid: string, costs: AllCosts) => env.DB.prepare(
  'INSERT INTO service_comparison_costs (version_id, costs_json) SELECT id, ? FROM service_comparison_versions WHERE uid = ?').bind(JSON.stringify(costs), versionUid);

/** What the caller saw: the latest version and the newest decision on the comparison. */
export type Seen = { comparisonId: number; latest: number; lastEventId: number };

/** Saves the version after the one named. False when that is no longer the latest, or a decision was recorded since. */
export async function saveVersion(env: Env, seen: Seen, userId: number, v: NewVersion): Promise<boolean> {
  const uid = newUid();
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO service_comparison_versions (uid, comparison_id, version, currency, inputs_json, saved_by)
      SELECT ?1, ?2, ?3 + 1, ?4, ?5, ?6
       WHERE (SELECT MAX(version) FROM service_comparison_versions WHERE comparison_id = ?2) = ?3
         AND (SELECT COALESCE(MAX(id), 0) FROM service_comparison_events WHERE comparison_id = ?2) = ?7`)
      .bind(uid, seen.comparisonId, seen.latest, v.currency, JSON.stringify(v.inputs), userId, seen.lastEventId),
    costsInsert(env, uid, v.costs),
  ]);
  return wrote(r[0]);
}

export type NewEvent = { versionId: number; kind: EventKind; price_cents: number | null; reason: string | null; approver_user_id: number | null;
  actor_user_id: number; request_id: string; request_sha256: string };

/** Records one decision on the latest version. False when that version or the newest decision is no longer what the caller saw. */
export async function recordEvent(env: Env, seen: Seen, e: NewEvent): Promise<boolean> {
  return wrote(await env.DB.prepare(`INSERT INTO service_comparison_events (uid, comparison_id, version_id, kind, price_cents, reason, approver_user_id, actor_user_id, request_id, request_sha256)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
     WHERE (SELECT id FROM service_comparison_versions WHERE comparison_id = ?2 ORDER BY version DESC LIMIT 1) = ?3
       AND (SELECT COALESCE(MAX(id), 0) FROM service_comparison_events WHERE comparison_id = ?2) = ?11`)
    .bind(newUid(), seen.comparisonId, e.versionId, e.kind, e.price_cents, e.reason, e.approver_user_id, e.actor_user_id, e.request_id, e.request_sha256, seen.lastEventId).run());
}

/** An earlier decision sent with the same request id by the same person, for a replay. */
export const eventByRequest = (env: Env, actorId: number, requestId: string) => env.DB.prepare(
  'SELECT request_sha256 FROM service_comparison_events WHERE actor_user_id = ? AND request_id = ?',
).bind(actorId, requestId).first<{ request_sha256: string }>();

/* ------------------------------------------------------------------ the commercial record */

export type SaleRow = { id: number; kind: 'pilot' | 'repeat'; version: number; engagement_id: number; founder_id: number; client: string | null; accepted_at: string;
  /** `accepted_at` in one form, for comparing. */
  accepted_order: string; signed_price: number; delivered_at: string | null;
  engagement_status: string; approved_price_cents: number | null; cases: number | null; currency: string; invoice_status: string | null; invoice_total_cents: number | null;
  invoice_currency: string | null; paid_at: string | null; linked_at: string };

export const salesOf = (env: Env, comparisonId: number) => rows<SaleRow>(env.DB.prepare(`SELECT s.id, s.kind, v.version, s.engagement_id, g.founder_id, f.name AS client, g.created_at AS accepted_at,
    datetime(g.created_at) AS accepted_order, g.price AS signed_price, g.delivered_at, g.status AS engagement_status, v.currency, json_extract(v.inputs_json, '$.case_count.cases') AS cases,
    (SELECT price_cents FROM service_comparison_events WHERE version_id = v.id AND kind = 'approved' ORDER BY id DESC LIMIT 1) AS approved_price_cents,
    i.status AS invoice_status, i.total_cents AS invoice_total_cents, i.currency AS invoice_currency, i.paid_at, s.linked_at
  FROM service_comparison_sales s JOIN service_comparison_versions v ON v.id = s.version_id JOIN engagements g ON g.id = s.engagement_id
  LEFT JOIN founders f ON f.id = g.founder_id LEFT JOIN engagement_invoices i ON i.engagement_id = g.id
 WHERE s.comparison_id = ? ORDER BY s.id`).bind(comparisonId));

/** The pilot that counts: the live one, or the last cancelled one while nothing has replaced it. */
export function pilotOf(sales: SaleRow[]): SaleRow | undefined {
  const pilots = sales.filter((s) => s.kind === 'pilot');
  return pilots.filter((s) => s.engagement_status !== 'cancelled').at(-1) ?? pilots.at(-1);
}

export type ProgressRow = { delivered_cases: number; measured_cases: number; hours_released_per_case: number | null; source: string; as_of: string; recorded_at: string };
/** Totals so far, so the newest day counts, whichever order the records were typed in. */
export const latestProgress = (env: Env, saleId: number) => env.DB.prepare(`SELECT delivered_cases, measured_cases, hours_released_per_case, source, as_of, recorded_at
  FROM service_comparison_progress WHERE sale_id = ? ORDER BY as_of DESC, id DESC LIMIT 1`).bind(saleId).first<ProgressRow>();

/**
 * Links an engagement. The version's newest decision has to be an approval, and the buyer has to have accepted the
 * engagement at or after it: an acceptance older than the approval was of something else. A comparison has one live
 * pilot, so a cancelled one can be replaced. A repeat needs a live pilot of the same buyer and a later engagement.
 * False when one of those does not hold.
 */
export async function linkSale(env: Env, w: { comparisonId: number; versionId: number; engagementId: number; partnerId: number; kind: 'pilot' | 'repeat'; userId: number }): Promise<boolean> {
  return wrote(await env.DB.prepare(`INSERT INTO service_comparison_sales (comparison_id, version_id, engagement_id, kind, linked_by)
    SELECT ?1, ?2, g.id, ?4, ?5 FROM engagements g
     WHERE g.id = ?3 AND g.partner_id = ?6 AND g.status <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM service_comparison_sales WHERE engagement_id = g.id)
       AND EXISTS (SELECT 1 FROM service_comparison_events a WHERE a.id = (SELECT MAX(id) FROM service_comparison_events WHERE version_id = ?2)
         AND a.kind = 'approved' AND datetime(g.created_at) >= datetime(a.recorded_at))
       AND CASE ?4 WHEN 'pilot' THEN NOT EXISTS (SELECT 1 FROM service_comparison_sales s JOIN engagements p ON p.id = s.engagement_id
           WHERE s.comparison_id = ?1 AND s.kind = 'pilot' AND p.status <> 'cancelled')
         ELSE EXISTS (SELECT 1 FROM service_comparison_sales s JOIN engagements p ON p.id = s.engagement_id
           WHERE s.comparison_id = ?1 AND s.kind = 'pilot' AND p.status <> 'cancelled' AND p.founder_id = g.founder_id AND datetime(g.created_at) > datetime(p.created_at)) END`)
    .bind(w.comparisonId, w.versionId, w.engagementId, w.kind, w.userId, w.partnerId).run());
}

/** False, with nothing written, when the pilot's engagement is cancelled. */
export const recordProgress = async (env: Env, saleId: number, userId: number, p: Omit<ProgressRow, 'recorded_at'>) => wrote(await env.DB.prepare(`INSERT INTO service_comparison_progress
  (sale_id, delivered_cases, measured_cases, hours_released_per_case, source, as_of, recorded_by)
  SELECT s.id, ?2, ?3, ?4, ?5, ?6, ?7 FROM service_comparison_sales s JOIN engagements g ON g.id = s.engagement_id WHERE s.id = ?1 AND g.status <> 'cancelled'`)
  .bind(saleId, p.delivered_cases, p.measured_cases, p.hours_released_per_case, p.source, p.as_of, userId).run());

/** The firm's comparisons that have a sale, for Deliverables. */
export const comparisonsWithSales = (env: Env, partnerId: number, limit: number) => rows<ComparisonRow>(env.DB.prepare(`SELECT id, uid, partner_id, service_name, buyer_name, created_at
  FROM service_comparisons c WHERE partner_id = ? AND EXISTS (SELECT 1 FROM service_comparison_sales WHERE comparison_id = c.id) ORDER BY id DESC LIMIT ?`).bind(partnerId, limit));

/** `engagements.price` is dollars and has no currency of its own; its invoice is issued in the same. */
const ENGAGEMENT_CURRENCY = 'USD';

/**
 * Four records that never stand in for each other. A signed pilot is not cash, delivered work is not cash, and only a
 * repeat purchase after a live pilot is evidence of recurring demand. The signed amount is the engagement's own price; the
 * price a colleague approved is returned beside it and never in its place. Cash is what an invoice says was paid; an unpaid one is outstanding.
 */
export function commercialRecord(sales: SaleRow[], progress: ProgressRow | null, second: Inputs['second_purchase']) {
  const pilot = pilotOf(sales);
  if (!pilot) return null;
  const cancelled = pilot.engagement_status === 'cancelled';
  const none = { state: 'not_recorded' as const };
  const repeats = cancelled ? [] : sales.filter((s) => s.kind === 'repeat' && s.engagement_status !== 'cancelled' && s.founder_id === pilot.founder_id && s.accepted_order > pilot.accepted_order)
    .sort((a, b) => (a.accepted_order < b.accepted_order ? -1 : 1));
  const perCase = pilot.approved_price_cents, cases = pilot.cases, signed = toCents(pilot.signed_price);
  const approved = perCase === null || cases === null ? null : perCase * cases;
  const paid = pilot.invoice_status === 'paid', open = pilot.invoice_status === 'issued';
  const target = second && second.hours_per_case !== null && second.cases !== null ? { hours: second.hours_per_case, cases: second.cases } : null;
  const measured = progress && progress.measured_cases > 0 ? { cases: progress.measured_cases, hours_per_case: progress.hours_released_per_case!, as_of: progress.as_of, source: progress.source } : null;
  return {
    engagement_id: Number(pilot.engagement_id), version: Number(pilot.version), currency: pilot.currency,
    signed_pilot: { state: cancelled ? 'cancelled' as const : 'signed' as const, at: pilot.accepted_at, client: pilot.client, total_cents: signed, currency: ENGAGEMENT_CURRENCY,
      cases, approved_per_case_cents: perCase, approved_total_cents: approved,
      /** Null when the two cannot be compared: nothing approved, or a comparison in another currency. */
      differs_from_approved: approved === null || pilot.currency !== ENGAGEMENT_CURRENCY ? null : signed !== approved },
    /** Cancelled pilots a later one took the place of. */
    replaced_pilots: sales.filter((s) => s.kind === 'pilot' && s.id !== pilot.id).map((s) => ({ version: Number(s.version), at: s.accepted_at, client: s.client })),
    delivered_work: progress || pilot.delivered_at ? { state: pilot.delivered_at ? 'delivered' as const : 'in_progress' as const, at: pilot.delivered_at,
      cases_delivered: progress?.delivered_cases ?? null, cases, as_of: progress?.as_of ?? null, source: progress?.source ?? null } : none,
    collected_cash: paid ? { state: 'collected' as const, cents: pilot.invoice_total_cents, outstanding_cents: 0, currency: pilot.invoice_currency, at: pilot.paid_at }
      : open ? { state: 'outstanding' as const, cents: 0, outstanding_cents: pilot.invoice_total_cents, currency: pilot.invoice_currency, at: null }
        // A voided invoice is not cash, and it is not the absence of an invoice either.
        : pilot.invoice_status === 'void' ? { state: 'void' as const } : none,
    repeat_purchase: repeats.length ? { state: 'recorded' as const, count: repeats.length, first_at: repeats[0].accepted_at } : none,
    /** Recurring only from a repeat purchase on. A pilot never is, and nothing follows a cancelled one. */
    recurring_from: repeats[0]?.accepted_at ?? null,
    second_purchase: second ? { criterion: second.criterion, target, measured,
      met: target && measured ? measured.cases >= target.cases && measured.hours_per_case >= target.hours : null,
      cases_to_go: target ? Math.max(0, target.cases - (measured?.cases ?? 0)) : null } : null,
    // D10613's packet acceptance is not joined to a comparison yet.
    buyer_acceptance: none,
  };
}
