/**
 * D7829 (#7829): the company directory's breakdown read and its admin recompute.
 *
 *   GET  /api/research/company-summary            coverage by field, country, publisher and information type, the
 *                                                 largest countries' share, the mapping shares and the dates, from
 *                                                 the stored summary (services/researchCompanySummary.ts). It is the
 *                                                 coverage part of the directory list, so it answers under the list's
 *                                                 rule (D7178, D7824 `directory_list`), imported, decided before
 *                                                 anything is read: a refused account gets the list's own refusal.
 *   POST /api/research/company-summary/recompute  admin only: recomputes and stores the summary now, for rows a
 *                                                 direct batch wrote with no migration (D7316's after-import steps).
 *
 * Its own path, not `/company-directory/summary`, which the profile route `/company-directory/:uid` would take.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAdmin, requireAuth } from '../auth';
import { gateCompanies } from '../services/researchCompanyReadAccess';
import { readCompanySummary, recomputeCompanySummary } from '../services/researchCompanySummary';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

const summary = new Hono<{ Bindings: Env }>();

summary.get('/', async (c) => {
  // D7178, D7824 (directory_list): the list's rule and the list's refusal, before the summary is read.
  const refused = gateCompanies(c, await requireAuth(c));
  if (refused) return refused;
  try {
    return c.json(await readCompanySummary(c.env));
  } catch (e) {
    // A failed read says so; it is never an empty directory.
    return refuse(c, 503, { code: 'company_summary_unreadable', message: 'The company directory summary could not be read.', raw: e });
  }
});

summary.post('/recompute', async (c) => {
  await requireAdmin(c);
  const done = await recomputeCompanySummary(c.env);
  if (!done) return refuse(c, 409, { code: 'company_summary_recompute_running', message: 'A recompute of the company directory summary is already running. Try again in two minutes.' });
  return c.json(done);
});

export const mount: RouteMount = { path: '/api/research/company-summary', router: summary };
export default summary;
