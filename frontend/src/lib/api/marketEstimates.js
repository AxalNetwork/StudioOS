/**
 * D10626 part 2 (#10626): a study's market estimates, on cloudflare-worker/src/routes/research_study_estimates.ts at
 * /api/research/projects/:uid/study/estimates. Values are decimals written as text. No page calls it yet: part 3 is the screens.
 */
import { api, request } from '../api.js';

const c = encodeURIComponent;
const at = (project, path = '') => `/research/projects/${c(project)}/study/estimates${path}`;
const post = (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) });

export const marketEstimatesApi = {
  list: (project) => request(at(project)),
  read: (project, uid) => request(at(project, `/${c(uid)}`)),
  scenario: (project, uid, scenario) => request(at(project, `/${c(uid)}/scenarios/${c(scenario)}`)),
  benchmark: (project, uid, benchmark) => request(at(project, `/${c(uid)}/benchmarks/${c(benchmark)}`)),
  create: (project, body) => post(at(project), body),
  addInputs: (project, uid, inputs) => post(at(project, `/${c(uid)}/inputs`), { inputs }),
  addScenario: (project, uid, parentUid, change) => post(at(project, `/${c(uid)}/scenarios`), { parent_uid: parentUid, change }),
  addBenchmark: (project, uid, body) => post(at(project, `/${c(uid)}/benchmarks`), body),
  exportCsv: (project, uid, scenario) => api._downloadCsv(at(project, `/${c(uid)}/scenarios/${c(scenario)}/export.csv`), 'market-estimate.csv'),
};
