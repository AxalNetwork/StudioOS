import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const IncidentsConsole = lazy(() => import('../pages/hq/IncidentsConsole'));

/**
 * `/admin/platform/incidents` — D9785 (#9785): HQ › Platform › Incidents, boards PL-17 to PL-20 of the "Platform v2
 * Capacity and Incidents" canvas (D4860 part 6, the owner's Q2 A of 29 Nov). HQ only; the published read and both
 * writes are Super Admin only (D9784), so a plain admin gets `SuperAdminOnlyNotice` from `hqOnly`, and a branch's 403
 * draws the page's refusal.
 */
export default function hqIncidentsRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/platform/incidents" element={guard(['admin'], hqOnly(<IncidentsConsole />))} />
    </>
  );
}
