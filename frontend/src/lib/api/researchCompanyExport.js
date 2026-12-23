// D7831 (#7831) — the Research › Companies export of a selection.
// Worker: routes/research_company_export.ts (POST /api/research/company-export), under the directory list's rule.
//
// `selection(uids)` answers the CSV with what its headers state: { blob, filename, scope, criteria, total, rows,
// omitted, date }. `total` is the uids sent, `rows` the companies written, and `omitted` counts the rest by reason
// ({ withdrawn, missing, repeated }, only the reasons that apply). The file is named only by the Worker. Every refusal
// (an account the Companies rule does not admit, an empty selection, one over the cap, nothing left to export, a
// failed read) throws with the Worker's sentence and code, and there is no file. Part 2 adds every match, after #7830.
import { rawRequestHeaders, refusalError } from '../api.js';

export const researchCompanyExportApi = {
  /** `signal` (optional) aborts the request; the caller saves the blob, so an aborted export saves nothing. */
  selection: async (uids, { signal } = {}) => {
    const res = await fetch('/api/research/company-export', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...rawRequestHeaders('POST') },
      body: JSON.stringify({ scope: 'selection', uids }),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw await refusalError(res, 'The export could not be made.');
    const head = (name) => res.headers.get(`X-Export-${name}`);
    return {
      blob: await res.blob(),
      filename: /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] ?? null,
      scope: head('Scope'),
      criteria: head('Criteria'),
      total: Number(head('Total')),
      rows: Number(head('Rows')),
      omitted: JSON.parse(head('Omitted') || '{}'),
      date: head('Date'),
    };
  },
};
