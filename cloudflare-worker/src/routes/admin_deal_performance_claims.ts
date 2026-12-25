/**
 * D10651 part 2 (#10651) — the performance claims of one private deal preparation, for platform admins, mounted beside
 * D5456's `admin_deal_preparations.ts` at `/api/admin/deals`. Every handler takes `requireAdmin`, then D5454's
 * `preparationCapabilities`; the rules are `services/dealPerformanceClaims.ts`, the store `dealPerformanceClaimStore.ts`.
 *
 *   GET   /:uid/claims                      every claim with its state, blockers, reviews and placements; `as_of`
 *                                           (UTC) answers the same as it stood then
 *   GET   /:uid/claims/preview?audience=    what that audience would read: approved claims only, nothing private
 *   GET   /:uid/claims/:claim               one claim and its events; `at` rebuilds it after that event
 *   POST  /:uid/claims                      { kind, facts, operation_key }                              a new claim
 *
 * Each of these takes { expected_revision, operation_key } too, and appends one event:
 *   PATCH /:uid/claims/:claim               { changes }                                a new version; reviews restart
 *   POST  /:uid/claims/:claim/validation    { source }              one source reading; the server decides the outcome
 *   POST  /:uid/claims/:claim/reviewer      { purpose: signoff|resolution, reviewer_user_id, qualification? }
 *   POST  /:uid/claims/:claim/signoff       {}                      the named, qualified, independent reviewer only
 *   POST  /:uid/claims/:claim/resolution    { stands, reason }      the named independent reviewer only
 *   POST  /:uid/claims/:claim/recalculation { source, after }       a restated source; quoting placements go back
 *   POST  /:uid/claims/:claim/placements    { location, audience, quotes: figure|link }
 *   POST  /:uid/claims/:claim/placements/remove { placement }
 *   POST  /:uid/claims/:claim/notes         { text }                a private diligence note
 *
 * A caller without the capability is 403, a preparation of another deployment 404. A read that failed is 503
 * `claims_unavailable`, never an empty list. No investor route serves a claim, and nothing here publishes or sends.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { adminWritesFrozen, requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import { preparationCapabilities } from '../services/dealPreparation';
import type { Refusal } from '../services/dealDraftStore';
import { actOnClaim, createClaim, listClaims, previewClaims, readClaim, type ClaimActionName, type ClaimDeps } from '../services/dealPerformanceClaimStore';

const r = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;

const UID = /^[A-Za-z0-9-]{8,64}$/;

/** One sentence per code this router sends. */
export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_permitted: 'Only a platform admin on this deployment can read performance claims.',
  preparation_edit_not_permitted: 'You cannot prepare performance claims on this deal. Nothing was saved.',
  preparation_review_not_permitted: 'You cannot review performance claims on this deal. Nothing was saved.',
  preparation_not_found: 'No deal preparation has that id on this deployment.',
  claim_not_found: 'This deal has no performance claim with that id.',
  claims_unavailable: 'The claims could not be read. Nothing is shown as zero or as permitted; try again.',
  invalid_id: 'That is not a deal preparation or claim id.',
  invalid_as_of: 'as_of is a UTC time such as 2026-11-04 16:05:00.',
  invalid_at: 'at is the number of one of this claim’s events.',
  invalid_audience: 'audience is invited, invited_nda or marketplace_teaser.',
  invalid_body: 'The request body is not a JSON object. Nothing was saved.',
  invalid_operation_key: 'Send an operation key of 8 to 128 letters, digits, dots, colons, dashes or underscores. Nothing was saved.',
  invalid_kind: 'The kind is personal_experience, portfolio_relationship, financing_announcement, valuation or fund_return. Nothing was saved.',
  invalid_fields: 'Some fields are not valid. Nothing was saved; correct the fields named and save again.',
  invalid_purpose: 'The purpose is signoff or resolution. Nothing was saved.',
  invalid_source: 'Name one of this claim’s recorded sources. Nothing was saved.',
  changes_required: 'Nothing would change. Send the values to change.',
  expected_revision_required: 'Send the claim revision you started from (expected_revision). Nothing was saved.',
  revision_conflict: 'This claim changed after you opened it. Nothing was saved; reload it.',
  operation_key_reused: 'That operation key was already used for a different change. Nothing was saved; send a new key.',
  action_not_committed: 'This did not go through and nothing was saved. Retry with the same operation key.',
  reviewer_not_eligible: 'The reviewer must be an active platform admin. Nothing was saved.',
  reviewer_not_independent: 'Whoever prepared a claim or recorded its evidence cannot review it. Nothing was saved.',
  reviewer_named_self: 'You cannot name yourself as the reviewer. Another admin must name you. Nothing was saved.',
  reviewer_cannot_validate: 'The named sign-off reviewer cannot validate the same claim. Nothing was saved.',
  not_named_reviewer: 'Only the reviewer named on the claim can record this. Nothing was saved.',
  signoff_not_ready: 'This claim is not waiting for a sign-off. Nothing was saved; the reasons are listed.',
  claim_not_held: 'No conflict holds this claim. Nothing was saved.',
  placement_not_found: 'This claim has no placement with that id. Nothing was saved.',
});

const send = (c: Ctx, out: Refusal) => refuse(c, out.status, { code: out.code, message: MESSAGES[out.code], extra: out.extra });

/** The admin gate and the capabilities the store checks, then its answer. A store that throws is a failed read, never an empty one. */
function handler(run: (c: Ctx, user: User, uid: string, deps: ClaimDeps) => Promise<Refusal | { ok: true; replayed?: boolean }>, created = false) {
  return async (c: Ctx) => {
    const user = await requireAdmin(c);
    const uid = c.req.param('uid') ?? '', claim = c.req.param('claim');
    if (!UID.test(uid) || (claim !== undefined && !UID.test(claim))) return send(c, { ok: false, status: 400, code: 'invalid_id' });
    const capabilities = preparationCapabilities(c.env, user, null, { writesFrozen: await adminWritesFrozen(c.env, user) });
    let out: Awaited<ReturnType<typeof run>>;
    try {
      out = await run(c, user, uid, { capabilities, now: () => new Date() });
    } catch {
      console.warn('[deal-claims] read failed', { code: 'claims_unavailable' });
      out = { ok: false, status: 503, code: 'claims_unavailable' };
    }
    if (!out.ok) return send(c, out);
    c.header('Cache-Control', 'no-store');
    return c.json(out, created && !out.replayed ? 201 : 200);
  };
}

const act = (name: ClaimActionName) => handler(async (c, user, uid, deps) => {
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body) return { ok: false, status: 400, code: 'invalid_body' };
  return actOnClaim(c.env, user, uid, c.req.param('claim') ?? '', name, body, deps);
});

r.get('/:uid/claims', handler((c, _user, uid, deps) => listClaims(c.env, uid, { as_of: c.req.query('as_of') }, deps)));
r.get('/:uid/claims/preview', handler((c, _user, uid, deps) => previewClaims(c.env, uid, { audience: c.req.query('audience') }, deps)));
r.get('/:uid/claims/:claim', handler((c, _user, uid, deps) => readClaim(c.env, uid, c.req.param('claim') ?? '', { at: c.req.query('at') }, deps)));
r.post('/:uid/claims', handler(async (c, user, uid, deps) => {
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body) return { ok: false, status: 400, code: 'invalid_body' };
  return createClaim(c.env, user, uid, body, deps);
}, true));
r.patch('/:uid/claims/:claim', act('edit'));
r.post('/:uid/claims/:claim/validation', act('validate'));
r.post('/:uid/claims/:claim/reviewer', act('name_reviewer'));
r.post('/:uid/claims/:claim/signoff', act('sign_off'));
r.post('/:uid/claims/:claim/resolution', act('resolve'));
r.post('/:uid/claims/:claim/recalculation', act('recalculate'));
r.post('/:uid/claims/:claim/placements', act('place'));
r.post('/:uid/claims/:claim/placements/remove', act('remove_placement'));
r.post('/:uid/claims/:claim/notes', act('note'));

export const mount: RouteMount = { path: '/api/admin/deals', router: r };
