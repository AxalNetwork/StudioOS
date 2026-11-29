// D7721 (#7721): a study's references to records in other modules, pinned to the version relied on and each read
// through its source module's own access rule. A question links one through researchStudyQuestionsApi.addLink with
// `{ target_kind: 'reference', ref_uid, direction, version }`.
import { request } from '../api.js';
const refsPath = (uid) => `/research/projects/${encodeURIComponent(uid)}/study/refs`;
export const researchStudyRefsApi = {
  list: (uid, { segment, topic, limit, offset } = {}) => {
    const q = new URLSearchParams();
    if (segment) q.set('segment', segment);
    if (topic) q.set('topic', topic);
    if (limit != null) q.set('limit', String(limit));
    if (offset != null) q.set('offset', String(offset));
    const qs = q.toString();
    return request(`${refsPath(uid)}${qs ? `?${qs}` : ''}`);
  },
  add: (uid, body) => request(refsPath(uid), { method: 'POST', body: JSON.stringify(body) }),
  remove: (uid, refUid) => request(`${refsPath(uid)}/${encodeURIComponent(refUid)}`, { method: 'DELETE' }),
};
