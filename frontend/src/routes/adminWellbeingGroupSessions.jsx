import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

/**
 * D8989 part 3 (#8989): HQ's Group sessions tab in the Wellbeing console, and one session. Admins only, as
 * `/admin/wellbeing` is; the Worker's own gate (`requireAdmin`) decides what is read.
 */
const AdminWellbeingGroupSessionsPage = lazy(() => import('../pages/admin/ConsolePages').then((m) => ({ default: m.AdminWellbeingGroupSessionsPage })));
const AdminWellbeingGroupSessionPage = lazy(() => import('../pages/admin/ConsolePages').then((m) => ({ default: m.AdminWellbeingGroupSessionPage })));

export default function adminWellbeingGroupSessionsRoutes({ guard }) {
  return (
    <>
      <Route path="/admin/wellbeing/group-sessions" element={guard(['admin'], <AdminWellbeingGroupSessionsPage />)} />
      <Route path="/admin/wellbeing/group-sessions/:uid" element={guard(['admin'], <AdminWellbeingGroupSessionPage />)} />
    </>
  );
}
