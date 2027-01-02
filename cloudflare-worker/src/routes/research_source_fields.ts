/**
 * D10622 part 1 (#10622) — Research imports: one row per staged field, its reading, state, source rights and raw-value
 * access, at /api/research-source-imports/fields.
 *
 * Gate: #7745's `researchImportGate`, imported, never retyped. Reads `requireSuperAdmin`; writes
 * `requireSuperAdminWriteBar` (a TOTP session and a fresh step-up). Every route refuses a support session with 403
 * `support_session_refused`, and every refusal of the caller comes before the body is read.
 *
 *   GET  /fields/vocabulary       states, reasons, destinations, units, limits
 *   GET  /fields                  ?run&source&state&reason&column&offset: reconciled counts and a page of fields
 *   POST /fields/record           one field with its stored versions (a read; ids travel in the body)
 *   POST /fields/parse            read a page of a run's records into fields
 *   POST /fields/decide           accept, exclude or reopen up to 100 fields
 *   POST /fields/column/preview   what a column correction would change; writes nothing, the audit log included
 *   POST /fields/column/apply     the previewed correction, as a new rule version
 *   POST /fields/recheck          read a page of held fields again, held fields only
 *   GET  /fields/rights           ?source: the four rights, the restriction, its readers, each column's rule
 *   POST /fields/rights           record one right
 *   POST /fields/readers          grant or end one Super Admin's raw-value access
 *   POST /fields/restrict         mark a source restricted; no route lifts it
 *
 * Raw values leave only through `GET /fields` and `POST /fields/record`, only to a reader with access, with one audit
 * row. No refusal, audit row or log line carries a value. Logic is `services/researchSourceFields.ts`.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { ensureAdminAuditLogTable } from './admin';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { researchImportGate, REFUSAL_SENTENCES as IMPORT_SENTENCES } from './research_source_imports';
import {
  FIELD_LIMITS, FIELD_VOCABULARY, FieldRefusal, applyColumn, decideFields, listFields, parseFields, previewColumn, readField,
  readRights, recheckFields, restrictSource, setReader, setRight,
} from '../services/researchSourceFields';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();

/** Our sentence for each code this router sends. A code not listed reads the generic sentence. */
export const REFUSAL_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  support_session_refused: IMPORT_SENTENCES.support_session_refused,
  invalid_json: 'The request was not valid JSON, so nothing was read or written.',
  body_too_large: 'The request is larger than this route accepts, so nothing was read or written.',
  filter_invalid: 'A filter is not one this list accepts. Filters are codes, a column name and an offset.',
  run_required: 'Name the run.',
  run_not_found: 'There is no such run.',
  source_required: 'This run holds more than one source. Name one.',
  source_key_invalid: 'Give a valid source key.',
  unknown_source: 'No such source in this run, or no column rules exist for it.',
  revision_required: 'Give the revision the fields were read at.',
  record_id_required: 'Name the stored record by its id.',
  column_required: 'Name the column.',
  unknown_field: 'There is no such field in this source. Nothing was written.',
  unknown_column: 'That source has no such column.',
  decision_invalid: 'Say accept, exclude or reopen.',
  fields_required: 'Send the fields as a list of record ids and columns.',
  too_many_fields: `A decision may name at most ${FIELD_LIMITS.DECIDE_FIELDS} fields. Nothing was written.`,
  duplicate_field: 'A field appears twice in the list. Nothing was written.',
  field_held_needs_column: 'A held field cannot be accepted. Correct its column and recheck it, or exclude it. Nothing was written.',
  field_excluded: 'An excluded field must be reopened and rechecked before it can be accepted. Nothing was written.',
  field_not_excluded: 'Only a field a reviewer excluded can be reopened. Nothing was written.',
  right_not_granted: 'The source has no right to store this field\'s reading, so it cannot be accepted or reopened. Nothing was written.',
  field_revision_stale: 'This source\'s fields changed since you read them. Read again. Nothing was written.',
  field_superseded: 'The source has stated a newer version of a record named here, or the record was removed. Read again. Nothing was written.',
  rule_invalid: 'A rule holds a currency (an ISO code or none) and a unit (one, thousand, million or none).',
  rule_unchanged: 'The column is already read that way.',
  column_not_money: 'Only a money column has a currency and unit rule.',
  preview_digest_required: 'Name the digest of the preview this correction was checked in.',
  preview_stale: 'The column\'s fields changed since the preview. Preview again. Nothing was written.',
  preview_too_large: 'The column has more fields than one preview can read. Nothing was written.',
  destination_invalid: 'Say store, display, model_use or export.',
  allowed_invalid: 'Allowed is true or false.',
  terms_date_required: 'Give the date of the terms that allow this, as YYYY-MM-DD, not in the future.',
  right_not_in_terms: 'The source\'s reviewed terms do not allow this. Nothing was written.',
  reader_action_invalid: 'Say grant or revoke.',
  reader_required: 'Name the reader by user id.',
  self_grant_refused: 'You cannot grant yourself raw-value access. Another Super Admin must. Nothing was written.',
  reader_not_super_admin: 'Only a Super Admin can be granted raw-value access. Nothing was written.',
  source_not_restricted: 'This source is not restricted, so every Super Admin may already read it.',
  outcome_unknown: 'The store stopped answering while this was being written, so it may or may not have been saved. Read again before you retry.',
  storage_unavailable: 'The store could not be reached. Try again.',
});
const GENERIC = 'This request was refused and nothing was written.';

function refused(c: C, e: unknown): Response {
  if (e instanceof FieldRefusal) {
    return refuse(c, e.status, { code: e.code, message: REFUSAL_SENTENCES[e.code] ?? GENERIC, extra: { names: e.detail } });
  }
  console.warn('[research_source_fields] failed', (e as Error)?.name ?? 'unknown');
  return refuse(c, 503, { code: 'storage_unavailable', message: REFUSAL_SENTENCES.storage_unavailable });
}

/** The body as text under a byte ceiling, then parsed. */
async function jsonBody(c: C): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (new TextEncoder().encode(text).byteLength > FIELD_LIMITS.MAX_BODY_BYTES) throw new FieldRefusal(413, 'body_too_large', { max_bytes: FIELD_LIMITS.MAX_BODY_BYTES });
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch { throw new FieldRefusal(400, 'invalid_json'); }
}

const actorOf = (u: User) => Number((u as { id: number }).id);

r.get('/fields/vocabulary', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  return c.json(FIELD_VOCABULARY);
});

r.get('/fields', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await listFields(c.env, actorOf(user), c.req.query()));
  } catch (e) { return refused(c, e); }
});

// A read, so `requireSuperAdmin`; POST because the ids travel in the body.
r.post('/fields/record', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await readField(c.env, actorOf(user), await jsonBody(c)));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/parse', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await parseFields(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/decide', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await decideFields(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

// Writes nothing. A read, so `requireSuperAdmin`.
r.post('/fields/column/preview', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    return c.json(await previewColumn(c.env, await jsonBody(c)));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/column/apply', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await applyColumn(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/recheck', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await recheckFields(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.get('/fields/rights', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    return c.json(await readRights(c.env, actorOf(user), c.req.query('source')));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/rights', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await setRight(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/readers', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await setReader(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/fields/restrict', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await restrictSource(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

export default r;
export const mount: RouteMount = { path: '/api/research-source-imports', router: r };
