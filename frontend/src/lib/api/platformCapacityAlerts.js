// D4559 part 2 and D9792 (#9792) — HQ › Platform capacity alert episodes. Worker: routes/admin_platform.ts,
// mounted at /api/admin/platform. Super Admin only; the two writes also need TOTP and a step-up in the last
// 15 minutes, and the Worker answers 403 step_up_required without one.
//   GET  /admin/platform/capacity/alerts           → { state, open: [alert], cleared: [alert] }; 503 when unreadable.
//        Each alert carries `muted`, `muted_until`, `mute_reason`, `muted_by` (a name, or null) and `muted_by_id`.
//   POST /admin/platform/capacity/alerts/:id/mute   { hours 1–168, reason 5–500 } → { ok, muted_until }
//   POST /admin/platform/capacity/alerts/:id/unmute → { ok, id, muted: false }; 404 alert_not_found, 409 alert_not_muted
import { request } from '../api.js';

export const platformCapacityAlertsApi = {
  list: () => request('/admin/platform/capacity/alerts'),
  mute: (id, hours, reason) => request(`/admin/platform/capacity/alerts/${encodeURIComponent(id)}/mute`, {
    method: 'POST', body: JSON.stringify({ hours, reason }),
  }),
  unmute: (id) => request(`/admin/platform/capacity/alerts/${encodeURIComponent(id)}/unmute`, { method: 'POST' }),
};
