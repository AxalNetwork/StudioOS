/**
 * D7751 (#7751) — Research imports: previewing, making and taking back promotions into the shared Funds catalogue, at
 * /api/research-source-imports/promotions.
 *
 * Gate: #7745's `researchImportGate`, imported, never retyped. Reads `requireSuperAdmin`; writes
 * `requireSuperAdminWriteBar` (a TOTP session and a fresh step-up). Every route refuses a support session with 403
 * `support_session_refused`.
 *
 *   GET  /promotions/vocabulary                 the refusal codes, cell skips, withdrawal reasons and bounds
 *   GET  /promotions/preview?source=&offset=    what each staged record would do; writes nothing
 *   POST /promotions                            { source_key, provider_record_ids, idempotency_key }
 *   POST /promotions/undo                       { source_key, provider_record_id }
 *   POST /promotions/withdraw                   { source_key, reason_code }
 *   GET  /promotions/history?source=&record=    the trail, newest first
 *
 * Codes, column names, record ids, uids and counts only: no route returns or logs a field value, and refusals are built
 * without `raw`. Logic is `services/researchSourcePromotion.ts`.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { ensureAdminAuditLogTable } from './admin';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { researchImportGate, REFUSAL_SENTENCES as IMPORT_SENTENCES } from './research_source_imports';
import {
  PROMOTION_LIMITS, PROMOTION_VOCABULARY, PromotionRefusal, previewPromotion, promote, promotionHistory, undoPromotion, withdrawSource,
} from '../services/researchSourcePromotion';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();

/** Our sentence for each code this router sends, and for each reason a single record is refused inside an answer. */
export const REFUSAL_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  support_session_refused: IMPORT_SENTENCES.support_session_refused,
  invalid_json: 'The request was not valid JSON, so nothing was read or written.',
  body_too_large: 'The request is larger than this route accepts, so nothing was read or written.',
  source_key_invalid: 'Give a valid source key.',
  unknown_source: 'No column rules exist for that source key. A source gets them when its first run opens.',
  provider_record_id_required: 'Name the record by its provider record id.',
  filter_invalid: 'The offset is a whole number from 0.',
  // The whole source.
  no_list_name: 'This source has no list name, so nothing of it can be promoted.',
  no_review: 'This source’s list has no terms review, so nothing of it can be promoted.',
  verdict_not_allowed: 'This source’s list may not be shown, so nothing of it can be promoted.',
  no_published_address: 'This source’s list has no published address to cite, so nothing of it can be promoted.',
  flags_stale: 'Some records have not been checked by the current quality rules. Recompute the flags first. Nothing was written.',
  // The request.
  records_required: 'Name each record to promote once, by its provider record id.',
  too_many_records: `A request may promote at most ${PROMOTION_LIMITS.MAX_RECORDS} records, and fewer when they carry many statements. Nothing was written.`,
  idempotency_key_required: 'Give the request an idempotency key of 8 to 200 characters.',
  idempotency_key_reused: 'That idempotency key already promoted other records. Use a new key. Nothing was written.',
  state_changed: 'A decision, a record, the list or the catalogue changed while this was being done. Preview again. Nothing was written.',
  outcome_unknown: 'The store did not answer, so it is not known whether this was written. Send the same request again.',
  not_promoted: 'That record has no standing promotion. Nothing was written.',
  still_referenced: 'Something else names this catalogue entry, so it was not removed. The counts say what. Nothing was written.',
  reason_invalid: 'Give one of the listed reasons.',
  rows_outside_promotion: 'This list has rows or statements that were not promoted here, so it cannot be withdrawn here. Nothing was written.',
  storage_unavailable: 'The store could not be reached. Try again.',
  // One record, inside an answer.
  unresolved: 'No decision has been made on this record.',
  retained_private: 'This record is kept privately.',
  rejected: 'This record was rejected.',
  not_staged: 'No staged record has that provider record id.',
  kind_not_catalogue: 'A company, a funding round or an individual is never a Funds catalogue entry.',
  kind_not_allowed: 'This source may not promote records of this kind.',
  name_not_served: 'The record has no name that may be shown.',
  held_for_review: 'A catalogue entry already has this name or website. A person needs to decide whether they are the same.',
  uid_reserved: 'The id this record would get is reserved for another list.',
  uid_taken: 'The id this record would get is already in use.',
  uid_retired: 'The id this record would get was retired.',
  target_not_served: 'The entry this record links to is not shown in the catalogue, or is not promoted yet.',
  target_retired: 'The entry this record links to was moved to another id.',
  link_shared_website: 'The only ground for this link is a website that more than one record shares.',
  person_profile_link: 'The record points at one person’s profile, so it is not promoted.',
  fact_twice: 'Two columns of this record fill the same field.',
  already_promoted: 'This record is already promoted.',
});
const GENERIC = 'This request was refused and nothing was written.';

function refused(c: C, e: unknown): Response {
  if (e instanceof PromotionRefusal) {
    return refuse(c, e.status, { code: e.code, message: REFUSAL_SENTENCES[e.code] ?? GENERIC, extra: { names: e.detail } });
  }
  console.warn('[research_source_promotions] failed', (e as Error)?.name ?? 'unknown');
  return refuse(c, 503, { code: 'storage_unavailable', message: REFUSAL_SENTENCES.storage_unavailable });
}

/** The body as text under a byte ceiling, then parsed. */
async function jsonBody(c: C): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (new TextEncoder().encode(text).byteLength > PROMOTION_LIMITS.MAX_BODY_BYTES) {
    throw new PromotionRefusal(413, 'body_too_large', { max_bytes: PROMOTION_LIMITS.MAX_BODY_BYTES });
  }
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch { throw new PromotionRefusal(400, 'invalid_json'); }
}

const actorOf = (u: User) => Number((u as { id: number }).id);

r.get('/promotions/vocabulary', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  return c.json(PROMOTION_VOCABULARY);
});

r.get('/promotions/preview', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    return c.json(await previewPromotion(c.env, c.req.query('source'), c.req.query('offset')));
  } catch (e) { return refused(c, e); }
});

r.get('/promotions/history', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    return c.json(await promotionHistory(c.env, c.req.query('source'), c.req.query('record')));
  } catch (e) { return refused(c, e); }
});

r.post('/promotions', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await promote(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/promotions/undo', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await undoPromotion(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/promotions/withdraw', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await withdrawSource(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

export default r;
export const mount: RouteMount = { path: '/api/research-source-imports', router: r };
