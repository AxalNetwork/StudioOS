/**
 * D5461 (#5461, ADP-06 of #5453) — Eadwyn's evidence-scoped proposals on a private deal preparation, for platform
 * admins, mounted beside D5456's router at `/api/admin/deals`. The work is `services/dealPrepAssist.ts`.
 *
 *   POST /:uid/assist                         { task, fields?, sources?, compare_revision?, expected_revision (or If-Match), operation_key }
 *                                             one explicit request: a proposal bound to that revision and source versions;
 *                                             compare_revisions also binds the earlier revision it names (part 2)
 *   GET  /:uid/assist                         the caller's own proposals on this preparation, newest first
 *   POST /:uid/assist/:proposal/accept        { fields?, edits? }   keep sections through the revision-checked save;
 *                                             a comparison is kept as a note and writes nothing
 *   POST /:uid/assist/:proposal/discard       discard the caller's own open proposal
 *
 * WHO. `requireAdmin`, then D5454's `preparationCapabilities` (platform admin, this deployment, no support session):
 * a request and an accept need `edit`, a list and a discard `read`. A frozen admin may read and discard only.
 *
 * NO REAL MODEL. The provider is `assistProviderFor(env)`: D4594's deterministic stub on a preview Worker with the
 * stub switch on, and none anywhere else, so in production every request answers 503 `assist_unavailable` before
 * anything is read, held or called. Manual drafting (`PATCH /api/admin/deals/:uid`) is unaffected.
 *
 * WHAT IT WRITES. A request writes its ledger row and, when the output passes, one rail proposal; never the draft. An
 * accept writes one new working revision through D5456's save (its audit row included), and keeping a comparison
 * writes only the proposal's decision; never a release, a term
 * outside the allowlist or a deal row.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { adminWritesFrozen, requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import { preparationCapabilities } from '../services/dealPreparation';
import type { Refusal } from '../services/dealDraftStore';
import {
  acceptAssistProposal, assistProviderFor, discardAssistProposal, listAssistProposals, requestAssistProposal,
} from '../services/dealPrepAssist';

const r = new Hono<{ Bindings: Env }>();

const UID = /^[A-Za-z0-9-]{8,64}$/;

/** One sentence per code this router sends. */
export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_permitted: 'Only a platform admin on this deployment can use Eadwyn on deal preparations.',
  assist_not_permitted: 'You cannot ask Eadwyn about this private deal draft. Nothing was read or changed.',
  invalid_id: 'That is not a deal preparation or proposal id.',
  invalid_body: 'The request body is not a JSON object. Nothing was read or changed.',
  invalid_operation_key: 'Send an operation key of 8 to 128 letters, digits, dots, colons, dashes or underscores. Nothing was run.',
  expected_revision_required: 'Send the revision you started from (expected_revision or If-Match). Nothing was run.',
  revision_mismatch: 'expected_revision and If-Match name different revisions. Nothing was run.',
  invalid_task: 'Choose a task: draft_sections, missing_evidence, risk_summary or compare_revisions. Nothing was run.',
  compare_revision_required: 'Name the earlier revision number to compare with (compare_revision). Nothing was run.',
  compare_revision_not_used: 'Only compare_revisions takes compare_revision. Nothing was run.',
  compare_revision_not_found: 'This draft has no earlier revision with that number. Nothing was read or charged.',
  revisions_identical: 'The two revisions record the same content, so there is nothing to compare. Nothing was charged.',
  comparison_not_editable: 'A comparison is kept as it is, beside the draft; it has no sections to choose or edit. Nothing was changed.',
  fields_invalid: 'Choose one to three of the fields this task proposes. Nothing was changed.',
  field_not_allowed: 'Eadwyn proposes only narrative brief sections and suggested questions, never terms, scores or release choices. Nothing was run.',
  source_manifest_invalid: 'The selected sources are not a valid list, or include a source that is never used. Nothing was read or run.',
  too_many_sources: 'Select at most twenty sources. Nothing was read or run.',
  source_kind_unsupported: 'That kind of source cannot be read for a proposal yet. Nothing was read or run.',
  assist_unavailable: 'Eadwyn is not available for deal preparation here. Nothing was read or charged; write the draft yourself.',
  assist_unreadable: 'Your AI setting for this page could not be read. Nothing was read or charged.',
  data_class_not_approved: 'The model is not approved for private deal drafts. Nothing was read or charged.',
  assist_off: 'AI assistance is off on this page. Nothing was read or charged.',
  model_disabled: 'This model is switched off. Nothing was read or charged.',
  preparation_not_found: 'No deal preparation has that id on this deployment.',
  preparation_not_editable: 'This draft is in review or approved, so Eadwyn cannot propose for it. Nothing was run.',
  preparation_unreadable: 'The draft could not be read. Nothing was run or charged.',
  revision_conflict: 'The draft has a newer revision than the one this is for. Nothing was changed; reload and ask again.',
  issuer_reconciliation_required: 'The project is no longer linked to this draft’s company. Nothing was run or changed.',
  source_not_available: 'A selected source is not available at that version in this project. Nothing was run or charged.',
  source_changed: 'A source this proposal cites has changed or is no longer available. Nothing was changed; ask again.',
  model_use_changed: 'The model that wrote this proposal is no longer the one permitted here. Nothing was changed; ask again.',
  operation_key_reused: 'That operation key was already used for a different request. Nothing was run; send a new key.',
  request_in_progress: 'This request is still running. Wait for it, then retry with the same key to read its answer.',
  request_outcome_unknown: 'We could not confirm what happened to this request. Retry with the same operation key to find out.',
  budget_refused: 'Not enough AI budget for this request. Nothing was run or charged.',
  assist_failed: 'Eadwyn could not answer. Nothing was charged and the draft is unchanged.',
  assist_timed_out: 'Eadwyn took too long. Nothing was charged and the draft is unchanged.',
  assist_cancelled: 'The request was cancelled. Nothing was charged and the draft is unchanged.',
  proposal_failed_validation: 'Eadwyn’s answer did not pass the checks, so no proposal was kept. The draft is unchanged.',
  proposal_not_found: 'You have no Eadwyn proposal with that id on this draft.',
  proposal_not_open: 'That proposal has already been decided.',
  edits_invalid: 'Edit only the sections you are keeping. Nothing was changed.',
  invalid_fields: 'Some kept text is not valid. Nothing was changed.',
  // Passed through from D5456's save on accept.
  preparation_edit_not_permitted: 'You cannot edit this private deal draft. Nothing was saved.',
  changes_required: 'Choose at least one section to keep. Nothing was saved.',
  content_too_large: 'The draft would be larger than 64 KiB. Nothing was saved.',
  save_outcome_unknown: 'We could not confirm whether the draft was saved. Accept again to find out.',
});

const send = (c: Context<{ Bindings: Env }>, out: Refusal) =>
  refuse(c, out.status, { code: out.code, message: MESSAGES[out.code] ?? 'The request was refused. Nothing was changed.', extra: out.extra });

async function capabilitiesOf(c: Context<{ Bindings: Env }>, user: User) {
  return preparationCapabilities(c.env, user, null, { writesFrozen: await adminWritesFrozen(c.env, user) });
}

const clock = () => new Date();

/** `If-Match: "3"`, `W/"3"` or `3`, as a revision token. */
function ifMatchRevision(raw: string | undefined): number | null | 'bad' {
  if (raw == null || raw === '') return null;
  const m = /^(?:W\/)?"?(\d{1,15})"?$/.exec(raw.trim());
  return m ? Number(m[1]) : 'bad';
}

r.post('/:uid/assist', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(c, { ok: false, status: 400, code: 'invalid_body' });
  const header = ifMatchRevision(c.req.header('If-Match'));
  if (header === 'bad') return send(c, { ok: false, status: 428, code: 'expected_revision_required' });
  if (header != null && body.expected_revision != null && Number(body.expected_revision) !== header) {
    return send(c, { ok: false, status: 400, code: 'revision_mismatch' });
  }
  const out = await requestAssistProposal(c.env, user, uid, {
    task: body.task, fields: body.fields, sources: body.sources, compare_revision: body.compare_revision, expected_revision: body.expected_revision ?? header, operation_key: body.operation_key,
  }, { capabilities: caps, provider: assistProviderFor(c.env), now: clock, signal: c.req.raw.signal });
  if (!out.ok) return send(c, out);
  return c.json(out, out.replayed ? 200 : 201);
});

r.get('/:uid/assist', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const items = await listAssistProposals(c.env, user, uid, { capabilities: caps });
  if (!items) return send(c, { ok: false, status: 404, code: 'preparation_not_found' });
  return c.json({ items });
});

r.post('/:uid/assist/:proposal/accept', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  const proposal = c.req.param('proposal');
  if (!UID.test(uid) || !UID.test(proposal)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const body = (await readJsonObjectOrNull(c) as Record<string, unknown> | null) ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) return send(c, { ok: false, status: 400, code: 'invalid_body' });
  const out = await acceptAssistProposal(c.env, user, uid, proposal, { fields: body.fields, edits: body.edits }, {
    capabilities: caps, provider: assistProviderFor(c.env), now: clock,
  });
  if (!out.ok) return send(c, out);
  if (out.saved) c.header('ETag', `"${out.saved.revision}"`);
  return c.json(out);
});

r.post('/:uid/assist/:proposal/discard', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  const proposal = c.req.param('proposal');
  if (!UID.test(uid) || !UID.test(proposal)) return send(c, { ok: false, status: 400, code: 'invalid_id' });
  const caps = await capabilitiesOf(c, user);
  if (!caps.has('read')) return send(c, { ok: false, status: 403, code: 'not_permitted' });
  const out = await discardAssistProposal(c.env, user, uid, proposal, { capabilities: caps });
  if (!out.ok) return send(c, out);
  return c.json({ ok: true, proposal_uid: proposal, status: 'discarded' });
});

export const mount: RouteMount = { path: '/api/admin/deals', router: r };
export default r;
