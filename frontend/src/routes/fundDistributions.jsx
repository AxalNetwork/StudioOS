import React, { lazy } from 'react';
import { Route } from 'react-router-dom';
import { hasInvestorTier } from '../sidebarConfig';

const InvestorFundDistributions = lazy(() => import('../pages/investor/InvestorFundDistributions'));
const InvestorWorkspacePage = lazy(() => import('../pages/investor/InvestorWorkspacePage'));

/**
 * `/funds/distributions?fund=<id>` — a fund's distributions for its GP of
 * record (#6239, D6239; FV8 and IFD08 on the Investor Fund v2 canvas). The
 * canvas drew it as a view of Calls; it is its own route in the Calls zone.
 * The static segment outranks `/funds/:fundId`. An investor sees it inside the
 * Fund workspace frame, as `/funds/history` does.
 */
export default function fundDistributionsRoutes({ guard, effectiveRole, user }) {
  const page = <InvestorFundDistributions />;
  return (
    <>
      <Route path="/funds/distributions" element={guard(['admin', 'investor'], effectiveRole === 'investor' ? <InvestorWorkspacePage page="fund" fundUnlocked={hasInvestorTier(user, 'institutional')}>{page}</InvestorWorkspacePage> : page)} />
    </>
  );
}
