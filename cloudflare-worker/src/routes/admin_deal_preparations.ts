/**
 * D5456 (#5456, ADP-02 of #5453) — private deal preparations for platform admins, mounted at `/api/admin/deals`.
 * Every handler takes `requireAdmin`, then D5454's `preparationCapabilities`; the work is `services/dealDraftStore.ts`.
 *
 *   GET   /                     the deployment's preparation queue (D5454 `readPreparationQueue`): metadata only,
 *                               keyset-paged (`cursor`, `limit` ≤ 100), filtered by `state`
 *   GET   /pickers/projects     D5456 part 3: projects that can be an issuer (`q`, `cursor`, `limit` ≤ 50), with each
 *                               one's linked company and whether it is archived; 503 `picker_unavailable` on a failed read
 *   GET   /pickers/leads        D5456 part 3: active admins and partners who can lead a deal (`q`, `cursor`, `limit`),
 *                               id and name only
 *   GET   /pickers/investors    #10167 (part of #5460): active investors an invited audience can name (`q`, `cursor`,
 *                               `limit`), id and name only; it decides no eligibility. `ids` (1 to 25,
 *                               #10167 part 2) answers which saved recipients it would list; 400 `invalid_ids`
 *   GET   /:uid                 the authoring view of one preparation: its working revision, revision token,
 *                               readiness warnings and both issuer contexts
 *   GET   /:uid/revisions       revision metadata, newest first (`before`, `limit` ≤ 100), no content
 *   POST  /                     { company_id, project_id, operation_key, new_round?, content? }  create a private draft
 *   PATCH /:uid                 { expected_revision (or If-Match), operation_key, changes }       save a new revision
 *
 * D5458-p3 (#5458, ADP-04): the reviewed release, in `services/dealReleaseStore.ts` under the owner's policy v2.
 *   POST  /:uid/submit          { expected_revision, operation_key }                    submit the working revision
 *   POST  /:uid/review          { decision: approve|request_changes, revision_uid, reason?, operation_key }
 *   POST  /:uid/reopen          { revision_uid, reason, operation_key }                  back to draft; approval gone
 *   POST  /:uid/publish         { revision_uid, operation_key }                          Super Admin, not the author
 *   POST  /:uid/end             { action: withdraw|archive, release_uid, reason, operation_key }   Super Admin
 *   POST  /:uid/notices         { recipients, operation_key }    durable intents for the live release; sends nothing
 *   POST  /:uid/notices/dispatch { retry_unknown? }              sends queued/failed intents, re-checking eligibility
 *   GET   /:uid/reviews         the review record, the releases and each delivery state
 *   GET   /:uid/preview         ?audience=&which=live|candidate  a simulated, side-effect-free audience view
 *
 * WRITES ARE ENABLED (D5456-p2). `PREPARATION_MUTATIONS_ENABLED` (D5454) is true for `create` and `edit`, so a
 * platform admin creates and saves private drafts here. A draft owns no `deals` row until ADP-04's reviewed release
 * (#5458, D5458-p3, enabled with `submit`, `review`, `publish` and `withdraw`) allocates one; a capability that is
 * switched off still answers 403 `preparation_mutations_disabled`.
 *
 * NO LEGACY PATH CHANGES HERE. `POST /api/deals`, `POST /api/deals/draft` and `PUT /api/deals/:id` are unchanged
 * (D5454 Q4 = A): `/draft` stays the way to put a deal live today and retires with ADP-04's release. A deal a
 * preparation manages already refuses editorial terms on `PUT`.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { adminWritesFrozen, requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import {
  PREPARATION_MUTATIONS_ENABLED, preparationCapabilities, readPreparationQueue, type PreparationCapability,
} from '../services/dealPreparation';
import {
  createPreparationDraft, readPreparationDetail, readPreparationRevisions, savePreparationDraft, type Refusal,
} from '../services/dealDraftStore';
import { PickerInputInvalid, pickPreparationInvestors, pickPreparationLeads, pickPreparationProjects } from '../services/dealPreparationPickers';
import {
  decideReview, dispatchNotices, endRelease, previewRelease, pressNotice, publishRelease, readReviewHistory, reopenForEditing,
  submitForReview, type ReleaseDeps,
} from '../services/dealReleaseStore';

const r = new Hono<{ Bindings: Env }>();

const UID = /^[A-Za-z0-9-]{8,64}$/;

/** One sentence per code this router sends. */
export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_permitted: 'Only a platform admin on this deployment can read deal preparations.',
  preparation_mutations_disabled: 'Creating and editing private deal drafts is not switched on yet. Nothing was saved.',
  preparation_create_not_permitted: 'You cannot create a private deal draft. Nothing was saved.',
  preparation_edit_not_permitted: 'You cannot edit this private deal draft. Nothing was saved.',
  preparation_not_found: 'No deal preparation has that id on this deployment.',
  invalid_id: 'That is not a deal preparation id.',
  invalid_body: 'The request body is not a JSON object. Nothing was saved.',
  invalid_operation_key: 'Send an operation key of 8 to 128 letters, digits, dots, colons, dashes or underscores. Nothing was saved.',
  invalid_new_round: 'new_round is true or false. Nothing was saved.',
  invalid_fields: 'Some fields are not valid. Nothing was saved; correct the fields named and save again.',
  content_too_large: 'The draft is larger than 64 KiB. Nothing was saved.',
  invalid_pair: 'Choose a company and one of its projects. Nothing was saved.',
  project_not_found: 'That project does not exist or was deleted. Nothing was saved.',
  project_has_no_company: 'Link the project’s company before creating a deal. Nothing was saved.',
  company_mismatch: 'That project belongs to a different company. Choose the project’s own company. Nothing was saved.',
  company_not_found: 'That company does not exist. Nothing was saved.',
  company_archived: 'That company is archived. Nothing was saved.',
  open_preparation_exists: 'This project already has an unreleased deal draft. Open it, or say this is a new round. Nothing was saved.',
  operation_key_reused: 'That operation key was already used for a different change. Nothing was saved; send a new key.',
  create_outcome_unknown: 'We could not confirm whether the draft was created. Retry with the same operation key to find out.',
  expected_revision_required: 'Send the revision you started from (expected_revision or If-Match). Nothing was saved.',
  revision_mismatch: 'expected_revision and If-Match name different revisions. Nothing was saved.',
  changes_required: 'Send the fields to change. Nothing was saved.',
  preparation_not_editable: 'This draft is in review or approved and cannot be edited here. Nothing was saved.',
  revision_conflict: 'Someone saved this draft after you opened it. Nothing was saved; reload it and reapply your changes.',
  issuer_reconciliation_required: 'The project is no longer linked to this draft’s company. Nothing was saved; the issuer must be reconciled first.',
  save_outcome_unknown: 'We could not confirm whether your change was saved. Retry with the same operation key to find out.',
  picker_unavailable: 'That list could not be read just now. Nothing is shown in its place; try again.',
  invalid_ids: 'Send 1 to 25 investor ids as comma-separated whole numbers. Nothing was read.',
  // D5458-p3: the reviewed release.
  preparation_submit_not_permitted: 'You cannot submit this deal draft for review. Nothing was changed.',
  preparation_review_not_permitted: 'You cannot review this deal draft. Nothing was changed.',
  preparation_publish_not_permitted: 'You cannot publish this deal. Nothing was published.',
  preparation_withdraw_not_permitted: 'You cannot withdraw or archive this deal. Nothing was changed.',
  preparation_notice_not_permitted: 'You cannot send notices for this deal. Nothing was sent.',
  preparation_state_conflict: 'This deal draft is no longer in the state you saw. Nothing was changed; reload it.',
  no_working_revision: 'This deal draft has no saved revision to submit. Nothing was changed.',
  revision_already_released: 'That revision is already released. Save a new revision for a correction. Nothing was changed.',
  manifest_invalid: 'The package manifest of this revision is not valid. Nothing was changed.',
  audience_required: 'Choose the audience in the package before review. Nothing was changed.',
  invalid_decision: 'The decision is approve or request_changes. Nothing was changed.',
  reason_required: 'Give a reason. Nothing was changed.',
  reason_too_long: 'The reason is longer than 2,000 characters. Nothing was changed.',
  policy_missing: 'No release policy is recorded, so review and release are refused. Drafting still works.',
  not_admin: 'Only a platform admin can do this. Nothing was changed.',
  support_session: 'This cannot be done from a support session. Nothing was changed.',
  self_approval: 'Whoever wrote a revision cannot approve it; another admin must. Nothing was changed.',
  self_publish: 'Whoever wrote a revision cannot publish it; a second Super Admin must. Nothing was published.',
  not_in_review: 'This deal draft is not in review. Nothing was changed.',
  stale_revision: 'That is not the revision under review now. Nothing was changed; reload it.',
  release_identity_invalid: 'This revision cannot be bound to an exact release. Nothing was changed.',
  not_super_admin: 'Only a Super Admin can do this. Nothing was changed.',
  no_approval: 'That revision has no current approval. Nothing was published.',
  approval_stale: 'The approval is for a different revision. Nothing was published.',
  content_changed: 'The content changed after approval. Nothing was published; it needs a new review.',
  manifest_changed: 'The package changed after approval. Nothing was published; it needs a new review.',
  audience_changed: 'The audience changed after approval. Nothing was published; it needs a new review.',
  approval_policy_superseded: 'The approval was given under an earlier release policy. Nothing was published; it needs a new review.',
  reviewer_revoked: 'The reviewer no longer holds admin authority. Nothing was published; it needs a new review.',
  issuer_moved: 'The project no longer belongs to this revision’s company. Nothing was published.',
  release_not_ready: 'The release checks do not pass now. Nothing was published.',
  readiness_unreadable: 'The release checks could not be read. Nothing was published; try again.',
  action_outcome_unknown: 'We could not confirm whether this took effect. Retry with the same operation key to find out.',
  action_not_committed: 'This did not go through and nothing was changed. Retry with the same operation key.',
  invalid_end_action: 'The action is withdraw or archive. Nothing was changed.',
  not_published: 'This deal has no live release. Nothing was changed.',
  invalid_key: 'Send an operation key of 8 to 64 letters, digits, dashes or underscores. Nothing was recorded.',
  no_recipients: 'Choose at least one recipient. Nothing was recorded.',
  recipient_not_in_audience: 'A notice goes only to the release’s own audience. Nothing was recorded.',
  invalid_preview_audience: 'Choose a preview audience: not_eligible, eligible_teaser, invited_without_nda or nda_authorised.',
  no_live_release: 'This deal has no live release to preview.',
  no_candidate: 'This deal draft has no revision in review to preview.',
});

const send = (c: Context<{ Bindings: Env }>, out: Refusal) =>
  refuse(c, out.status, { code: out.code, message: MESSAGES[out.code] ?? 'The request was refused. Nothing was saved.', extra: out.extra });

async function capabilitiesOf(c: Context<{ Bindings: Env }>, user: User) {
  return preparationCapabilities(c.env, user, null, { writesFrozen: await adminWritesFrozen(c.env, user) });
}

/** Why a write is refused before the store is reached, or null when the caller holds `cap`. */
function writeRefusal(caps: Set<PreparationCapability>, cap: Exclude<PreparationCapability, 'read'>): Refusal | null {
  if (caps.has(cap)) return null;
  if (!caps.has('read')) return { ok: false, status: 403, code: 'not_permitted' };
  if (!PREPARATION_MUTATIONS_ENABLED[cap]) return { ok: false, status: 403, code: 'preparation_mutations_disabled' };
  return { ok: false, status: 403, code: `preparation_${cap}_not_permitted` };
}

const clock = () => new Date();

r.get('/', async (c) => {
  const user = await requireAdmin(c);
  const q = c.req.query();
  const page = await readPreparationQueue(c.env, user, { writesFrozen: await adminWritesFrozen(c.env, user) }, {
    preparation_state: q.state, limit: q.limit, cursor: q.cursor,
  });
  if (!page) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  return c.json(page);
});

/** A picker read for a caller with `read`: 403 without it, 503 (never an empty page) when the read fails. */
async function picker(c: Context<{ Bindings: Env }>, read: typeof pickPreparationProjects | typeof pickPreparationLeads | typeof pickPreparationInvestors) {
  const user = await requireAdmin(c);
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const q = c.req.query();
  try {
    return c.json(await read(c.env, { q: q.q, cursor: q.cursor, limit: q.limit, ids: q.ids }));
  } catch (err) {
    if (err instanceof PickerInputInvalid) return send(c, { ok: false, status: 400, code: err.code });
    console.warn('[deal-preparations] picker read failed', { code: 'picker_unavailable' });
    return send(c, { ok: false, status: 503, code: 'picker_unavailable' });
  }
}

r.get('/pickers/projects', (c) => picker(c, pickPreparationProjects));
r.get('/pickers/leads', (c) => picker(c, pickPreparationLeads));
r.get('/pickers/investors', (c) => picker(c, pickPreparationInvestors));

r.get('/:uid', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const detail = await readPreparationDetail(c.env, uid, { capabilities: caps, now: clock });
  if (!detail) return send(c, { ok: false, status: 404, code: 'preparation_not_found' });
  return c.json({ ...detail, capabilities: [...caps].sort() });
});

r.get('/:uid/revisions', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const q = c.req.query();
  const page = await readPreparationRevisions(c.env, uid, { before: q.before, limit: q.limit }, { capabilities: caps });
  if (!page) return send(c, { ok: false, status: 404, code: 'preparation_not_found' });
  return c.json(page);
});

r.post('/', async (c) => {
  const user = await requireAdmin(c);
  const caps = await capabilitiesOf(c, user);
  const blocked = writeRefusal(caps, 'create');
  if (blocked) return send(c, blocked);
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(c, { ok: false, status: 400, code: 'invalid_body' });
  const out = await createPreparationDraft(c.env, user, {
    company_id: body.company_id, project_id: body.project_id, new_round: body.new_round, content: body.content, operation_key: body.operation_key,
  }, { capabilities: caps, now: clock });
  if (!out.ok) return send(c, out);
  return c.json(out, out.replayed ? 200 : 201);
});

/** `If-Match: "3"`, `W/"3"` or `3`, as a revision token. */
function ifMatchRevision(raw: string | undefined): number | null | 'bad' {
  if (raw == null || raw === '') return null;
  const m = /^(?:W\/)?"?(\d{1,15})"?$/.exec(raw.trim());
  return m ? Number(m[1]) : 'bad';
}

r.patch('/:uid', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  const blocked = writeRefusal(caps, 'edit');
  if (blocked) return send(c, blocked);
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(c, { ok: false, status: 400, code: 'invalid_body' });
  const header = ifMatchRevision(c.req.header('If-Match'));
  if (header === 'bad') return send(c, { ok: false, status: 428, code: 'expected_revision_required' });
  if (header != null && body.expected_revision != null && Number(body.expected_revision) !== header) {
    return send(c, { ok: false, status: 400, code: 'revision_mismatch' });
  }
  const out = await savePreparationDraft(c.env, user, uid, {
    expected_revision: body.expected_revision ?? header, operation_key: body.operation_key, changes: body.changes,
  }, { capabilities: caps, now: clock });
  if (!out.ok) return send(c, out);
  c.header('ETag', `"${out.revision}"`);
  return c.json(out);
});

// ---------------------------------------------------------------------------------------------------------------
// D5458-p3: the reviewed release. Each handler takes the capability first; the store applies the owner's policy.
// ---------------------------------------------------------------------------------------------------------------

type ReleaseHandler = (env: Env, user: User, uid: string, body: Record<string, unknown>, deps: ReleaseDeps) => Promise<any>;

// Each route is written as a literal path so the API drift guard (scripts/check-api-drift.mjs) can see it.
function releaseHandler(cap: Exclude<PreparationCapability, 'read'>, run: ReleaseHandler, created = false) {
  return async (c: Context<{ Bindings: Env }>) => {
    const user = await requireAdmin(c);
    const uid = c.req.param('uid') ?? '';
    if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
    const writesFrozen = await adminWritesFrozen(c.env, user);
    const caps = preparationCapabilities(c.env, user, null, { writesFrozen });
    const blocked = writeRefusal(caps, cap);
    if (blocked) return send(c, blocked);
    const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return send(c, { ok: false, status: 400, code: 'invalid_body' });
    const out = await run(c.env, user, uid, body, { capabilities: caps, now: clock, writesFrozen });
    if (!out.ok) return send(c, out);
    return c.json(out, created && !out.replayed ? 201 : 200);
  };
}

r.post('/:uid/submit', releaseHandler('submit', (env, user, uid, body, deps) =>
  submitForReview(env, user, uid, { expected_revision: body.expected_revision, operation_key: body.operation_key }, deps)));
r.post('/:uid/review', releaseHandler('review', (env, user, uid, body, deps) =>
  decideReview(env, user, uid, { decision: body.decision, revision_uid: body.revision_uid, reason: body.reason, operation_key: body.operation_key }, deps)));
r.post('/:uid/reopen', releaseHandler('edit', (env, user, uid, body, deps) =>
  reopenForEditing(env, user, uid, { revision_uid: body.revision_uid, reason: body.reason, operation_key: body.operation_key }, deps)));
r.post('/:uid/publish', releaseHandler('publish', (env, user, uid, body, deps) =>
  publishRelease(env, user, uid, { revision_uid: body.revision_uid, operation_key: body.operation_key }, deps), true));
r.post('/:uid/end', releaseHandler('withdraw', (env, user, uid, body, deps) =>
  endRelease(env, user, uid, { action: body.action, release_uid: body.release_uid, reason: body.reason, operation_key: body.operation_key }, deps)));
r.post('/:uid/notices', releaseHandler('publish', (env, user, uid, body, deps) =>
  pressNotice(env, user, uid, { recipients: body.recipients, operation_key: body.operation_key }, deps), true));
r.post('/:uid/notices/dispatch', releaseHandler('publish', (env, user, uid, body, deps) =>
  dispatchNotices(env, user, uid, { retry_unknown: body.retry_unknown }, deps)));

r.get('/:uid/reviews', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const history = await readReviewHistory(c.env, uid, { capabilities: caps });
  if (!history) return send(c, { ok: false, status: 404, code: 'preparation_not_found' });
  return c.json(history);
});

r.get('/:uid/preview', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  const q = c.req.query();
  const out = await previewRelease(c.env, uid, { audience: q.audience, which: q.which }, { capabilities: caps, now: clock });
  if (!out.ok) return send(c, out);
  c.header('Cache-Control', 'no-store');
  return c.json(out);
});

export const mount: RouteMount = { path: '/api/admin/deals', router: r };
export default r;
