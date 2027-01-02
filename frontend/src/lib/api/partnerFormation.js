/** D6711 (#6711): a partner firm's formation offers, its answer to one, its cases, one case read, and (part 2) its case writes, firm and notices, and (part 5) its evidence files (`/api/partner/formation`). */
import { request } from '../api.js';

const offer = (uid, answer, body) =>
  request(`/partner/formation/offers/${encodeURIComponent(uid)}/${answer}`, { method: 'POST', body: JSON.stringify(body || {}) });
const c = encodeURIComponent;

export const partnerFormationApi = {
  offers: () => request('/partner/formation/offers'),
  accept: (uid) => offer(uid, 'accept', {}),
  decline: (uid, reason) => offer(uid, 'decline', { reason }),
  cases: () => request('/partner/formation/cases'),
  getCase: (uid) => request(`/partner/formation/cases/${encodeURIComponent(uid)}`),
  // Part 2 (D6711-p2).
  setVerification: (uid, personUid, body) => request(`/partner/formation/cases/${c(uid)}/people/${c(personUid)}/verification`, { method: 'POST', body: JSON.stringify(body || {}) }),
  // D11252: the form's document set, and an appointee's signed consent that is already a file of the case.
  generateDocuments: (uid) => request(`/partner/formation/cases/${c(uid)}/documents/generate`, { method: 'POST', body: '{}' }),
  recordConsent: (uid, personUid, documentUid) => request(`/partner/formation/cases/${c(uid)}/people/${c(personUid)}/consent-to-act`, { method: 'POST', body: JSON.stringify({ document_uid: documentUid }) }),
  requestFromFounder: (uid, body) => request(`/partner/formation/cases/${c(uid)}/requests`, { method: 'POST', body: JSON.stringify(body || {}) }),
  noteToHq: (uid, text) => request(`/partner/formation/cases/${c(uid)}/notes`, { method: 'POST', body: JSON.stringify({ text }) }),
  flagFact: (uid, factKey, note) => request(`/partner/formation/cases/${c(uid)}/fact-flags`, { method: 'POST', body: JSON.stringify({ fact_key: factKey, note }) }),
  createFiling: (uid, body) => request(`/partner/formation/cases/${c(uid)}/filings`, { method: 'POST', body: JSON.stringify(body || {}) }),
  setFilingPack: (uid, filingUid, body) => request(`/partner/formation/cases/${c(uid)}/filings/${c(filingUid)}/pack`, { method: 'POST', body: JSON.stringify(body || {}) }),
  filingEvent: (uid, filingUid, body) => request(`/partner/formation/cases/${c(uid)}/filings/${c(filingUid)}/events`, { method: 'POST', body: JSON.stringify(body || {}) }),
  // Part 5 (D6711-p5). A PDF of at most 10 MB; `notIdentityDocument` is the member's own statement, never assumed.
  uploadEvidence: (uid, { file, documentClass, filingUid, notIdentityDocument }) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('class', documentClass);
    if (filingUid) fd.append('filing_uid', filingUid);
    if (notIdentityDocument === true) fd.append('not_identity_document', 'true');
    return request(`/partner/formation/cases/${c(uid)}/evidence`, { method: 'POST', body: fd });
  },
  firm: () => request('/partner/formation/firm'),
  notices: () => request('/partner/formation/notices'),
  acknowledgeNotice: (uid, note) =>
    request(`/partner/formation/notices/${c(uid)}/acknowledge`, { method: 'POST', body: JSON.stringify({ note }) }),
};
