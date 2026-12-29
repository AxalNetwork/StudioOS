import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const CorrectionsPage = lazy(() => import('../pages/research/CorrectionsPage'));

/**
 * D10614 part 4 (#10614): Research › Library › Corrections, the reviewer's list of review requests (canvas RSC-03; the
 * owner's answer 1A puts it here, for a Super Admin only). The gate is the one the source import console has: anyone
 * else gets the existing notice and the page never mounts, so it makes no request.
 */
export default function researchCorrectionsRoutes({ guard, hqOnly }) {
  return <Route path="/research/library/corrections" element={guard(['admin'], hqOnly(<CorrectionsPage />))} />;
}
