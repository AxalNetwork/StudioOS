/**
 * D9747 (#9747) — HQ's registry of which branch owns a Stripe customer, and the state of the events forwarded to
 * branches, mounted at `/api/admin/billing-branches`. Super Admin only; every write also needs a TOTP session and a
 * recent step-up (`requireSuperAdminWriteBar`), as HQ's refund route does. HQ only.
 *
 *   GET  /?state=&branch=&customer=&cursor=   the bindings, newest first, at most 100 a page
 *   GET  /forwards                            whether forwarding is on, counts by state, and the events waiting on a fault
 *   POST /                                    { customer_ref, branch_code, source, effective_from, reason } a proposal; routes nothing
 *   POST /:uid/verify                         the proposal becomes the customer's owner from its own start date
 *   POST /:uid/reject                         the proposal is closed and never routes
 *   POST /:uid/transfer                       { branch_code, reason } the customer moves to another branch from now on
 *   POST /:uid/end                            { reason } the customer is HQ's again from now on
 *
 * No route here switches forwarding on, sends an event or reads Stripe.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import { BINDING_STATES, decideBinding, endBinding, proposeBinding, transferBinding, type Binding, type BindingRefusal } from '../services/billingBranches';
import { forwardingOn } from '../services/billingForward';
import { branchOf } from '../util/branch';

const r = new Hono<{ Bindings: Env }>();
export const PAGE_MAX = 100;

/** One sentence per code this router sends. */
export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_hq: 'Only HQ holds the customer registry.',
  invalid_body: 'The request body is not a JSON object. Nothing was saved.',
  invalid_filter: 'That filter is not valid.',
  invalid_customer: 'Send a Stripe customer id (cus_…). Nothing was saved.',
  invalid_branch: 'Send a branch code. Nothing was saved.',
  unknown_branch: 'No branch deployment has that code. Nothing was saved.',
  invalid_source: 'The source is billing, enrolment, operator or backfill. Nothing was saved.',
  invalid_date: 'Send effective_from as a UTC time to the second, not in the future (2026-12-01T00:00:00Z). Nothing was saved.',
  reason_required: 'Give a reason of up to 500 characters. Nothing was saved.',
  already_proposed: 'That customer already has an open proposal for that branch. Nothing was saved.',
  binding_not_found: 'No customer binding has that id.',
  binding_not_open: 'That binding is no longer in the state you saw. Nothing was changed; reload it.',
  overlaps_owner: 'Another branch is already the verified owner in that period. Nothing was changed; use a transfer instead.',
  payments_kept_at_hq: 'HQ already recorded payments from this customer since that date, and they were not sent to the branch. Nothing was changed; reject this proposal and propose a start after the last of them.',
  same_branch: 'That branch already owns the customer. Nothing was changed.',
});
const send = (c: Context<{ Bindings: Env }>, out: Pick<BindingRefusal, 'status'> & { code: string }) => refuse(c, out.status, { code: out.code, message: MESSAGES[out.code] });

const view = (b: Binding) => ({
  uid: b.uid, customer_ref: b.customer_ref, branch_code: b.branch_code, licence_uid: b.licence_uid, state: b.state, source: b.source,
  effective_from: b.effective_from, effective_to: b.effective_to ?? null, decided_at: b.decided_at ?? null, reason: b.reason, created_at: b.created_at,
});

r.get('/', async (c) => {
  await requireSuperAdmin(c);
  if (branchOf(c.env)) return send(c, { status: 400, code: 'not_hq' });
  const q = c.req.query();
  const cursor = q.cursor ? Number(q.cursor) : null;
  if ((q.state && !(BINDING_STATES as readonly string[]).includes(q.state)) || (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 1))) {
    return send(c, { status: 400, code: 'invalid_filter' });
  }
  const rows = (await c.env.DB.prepare(
    `SELECT * FROM stripe_customer_branches WHERE (? IS NULL OR state = ?) AND (? IS NULL OR branch_code = ?) AND (? IS NULL OR customer_ref = ?)
       AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
  ).bind(q.state || null, q.state || null, q.branch || null, q.branch || null, q.customer || null, q.customer || null, cursor, cursor, PAGE_MAX + 1)
    .all<Binding>()).results ?? [];
  return c.json({ items: rows.slice(0, PAGE_MAX).map(view), next_cursor: rows.length > PAGE_MAX ? rows[PAGE_MAX - 1].id : null });
});

r.get('/forwards', async (c) => {
  await requireSuperAdmin(c);
  if (branchOf(c.env)) return send(c, { status: 400, code: 'not_hq' });
  const counts = (await c.env.DB.prepare('SELECT state, COUNT(*) AS n FROM stripe_event_forwards GROUP BY state').all<{ state: string; n: number }>()).results ?? [];
  const attention = (await c.env.DB.prepare(
    `SELECT event_id, event_type, branch_code, state, attempts, last_error, next_attempt_at, created_at FROM stripe_event_forwards
      WHERE state IN ('refused', 'unresolved') OR (state = 'queued' AND last_error IS NOT NULL) ORDER BY id DESC LIMIT 50`,
  ).all()).results ?? [];
  return c.json({
    switched_on: forwardingOn(c.env), key_set: !!String(c.env.BILLING_FORWARD_KEY ?? '').trim(),
    counts: Object.fromEntries(counts.map((x) => [x.state, Number(x.n)])), attention,
  });
});

/** The write gate and the body, then the service's answer. */
const write = (run: (env: Env, user: User, body: Record<string, unknown>, uid: string) => Promise<{ ok: true } | BindingRefusal>, created = false) =>
  async (c: Context<{ Bindings: Env }>) => {
    const user = await requireSuperAdminWriteBar(c);
    const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
    if (!body) return send(c, { status: 400, code: 'invalid_body' });
    const out = await run(c.env, user, body, c.req.param('uid') ?? '');
    return out.ok ? c.json(out, created ? 201 : 200) : send(c, out);
  };

r.post('/', write((env, user, b) => proposeBinding(env, {
  customer_ref: b.customer_ref, branch_code: b.branch_code, source: b.source, effective_from: b.effective_from, reason: b.reason, actor_user_id: Number(user.id),
}), true));
r.post('/:uid/verify', write((env, user, _b, uid) => decideBinding(env, uid, 'verify', Number(user.id))));
r.post('/:uid/reject', write((env, user, _b, uid) => decideBinding(env, uid, 'reject', Number(user.id))));
r.post('/:uid/transfer', write((env, user, b, uid) => transferBinding(env, uid, { branch_code: b.branch_code, reason: b.reason }, Number(user.id))));
r.post('/:uid/end', write((env, user, b, uid) => endBinding(env, uid, { reason: b.reason }, Number(user.id))));

export const mount: RouteMount = { path: '/api/admin/billing-branches', router: r };
export default r;
