import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const DraftingPage = lazy(() => import('../pages/hq/workgraph/drafting/DraftingPage'));

/**
 * `/admin/workgraph/drafting` and `/admin/workgraph/drafting/:asset` — D5582 part 6 (#5582), HQ › Platform ›
 * WorkGraph › Drafting, the owner's route A of the "WorkGraph Frozen Export and Confirm" canvas (D5580-p6, #8833's
 * all-A approval). HQ only; every read and write behind it is Super Admin only, on the HQ preview deployment with
 * WORK_GRAPH_DRAFTING=preview, and the page draws that refusal as its own Off or Refused state.
 */
export default function adminWorkgraphDraftingRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/workgraph/drafting" element={guard(['admin'], hqOnly(<DraftingPage />))} />
      <Route path="/admin/workgraph/drafting/:asset" element={guard(['admin'], hqOnly(<DraftingPage />))} />
    </>
  );
}
