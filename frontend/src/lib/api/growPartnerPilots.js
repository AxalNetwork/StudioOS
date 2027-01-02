// D10644 (#10644) — a draft pilot on one Grow partner. Worker: routes/grow_partner_pilots.ts (`/grow/partner-pilots`). No page calls it yet, and nothing here reaches the partner.
import { request } from '../api.js';

const id = encodeURIComponent;
const body = (projectId, fields) => JSON.stringify({ ...fields, project: projectId });

export const growPartnerPilotsApi = {
  // { partner, can_write, pilot }: `pilot` is null when none is recorded; a blank field is null and named in `pilot.not_recorded`.
  read: (projectId, partner) => request(`/grow/partner-pilots/${id(partner)}?${new URLSearchParams({ project: String(projectId) })}`),
  start: (projectId, partner, fields = {}) => request(`/grow/partner-pilots/${id(partner)}`, { method: 'POST', body: body(projectId, fields) }),
  // `fields.revision` is the revision the draft was opened at; 409 `stale_revision` when someone else saved first.
  change: (projectId, partner, fields) => request(`/grow/partner-pilots/${id(partner)}`, { method: 'PATCH', body: body(projectId, fields) }),
  // Always 409 `partner_confirmation_missing` today; `not_recorded` names the parts still blank.
  activate: (projectId, partner) => request(`/grow/partner-pilots/${id(partner)}/activate`, { method: 'POST', body: body(projectId, {}) }),
};
