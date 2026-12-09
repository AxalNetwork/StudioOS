// D9785 (#9785) — HQ › Platform › Incidents: what the platform detected, and
// what HQ published on the public status page, with publish and update.
// Only HQ Super Admins publish (D4860-p6 Q1 A); each write needs TOTP and the
// two-step check, which the global StepUpModal asks for on the 403
// `step_up_required`. No edit or withdraw route exists (Q3 A).
// Worker:
//   GET  /api/admin/platform/incidents                → { window_days, incidents } · 503 incidents_unreadable (D9784)
//   GET  /api/admin/platform/summary                  → { health: { detected, … } } (the detected incidents, D4860-p4)
//   GET  /api/public/status                           → { services } (the rows the preview changes)
//   POST /api/public/status/incidents                 { title, severity, status, affected_services, update } → { ok, id }
//   POST /api/public/status/incidents/:id/updates     { status, body } → { ok } · 404 incident_not_found
import { request } from '../api.js';

export const platformIncidentsApi = {
  list: () => request('/admin/platform/incidents'),
  detected: () => request('/admin/platform/summary'),
  services: () => request('/public/status'),
  publish: (incident) => request('/public/status/incidents', {
    method: 'POST',
    body: JSON.stringify(incident),
  }),
  update: (id, status, body) => request(`/public/status/incidents/${encodeURIComponent(id)}/updates`, {
    method: 'POST',
    body: JSON.stringify({ status, body }),
  }),
};
