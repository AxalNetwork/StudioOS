// D9802 (#9802): the signed co-founder NDA as a PDF (routes/cofounder.ts `GET /api/cofounder/connections/:uid/nda.pdf`).
// Once both founders have signed; before that the Worker answers 409 `nda_not_fully_signed`. A founder gets their own
// copy; an admin who is neither party picks one with `party` ('a' or 'b'). Returns the blob and a file name to save.
import { request, refusalError } from '../api.js';

export const cofounderNdaApi = {
  signedPdf: async (connectionUid, party = null) => {
    const q = party === 'a' || party === 'b' ? `?party=${party}` : '';
    const token = localStorage.getItem('token');
    const res = await fetch(`/api/cofounder/connections/${encodeURIComponent(connectionUid)}/nda.pdf${q}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw await refusalError(res, 'The signed NDA could not be downloaded.');
    return { blob: await res.blob(), filename: `cofounder-nda-${connectionUid}.pdf` };
  },
  // The connection, for the drawer: closed_at/closed_reason, and the name the reader typed (D9802).
  connection: (connectionUid) => request(`/cofounder/connections/${encodeURIComponent(connectionUid)}`),
};
