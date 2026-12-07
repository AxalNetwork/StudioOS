import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const NetworkSourcesPage = lazy(() => import('../pages/admin/NetworkSourcesPage'));

/**
 * `/admin/network-sources` — D9070 (#9070), Admin › Network sources: the shared source import review console
 * (canvas D7679), its four tabs at their own addresses. Super Admin only (hqOnly), as every
 * `/api/network/directory/admin/*` route behind it is (`requireSuperAdmin`, writes behind the write bar).
 */
export default function adminNetworkSourcesRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/admin/network-sources" element={guard(['admin'], hqOnly(<NetworkSourcesPage />))} />
      <Route path="/admin/network-sources/review" element={guard(['admin'], hqOnly(<NetworkSourcesPage />))} />
      <Route path="/admin/network-sources/apply" element={guard(['admin'], hqOnly(<NetworkSourcesPage />))} />
      <Route path="/admin/network-sources/coverage" element={guard(['admin'], hqOnly(<NetworkSourcesPage />))} />
    </>
  );
}
