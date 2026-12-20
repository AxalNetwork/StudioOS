/**
 * D10506 (#10506) — the operator entry point for re-wrapping column-cipher values onto the current key. Super Admin
 * only; the answers hold counts and an id cursor, never a value, a key, a key id or a row's content.
 *
 *   GET  /api/admin/column-cipher/rewrap               each re-wrappable column: total stored values, how many
 *                                                      already carry the current key id, how many are pending
 *   POST /api/admin/column-cipher/rewrap               one bounded pass over one column:
 *                                                      { column, apply?: true, after_id?, max_batches? }
 *
 * The POST is a dry run unless `apply` is exactly `true`: it then counts what it would re-wrap and writes nothing.
 * An applied pass is recorded with `logAdminAction`. The job is `services/columnCipherRewrap.ts`; the operator steps
 * are documentation/operations/COLUMN_KEY_ROTATION.md.
 */
import { Hono, type Context } from 'hono';
import { requireSuperAdmin, requireSuperAdminWriteBar } from '../auth';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import { mapError } from './_t13t14t15_helpers';
import { logAdminAction } from '../services/adminAudit';
import {
  REWRAP_COLUMNS, REWRAP_MAX_BATCHES, RewrapError, isRewrapColumn, rewrapColumn, rewrapCounts,
} from '../services/columnCipherRewrap';

type C = Context<{ Bindings: Env }>;
const columnCipher = new Hono<{ Bindings: Env }>();

function answer(c: C, e: unknown) {
  if (e instanceof RewrapError) return refuse(c, 409, { code: e.code, message: e.sentence });
  if (e instanceof Error && /^KEK_PII/.test(e.message)) {
    // A malformed keyring. The cipher's messages name key ids only; the raw text goes to the private log.
    return refuse(c, 503, { code: 'cipher_key_config', message: 'The column cipher keyring is not configured correctly.', raw: e });
  }
  return mapError(c, e);
}

columnCipher.get('/rewrap', async (c) => {
  try {
    await requireSuperAdmin(c);
    const columns = [];
    for (const column of REWRAP_COLUMNS) columns.push(await rewrapCounts(c.env, column));
    return c.json({ columns });
  } catch (e) { return answer(c, e); }
});

const wholeNumber = (v: unknown, fallback: number) =>
  v === undefined || v === null ? fallback : (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : NaN);

columnCipher.post('/rewrap', async (c) => {
  try {
    const admin = await requireSuperAdminWriteBar(c);
    const body = await readJsonObject(c);
    if (body instanceof Response) return body;
    if (!isRewrapColumn(body.column)) {
      return refuse(c, 400, { code: 'invalid_column', message: `column is one of ${REWRAP_COLUMNS.join(', ')}.` });
    }
    const afterId = wholeNumber(body?.after_id, 0);
    const maxBatches = wholeNumber(body?.max_batches, 1);
    if (!Number.isFinite(afterId) || !Number.isFinite(maxBatches) || maxBatches < 1 || maxBatches > REWRAP_MAX_BATCHES) {
      return refuse(c, 400, { code: 'invalid_range', message: `after_id is a whole number and max_batches is 1 to ${REWRAP_MAX_BATCHES}.` });
    }
    const apply = body?.apply === true;
    const report = await rewrapColumn(c.env, body.column, { apply, afterId, maxBatches });
    if (apply) {
      await logAdminAction(c.env, admin.id, admin.email, 'column_cipher_rewrap', {
        column: report.column, after_id: afterId, max_batches: maxBatches, scanned: report.scanned, rewrapped: report.rewrapped,
        unreadable: report.unreadable, conflicts: report.conflicts, next_after_id: report.next_after_id, done: report.done,
      });
    }
    return c.json(report);
  } catch (e) { return answer(c, e); }
});

export const mount: RouteMount = { path: '/api/admin/column-cipher', router: columnCipher };

export default columnCipher;
