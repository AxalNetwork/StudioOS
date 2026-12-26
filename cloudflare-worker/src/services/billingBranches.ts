/**
 * D9747 (#9747) — HQ's registry of which branch owns a Stripe customer (`stripe_customer_branches`).
 *
 * HQ holds the one Stripe account, so an event names a customer and nothing about a branch. The owner's answer of
 * 2026-12-23 is that HQ keeps the link itself: filled by the billing or enrolment path or by an operator, routed on
 * only once a Super Admin has verified it, and changed only by a transfer. Nothing is inferred: not from an email, a
 * country, a licence stamped on an event, or an account id, which means a different person in every database.
 *
 * ONE OWNER AT A TIME. A row covers [effective_from, effective_to). `verifyBinding` refuses a row that overlaps one
 * already verified, a unique index holds the live one, and a transfer closes the old row and opens the new one at the
 * same instant in one batch. `endBinding` returns a customer to HQ. Both take effect now, never in the past: events
 * already sent stay where they went.
 */
import type { Env } from '../types';
import { BRANCH_CODE_RE, branchOf } from '../util/branch';
import { adminAuditStatement } from './adminAudit';
import { ensureAdminAuditLogTable } from '../routes/admin';

export const BINDING_SOURCES = ['billing', 'enrolment', 'operator', 'backfill'] as const;
export type BindingSource = (typeof BINDING_SOURCES)[number];
export const BINDING_STATES = ['proposed', 'live', 'ended', 'rejected'] as const;

export type Binding = {
  id: number; uid: string; customer_ref: string; branch_code: string; licence_uid: string; state: (typeof BINDING_STATES)[number];
  source: string; effective_from: string; effective_to: string | null; decided_at: string | null; reason: string; created_at: string;
};
export type BindingRefusal = {
  ok: false; status: 400 | 404 | 409;
  code: 'not_hq' | 'invalid_customer' | 'invalid_branch' | 'unknown_branch' | 'invalid_source' | 'invalid_date' | 'reason_required'
    | 'already_proposed' | 'binding_not_found' | 'binding_not_open' | 'overlaps_owner' | 'payments_kept_at_hq' | 'same_branch';
};
const refuse = (status: BindingRefusal['status'], code: BindingRefusal['code']): BindingRefusal => ({ ok: false, status, code });

export const CUSTOMER_REF = /^cus_[A-Za-z0-9_]{1,250}$/;
/** UTC to the second, the one form the registry stores and compares. */
export const utcSecond = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const reasonOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t && t.length <= 500 ? t : null;
};
const codeOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return BRANCH_CODE_RE.test(t) ? t : null;
};

const licenceOf = (env: Env, code: string) =>
  env.DB.prepare('SELECT licence_uid FROM licence_deployments WHERE code = ?').bind(code).first<{ licence_uid: string }>();
export const bindingByUid = (env: Env, uid: string) =>
  env.DB.prepare('SELECT * FROM stripe_customer_branches WHERE uid = ?').bind(uid).first<Binding>();

/** Records a link that routes nothing until it is verified. `effective_from` is stated, never assumed. */
export async function proposeBinding(env: Env, input: {
  customer_ref: unknown; branch_code: unknown; source: unknown; effective_from: unknown; reason: unknown; actor_user_id: number | null;
}, now = Date.now()): Promise<{ ok: true; uid: string } | BindingRefusal> {
  if (branchOf(env)) return refuse(400, 'not_hq');
  const customer = typeof input.customer_ref === 'string' ? input.customer_ref.trim() : '';
  if (!CUSTOMER_REF.test(customer)) return refuse(400, 'invalid_customer');
  const code = codeOf(input.branch_code);
  if (!code) return refuse(400, 'invalid_branch');
  if (!(BINDING_SOURCES as readonly string[]).includes(String(input.source))) return refuse(400, 'invalid_source');
  const from = typeof input.effective_from === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(input.effective_from)
    ? Date.parse(input.effective_from) : NaN;
  if (!Number.isFinite(from) || from > now || utcSecond(from) !== input.effective_from) return refuse(400, 'invalid_date');
  const reason = reasonOf(input.reason);
  if (!reason) return refuse(400, 'reason_required');
  const licence = await licenceOf(env, code);
  if (!licence) return refuse(404, 'unknown_branch');
  const uid = crypto.randomUUID();
  const res = await env.DB.prepare(
    `INSERT INTO stripe_customer_branches (uid, customer_ref, branch_code, licence_uid, source, effective_from, proposed_by_user_id, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  ).bind(uid, customer, code, licence.licence_uid, String(input.source), utcSecond(from), input.actor_user_id, reason).run();
  return Number(res.meta?.changes ?? 0) === 1 ? { ok: true, uid } : refuse(409, 'already_proposed');
}

/**
 * A Super Admin's decision on a proposal. Verifying needs a period no other verified owner covers and in which HQ kept no
 * payment of the customer's: nothing sends such a payment later, so the branch would report the period without it.
 */
export async function decideBinding(env: Env, uid: string, decision: 'verify' | 'reject', actorUserId: number, now = Date.now()):
  Promise<{ ok: true; uid: string; state: 'live' | 'rejected' } | BindingRefusal> {
  if (branchOf(env)) return refuse(400, 'not_hq');
  const row = await bindingByUid(env, uid);
  if (!row) return refuse(404, 'binding_not_found');
  if (row.state !== 'proposed') return refuse(409, 'binding_not_open');
  const state = decision === 'verify' ? 'live' as const : 'rejected' as const;
  await ensureAdminAuditLogTable(env);
  const [moved] = await env.DB.batch([
    // The checks are in the write, so two verifications in flight, or a payment arriving now, cannot slip past them.
    env.DB.prepare(
      `UPDATE stripe_customer_branches SET state = ?, decided_by_user_id = ?, decided_at = ?
        WHERE uid = ? AND state = 'proposed' AND (? = 'rejected' OR (NOT EXISTS (
          SELECT 1 FROM stripe_customer_branches o WHERE o.customer_ref = ? AND o.state IN ('live', 'ended')
             AND (o.effective_to IS NULL OR o.effective_to > ?)) AND NOT EXISTS (
          SELECT 1 FROM financial_events e WHERE e.source = 'stripe' AND e.kind IN ('invoice', 'charge', 'payment')
             AND e.customer_ref = ? AND datetime(e.occurred_at) >= datetime(?) AND NOT EXISTS (SELECT 1 FROM stripe_event_forwards f WHERE f.event_id = e.source_event_id))))`,
    ).bind(state, actorUserId, utcSecond(now), uid, state, row.customer_ref, row.effective_from, row.customer_ref, row.effective_from),
    adminAuditStatement(env, actorUserId, decision === 'verify' ? 'billing_branch_verified' : 'billing_branch_rejected',
      { binding_uid: uid, branch_code: row.branch_code }, { onlyIfChanged: true }),
  ]);
  if (Number(moved.meta?.changes ?? 0) === 1) return { ok: true, uid, state };
  const after = await bindingByUid(env, uid);
  if (after?.state !== 'proposed') return refuse(409, 'binding_not_open');
  const owned = await env.DB.prepare(
    `SELECT 1 AS x FROM stripe_customer_branches WHERE customer_ref = ? AND state IN ('live', 'ended') AND (effective_to IS NULL OR effective_to > ?)`,
  ).bind(row.customer_ref, row.effective_from).first();
  return refuse(409, owned ? 'overlaps_owner' : 'payments_kept_at_hq');
}

/** Moves a customer to another branch from now on. The old row keeps its events; the new one is live at once. */
export async function transferBinding(env: Env, uid: string, input: { branch_code: unknown; reason: unknown }, actorUserId: number, now = Date.now()):
  Promise<{ ok: true; uid: string; ended_uid: string; effective_from: string } | BindingRefusal> {
  if (branchOf(env)) return refuse(400, 'not_hq');
  const code = codeOf(input.branch_code);
  if (!code) return refuse(400, 'invalid_branch');
  const reason = reasonOf(input.reason);
  if (!reason) return refuse(400, 'reason_required');
  const row = await bindingByUid(env, uid);
  if (!row) return refuse(404, 'binding_not_found');
  if (row.state !== 'live') return refuse(409, 'binding_not_open');
  if (row.branch_code === code) return refuse(409, 'same_branch');
  const licence = await licenceOf(env, code);
  if (!licence) return refuse(404, 'unknown_branch');
  const at = utcSecond(Math.max(now, Date.parse(row.effective_from)));
  const next = crypto.randomUUID();
  await ensureAdminAuditLogTable(env);
  const out = await env.DB.batch([
    env.DB.prepare(`UPDATE stripe_customer_branches SET state = 'ended', effective_to = ?, decided_by_user_id = ?, decided_at = ?
      WHERE uid = ? AND state = 'live'`).bind(at, actorUserId, at, uid),
    env.DB.prepare(
      `INSERT INTO stripe_customer_branches (uid, customer_ref, branch_code, licence_uid, state, source, effective_from, proposed_by_user_id, decided_by_user_id, decided_at, reason)
       SELECT ?, ?, ?, ?, 'live', 'transfer', ?, ?, ?, ?, ? WHERE changes() = 1`,
    ).bind(next, row.customer_ref, code, licence.licence_uid, at, actorUserId, actorUserId, at, reason),
    adminAuditStatement(env, actorUserId, 'billing_branch_transferred',
      { from_uid: uid, to_uid: next, from: row.branch_code, to: code }, { onlyIfChanged: true }),
  ]);
  return Number(out[1].meta?.changes ?? 0) === 1 ? { ok: true, uid: next, ended_uid: uid, effective_from: at } : refuse(409, 'binding_not_open');
}

/** Returns a customer to HQ from now on, for a link that ended or was wrong. Events already sent stay where they went. */
export async function endBinding(env: Env, uid: string, input: { reason: unknown }, actorUserId: number, now = Date.now()):
  Promise<{ ok: true; uid: string; effective_to: string } | BindingRefusal> {
  if (branchOf(env)) return refuse(400, 'not_hq');
  const reason = reasonOf(input.reason);
  if (!reason) return refuse(400, 'reason_required');
  const row = await bindingByUid(env, uid);
  if (!row) return refuse(404, 'binding_not_found');
  const at = utcSecond(Math.max(now, Date.parse(row.effective_from)));
  await ensureAdminAuditLogTable(env);
  const [ended] = await env.DB.batch([
    env.DB.prepare(`UPDATE stripe_customer_branches SET state = 'ended', effective_to = ?, decided_by_user_id = ?, decided_at = ?
      WHERE uid = ? AND state = 'live'`).bind(at, actorUserId, at, uid),
    adminAuditStatement(env, actorUserId, 'billing_branch_ended', { binding_uid: uid, branch_code: row.branch_code, reason }, { onlyIfChanged: true }),
  ]);
  return Number(ended.meta?.changes ?? 0) === 1 ? { ok: true, uid, effective_to: at } : refuse(409, 'binding_not_open');
}

/** The verified owner of a customer at one moment, or null: HQ's own customer, or nobody's yet. */
export function ownerAt(env: Env, customerRef: string, at: string) {
  return env.DB.prepare(
    `SELECT id, branch_code, licence_uid FROM stripe_customer_branches
      WHERE customer_ref = ? AND state IN ('live', 'ended') AND effective_from <= ? AND (effective_to IS NULL OR effective_to > ?)
      LIMIT 1`,
  ).bind(customerRef, at, at).first<{ id: number; branch_code: string; licence_uid: string }>();
}
