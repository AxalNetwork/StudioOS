import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const FollowUps = lazy(() => import('../pages/hq/FollowUps.jsx'));
const FollowUpAccount = lazy(() => import('../pages/hq/FollowUpAccount.jsx'));

/** D10615 part 5 — HQ Analytics' Follow-up answers: the list, and one account. */
export default function hqFollowUpsRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/analytics/follow-ups" element={guard(['admin'], hqOnly(<FollowUps />))} />
      <Route path="/admin/analytics/follow-ups/:id" element={guard(['admin'], hqOnly(<FollowUpAccount />))} />
    </>
  );
}
