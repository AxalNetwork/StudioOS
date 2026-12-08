// D9791 (#9791) — HQ › Platform › Capacity: the reading, its daily trend, the
// alert episodes and the mute. Super Admin only; the mute also needs TOTP and
// the two-step check, which the global StepUpModal asks for on the 403.
// Worker: routes/admin_platform.ts (D4559).
//   GET  /api/admin/platform/capacity                 → { level, metrics, bindings, not_read_here, … }
//   GET  /api/admin/platform/capacity/history?days=n  → { state, window_days, series, d1_projection } · 503 unreadable
//   GET  /api/admin/platform/capacity/alerts          → { state, open, cleared } · 503 unreadable
//   POST /api/admin/platform/capacity/alerts/:id/mute { hours, reason } → { ok, muted_until }
import { request } from '../api.js';

export const platformCapacityApi = {
  read: () => request('/admin/platform/capacity'),
  history: (days) => request(`/admin/platform/capacity/history?days=${encodeURIComponent(days)}`),
  alerts: () => request('/admin/platform/capacity/alerts'),
  mute: (id, hours, reason) => request(`/admin/platform/capacity/alerts/${encodeURIComponent(id)}/mute`, {
    method: 'POST',
    body: JSON.stringify({ hours, reason }),
  }),
};
