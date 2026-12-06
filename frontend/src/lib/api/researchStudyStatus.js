// D7726 (#7726): a study's completeness by topic (presence and counts, no score), what needs another look because
// the evidence under it changed, acknowledging a reference (re-pin with a required note) and the review history.
// `reviewCounts` reads up to 20 of the caller's projects in one request; a project with no study has no count.
import { request } from '../api.js';
const studyPath = (uid) => `/research/projects/${encodeURIComponent(uid)}/study`;
export const RESEARCH_STUDY_REVIEW_COUNTS_MAX = 20;
export const researchStudyStatusApi = {
  completeness: (uid) => request(`${studyPath(uid)}/completeness`),
  needsReview: (uid) => request(`${studyPath(uid)}/needs-review`),
  acknowledge: (uid, refUid, note) => request(`${studyPath(uid)}/refs/${encodeURIComponent(refUid)}/acknowledge`, {
    method: 'POST', body: JSON.stringify({ note }),
  }),
  reviewHistory: (uid, { limit, offset } = {}) => {
    const q = new URLSearchParams();
    if (limit != null) q.set('limit', String(limit));
    if (offset != null) q.set('offset', String(offset));
    const qs = q.toString();
    return request(`${studyPath(uid)}/review-history${qs ? `?${qs}` : ''}`);
  },
  reviewCounts: (projectUids) => {
    const uids = [...new Set((projectUids || []).filter(Boolean))].slice(0, RESEARCH_STUDY_REVIEW_COUNTS_MAX);
    if (!uids.length) return Promise.resolve({ counts: {}, cap: RESEARCH_STUDY_REVIEW_COUNTS_MAX });
    return request(`/research/projects/study-review-counts?projects=${uids.map(encodeURIComponent).join(',')}`);
  },
};
