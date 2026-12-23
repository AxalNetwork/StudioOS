/** D10717 (#10717): NIE23–NIE33, the Super Admin Network access page in HQ's Team workspace. */
import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const NetworkAccessPage = lazy(() => import('../pages/introOperator/NetworkAccessPage.jsx'));

export default function hqNetworkAccessRoutes({ authOnly, user }) {
  const page = <NetworkAccessPage key={user?.id ?? 'signed-out'} user={user} />;
  return <Route path="/hq/network/access" element={user ? authOnly(page) : page} />;
}
