import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const CapacityConsole = lazy(() => import('../pages/hq/CapacityConsole'));

/**
 * `/admin/platform/capacity` — D9791 (#9791): HQ › Platform › Capacity, boards PL-13 to PL-16 of the "Platform v2
 * Capacity and Incidents" canvas (D4860 part 6, the owner's Q2 A of 29 Nov). HQ only; every read behind it is Super
 * Admin only, a plain admin gets `SuperAdminOnlyNotice` from `hqOnly`, and a branch's 403 draws the page's refusal.
 * The trend window rides in `?days=`.
 */
export default function hqCapacityRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/platform/capacity" element={guard(['admin'], hqOnly(<CapacityConsole />))} />
    </>
  );
}
