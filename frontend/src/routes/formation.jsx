import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const FormationQueue = lazy(() => import('../pages/admin/formation/FormationQueue'));
const FormationCase = lazy(() => import('../pages/admin/formation/FormationCase'));
const FormationFilings = lazy(() => import('../pages/admin/formation/FormationFilings'));

/**
 * `/admin/formation/*` — D6701 (#6701), HQ's formation console under Programs:
 * the queue of cases, one case, and the filings board. Any HQ admin opens them
 * (`requireHqAdmin`), so they are never `hqOnly`; a branch's admin sees the
 * page's Refused state. #6702 adds one line per editor here (Partners,
 * Catalogue, Rules) and its tab in `FormationShell.jsx`; D6701 lists both.
 */
export default function formationRoutes({ guard }) {
  return (
    <>
      <Route path="/admin/formation" element={guard(['admin'], <FormationQueue />)} />
      <Route path="/admin/formation/cases/:uid" element={guard(['admin'], <FormationCase />)} />
      <Route path="/admin/formation/filings" element={guard(['admin'], <FormationFilings />)} />
    </>
  );
}
