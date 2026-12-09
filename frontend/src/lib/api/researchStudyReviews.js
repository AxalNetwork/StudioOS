// D7728 (#7728): a teammate the owner names reads one frozen study report version and records a verdict.
// Worker: routes/research_study_reviews.ts.
// Owner, under /api/research/projects (owner only):
//   GET  /research/projects/:uid/study/report/versions/:version/reviewers/candidates     who can be named (names only)
//   GET  /research/projects/:uid/study/report/versions/:version/reviewers               shares and verdicts, with history
//   POST /research/projects/:uid/study/report/versions/:version/reviewers               name one reviewer
//   POST /research/projects/:uid/study/report/versions/:version/reviewers/:share/remove remove one
// Reviewer, under /api/research/reviews:
//   GET  /research/reviews                  the versions shared with the caller
//   GET  /research/reviews/:share           one version, read as the caller today; no file download
//   POST /research/reviews/:share/verdict   `approved` or `changes_requested`, with an optional note
// Every refusal of a shared read is the same 404 `review_not_found`.
import { request } from '../api.js';

const reviewersPath = (uid, version) =>
  `/research/projects/${encodeURIComponent(uid)}/study/report/versions/${encodeURIComponent(version)}/reviewers`;
const sharePath = (share) => `/research/reviews/${encodeURIComponent(share)}`;

export const researchStudyReviewsApi = {
  candidates: (uid, version) => request(`${reviewersPath(uid, version)}/candidates`),
  reviewers: (uid, version) => request(reviewersPath(uid, version)),
  /** 201 on a new share, 200 when already named; 403 `not_a_teammate`/`venture_not_readable`, 409 `reviewer_limit`/`study_has_no_venture`. */
  nameReviewer: (uid, version, reviewerUserId) =>
    request(reviewersPath(uid, version), { method: 'POST', body: JSON.stringify({ reviewer_user_id: reviewerUserId }) }),
  removeReviewer: (uid, version, share) =>
    request(`${reviewersPath(uid, version)}/${encodeURIComponent(share)}/remove`, { method: 'POST', body: '{}' }),
  shared: () => request('/research/reviews'),
  review: (share) => request(sharePath(share)),
  /** `{ uid, verdict, verdicts }`; 400 `verdict_invalid`/`note_too_long`, 403 `support_read_only`, 409 `project_archived`. */
  recordVerdict: (share, verdict, note) =>
    request(`${sharePath(share)}/verdict`, { method: 'POST', body: JSON.stringify({ verdict, note: note ?? null }) }),
};
