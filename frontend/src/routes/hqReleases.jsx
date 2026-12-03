import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const ReleasesPage = lazy(() => import('../pages/hq/releases/ReleasesPage'));

/**
 * `/admin/platform/releases` — D5585 part 23 (#5585, #8608): HQ › Platform › Releases, the owner's route A of
 * 2026-11-25, boards WG-21 (Lines) and WG-22 (one line) of the "WorkGraph Release Administration and Review" canvas
 * (D5580-p7). HQ only; every read behind it is Super Admin only, and a plain admin sees the page's Refused state from
 * the read's 403. Part 24 adds one release (WG-23, with Publish and Take down) under its line; part 25 the Outbox (WG-24);
 * part 26 Authorities (WG-25); part 27 Distribution (WG-26).
 */
export default function hqReleasesRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/platform/releases" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
      <Route path="/admin/platform/releases/outbox" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
      <Route path="/admin/platform/releases/authorities" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
      <Route path="/admin/platform/releases/distribution" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
      <Route path="/admin/platform/releases/lines/:line" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
      <Route path="/admin/platform/releases/lines/:line/releases/:release" element={guard(['admin'], hqOnly(<ReleasesPage />))} />
    </>
  );
}
