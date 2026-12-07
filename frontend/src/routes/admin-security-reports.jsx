import React, { lazy } from 'react';
import { Route } from 'react-router-dom';
import { branchOfUser } from '../lib/shellRole.js';

const AdminSecurityReportsPage = lazy(() => import('../pages/admin/security/SecurityReportsPage.jsx'));

/** D9820 — the HQ security report inbox and bell destination. */
export default function adminSecurityReportsRoutes({ guard, hqOnly, user }) {
  return (
    <>
      <Route path="/admin/security/reports" element={guard(['admin'], branchOfUser(user) ? <AdminSecurityReportsPage branchRefused /> : hqOnly(<AdminSecurityReportsPage />))} />
    </>
  );
}
