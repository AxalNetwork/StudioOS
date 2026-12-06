// D6139 part 2 (#6139) — the fund team's accreditation letters, on
// routes/trust_accreditation.ts (mounted at /api/kyc ahead of kyc.ts):
//   letters(status)     GET  /api/kyc/admin/accreditation?status=open|all   any admin; logged
//                       → { items: [{ id, basis, basis_label, file_name, uploaded_at, status, reviewed_at,
//                                     expires_at, review_reason, content_type, size_bytes,
//                                     member: { id, name }, kept_until }],
//                           retention: { investor_record_months } }   (no file, key or digest in the list)
//   letterBlob(id)      GET  /api/kyc/admin/accreditation/:id/file   the letter's bytes for the viewer; logged
//   decide(id, body)    POST /api/kyc/admin/accreditation/:id/decision
//                       { decision: 'in_review' | 'accept' | 'send_back', reason? }   step-up, not on a paused studio
//                       → { id, status, expires_at?, period_months?, review_reason? }
import { request } from '../api.js';
import { fetchKycDocument } from './kycPeople.js';

const one = (id) => `/kyc/admin/accreditation/${encodeURIComponent(id)}`;

export const kycAccreditationApi = {
  letters: (status = 'open') => request(`/kyc/admin/accreditation?status=${status === 'all' ? 'all' : 'open'}`),
  letterBlob: (id, { signal } = {}) => fetchKycDocument(`/api${one(id)}/file`, { signal }),
  decide: (id, body) => request(`${one(id)}/decision`, { method: 'POST', body: JSON.stringify(body) }),
};
