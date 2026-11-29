import { useMemo, useState } from 'react';
import { Landmark, RefreshCw } from 'lucide-react';
import SpinoutLabLpWorkspacePage from '../SpinoutLabLpWorkspacePage';
import InvestorDealsWorkspace from './InvestorDealsWorkspace';
import FundLocked from './FundLocked';
import { zoneForPath } from './fundLockedModel';
import { useLocation } from 'react-router-dom';
import StudioBackLink from './StudioBackLink';
import './investorWorkspace.css';

const COPY = {
  deals: {
    title: 'Find and close investments',
    description: 'Pipeline, invitations, and the underlying round — viewed from the capital side.',
    seam: 'Founder-sourced rounds',
  },
  portfolio: {
    title: 'Know how investments are doing',
    description: 'Direct positions, founder updates, performance, and the work that can change an outcome.',
    seam: 'Founder-submitted updates',
  },
  'axal-vc-fund': {
    title: 'Axal VC Fund',
    description: 'Your LP relationship, reporting access, and participation standing with Axal VC.',
    seam: 'LP records are scoped to you',
  },
  network: {
    title: 'Network',
    description: 'Relationships, introductions, and organizations around the investments you support.',
    seam: 'Founder-side context, permissioned',
  },
  research: {
    title: 'Research',
    description: 'Evidence for underwriting: market signals, sources, and investor-relevant diligence.',
    seam: 'Evidence retains its source',
  },
  trust: {
    title: 'Trust',
    description: 'Identity, accreditation, agreements, and permissions governing capital access.',
    seam: 'Consent and status are explicit',
  },
};

function WorkspaceBody({ page, children }) {
  if (children) return children;
  if (page === 'axal-vc-fund') return <SpinoutLabLpWorkspacePage embedded />;
  return null;
}

// D9114: App.jsx reaches the standalone page through this module (D5615 freezes its import specifiers).
export { SpinoutLabLpWorkspacePage };

export default function InvestorWorkspacePage({ page = 'deals', children, fundUnlocked = false }) {
  const { pathname } = useLocation();
  const key = useMemo(() => (COPY[page] ? page : 'trust'), [page]);
  const meta = COPY[key];
  const [refreshKey, setRefreshKey] = useState(0);
  // Portfolio owns the complete I4 composition, including its title and right
  // rail. Rendering the generic workspace chrome around it duplicates the
  // canvas header and is the mismatch the I4 correction removes.
  if (key === 'portfolio' && children) return children;
  // The Fund zone pages own theirs too — each draws its own breadcrumb, h1,
  // zone row and rail — so wrapping them in this chrome put "Investor & LP
  // / fund · Fund operations" above a page already titled "LP registry".
  // D6233 (#6233, FV2): below the Institutional tier every Fund zone draws the
  // one locked surface /funds draws, named for the zone in the address, and no
  // generic chrome around it.
  if (page === 'fund') return fundUnlocked && children ? children : <FundLocked zone={zoneForPath(pathname)} />;
  const ownsDealsRoute = key === 'deals' && (
    pathname === '/deals'
    || pathname === '/pipeline'
    || pathname === '/pipeline/screening'
    || pathname === '/pipeline/commit'
    || pathname === '/pipeline/transactions'
  );
  if (ownsDealsRoute) return (
    <main className="investor-workspace" data-testid="investor-workspace-deals">
      <InvestorDealsWorkspace />
    </main>
  );
  const chrome = (
    <main className="investor-workspace" data-testid={`investor-workspace-${key}`}>
      <div className="investor-frame">
        {/* D8731 (#8731): ‹ Studio on a phone when a Studio card opened this page. */}
        <StudioBackLink />
        <header className="investor-head">
          <div>
            <h1 className="investor-title" data-testid={`heading-investor-${key}`}>{meta.title}</h1>
            <p className="investor-subtitle">{meta.description}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="investor-seam" data-testid={`badge-seam-${key}`}>{meta.seam}</span>
            <span className="investor-product" data-testid="badge-investor-license">Investor &amp; LP</span>
            <button
              type="button"
              title="Refresh workspace"
              aria-label="Refresh workspace"
              data-testid={`button-refresh-investor-${key}`}
              onClick={() => setRefreshKey((value) => value + 1)}
              className="rounded-md border border-[#e7e7ed] bg-white p-1.5 text-[#615c6e] hover:text-[#4f46e5] dark:border-[#2c2b3c] dark:bg-[#171622] dark:text-[#a6a2b8]"
            ><RefreshCw size={14} /></button>
          </div>
        </header>
        <div className="investor-stage" key={refreshKey} data-testid={`panel-investor-${key}`}>
          <WorkspaceBody page={key}>{children}</WorkspaceBody>
        </div>
        <footer className="mt-4 flex items-center gap-2 text-[10.5px] text-[#615c6e] dark:text-[#a6a2b8]" data-testid="investor-data-boundary">
          <Landmark size={12} /> Investor workspace. Data shown is governed by your existing access and permissions.
        </footer>
      </div>
    </main>
  );
  // Owner request: the LP workspace keeps its content without an AI side rail.
  return chrome;
}
