// D7829 (#7829): the company directory's stored summary (breakdowns, largest countries, mapping shares, dates) and its admin recompute.
import { request } from '../api.js';
export const researchCompanySummaryApi = {
  read: () => request('/research/company-summary'),
  recompute: () => request('/research/company-summary/recompute', { method: 'POST' }),
};
