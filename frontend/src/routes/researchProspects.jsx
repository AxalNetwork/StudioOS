import React, { lazy } from 'react';
import { Route } from 'react-router-dom';
import { heldResearchLicences, researchRoleFor } from '../lib/researchAccess.js';

const ProspectList = lazy(() => import('../pages/research/prospects/ProspectList'));
const ProspectDetail = lazy(() => import('../pages/research/prospects/ProspectDetail'));

/**
 * D7857 (#7857) — a member's partnership prospects: the list and one prospect
 * (owner answer Q2 A on #7809: no new nav zone; reached from the Research
 * overview and a company profile).
 *
 * THE GATE is the one the Companies routes carry in `App.jsx`: the same role
 * list, no View-as preview, and the same research role. That role is asked for
 * as Companies' own path, because this path is no zone of any shell and would
 * otherwise read as the role browsed as. The Worker decides who may read or
 * write a prospect; every prospect is its creator's alone.
 */
export default function researchProspectsRoutes({ guard, labRoles, effectiveRole, user }) {
  const researchRole = researchRoleFor({
    effectiveRole, heldLicences: heldResearchLicences(user), pathname: '/research/companies', labActive: user?.spinout_lab_active === 1,
  });
  return (
    <>
      <Route path="/research/prospects" element={guard(labRoles(['admin', 'founder', 'advisor'], { preview: false }), <ProspectList role={researchRole} />)} />
      <Route path="/research/prospects/:uid" element={guard(labRoles(['admin', 'founder', 'advisor'], { preview: false }), <ProspectDetail role={researchRole} />)} />
    </>
  );
}
