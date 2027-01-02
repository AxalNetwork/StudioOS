/**
 * D10626 part 2 (#10626): a study's market estimates, on cloudflare-worker/src/routes/research_study_estimates.ts at
 * /api/research/projects/:uid/study/estimates. Values are decimals written as text. Size and scenarios draws it (part 3).
 */
import { api, request } from '../api.js';

const c = encodeURIComponent;
const at = (project, path = '') => `/research/projects/${c(project)}/study/estimates${path}`;
const post = (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) });

export const marketEstimatesApi = {
  /** The caller's own Library, so a source can name one of its documents (part 4). */
  library: () => api.research.documents(),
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
