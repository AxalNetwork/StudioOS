/**
 * D10632 part 2 (#10632): a venture's investor brief, kept as versions (routes/investor_briefs.ts).
 *
 * `current(projectId, picks?)` → `{ state, current: { version, brief, not_recorded, directory: { query, not_applied } }, versions }`.
 * `version(projectId, n, picks?)`: one version, never the newest in its place.
 * `save(projectId, { base_version, ...brief })`: the whole brief; what is left out is not recorded. 409 `brief_changed` when
 * someone saved since `base_version`.
 * `picks` (`cheque`, `invests_in`, `focus`) name one value inside a range or list, so the fund directory can filter by it.
 * Pass `directory.query` as it is to the fund directory or Raise's Match read. No page calls this yet.
 */
import { request } from '../api.js';

const at = (projectId, path = '', picks = {}) => {
  const q = new URLSearchParams(Object.entries(picks).filter(([, v]) => v != null && v !== '')).toString();
  return `/investor-briefs/${encodeURIComponent(projectId)}${path}${q ? `?${q}` : ''}`;
};

export const investorBriefsApi = {
  current: (projectId, picks) => request(at(projectId, '', picks)),
  version: (projectId, version, picks) => request(at(projectId, `/versions/${encodeURIComponent(version)}`, picks)),
  save: (projectId, body) => request(at(projectId), { method: 'POST', body: JSON.stringify(body) }),
};
