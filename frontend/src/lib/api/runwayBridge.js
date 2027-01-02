/**
 * D10639 part 2 (#10639): the runway forecast traced to dated, unrestricted
 * operating cash (routes/runway_bridge.ts). Reads: the venture's founder, a
 * team member or an admin. Writes: the venture's owner only.
 *
 * `overview(projectId)` → `{ entities, combined, revisions, pack, viewer, people, today }`.
 * `revision(projectId, uid)` → one saved revision exactly as saved: `{ revision, fingerprint, saved_at, view, stale, export }`.
 * `saveRevision(projectId, { entity, assumptions?, scenarios?, expected_revision? })`: what is left out is carried from
 * the latest revision. Sending assumptions or scenarios needs `expected_revision`, the number read (0 for none): a newer
 * save answers 409 `revision_changed` and writes nothing.
 * `markRestricted`, `releaseRestricted`: Q3 A's dated reason. No page calls them yet: the canvas draws no screen for it.
 * `choose(projectId, eventId, { revision_uid, expected_seq })`: one revision per board pack.
 * `exportCsv(projectId, eventId, meetingOn)`: downloads the board export of the revision that pack uses.
 */
import { api, request } from '../api.js';

const at = (projectId, path = '') => `/runway-bridge/${encodeURIComponent(projectId)}${path}`;
const post = (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) });

export const runwayBridgeApi = {
  overview: (projectId) => request(at(projectId)),
  revision: (projectId, uid) => request(at(projectId, `/revisions/${encodeURIComponent(uid)}`)),
  saveRevision: (projectId, body) => post(at(projectId, '/revisions'), body),
  markRestricted: (projectId, body) => post(at(projectId, '/restrictions'), body),
  releaseRestricted: (projectId, uid, body) => post(at(projectId, `/restrictions/${encodeURIComponent(uid)}/release`), body),
  pack: (projectId, eventId, meetingOn) => request(at(projectId, `/packs/${encodeURIComponent(eventId)}/${encodeURIComponent(meetingOn)}`)),
  choose: (projectId, eventId, body) => post(at(projectId, `/packs/${encodeURIComponent(eventId)}`), body),
  exportCsv: (projectId, eventId, meetingOn) => api._downloadCsv(at(projectId, `/packs/${encodeURIComponent(eventId)}/${encodeURIComponent(meetingOn)}/export.csv`), 'runway-forecast.csv'),
};
