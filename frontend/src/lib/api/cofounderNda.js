import { request, refusalError } from '../api.js';

/** D9801 (#9801, split from #9089): Team › Co-founders, a connection's mutual NDA (cofounder.ts). Only the two parties sign (D639).
 * list()          -> { items }: the viewer's own connections only; the drawer reads it to tell whether an admin is
 *                    one of the two founders while the connection reply has no `i_am_party` (#9802)
 * connection(uid) -> one connection, as `GET /cofounder/connections` lists them, with i_am_party,
 *                    i_/they_signed_name, closed_at and closed_reason (D9802); the other founder's email is null until both have signed (D610)
 * nda(uid, party) -> { title, body, status, document_id }: the reader's own copy; an admin who is not a party picks
 *                    `party` 'a' or 'b'. 404 means the copy is still being prepared.
 * sign(uid, name) -> the connection after signing; refusals `connection_closed` and `not_a_party` (403)
 * close(uid, why) -> the connection after closing, with the optional reason (at most 200 characters)
 * signedPdf(uid, party) -> D9802: { blob, filename }, the signed NDA as a PDF (`GET /connections/:uid/nda.pdf`); 409
 *                    `nda_not_fully_signed` until both founders have signed. An admin who is not a party picks `party`.
 */
export const cofounderNdaApi = {
  list: () => request('/cofounder/connections'),
  connection: (uid) => request(`/cofounder/connections/${encodeURIComponent(uid)}`),
  nda: (uid, party = null) => request(`/cofounder/connections/${encodeURIComponent(uid)}/nda${party ? `?party=${encodeURIComponent(party)}` : ''}`),
  sign: (uid, signerName) => request(`/cofounder/connections/${encodeURIComponent(uid)}/nda/sign`, {
    method: 'POST', body: JSON.stringify({ accepted: true, signer_name: String(signerName || '').trim() }),
  }),
  close: (uid, reason = '') => {
    const why = String(reason || '').trim().slice(0, 200);
    return request(`/cofounder/connections/${encodeURIComponent(uid)}${why ? `?reason=${encodeURIComponent(why)}` : ''}`, { method: 'DELETE' });
  },
  signedPdf: async (uid, party = null) => {
    const q = party === 'a' || party === 'b' ? `?party=${party}` : '';
    const token = localStorage.getItem('token');
    const res = await fetch(`/api/cofounder/connections/${encodeURIComponent(uid)}/nda.pdf${q}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw await refusalError(res, 'The signed NDA could not be downloaded.');
    return { blob: await res.blob(), filename: `cofounder-nda-${uid}.pdf` };
  },
};
