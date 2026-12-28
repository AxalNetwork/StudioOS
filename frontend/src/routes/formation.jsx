import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const FormationQueue = lazy(() => import('../pages/admin/formation/FormationQueue'));
const FormationCase = lazy(() => import('../pages/admin/formation/FormationCase'));
const FormationFilings = lazy(() => import('../pages/admin/formation/FormationFilings'));
const FormationEditorPage = lazy(() => import('../pages/admin/formation/FormationEditorPages'));

/**
 * `/admin/formation/*` — D6701 (#6701), HQ's formation console under Programs:
 * the queue of cases, one case, and the filings board. Any HQ admin opens them
 * (`requireHqAdmin`), so they are never `hqOnly`; a branch's admin sees the
 * page's Refused state. D6702 part 2 (#6702) adds the partners, the catalogue,
 * one form and the rules, all mounted by `FormationEditorPages.jsx`.
 */
export default function formationRoutes({ guard }) {
  return (
    <>
      <Route path="/admin/formation" element={guard(['admin'], <FormationQueue />)} />
      <Route path="/admin/formation/cases/:uid" element={guard(['admin'], <FormationCase />)} />
      <Route path="/admin/formation/filings" element={guard(['admin'], <FormationFilings />)} />
      <Route path="/admin/formation/partners" element={guard(['admin'], <FormationEditorPage page="partners" />)} />
      <Route path="/admin/formation/partners/:uid" element={guard(['admin'], <FormationEditorPage page="partner" />)} />
      <Route path="/admin/formation/catalogue" element={guard(['admin'], <FormationEditorPage page="catalogue" />)} />
      <Route path="/admin/formation/catalogue/:version/:formKey" element={guard(['admin'], <FormationEditorPage page="form" />)} />
      <Route path="/admin/formation/rules" element={guard(['admin'], <FormationEditorPage page="rules" />)} />
    </>
  );
}
