import React, { useEffect, useRef } from 'react';
import { useAuth } from '../../../hooks/useAuthSync';
import { branchOfUser } from '../../../lib/shellRole';
import { adminFormationCasesApi } from '../../../lib/api/adminFormationCases.js';
import { AdminPageHeader, DataState, HeaderTab } from '../../../ui';
import { useRead } from '../lab/labParts';
import { dataOf, isFailed } from '../lab/labDesksModel';
import { viewCount } from './formationConsoleModel';
import { Crumbs } from './formationEditorParts';

/**
 * D6701 (#6701) — the frame every Programs › Formation page sits in: the
 * breadcrumb, the title, the one line, the page's one primary action and the
 * tab bar.
 *
 * Partners, Catalogue and Rules (D6702, #6702) draw their own `h1`
 * (`PageHead`), so `FormationEditorPages.jsx` passes `heading={false}`: the
 * crumb and the tabs stay. A `record` (one partner, one form) draws its own
 * longer crumb. A tab's address is a literal, so the reachability
 * walk reads the door, and it stays open on the pages under it.
 *
 * WHO. The Worker answers HQ admins only (`requireHqAdmin`). A branch's admin
 * is told so here and no read is sent.
 */

export const FORMATION_LINE = 'Every incorporation case between the founder, the partner and the registry; the partners; the country catalogue and its rules.';
export const PAGE = 'mx-auto flex max-w-6xl flex-col gap-5 px-4 py-8 pb-24 sm:px-6 lg:pb-10';
const CRUMB = { label: 'Programs', to: '/admin/programs', current: 'Formation' };

const OPEN_FILINGS = ['prepared', 'submitted', 'queried'];

/** A tab's count from one read: the number, a bar while reading, or a dash with its reason. */
function tabCount(read, value) {
  if (read && isFailed(read)) return { kind: 'dash', tip: 'The count could not be read' };
  if (!dataOf(read)) return { kind: 'load' };
  return value === null ? { kind: 'dash', tip: 'The count was not on the read' } : { kind: 'num', value };
}

function Tabs({ cases, filings, bar }) {
  // A page that already holds one of the two reads passes it; the other is read here, on its own.
  const casesRead = useRead('formation-tab-cases', 0, () => (cases ? {} : adminFormationCasesApi.list({ limit: 1 })));
  const filingsRead = useRead('formation-tab-filings', 0, () => (filings ? {} : adminFormationCasesApi.filings()));
  const c = cases || casesRead;
  const f = filings || filingsRead;
  // Five tabs are wider than a phone: bring the open one into the bar, again when a count changes the widths, and
  // without moving the page. `bar` is empty where AdminPageHeader draws the tabs.
  useEffect(() => {
    const open = bar.current?.querySelector?.('[aria-current="page"]');
    if (open) bar.current.scrollLeft = open.offsetLeft - bar.current.offsetLeft;
  }, [bar, c, f]);
  const lists = OPEN_FILINGS.map((s) => dataOf(f)?.by_state?.[s]);
  const open = lists.every(Array.isArray) ? lists.reduce((n, l) => n + l.length, 0) : null;
  return (
    <>
      <HeaderTab to="/admin/formation" count={tabCount(c, viewCount(dataOf(c), 'all'))} data-testid="formation-tab-cases">Cases</HeaderTab>
      <HeaderTab to="/admin/formation/filings" count={tabCount(f, open)} data-testid="formation-tab-filings">Filings</HeaderTab>
      <HeaderTab to="/admin/formation/partners" end={false} data-testid="formation-tab-partners">Partners</HeaderTab>
      <HeaderTab to="/admin/formation/catalogue" end={false} data-testid="formation-tab-catalogue">Catalogue</HeaderTab>
      <HeaderTab to="/admin/formation/rules" data-testid="formation-tab-rules">Rules</HeaderTab>
    </>
  );
}

/** The one state a person who is not on HQ sees: who may open this, and nothing else. */
export function FormationRefused({ branch = false }) {
  return (
    <div className={PAGE} data-testid="formation-refused">
      <AdminPageHeader crumb={CRUMB} title="Formation" />
      <DataState size="block" state="refused" what="Formation"
        claim={`${branch ? 'Formation is run from HQ. A branch does not hold these cases.' : 'Only an HQ admin can open the formation cases.'} This is not a claim that no case exists.`} />
    </div>
  );
}

/** True when this account's admin belongs to a branch, so the Worker would refuse every read. */
export const useBranchRefusal = () => Boolean(branchOfUser(useAuth()?.user));

export default function FormationShell({ actions = null, cases = null, filings = null, heading = true, record = false, children }) {
  const bar = useRef(null);
  const tabs = <Tabs cases={cases} filings={filings} bar={bar} />;
  return (
    <div className={PAGE} data-testid="formation-shell">
      {heading
        ? <AdminPageHeader crumb={CRUMB} title="Formation" line={FORMATION_LINE} actions={actions} tabs={tabs} />
        : <>{record ? null : <Crumbs items={[{ label: 'Programs', to: '/admin/programs' }, { label: 'Formation' }]} testId="formation-shell-crumb" />}<nav ref={bar} aria-label="Formation" className="flex gap-5 overflow-x-auto border-b border-axal-hairline dark:border-gray-700" data-testid="formation-tabs">{tabs}</nav></>}
      {children}
    </div>
  );
}
