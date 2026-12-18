// D10448 (#10448) — Super Admin's read of unresolved operations: per kind the
// count, the oldest and the reason codes (a kind that could not be read is
// `blocked`, never zero), and one kind's items by keyset page (ids and reason
// codes only). Read only. Worker: routes/admin_unresolved_operations.ts.
import { request } from '../api.js';

const q = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')).toString();

export const adminUnresolvedOperationsApi = {
  /** `{ read_at, kinds: [{ kind, status: 'ok'|'blocked', count, oldest_at, complete, reasons: [{ code, count }] }] }`. */
  summary: () => request('/admin/unresolved-operations'),
  /** `{ kind, status, reasons, complete, items: [{ id, reason, age_at }] | null, next_cursor, has_more }`. */
  items: (kind, { cursor, limit } = {}) => request(`/admin/unresolved-operations/items?${q({ kind, cursor, limit })}`),
};
