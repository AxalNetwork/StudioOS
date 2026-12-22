import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const StudyReviewList = lazy(() => import('../pages/research/study/StudyReviewList'));
const StudyReviewPage = lazy(() => import('../pages/research/study/StudyReviewPage'));

/**
 * `/research/reviews` and `/research/reviews/:uid` — D7736 (#7736, canvas
 * D7703-p4 RST-27; owner answer Q2 A): the report versions a teammate named
 * the reader on, and one of them. Signed in only, because the person named may
 * hold any licence; the Worker (`GET /api/research/reviews`) decides who reads
 * what, so the gate here is sign-in and nothing else.
 */
export default function researchStudyReviewsRoutes({ authOnly }) {
  return (
    <>
      <Route path="/research/reviews" element={authOnly(<StudyReviewList />)} />
      <Route path="/research/reviews/:uid" element={authOnly(<StudyReviewPage />)} />
    </>
  );
}
