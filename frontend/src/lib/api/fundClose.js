/** D10653: the fund period close rehearsal (`/api/fund-close`): the GP's and reviewer's checklist, and the caller's own LP statements. Ids are checked before any request. */
import { request } from '../api.js';

const id = (value) => {
  if (!/^[1-9][0-9]*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error('Choose a recorded fund or reporting period.');
  return String(value);
};
const period = (fundId, periodId) => `/fund-close/${id(fundId)}/periods/${id(periodId)}`;
const post = (digest) => ({ method: 'POST', body: JSON.stringify({ digest }) });
export const fundCloseApi = {
  checklist: (fundId, periodId) => request(period(fundId, periodId)),
  corrections: (fundId, periodId) => request(`${period(fundId, periodId)}/corrections`),
  statements: (fundId, lpId) => request(`/fund-close/${id(fundId)}/statements/${id(lpId)}`),
  myStatements: () => request('/fund-close/my-statements'),
  assignOwner: (fundId, periodId, body) => request(`${period(fundId, periodId)}/owner`, { method: 'PUT', body: JSON.stringify(body) }),
  close: (fundId, periodId, digest) => request(`${period(fundId, periodId)}/close`, post(digest)),
  approve: (fundId, periodId, digest) => request(`${period(fundId, periodId)}/approve`, post(digest)),
  issue: (fundId, periodId, digest) => request(`${period(fundId, periodId)}/issue`, post(digest)),
};
