/**
 * D7709 (#7709): HQ-only bounded observation imports (Super Admin TOTP write bar, with a reason/audit)
 * and recent per-source run receipts. Mounts itself at /api/admin/market-observations. No member import door.
 * D7930 (#7930): the refresh plans the existing Worker tick repeats on HQ: register, stop and read with their state.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireHqAdmin, requireSuperAdminWriteBar } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { importerFor } from '../services/marketObservations/importers';
import { ImportRequestError, storedFailure } from '../services/marketObservations/write';
import { listRefreshPlans, registerRefreshPlan, stopRefreshPlan } from '../services/marketObservations/refresh';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';

const app = new Hono<{ Bindings: Env }>();
const REQUEST_WORDS: Record<string, string> = {
  invalid_parameters: 'Choose a range of one to ten years, from 1900 to 2100, and only known World Bank indicators.',
  invalid_cursor: 'The continuation does not match this import request.',
  invalid_cbp_parameters: 'Choose one reference year from 2018 to 2023, one to ten NAICS industries (2 to 6 digits, or all) and known County Business Patterns metrics.',
  invalid_bls_ce_parameters: 'Choose one calendar year from 2023 to 2025 and known Consumer Expenditure categories (one to nine).',
  invalid_sec_edgar_parameters: 'Choose one CIK (digits), one to four known EDGAR concepts and period-end years from 2009 to this year, at most five.',
  sec_edgar_identity_not_configured: 'The SEC asks automated requests to name who is asking and a contact address. Set the SEC_EDGAR_USER_AGENT binding first. Nothing was requested.',
  source_disabled: 'This source is disabled. No import can run.',
  source_not_found: 'There is no such registered source.',
  unknown_importer: 'Choose a registered importer.',
  refresh_plan_limit: 'This source already has eight active refresh plans. Stop one before adding another.',
  refresh_plan_not_found: 'There is no such active refresh plan.',
};
const readReason = (body: unknown) => {
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).reason : undefined;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  return reason.length >= 3 && reason.length <= 500 ? reason : null;
};
app.post('/imports', async c => {
  const admin = await requireSuperAdminWriteBar(c);
  const body = await readJsonObjectOrNull(c);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return refuse(c, 400, { code: 'invalid_request', message: 'Supply an importer, its parameters and a reason.' });
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500)
    return refuse(c, 400, { code: 'reason_required', message: 'Give a reason of 3 to 500 characters. It is recorded with the import.' });
  try {
    const importer = importerFor(body.importer);
    const params = importer.validate(body.params);
    // Record the actor and intent before any provider work or observation write.
    await logAdminAction(c.env, Number(admin.id), String(admin.email || ''), 'market_observation_import_requested', {
      importer: body.importer, source_id: importer.source_id, reason, params, has_cursor: body.cursor != null,
    });
    const result = await importer.run(c.env, params, body.cursor);
    await logAdminAction(c.env, Number(admin.id), String(admin.email || ''), 'market_observation_import', {
      importer: body.importer, source_id: importer.source_id, reason, params, run_id: result.run_id, status: result.status,
      rows_seen: result.rows_seen, rows_inserted: result.rows_inserted, rows_unchanged: result.rows_unchanged,
    });
    if (result.status !== 'succeeded') return refuse(c, 502, { code: 'import_incomplete',
      message: 'The import did not finish. Its run is recorded and can be retried.', extra: { result } });
    return c.json({ result }, 202);
  } catch (error) {
    if (error instanceof ImportRequestError) return refuse(c, error.status, { code: error.code,
      message: REQUEST_WORDS[error.code] ?? 'The import request is invalid.' });
    return refuse(c, 503, { code: 'import_unavailable', message: 'The import could not be completed. Read its run before retrying.', raw: error });
  }
});

export const RUN_STALE_AFTER_MS = 15 * 60 * 1000;
app.get('/runs', async c => {
  await requireHqAdmin(c);
  const source = c.req.query('source') ?? 'world-bank', rawLimit = c.req.query('limit') ?? '20';
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(source) || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100)
    return refuse(c, 400, { code: 'invalid_filter', message: 'Choose a source and a limit from 1 to 100.' });
  try {
    if (!await c.env.DB.prepare('SELECT id FROM research_market_sources WHERE id=?').bind(source).first())
      return refuse(c, 404, { code: 'source_not_found', message: 'There is no such registered source.' });
    const rows = await c.env.DB.prepare(`SELECT id,source_id,vintage,started_at,finished_at,status,rows_seen,rows_inserted,rows_unchanged,error
      FROM research_market_ingestion_runs WHERE source_id=? ORDER BY id DESC LIMIT ?`).bind(source, Number(rawLimit)).all<Record<string, unknown>>();
    const now = Date.now();
    return c.json({ source_id: source, limit: Number(rawLimit), items: (rows.results || []).map(r => {
      const started = Date.parse(String(r.started_at));
      const notFinished = r.status === 'running' ? !Number.isFinite(started) || now - started >= RUN_STALE_AFTER_MS : false;
      return { ...r, error: storedFailure(r.error), not_finished: notFinished,
        rows_seen: r.status === 'running' ? null : r.rows_seen,
        rows_inserted: r.status === 'running' ? null : r.rows_inserted,
        rows_unchanged: r.status === 'running' ? null : r.rows_unchanged,
        status_label: notFinished ? 'Not finished' : r.status === 'running' ? 'Running' : r.status };
    }) });
  } catch (error) {
    return refuse(c, 503, { code: 'runs_unavailable', message: 'Import runs could not be read.', raw: error });
  }
});
// D7930: a plan is one bounded importer request the HQ tick repeats at its source's pace. Registering one calls no
// provider; the first batch runs at the next refresh slot. A disabled source cannot take a plan, and the tick skips
// the plans of a source disabled later.
app.post('/refresh-plans', async c => {
  const admin = await requireSuperAdminWriteBar(c);
  const body = await readJsonObjectOrNull(c);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return refuse(c, 400, { code: 'invalid_request', message: 'Supply an importer, its parameters and a reason.' });
  const reason = readReason(body);
  if (!reason) return refuse(c, 400, { code: 'reason_required', message: 'Give a reason of 3 to 500 characters. It is recorded with the plan.' });
  try {
    const plan = await registerRefreshPlan(c.env, { importer: body.importer, params: body.params, reason, actor: Number(admin.id) });
    await logAdminAction(c.env, Number(admin.id), String(admin.email || ''), 'market_observation_refresh_plan_registered', {
      plan_id: plan.id, importer: plan.importer, source_id: plan.source_id, reason, params: plan.params,
    });
    return c.json({ plan }, 201);
  } catch (error) {
    if (error instanceof ImportRequestError) return refuse(c, error.status, { code: error.code,
      message: REQUEST_WORDS[error.code] ?? 'The refresh plan is invalid.' });
    return refuse(c, 503, { code: 'refresh_plan_unavailable', message: 'The refresh plan could not be saved.', raw: error });
  }
});
app.post('/refresh-plans/:id/stop', async c => {
  const admin = await requireSuperAdminWriteBar(c);
  const id = c.req.param('id');
  if (!/^[1-9][0-9]{0,9}$/.test(id)) return refuse(c, 400, { code: 'invalid_plan', message: 'Choose a refresh plan by its number.' });
  const reason = readReason(await readJsonObjectOrNull(c));
  if (!reason) return refuse(c, 400, { code: 'reason_required', message: 'Give a reason of 3 to 500 characters. It is recorded with the stop.' });
  try {
    await stopRefreshPlan(c.env, Number(id), Number(admin.id));
    await logAdminAction(c.env, Number(admin.id), String(admin.email || ''), 'market_observation_refresh_plan_stopped', { plan_id: Number(id), reason });
    return c.json({ stopped: Number(id) });
  } catch (error) {
    if (error instanceof ImportRequestError) return refuse(c, error.status, { code: error.code,
      message: REQUEST_WORDS[error.code] ?? 'The refresh plan is invalid.' });
    return refuse(c, 503, { code: 'refresh_plan_unavailable', message: 'The refresh plan could not be stopped.', raw: error });
  }
});
app.get('/refresh-plans', async c => {
  await requireHqAdmin(c);
  const source = c.req.query('source') ?? null, rawLimit = c.req.query('limit') ?? '50';
  if ((source !== null && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(source)) || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100)
    return refuse(c, 400, { code: 'invalid_filter', message: 'Choose a source and a limit from 1 to 100.' });
  try {
    const items = (await listRefreshPlans(c.env, source, Number(rawLimit))).map(p => ({ ...p, last_error: refreshFailure(p.last_error) }));
    return c.json({ source_id: source, limit: Number(rawLimit), items });
  } catch (error) {
    return refuse(c, 503, { code: 'refresh_plans_unavailable', message: 'Refresh plans could not be read.', raw: error });
  }
});
/** A plan's stored failure is a writer class or a refusal code; anything else is never shown. */
function refreshFailure(value: unknown): string | null {
  if (value == null) return null;
  if (/^refused( [a-z0-9_]{1,64})?$/.test(String(value)) || value === 'refresh_unavailable') return String(value);
  return storedFailure(value);
}
export default app;
export const mount: RouteMount = { path: '/api/admin/market-observations', router: app };
