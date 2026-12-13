// D7828 (#7828): a company's sourced business facts and its per-job completeness, behind the Companies rule;
// D7859 (#7859): capability search over those facts by attribute and an optional whole term.
import { request } from '../api.js';
export const researchCompanyFactsApi = {
  facts: (uid) => request(`/research/company-directory/${encodeURIComponent(uid)}/facts`),
  completeness: (uid) => request(`/research/company-directory/${encodeURIComponent(uid)}/completeness`),
  // params: { attribute, term?, limit?, offset? }; empty values are left out of the query string.
  capabilitySearch: (params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]),
    ).toString();
    return request(`/research/company-facts/search${qs ? `?${qs}` : ''}`);
  },
};
