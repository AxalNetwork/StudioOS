import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const AskedToReview = lazy(() => import('../pages/research/packet/PacketsNamingMe'));
const StudyReviewPage = lazy(() => import('../pages/research/study/StudyReviewPage'));

/**
 * `/research/reviews` and `/research/reviews/:uid` — D7736 (#7736, canvas
 * D7703-p4 RST-27; owner answer Q2 A): the report versions a teammate named
 * the reader on, and one of them. Signed in only, because the person named may
 * hold any licence; the Worker (`GET /api/research/reviews`) decides who reads
 * what, so the gate here is sign-in and nothing else. The first also lists the
 * decision packets that name the reader, and `?packet=` opens one (D10613).
 */
export default function researchStudyReviewsRoutes({ authOnly }) {
  return (
    <>
      <Route path="/research/reviews" element={authOnly(<AskedToReview />)} />
      <Route path="/research/reviews/:uid" element={authOnly(<StudyReviewPage />)} />
    </>
  );
}
