/**
 * D10720 (#10720): one fund's five risk views, for the Fund admin Risk tab (ADPW-29). The tab is not built: the design
 * waits for the owner. Each view and item carries `state` (`value`, `not_recorded` or `unreadable`) with its reason.
 */
import { request } from '../api.js';

export const fundAdminRiskApi = {
  /** Audited before it answers; a 503 means the read was not made. */
  read: (fundId) => request(`/fund-admin/funds/${fundId}/risk`),
};
