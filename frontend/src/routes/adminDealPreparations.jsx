import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const DealPreparationsPage = lazy(() => import('../pages/admin/deals/DealPreparationsPage.jsx'));

export default function adminDealPreparationsRoutes({ guard, user }) {
  return (
    <>
      <Route path="/admin/deals" element={guard(['admin'], <DealPreparationsPage screen="queue" actor={user} />)} />
      <Route path="/admin/deals/new" element={guard(['admin'], <DealPreparationsPage screen="new" actor={user} />)} />
      <Route path="/admin/deals/:dealId" element={guard(['admin'], <DealPreparationsPage screen="editor" actor={user} />)} />
    </>
  );
}
