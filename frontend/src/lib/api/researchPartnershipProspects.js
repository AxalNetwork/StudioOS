// D7846 (#7846): partnership prospects — a company from Research › Companies kept as a prospective partner,
// behind the Companies rule (routes/research_partnership_prospects.ts). Every prospect is its creator's alone.
//
// vocabulary()          -> { objectives: [{ key, label }], partnership_states: [{ key, label }], not_available, limits }
// create(body)          -> { created, prospect }. body: { company_uid, objective, objective_other?, venture_id?, rationale?,
//                          notes?, next_action?, due_on?, links?: [{ url, label? }] }. A second create for the same
//                          venture, company and objective returns the first with created: false and changes nothing.
// list({ status?, limit?, offset? }) -> { items: Prospect[], total, limit, offset, next_offset }
// read(uid)             -> { prospect, partner_discovery, overlap }
// update(uid, body)     -> { prospect }; 409 version_stale carries the current prospect. body: { version, objective?,
//                          objective_other?, partnership_state?, state_basis_url?, state_basis_passage?, state_basis_note?,
//                          rationale?, notes?, next_action?, due_on?, status?, links_add?, links_remove? }
// close(uid, version)   -> { prospect }
// exportCsv()           -> { blob, filename }; 413 export_too_large produces no file.
import { refusalError, request } from '../api.js';

const base = '/research/partnership-prospects';
const one = (uid) => `${base}/${encodeURIComponent(uid)}`;

async function exportCsv() {
  const token = localStorage.getItem('token');
  const res = await fetch(`/api${base}/export`, {
    credentials: 'include',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw await refusalError(res, 'The export could not be produced.');
  const blob = await res.blob();
  const filename = (res.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/)?.[1] || 'partnership-prospects.csv';
  return { blob, filename };
}

export const researchPartnershipProspectsApi = {
  vocabulary: () => request(`${base}/vocabulary`),
  create: (body) => request(base, { method: 'POST', body: JSON.stringify(body) }),
  list: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]),
    ).toString();
    return request(`${base}${qs ? `?${qs}` : ''}`);
  },
  read: (uid) => request(one(uid)),
  update: (uid, body) => request(one(uid), { method: 'PATCH', body: JSON.stringify(body) }),
  close: (uid, version) => request(`${one(uid)}/close`, { method: 'POST', body: JSON.stringify({ version }) }),
  exportCsv,
};
