// D7724 (#7724): a study's alternatives (direct competitors, adjacent products, in-house solutions, the status quo),
// each field tied to one of the study's references, and their prices set side by side only on the same stated terms.
// An edit names the revision it read (`revision`); willingness to pay is linked to a Validate demand reference (D7724-p2).
import { request } from '../api.js';
const altPath = (uid) => `/research/projects/${encodeURIComponent(uid)}/study/alternatives`;
export const researchStudyAlternativesApi = {
  comparison: (uid) => request(altPath(uid)),
  add: (uid, body) => request(altPath(uid), { method: 'POST', body: JSON.stringify(body) }),
  edit: (uid, altUid, body) => request(`${altPath(uid)}/${encodeURIComponent(altUid)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  remove: (uid, altUid) => request(`${altPath(uid)}/${encodeURIComponent(altUid)}`, { method: 'DELETE' }),
  link: (uid, altUid, body) => request(`${altPath(uid)}/${encodeURIComponent(altUid)}/links`, { method: 'POST', body: JSON.stringify(body) }),
  unlink: (uid, altUid, linkUid) => request(`${altPath(uid)}/${encodeURIComponent(altUid)}/links/${encodeURIComponent(linkUid)}`, { method: 'DELETE' }),
};
