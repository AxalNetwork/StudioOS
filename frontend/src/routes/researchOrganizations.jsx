import React, { lazy } from 'react';
import { Route } from 'react-router-dom';
import { heldResearchLicences, researchRoleFor } from '../lib/researchAccess.js';

const OrganizationProfile = lazy(() => import('../pages/research/OrganizationProfile'));

/**
 * D7855 (#7855) — `/research/funds/organizations/:uid`, one organization's
 * sourced roles, relationships and mandate facts (RCF-01).
 *
 * THE GATE is the owner's answer A of 2026-12-15 on #7855: admitted exactly as
 * `/research/funds` is, a founder (held or browsed as), an active Spin-Out Lab
 * or an admin. The shell role is `researchRoleFor`'s, the one rule every other
 * `/research/funds/*` page uses, so an Investor who also holds Founder reads it
 * in the founder shell. What each part shows is the Worker's decision (D7824).
 */
export default function researchOrganizationsRoutes({ guard, labRoles, effectiveRole, user, location }) {
  const researchRole = researchRoleFor({
    effectiveRole, heldLicences: heldResearchLicences(user), pathname: location?.pathname, labActive: user?.spinout_lab_active === 1,
  });
  return (
    <>
      <Route path="/research/funds/organizations/:uid" element={guard(labRoles(['admin', 'founder']), <OrganizationProfile role={researchRole} />)} />
    </>
  );
}
