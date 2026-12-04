import React, { lazy, Suspense } from 'react';
import { Route } from 'react-router-dom';

const ReleaseReviewPage = lazy(() => import('../pages/account/releases/ReviewPage'));

const MEMBERS = ['admin', 'founder', 'partner', 'investor', 'advisor'];

/**
 * `/account/portfolio/:uid/releases` — D5585 part 28 (#5585, #8608): Releases to review, boards WG-27 and WG-27B of the
 * "WorkGraph Release Administration and Review" canvas (D5580-p7). For a member linked to the company who holds a
 * release authority there; the reads refuse everyone else, and the page says so. Off until WORK_GRAPH_RELEASE_ADMIN=on.
 */
export default function releaseReviewRoutes({ guard }) {
  const page = guard(MEMBERS, <Suspense fallback={null}><ReleaseReviewPage /></Suspense>);
  return (
    <>
      <Route path="/account/portfolio/:uid/releases" element={page} />
      <Route path="/account/portfolio/:uid/releases/:release" element={page} />
    </>
  );
}
