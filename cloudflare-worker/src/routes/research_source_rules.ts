/**
 * D7747 (#7747) — Research imports: column rules, the list a source publishes under and its allowed kinds, and the
 * computed data-quality flags, at /api/research-source-imports/rules.
 *
 * Gate: #7745's `researchImportGate`, imported, never retyped. Reads `requireSuperAdmin`; writes
 * `requireSuperAdminWriteBar` (a TOTP session and a fresh step-up). Every route refuses a support session with 403
 * `support_session_refused`.
 *
 *   GET  /rules/vocabulary        the destinations, roles, kinds and computed flag codes
 *   GET  /rules?source=<key>      one source: columns, held privately, flag counts, unservable cells, unpromotable kinds
 *   POST /rules/column            { source_key, column, role?, destination?, serve? }
 *   POST /rules/source            { source_key, source_name?, allowed_kinds? }
 *   POST /rules/flags/recompute   { source_key? }
 *
 * Counts, codes and column names only: no route returns or logs a field value, and refusals are built without `raw`.
 * Logic is `services/researchSourceRules.ts`. Nothing here writes a catalogue or statement table.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import { ensureAdminAuditLogTable } from './admin';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { researchImportGate, REFUSAL_SENTENCES as IMPORT_SENTENCES } from './research_source_imports';
import {
  RULES_VOCABULARY, RULE_LIMITS, RuleRefusal, readSource, recomputeFlags, setColumn, setPublication,
} from '../services/researchSourceRules';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();

/** Our sentence for each code this router sends. A code not listed reads the generic sentence. */
export const REFUSAL_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  support_session_refused: IMPORT_SENTENCES.support_session_refused,
  invalid_json: 'The request was not valid JSON, so nothing was read or written.',
  body_too_large: 'The request is larger than this route accepts, so nothing was read or written.',
  source_key_invalid: 'Give a valid source key.',
  unknown_source: 'No column rules exist for that source key. A source gets them when its first run opens.',
  column_required: 'Name the column.',
  unknown_column: 'That source has no such column.',
  change_required: 'Say what to change. Nothing was written.',
  class_fixed: 'A column\'s class was fixed when the source\'s first run opened. To change it, remove the source and apply it again.',
  role_invalid: 'That role is not one this list accepts.',
  destination_invalid: 'That destination is not one this list accepts.',
  destination_not_for_contact: 'A contact column is held privately and feeds nothing.',
  serve_invalid: 'Serve is true or false.',
  serve_contact_refused: 'A contact column is never served.',
  serve_needs_destination: 'A column held privately is not served. Give it a destination first.',
  serve_not_permitted: 'This source\'s terms do not allow this column to be served. The refusal names the reason.',
  source_name_invalid: 'Give the list name as text, or null.',
  source_name_unknown: 'That list name has no terms review row.',
  kinds_invalid: 'Allowed kinds are a list of the kinds this import can create or link, each once. A company, a funding round and an individual are only kept privately or rejected.',
  served_columns_not_permitted: 'Served columns would lose their permission under this change. Stop serving them first. Nothing was written.',
  state_changed: 'The source changed while this was being done. Read again. Nothing was written.',
  storage_unavailable: 'The store could not be reached, so nothing was changed. Try again.',
});
const GENERIC = 'This request was refused and nothing was written.';

function refused(c: C, e: unknown): Response {
  if (e instanceof RuleRefusal) {
    return refuse(c, e.status, { code: e.code, message: REFUSAL_SENTENCES[e.code] ?? GENERIC, extra: { names: e.detail } });
  }
  console.warn('[research_source_rules] failed', (e as Error)?.name ?? 'unknown');
  return refuse(c, 503, { code: 'storage_unavailable', message: REFUSAL_SENTENCES.storage_unavailable });
}

/** The body as text under a byte ceiling, then parsed. */
async function jsonBody(c: C): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (new TextEncoder().encode(text).byteLength > RULE_LIMITS.MAX_BODY_BYTES) {
    throw new RuleRefusal(413, 'body_too_large', { max_bytes: RULE_LIMITS.MAX_BODY_BYTES });
  }
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch { throw new RuleRefusal(400, 'invalid_json'); }
}

const actorOf = (u: User) => Number((u as { id: number }).id);

r.get('/rules/vocabulary', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  return c.json(RULES_VOCABULARY);
});

r.get('/rules', async (c) => {
  const user = await researchImportGate(c, requireSuperAdmin);
  if (user instanceof Response) return user;
  try {
    return c.json(await readSource(c.env, c.req.query('source')));
  } catch (e) { return refused(c, e); }
});

r.post('/rules/column', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await setColumn(c.env, actorOf(user), await jsonBody(c)));
  } catch (e) { return refused(c, e); }
});

r.post('/rules/source', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await setPublication(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

r.post('/rules/flags/recompute', async (c) => {
  const user = await researchImportGate(c, requireSuperAdminWriteBar);
  if (user instanceof Response) return user;
  try {
    await ensureAdminAuditLogTable(c.env);
    return c.json(await recomputeFlags(c.env, actorOf(user), await jsonBody(c), new Date()));
  } catch (e) { return refused(c, e); }
});

export default r;
export const mount: RouteMount = { path: '/api/research-source-imports', router: r };
