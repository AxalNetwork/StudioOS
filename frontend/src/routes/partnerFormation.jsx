import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const FormationWorkspace = lazy(() => import('../pages/partner/formation/FormationWorkspace'));

/**
 * `/partner/formation` (D6712, #6712): the workspace of a formation partner firm's staff, boards FORM-01 to FORM-09 of
 * the "Formation Partner Workspace" canvas (D6722). The Worker decides who is a member; anyone else gets its refusal.
 */
export default function partnerFormationRoutes({ guard }) {
  return (
    <>
      <Route path="/partner/formation" element={guard(['partner'], <FormationWorkspace tab="offers" />)} />
      <Route path="/partner/formation/cases" element={guard(['partner'], <FormationWorkspace tab="cases" />)} />
      <Route path="/partner/formation/cases/:uid" element={guard(['partner'], <FormationWorkspace tab="case" />)} />
      <Route path="/partner/formation/firm" element={guard(['partner'], <FormationWorkspace tab="firm" />)} />
    </>
  );
}
