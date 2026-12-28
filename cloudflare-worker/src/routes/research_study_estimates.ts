/**
 * D10626 part 2 (#10626): a study's market estimates at `/api/research/projects/:uid/study/estimates`. Owner scope through
 * `checkProjectOwner`; a write on an archived project is 409 and a support session reads only. Nothing stored is edited: a
 * changed assumption is a new scenario. The rules are in services/marketEstimates.ts and marketEstimateMath.ts.
 *
 *   GET  /:uid/study/estimates                                   the study's estimates
 *   POST /:uid/study/estimates                                   one, with input version 1 and its original scenario
 *   GET  /:uid/study/estimates/:est                              its input versions, scenarios and comparisons
 *   POST /:uid/study/estimates/:est/inputs                       a new input version, with its own original
 *   POST /:uid/study/estimates/:est/scenarios                    one changed assumption on a parent scenario
 *   GET  /:uid/study/estimates/:est/scenarios/:sc                calculated again from its stored inputs
 *   GET  /:uid/study/estimates/:est/scenarios/:sc/export.csv     the same rows as a file
 *   POST /:uid/study/estimates/:est/benchmarks                   a peer comparison
 *   GET  /:uid/study/estimates/:est/benchmarks/:b                every peer and why it was left out
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { studyBody, studyError, studyVersion, studyWriteRefusal, type StudyContext } from './research_study_questions';
import { refuse } from '../util/refusal';
import { csvCell } from '../services/fundAdminLpsCsv';
import type { RouteMount } from '../util/routeRegistry';
import { EstimateRefusal, addBenchmark, addInputs, addScenario, createEstimate, listEstimates, readBenchmarkRow, readEstimate, readScenario, type Scope } from '../services/marketEstimates';

const estimates = new Hono<{ Bindings: Env }>();
const at = '/:uid/study/estimates';
type Work = (env: Env, s: Scope, c: StudyContext) => Promise<Response>;

async function run(c: StudyContext, work: Work, writes: boolean): Promise<Response> {
  const user: User = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  const project = await checkProjectOwner(c.env, c.req.param('uid')!, user.id);
  if (!project || !(await studyVersion(c.env, project.id))) return studyError(c, 'project_not_found', 404);
  const refusal = writes ? studyWriteRefusal(c, user, project) : null;
  if (refusal) return refusal;
  try { return await work(c.env, { projectId: project.id, userId: user.id }, c); } catch (e) {
    if (e instanceof EstimateRefusal) return refuse(c, e.status, { code: e.code, message: e.message });
    return refuse(c, 503, { code: 'estimate_unreadable', message: 'The calculation could not be read or saved this time. That is not a claim that it is empty. Try again in a moment.', raw: e });
  }
}
const read = (c: StudyContext, work: (env: Env, s: Scope, c: StudyContext) => Promise<object>) => run(c, async (e, s) => c.json(await work(e, s, c)), false);
const write = (c: StudyContext, work: (env: Env, s: Scope, body: Record<string, unknown>, today: string) => Promise<object>) => run(c, async (e, s) => {
  const body = await studyBody(c);
  if (!body) return studyError(c, 'invalid_estimate');
  return c.json(await work(e, s, body, new Date().toISOString().slice(0, 10)), 201);
}, true);
const p = (c: StudyContext, k: string) => c.req.param(k)!;

estimates.get(at, (c) => read(c, async (e, s) => ({ estimates: await listEstimates(e, s) })));
estimates.post(at, (c) => write(c, createEstimate));
estimates.get(`${at}/:est`, (c) => read(c, async (e, s) => ({ estimate: await readEstimate(e, s, p(c, 'est')) })));
estimates.post(`${at}/:est/inputs`, (c) => write(c, (e, s, b, t) => addInputs(e, s, p(c, 'est'), b, t)));
estimates.post(`${at}/:est/scenarios`, (c) => write(c, (e, s, b, t) => addScenario(e, s, p(c, 'est'), b, t)));
estimates.get(`${at}/:est/scenarios/:sc`, (c) => read(c, async (e, s) => ({ scenario: await readScenario(e, s, p(c, 'est'), p(c, 'sc')) })));
estimates.post(`${at}/:est/benchmarks`, (c) => write(c, async (e, s, b, t) => ({ benchmark: await addBenchmark(e, s, p(c, 'est'), b, t) })));
estimates.get(`${at}/:est/benchmarks/:b`, (c) => read(c, async (e, s) => ({ benchmark: await readBenchmarkRow(e, s, p(c, 'est'), p(c, 'b')) })));

const HEAD = ['scenario', 'input_version', 'formula', 'metric', 'period', 'value', 'unit', 'result', 'source', 'read_on', 'tracked', 'compared', 'excluded', 'disputed', 'source_state'];
estimates.get(`${at}/:est/scenarios/:sc/export.csv`, (c) => run(c, async (e, s) => {
  const x = await readScenario(e, s, p(c, 'est'), p(c, 'sc'));
  const rows = x.rows.map((r) => [`S-${x.number}`, `IV-${x.input.version}`, x.inputs.formula, r.metric, r.period, r.value, r.unit, r.result, r.source, r.read_on, r.tracked, r.compared, r.excluded, r.disputed, r.source_state]);
  return new Response([HEAD, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n', { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="market-estimate-s${x.number}-${x.fingerprint.slice(0, 8)}.csv"`, 'Cache-Control': 'private, no-store',
  } });
}, false));

export const mount: RouteMount = { path: '/api/research/projects', router: estimates };
export default estimates;
