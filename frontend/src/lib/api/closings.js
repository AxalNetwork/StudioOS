// D1215 (#3212, part 2 of #2424) — closings as a record. Worker:
// routes/closings.ts, at /api/closings and /api/admin/closings.
//
// Reads answer what the caller may see: an admin or the venture's founder
// every line; an investor their own lines and the round's total. Writes are an
// Admin's, except the cap-table decision, which is the founder's. Amounts are
// integer cents with the closing's currency. Nothing here moves money.
import { request, refusalError } from '../api.js';

const at = (uid) => `/closings/${encodeURIComponent(uid)}`;
const line = (uid, lineUid) => `${at(uid)}/lines/${encodeURIComponent(lineUid)}`;
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const closingsApi = {
  list: () => request('/closings'),
  read: (uid) => request(at(uid)),
  /** {deal_id, round_label?, instrument?, template_slug?, deadline?, owner_user_id?} */
  open: (body) => post('/closings', body),
  /** {commitment_uid} or {prospect_id} */
  addLine: (uid, body) => post(`${at(uid)}/lines`, body),
  setRoute: (uid, lineUid, route, vehicleRef) =>
    request(`${line(uid, lineUid)}/route`, { method: 'PUT', body: JSON.stringify({ route, vehicle_ref: vehicleRef || undefined }) }),
  withdrawLine: (uid, lineUid) => post(`${line(uid, lineUid)}/withdraw`),
  /** {kind, source_ref}: the source names a stored record by its id (mercury:<id>, deal_transfer:<uid>, file:<key>). */
  addEvidence: (uid, lineUid, body) => post(`${line(uid, lineUid)}/evidence`, body),
  /**
   * D9154: store one bank confirmation PDF for a line (multipart `file`, at most 10 MB). Answers
   * `{file_key, source_ref}`; nothing is recorded until `addEvidence` names `source_ref`.
   */
  uploadBankConfirmation: (uid, lineUid, file) => {
    const fd = new FormData();
    fd.append('file', file);
    return request(`${line(uid, lineUid)}/bank-confirmation`, { method: 'POST', body: fd });
  },
  /** D9154: the stored PDF a `bank_confirmation` piece names, to an Admin. Returns the blob; the caller saves it. */
  bankConfirmationBlob: async (uid, evidenceUid) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`/api${at(uid)}/evidence/${encodeURIComponent(evidenceUid)}/file`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw await refusalError(res, 'The confirmation could not be downloaded.');
    return { blob: await res.blob(), filename: `bank-confirmation-${evidenceUid}.pdf` };
  },
  withdrawEvidence: (uid, evidenceUid, reason) => post(`${at(uid)}/evidence/${encodeURIComponent(evidenceUid)}/withdraw`, { reason }),
  /** D6198: the investor's own "I have sent it", {sent_on, amount_cents, reference?}: Sent, not yet confirmed, never Received. */
  declareSent: (uid, lineUid, body) => post(`${line(uid, lineUid)}/declaration`, body),
  withdrawDeclaration: (uid, lineUid) => post(`${line(uid, lineUid)}/declaration/withdraw`),
  acceptCaptable: (uid) => post(`${at(uid)}/captable/accept`),
  dismissCaptable: (uid) => post(`${at(uid)}/captable/dismiss`),
  complete: (uid) => post(`${at(uid)}/complete`),
  /** The admin desk: every open closing with its lines waiting, next actor and owner. */
  desk: () => request('/admin/closings'),
  /**
   * D6199: the investor's own signed copy, by the envelope id their closing read gives (`for_investor.summary[].signed_copy`).
   * routes/esign.ts `GET /api/legal/esign/:id/document`, scoped to the caller's own envelopes. Returns the blob; the caller saves it.
   */
  /**
   * D6197: the caller's own signing link, emailed to them again. routes/esign.ts `POST /api/legal/esign/:id/resend`,
   * for the caller's own pending row only, once an hour. The answer never carries the link: it goes to the inbox.
   */
  resendSigningLink: (envelopeId) => post(`/legal/esign/${encodeURIComponent(envelopeId)}/resend`),
  signedCopyBlob: async (envelopeId) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`/api/legal/esign/${encodeURIComponent(envelopeId)}/document`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw await refusalError(res, 'The signed copy could not be downloaded.');
    return { blob: await res.blob(), filename: `axal-signed-${envelopeId}.pdf` };
  },
};

// D1219 (#3216, part 6 of #2424) — D1216's paper signed in order, with Axal's
// countersign last. Worker: routes/esign.ts, under /api/legal/esign/staged.
const staged = (path = '') => `/legal/esign/staged${path}`;

export const stagedSigningApi = {
  /** {document_type, fields?, title?}: the text a stage would sign, and the fields left open. */
  preview: (body) => post(staged('/preview'), body),
  /** {deal_id, commitment_id?, document_type, title?, fields, signers: [{role, user_id}], countersign?} */
  start: (body) => post(staged(), body),
  /** Every staged envelope on one closing line, by its commitment id. */
  line: (commitmentId) => request(staged(`/line/${encodeURIComponent(commitmentId)}`)),
  read: (uid) => request(staged(`/${encodeURIComponent(uid)}`)),
  /** closing.countersign: a Super Admin, with a fresh step-up (the request helper asks for it). */
  countersign: (uid) => post(staged(`/${encodeURIComponent(uid)}/countersign`)),
};
