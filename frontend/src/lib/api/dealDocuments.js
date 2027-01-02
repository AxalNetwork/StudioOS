import { rawRequestHeaders, refusalError } from '../api.js';

/** D11285 (#11285): the text of one deal legal document (legalcap.ts), for the roles that run the spin-out wizard.
 * text(dealId, docId) -> { text, filename }; 404 document_not_found or document_has_no_text. The Worker logs each read.
 */
export const dealDocumentsApi = {
  text: async (dealId, docId) => {
    const res = await fetch(`/api/legalcap/legal/docs/${encodeURIComponent(dealId)}/${encodeURIComponent(docId)}/text`, {
      credentials: 'include',
      headers: { Accept: 'text/plain', ...rawRequestHeaders('GET') },
    });
    if (!res.ok) throw await refusalError(res, 'The document couldn’t be read.');
    const filename = (res.headers.get('Content-Disposition') || '').match(/filename="?([^";]+)"?/)?.[1] || 'document.txt';
    return { text: await res.text(), filename };
  },
};
