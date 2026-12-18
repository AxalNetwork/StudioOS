import React from 'react';
import { Target, TrendingUp, Layers, Package, Gift, Megaphone, Award } from 'lucide-react';
import WorkspaceTabs from '../../components/WorkspaceTabs';
import { RailFrame, WorkerRail } from '../../ui';
import PartnerWorkspaceShell from './PartnerWorkspaceShell';

/**
 * The tab bars that let the Partner shell's Pipeline and Offers rows actually
 * own their sections.
 *
 * WHY A WRAPPER AND NOT AN EDIT. `PartnerOperationsWorkspace` puts its tab bar
 * inside one page that renders all five of its children with an `embedded`
 * prop. The pages these rows point at — PartnerInsightsPage, CoMarketingPage,
 * and the rest — are 500–1000 line files that take no such prop and
 * share no shell. Wrapping them at the route is additive: no page changes, no
 * new props, and reverting is deleting one element from App.jsx.
 *
 * THE ROLE FILTER IS THE POINT, and it is why this could not be a static array.
 * The tab targets do not share a guard:
 *
 *   /pipeline/leads, /offers/catalog  admin partner
 *   /partner/insights                 admin partner
 *   /perks                            admin founder partner investor advisor exploring
 *   /comarketing                      admin partner (D4439: founders forward to Partner network)
 *   /partner/office-hours             admin partner
 *   /pipeline/*, /offers/* zones      admin partner
 *
 * A viewer on a shared page would otherwise see Office Hours and Capabilities
 * tabs that bounce them off the guard. A tab that cannot be opened is worse
 * than an absent one: the absent one costs a click-path this shell already
 * accounts for, the dead one costs trust in the whole bar. So each tab carries
 * the guard its route carries, copied from App.jsx, and the bar renders only
 * what this viewer can open.
 *
 * When a bar covers every section of a row, that row's siblings come out of
 * `sidebarConfig.js` AND out of the PENDING list in `partner_shell.test.mjs`,
 * in the same commit — the test enforces it.
 *
 * #2338 — Leads and Catalog point at their zones, `/pipeline/leads` and
 * `/offers/catalog`: the board and the catalogue they used to wrap at `/needs`
 * and `/services` are removed, and those addresses only forward now.
 *
 * D773 (#2099) — THE RAIL. For a partner, the pages this wraps (Demand,
 * Office hours, Visibility) draw the operating partner's rail, one per
 * page, in the shared frame. Its page key and crumbs come from the shell's
 * `RailPageProvider` (D768's page map), so the rail needs only its section's
 * name. The shell's static "AI assist" card, which stood where the rail now
 * docks, is turned off here (`rail={false}`), so there is one right column.
 */

/** The rail's section name per tab set, as the canvas names the partner's rows. */
const RAIL = {
  pipeline: { workspace: 'Pipeline', note: 'Eadwyn reads the leads and demand on this page. Nothing is sent until you send it.' },
  offers: { workspace: 'Offers', note: 'Eadwyn reads the offers on this page. Nothing is published until you publish it.' },
};

const SETS = {
  pipeline: [
    { to: '/pipeline/leads', label: 'Leads', icon: Target,
      roles: ['admin', 'partner'] },
    { to: '/partner/insights', label: 'Demand', icon: TrendingUp,
      roles: ['admin', 'partner'] },
    { to: '/pipeline/retainers', label: 'Retainers', icon: Layers,
      roles: ['admin', 'partner'] },
  ],
  offers: [
    { to: '/offers/catalog', label: 'Catalog', icon: Package,
      roles: ['admin', 'partner'] },
    { to: '/perks', label: 'Perk deals', icon: Gift,
      roles: ['admin', 'founder', 'partner', 'investor', 'advisor', 'exploring'] },
    { to: '/comarketing', label: 'Visibility', icon: Megaphone,
      roles: ['admin', 'partner'] },
    { to: '/offers/proof', label: 'Proof', icon: Award,
      roles: ['admin', 'partner'] },
  ],
};

export default function PartnerWorkspaceTabs({ set, user, children }) {
  const tabs = (SETS[set] || []).filter((t) => t.roles.includes(user?.role));
  const visibleTabs = tabs.map(({ to, label, icon, match }) => ({ to, label, icon, ...(match ? { match } : {}) }));
  if (user?.role !== 'partner') {
    return (
      <>
        {visibleTabs.length > 1 && <WorkspaceTabs tabs={visibleTabs} />}
        {children}
      </>
    );
  }
  const meta = set === 'offers'
    ? { workspace: 'offers', icon: Package }
    : { workspace: 'pipeline', icon: Target };
  const railMeta = RAIL[set] || RAIL.pipeline;
  const rail = <WorkerRail workspace={railMeta.workspace} role="partner" note={railMeta.note} />;
  return (
    <RailFrame rail={rail}>
      {/* D9863 (#9863): every page these tabs wrap draws its own <h1>, so the shell's title is a <p>. */}
      <PartnerWorkspaceShell
        {...meta}
        tabs={visibleTabs}
        rail={false}
        titleAs="p"
      >
        {children}
      </PartnerWorkspaceShell>
    </RailFrame>
  );
}

/** Exported for the test that checks every tab's guard matches its route. */
export const PARTNER_TAB_SETS = SETS;
