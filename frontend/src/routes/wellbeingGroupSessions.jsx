import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

/**
 * D8989 part 2 (#8989): a facilitator's group sessions, the Group sessions tab of My practice
 * (`/wellbeing/practice`), and one session with who reserved. The same roles as My practice; the page itself answers
 * 404 `not_an_expert` with the Become an expert card.
 */
const FacilitatorGroupSessionsPage = lazy(() => import('../pages/wellbeing/FacilitatorGroupSessions').then((m) => ({ default: m.FacilitatorGroupSessionsPage })));
const FacilitatorGroupSessionPage = lazy(() => import('../pages/wellbeing/FacilitatorGroupSessions').then((m) => ({ default: m.FacilitatorGroupSessionPage })));

export default function wellbeingGroupSessionsRoutes({ guard }) {
  return (
    <>
      <Route path="/wellbeing/practice/group-sessions" element={guard(['admin', 'founder', 'partner', 'advisor'], <FacilitatorGroupSessionsPage />)} />
      <Route path="/wellbeing/practice/group-sessions/:uid" element={guard(['admin', 'founder', 'partner', 'advisor'], <FacilitatorGroupSessionPage />)} />
    </>
  );
}
