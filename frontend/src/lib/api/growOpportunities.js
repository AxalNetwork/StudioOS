/** D10640 (#10640): a venture's customer opportunities. Every write names its venture; the Worker decides who may do it. */
import { request } from '../api.js';

const base = '/grow/opportunities';
const id = (v) => encodeURIComponent(v);
const send = (method, path, project, body) => request(`${base}${path}`, { method, body: JSON.stringify({ ...body, project }) });

export const growOpportunitiesApi = {
  list: (project) => request(`${base}?project=${id(project)}`),
  detail: (project, uid) => request(`${base}/${id(uid)}?project=${id(project)}`),
  add: (project, body) => send('POST', '', project, body),
  importRows: (project, fileName, rows) => send('POST', '/import', project, { file_name: fileName, rows }),
  change: (project, uid, body) => send('PATCH', `/${id(uid)}`, project, body),
  lost: (project, uid, body) => send('POST', `/${id(uid)}/lost`, project, body),
  reopen: (project, uid, body) => send('POST', `/${id(uid)}/reopen`, project, body),
  setFunction: (project, uid, body) => send('POST', `/${id(uid)}/functions`, project, body),
  addProposal: (project, uid, body) => send('POST', `/${id(uid)}/proposals`, project, body),
  moveProposal: (project, uid, version, body) => send('PATCH', `/${id(uid)}/proposals/${id(version)}`, project, body),
  addDeliverable: (project, uid, body) => send('POST', `/${id(uid)}/deliverables`, project, body),
  recordAcceptance: (project, uid, item, body) => send('POST', `/${id(uid)}/deliverables/${id(item)}/acceptance`, project, body),
  recordRecovery: (project, uid, item, body) => send('POST', `/${id(uid)}/deliverables/${id(item)}/recovery`, project, body),
  addInvoice: (project, uid, body) => send('POST', `/${id(uid)}/invoices`, project, body),
  recordMoney: (project, uid, item, body) => send('POST', `/${id(uid)}/invoices/${id(item)}/events`, project, body),
  recordRenewal: (project, uid, body) => send('POST', `/${id(uid)}/renewals`, project, body),
  openReview: (project, uid, body) => send('POST', `/${id(uid)}/reviews`, project, body),
};
