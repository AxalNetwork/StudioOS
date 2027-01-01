// D10654 (#10654): a partner firm's service comparisons: qualify a service, ask a colleague to approve its price, and the commercial record.
import { request } from '../api.js';

const at = (uid, rest = '') => `/partner/service-comparisons/${encodeURIComponent(uid)}${rest}`;
const send = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
const query = (o) => {
  const q = new URLSearchParams(Object.entries(o || {}).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
  return q ? `?${q}` : '';
};

export const serviceComparisonsApi = {
  list: () => request('/partner/service-comparisons'),
  approvers: () => request('/partner/service-comparisons/approvers'),
  commercial: () => request('/partner/service-comparisons/commercial'),
  create: (body) => send('/partner/service-comparisons', body),
  get: (uid, o) => request(at(uid, query(o))),
  preview: (uid, version) => request(at(uid, `/preview${query({ version })}`)),
  saveVersion: (uid, body) => send(at(uid, '/versions'), body),
  decide: (uid, body) => send(at(uid, '/decisions'), body),
  linkSale: (uid, body) => send(at(uid, '/sales'), body),
  recordProgress: (uid, body) => send(at(uid, '/progress'), body),
};
