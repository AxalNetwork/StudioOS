/**
 * D9069 (#9069): the operator and reviewer side of introduction requests through Axal (D7673), to the approved
 * canvases D7678 (operator queue and case, NIE12 to NIE16) and D7677 (reviewer queue and case, NRD-08). The route
 * opens to every admin; who may read and work the desk is the Worker's (D9067's named grants), and a page shows the
 * Worker's refusal to anyone without one.
 */
import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const OperatorQueuePage = lazy(() => import('../pages/introOperator/OperatorQueuePage'));
const OperatorCasePage = lazy(() => import('../pages/introOperator/OperatorCasePage'));
const ReviewerQueuePage = lazy(() => import('../pages/introOperator/ReviewerQueuePage'));
const ReviewerCasePage = lazy(() => import('../pages/introOperator/ReviewerCasePage'));

export default function networkIntroOperatorRoutes({ guard }) {
  return (
    <>
      <Route path="/hq/network/introductions" element={guard(['admin'], <OperatorQueuePage />)} />
      <Route path="/hq/network/introductions/:uid" element={guard(['admin'], <OperatorCasePage />)} />
      <Route path="/hq/network/requester-reviews" element={guard(['admin'], <ReviewerQueuePage />)} />
      <Route path="/hq/network/requester-reviews/:userId/:key" element={guard(['admin'], <ReviewerCasePage />)} />
    </>
  );
}
