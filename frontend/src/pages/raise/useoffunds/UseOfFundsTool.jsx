import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { cyclesApi } from '../../../lib/api/cycles';
import { useOfFundsApi } from '../../../lib/api/useOfFunds';
import { userFacingRaiseError } from '../../../lib/raiseErrors';
import { PhoneCardList, PhoneTableSwitch, Unreadable, usePhoneWidth } from '../../../ui';
import { CycleHeader } from '../../cycles/CycleOverview';
import { CycleBar } from '../../cycles/PhoneModulePage';
import MercuryRaiseFeed from '../../cycles/MercuryRaiseFeed';
import {
  FORECAST_LINE, HOME_PATH, LINE, NOT_RECORDED, SECTIONS, SLUG, TABS, TITLE, afterRaiseView, baseOf, committedView, dayText,
  dependencyRows, forecastHref, historyRows, homeAction, homeTiles, initials, milestonesFunded, money, monthsText, needsRows, planEmpty, planVsActual, planViewer,
  runwayCandidates, runwayRows, runwayTodayView, sectionOf, sectionRows, sectionSheetSearch, setupActions, sheetSectionFrom, tabHref, tabSearch, tiesRows,
} from './useOfFundsModel';
import {
  AddHireDialog, AddMilestoneDialog, AdminBanner, BTN, BTN_GHOST, BlockError, Card, CashLine, ChartToggle, Columns, EYEBROW, EditHireDialog, EditMilestoneDialog, EditSplitDialog,
  FIELD, H3, LINK, MONO, MUTED, NotRecorded, Pill, RoundSizeDialog, SECTION_BG, SectionSheet, Skeleton, Source, StackBar, WhereUsedDialog,
  useRead, usePlan,
} from './UseOfFundsParts';
import { Compare, Forecast, Scenarios } from './ScenariosForecast';
import { RunwayForecast } from './RunwayForecast.jsx';
import { RunwayCompared } from './RunwayCompared.jsx';
import { CapTableLinkDialog, FoundersAfterCard, PaidForBy } from './CapTableLink';
import { useUseOfFundsHome } from './useOfFundsRead.js';

/**
 * D1173 (#2455) — the Use of funds tool's tab bar and tab pages. CycleRoute
 * draws Home (the module page) with `UseOfFundsHomeNav` under its header, and
 * `UseOfFundsTabPage` for the tab words under the module.
 *
 * D1177 (#3104): each tab draws D1176's reads. Home (UF1) has the four tiles,
 * where the money goes, cash over time, where the plan is used and Needs you;
 * Allocation (UF2–UF4) the split, each section's hires against its amount and
 * its actual share, and Edit split; Milestones and hires (UF5, UF6); Runway
 * (UF7); Plan vs actual (UF12); History (UF15). Runway today is never the
 * forecast; a missing input is Not recorded; an admin works under a banner.
 *
 * D1178 (#3105): Scenarios (UF9) and Scenarios compared (UF10, UF11), and
 * Runway › Forecast (UF8), drawn from `ScenariosForecast.jsx`. A `sub` names
 * the page under a tab: `compare` under Scenarios, `forecast` under Runway.
 * No tab waits any more.
 *
 * D6083 (#6083): a section opens its sheet (UF4; a bottom sheet on a phone,
 * UF21c) inside the tool, at `?section=<key>` on the tab that opened it, from
 * Home, Allocation and Milestones and hires; a hire is added there or beside
 * Add milestone (UF6). The generic section record page is no longer linked.
 *
 * D5081 (#5081, RA-14, RA-21 A): the tool owns Home. The module page draws no
 * generic "at a glance", forecast door or Categories table under it (CycleRoute's
 * `owned`); Home is framed "What does this round buy us?", its primary action is
 * Set raise & allocation, and it adds runway recorded against modelled, the
 * dependencies marked from the plan read and the milestones funded. First use
 * collapses to its set-up actions.
 *
 * D6085 (#6085): Home's plan header says which cap-table scenario pays for
 * the base ("Paid for by", RA-32) with Change, and Founders after the round
 * (Modelled) sits under where the money goes once one is linked.
 */

/** D6083: the open section sheet, read from and written to the address. */
function useSectionSheet() {
  const loc = useLocation();
  const navigate = useNavigate();
  return {
    open: sheetSectionFrom(loc.search),
    to: (key) => ({ pathname: loc.pathname, search: sectionSheetSearch(loc.search, key) }),
    close: () => navigate({ pathname: loc.pathname, search: sectionSheetSearch(loc.search, null) }),
  };
}

/**
 * D6083: the section sheet and its Add a hire, over whichever tab opened them. Mercury's actual share
 * is read only for the founder (D1174); for anyone else the sheet says Founder only and reads nothing.
 */
function SectionSheetHost({ plan, projectId, sheet, api, onSaved }) {
  const [adding, setAdding] = useState(false);
  const founder = planViewer(plan)?.mercury !== false;
  const mod = useModule(founder && sheet.open ? projectId : null);
  if (!sheet.open) return null;
  const base = baseOf(plan);
  return (
    <>
      <SectionSheet plan={plan} sectionKey={sheet.open} mercury={founder ? mod.data?.parts?.mercury ?? null : null}
        mercuryState={mod.status} onClose={sheet.close} onAddHire={() => setAdding(true)} />
      {adding ? <AddHireDialog projectId={projectId} section={sheet.open} currency={base?.currency} api={api}
        onClose={() => setAdding(false)} onSaved={(t) => { setAdding(false); onSaved(t); }} /> : null}
    </>
  );
}

/** The tool's own tabs, a second level under the Raise modules. */
export function UseOfFundsTabBar({ active, search = '' }) {
  return (
    <div className="border-b border-axal-hairline dark:border-gray-700" data-testid="uof-tabs">
      <nav aria-label={TITLE} className="-mb-px flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <Link key={t.id} to={tabHref(t, search)} aria-current={t.id === active ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-[12.5px] max-md:min-h-[44px] ${t.id === active
              ? 'border-axal-violet font-extrabold text-axal-ink dark:border-violet-400 dark:text-gray-100'
              : 'border-transparent font-semibold text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
            data-testid={`uof-tab-${t.id}`}>
            {t.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** The plan's state above every tab: loading, unreadable (UF19a), the admin banner (UF16) and Mercury's partial (UF19b). */
function PlanFrame({ read, children, testId }) {
  if (read.status === 'loading' && !read.data) {
    return (
      <div className="flex flex-col gap-3" data-testid={`${testId}-loading`}>
        <div className="grid gap-3 max-md:grid-cols-2 md:grid-cols-4">{['Raise', 'Runway today', 'Runway after the raise', 'Committed'].map((l) => (
          <div key={l} className="rounded-xl border border-axal-hairline bg-white px-3 py-3 dark:border-gray-800 dark:bg-gray-900"><div className={EYEBROW}>{l}</div>
            <span className="mt-2 block h-6 w-3/5 animate-pulse rounded bg-gray-100 dark:bg-gray-800" aria-hidden="true" /><div className={`mt-1 text-[11.5px] ${MUTED}`}>Reading…</div></div>
        ))}</div>
        <Skeleton lines={3} />
      </div>
    );
  }
  if (read.status === 'unreadable') {
    return <BlockError text="Use of funds could not be read. Nothing here is a zero. Edit split is off until the plan reads." onRetry={read.reload} testId={`${testId}-unreadable`} />;
  }
  const plan = read.data;
  return (
    <div className="flex flex-col gap-3">
      <AdminBanner viewer={planViewer(plan)} />
      {plan?.runway_today?.partial ? (
        <BlockError tone="amber" testId="uof-mercury-partial"
          text={plan.runway_today.chosen ? 'Mercury could not be read. Runway today falls back to your metrics snapshot. The rest of the page reads as usual.' : 'Mercury could not be read. The rest of the page reads as usual.'}
          onRetry={read.reload} />
      ) : null}
      {children(plan)}
    </div>
  );
}

function Tile({ tile }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-axal-hairline bg-white px-3 py-3 dark:border-gray-800 dark:bg-gray-900" data-testid={`uof-tile-${tile.key}`}>
      <span className={EYEBROW}>{tile.label}</span>
      {tile.value
        ? <span className={`${tile.muted ? `text-[15px] ${MUTED}` : `${MONO} text-[24px] font-extrabold text-axal-ink max-md:text-[20px] dark:text-gray-100`}`} data-testid={`uof-tile-${tile.key}-value`}>{tile.value}</span>
        : <span className={`text-[15px] ${MUTED}`} data-testid={`uof-tile-${tile.key}-value`}>{NOT_RECORDED}</span>}
      <span className={`text-[11.5px] ${MUTED}`}>{tile.sub}</span>
      {tile.href ? <Link className={`${LINK} text-[11.5px]`} to={tile.href} data-testid={`uof-tile-${tile.key}-link`}>{tile.link || 'Open'} ›</Link> : null}
    </div>
  );
}

/** D6081: the tiles, then Remaining beside a read Committed, or why it is not shown (RA-21). */
function Tiles({ plan, onRetry }) {
  const committed = committedView(plan?.committed);
  return (
    <>
      <div className="grid gap-3 max-md:grid-cols-2 md:grid-cols-4" data-testid="uof-tiles">{homeTiles(plan).map((t) => <Tile key={t.key} tile={t} />)}</div>
      {committed.state === 'unavailable' ? (
        <BlockError tone="amber" testId="uof-committed-unavailable" onRetry={onRetry}
          text="Committed is Unavailable. Capital relationships commitments could not be read, so Remaining is not shown. It is not $0." />
      ) : null}
      {committed.state === 'ok' ? (
        <p className={`m-0 -mt-1 text-[11.5px] ${MUTED}`} data-testid="uof-remaining">{committed.foot || committed.footReason}</p>
      ) : null}
    </>
  );
}

/** The section table (UF1): share, amount, a month over the target, its milestone and its hires. */
function SectionTable({ rows, base, sheetTo, testId = 'uof-sections' }) {
  const target = base?.target_runway_months;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-left text-[12.5px]" data-testid={testId}>
        <thead><tr>{['Section', 'Share', 'Amount', target ? `A month over ${target} months` : 'A month', 'Milestone', 'Hires'].map((h) => (
          <th key={h} className={`border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800 ${EYEBROW}`}>{h}</th>))}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.key} data-testid="uof-section-row">
            <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">
              <Link to={sheetTo(r.key)} className={`${LINK} inline-flex items-center gap-1.5`} data-testid={`uof-open-section-${r.key}`}><span className={`h-2 w-2 rounded-full ${SECTION_BG[r.key]}`} aria-hidden="true" />{r.label}</Link>
            </td>
            <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{r.share != null ? `${r.share}%` : <NotRecorded />}</td>
            <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{money(r.amountCents, base?.currency) || <NotRecorded />}</td>
            <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{money(r.monthlyCents, base?.currency) || <NotRecorded />}</td>
            <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{r.milestone ? <>{r.milestone.label}<span className={`block text-[11px] ${MUTED}`}>{r.milestone.by ? `by ${r.milestone.by}` : 'No date recorded'}</span></> : <span className={MUTED}>None yet</span>}</td>
            <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{r.hires == null ? <span className={MUTED}>Unreadable</span> : r.hires || <span className={MUTED}>None</span>}</td>
          </tr>
        ))}</tbody>
      </table>
      <p className={`m-0 mt-1 text-[11.5px] ${MUTED}`}>A row opens its section.</p>
    </div>
  );
}

/**
 * D5075 (#5075, RA-26 C): on a phone the section table is a card a section, every column kept as a
 * labelled line: share and amount first, then a month over the target, its milestone and its hires.
 * The section's name opens its sheet (#6083), a 44px target. Nothing is wider than the screen.
 */
function SectionCards({ rows, base, sheetTo }) {
  const target = base?.target_runway_months;
  return (
    <div className="flex flex-col gap-2" data-testid="uof-section-cards">
      <span className={EYEBROW}>{rows.length} sections</span>
      <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Sections of the raise">
        {rows.map((r) => (
          <li key={r.key} className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid="uof-section-card">
            <span className="flex min-w-0 items-center justify-between gap-2">
              <Link to={sheetTo(r.key)} className={`${LINK} inline-flex min-h-[44px] min-w-0 flex-1 items-center gap-1.5 text-[13.5px]`} data-testid={`uof-open-section-${r.key}`}>
                <span className={`h-2 w-2 shrink-0 rounded-full ${SECTION_BG[r.key]}`} aria-hidden="true" /><span className="min-w-0 break-words [overflow-wrap:anywhere]">{r.label}</span><span aria-hidden="true">›</span>
              </Link>
              <span className={`${MONO} shrink-0 text-[13px] font-extrabold text-axal-ink dark:text-gray-100`} data-testid={`uof-section-card-share-${r.key}`}>{r.share != null ? `${r.share}%` : <NotRecorded />}</span>
            </span>
            <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12.5px]">
              <div className="flex min-w-0 flex-col"><dt className={EYEBROW}>Amount</dt><dd className={`m-0 break-words ${MONO} [overflow-wrap:anywhere] text-axal-ink dark:text-gray-100`}>{money(r.amountCents, base?.currency) || <NotRecorded />}</dd></div>
              <div className="flex min-w-0 flex-col"><dt className={EYEBROW}>{target ? `A month over ${target} months` : 'A month'}</dt><dd className={`m-0 break-words ${MONO} [overflow-wrap:anywhere] text-axal-ink dark:text-gray-100`}>{money(r.monthlyCents, base?.currency) || <NotRecorded />}</dd></div>
              <div className="col-span-2 flex min-w-0 flex-col"><dt className={EYEBROW}>Milestone</dt><dd className="m-0 break-words [overflow-wrap:anywhere] text-axal-ink dark:text-gray-100">{r.milestone ? <>{r.milestone.label}<span className={`block text-[11px] ${MUTED}`}>{r.milestone.by ? `by ${r.milestone.by}` : 'No date recorded'}</span></> : <span className={MUTED}>None yet</span>}</dd></div>
              <div className="flex min-w-0 flex-col"><dt className={EYEBROW}>Hires</dt><dd className={`m-0 ${MONO} text-axal-ink dark:text-gray-100`}>{r.hires == null ? <span className={MUTED}>Unreadable</span> : r.hires || <span className={MUTED}>None</span>}</dd></div>
            </dl>
          </li>
        ))}
      </ul>
      <p className={`m-0 text-[11.5px] ${MUTED}`}>A section’s name opens it.</p>
    </div>
  );
}

/** Cash over time (UF1) and the cash path (UF7): the model's path, with its table. */
function CashCard({ base, title, testId, without = null }) {
  const [view, setView] = useState('chart');
  const path = base?.model?.cashPath;
  const cashOut = base?.model?.cashOut?.value;
  const points = Array.isArray(path?.value) ? path.value.map((p) => ({ month: p.month, cents: p.closingCents, raised: p.raisedCents, spend: p.spendCents })) : null;
  const outAt = cashOut?.withinHorizon && points ? Math.min(points.length - 1, Math.ceil(cashOut.months)) : null;
  return (
    <Card title={title} testId={testId} meta={<span className="flex items-center gap-2"><Source source="Modelled" />{points ? <ChartToggle id={testId} view={view} onChange={setView} /> : null}</span>}>
      {!points ? <NotRecorded reason={path?.reason || 'The cash path is Not recorded.'} testId={`${testId}-none`} />
        : view === 'table' ? (
          <div className="max-h-64 overflow-auto">
            <table className="w-full border-collapse text-left text-[12px]" data-testid={`${testId}-table`}>
              <thead><tr>{['Month', 'Raised', 'Planned spend', 'Cash at month end'].map((h) => <th key={h} className={`border-b border-axal-hairline px-2 py-1 dark:border-gray-800 ${EYEBROW}`}>{h}</th>)}</tr></thead>
              <tbody>{points.map((p) => <tr key={p.month}><td className={`px-2 py-1 ${MONO}`}>{p.month}</td><td className={`px-2 py-1 ${MONO}`}>{money(p.raised, base.currency)}</td><td className={`px-2 py-1 ${MONO}`}>{money(p.spend, base.currency)}</td><td className={`px-2 py-1 ${MONO}`}>{money(p.cents, base.currency)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : (
          <>
            <CashLine points={points} marker={outAt} testId={`${testId}-chart`}
              label={`Modelled cash from ${points[0].month} to ${points[points.length - 1].month}${outAt != null ? `; cash runs out in ${points[outAt].month}` : '; it does not run out within the model'}.`} />
            <p className={`m-0 text-[11.5px] ${MUTED}`} data-testid={`${testId}-foot`}>
              {outAt != null ? `Cash out ${points[outAt].month}. ` : `Cash lasts at least to ${points[points.length - 1].month}. `}
              The raise is counted in the month it is recorded to arrive. {without ? `Without the raise, cash lasts as long as runway today: ${without}.` : 'Without the raise, cash lasts as long as runway today, which is Not recorded.'}
            </p>
          </>
        )}
    </Card>
  );
}

function NeedsCard({ plan, onAct }) {
  const rows = needsRows(plan);
  return (
    <Card title="Needs attention" meta={<span className={`${MONO} text-amber-700 dark:text-amber-300`}>{rows.length}</span>} testId="uof-needs">
      {rows.length === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-needs-none">Nothing needs you in this plan.</p> : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((r) => (
            <li key={r.code} className="flex flex-col gap-1 border-t border-axal-hairline pt-2 first:border-0 first:pt-0 dark:border-gray-800" data-testid={`uof-need-${r.code}`}>
              <Pill tone={r.pill.startsWith('!') ? 'amber' : 'dashed'}>{r.pill}</Pill>
              <span className="text-[12.5px] text-axal-ink dark:text-gray-100">{r.text}</span>
              {r.button && planViewer(plan)?.can_write ? <button type="button" className={`${BTN_GHOST} w-fit`} onClick={() => onAct(r.button.act)} data-testid={`uof-need-${r.code}-act`}>{r.button.text}</button> : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** D5081 (RA-21 A): what this plan depends on, each marked Current, Stale, Unavailable or Not linked. */
function DependenciesCard({ plan, onOpen }) {
  const rows = dependencyRows(plan);
  return (
    <Card title="Dependencies" meta="Where this plan is used" testId="uof-ties">
      {rows.map((r) => (
        <div key={r.key} className="flex min-w-0 flex-col gap-1 border-t border-axal-hairline pt-2 first:border-0 first:pt-0 dark:border-gray-800" data-testid={`uof-tie-${r.key}`} data-mark={r.mark}>
          <span className="flex flex-wrap items-center justify-between gap-2"><span className={EYEBROW}>{r.eyebrow}</span><Pill tone={r.tone} testId={`uof-dep-${r.key}`}>{r.word}</Pill></span>
          {r.href ? <Link className={`${LINK} text-[12.5px]`} to={r.href}>{r.text}</Link> : <span className="text-[12.5px] font-bold text-axal-ink dark:text-gray-100">{r.text}</span>}
          {r.why ? <span className={`text-[11.5px] ${MUTED}`}>{r.why}</span> : null}
        </div>
      ))}
      <button type="button" className={`${BTN_GHOST} w-fit`} onClick={onOpen} data-testid="uof-ties-open">Open</button>
    </Card>
  );
}

/** D5081 (RA-21 A): runway recorded against modelled, and the target. */
function RunwayCard({ plan }) {
  return (
    <Card title="Runway" meta="Recorded against modelled" testId="uof-runway-compare">
      {runwayRows(plan).map((r) => (
        <div key={r.key} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-t border-axal-hairline pt-2 first:border-0 first:pt-0 dark:border-gray-800" data-testid={`uof-runway-${r.key}`}>
          <span className="flex items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100">{r.label}{r.tag ? <Pill tone={r.tag === 'Modelled' ? 'dashed' : 'violet'}>{r.tag}</Pill> : null}</span>
          <span className={`${MONO} text-[13px] font-extrabold text-axal-ink dark:text-gray-100`} data-testid={`uof-runway-${r.key}-value`}>{r.value || <span className={`font-normal ${MUTED}`}>{r.tag === 'Founder only' ? 'Founder only' : NOT_RECORDED}</span>}</span>
          {r.sub ? <span className={`w-full text-[11.5px] ${MUTED}`}>{r.sub}</span> : null}
        </div>
      ))}
    </Card>
  );
}

/** D5081 (RA-21 A): each milestone, the section that pays for it, its date and the model's word for it. */
function MilestonesFundedCard({ base, search }) {
  const rows = milestonesFunded(base);
  return (
    <Card title="Milestones funded" meta={<Link className={LINK} to={tabHref(TABS.find((t) => t.id === 'milestones'), search)}>Milestones and hires ›</Link>} testId="uof-funded">
      {rows.length === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-funded-none">No milestone is recorded for this plan yet.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse text-left text-[12.5px]">
            <thead><tr>{['Milestone', 'Funded by', 'By', 'State'].map((h) => <th key={h} className={`border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800 ${EYEBROW}`}>{h}</th>)}</tr></thead>
            <tbody>{rows.map((m) => (
              <tr key={m.id} data-testid="uof-funded-row">
                <td className="border-b border-axal-hairline px-2 py-1.5 font-bold dark:border-gray-800">{m.label}</td>
                <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{m.section}</td>
                <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{m.by || <NotRecorded />}</td>
                <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{m.state ? <Pill tone={m.state === 'Funded' ? 'green' : m.state === 'At risk' ? 'amber' : 'dashed'}>{m.state}</Pill> : <NotRecorded />}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** D5081 (RA-14): first use, collapsed to the plan's one to three set-up actions. */
function FirstUse({ plan, onSplit }) {
  const actions = setupActions(plan);
  return (
    <Card testId="uof-empty">
      <div className="flex flex-col items-start gap-2 py-2">
        <h3 className={H3}>Set your raise and split to see what it buys.</h3>
        <p className={`m-0 max-w-[60ch] text-[12.5px] ${MUTED}`}>Once a raise and a five-section split are saved, Home shows what the round pays for, how long it lasts and what it depends on.</p>
        {actions.length ? (
          <div className="flex w-full flex-wrap gap-2" data-testid="uof-setup">
            {actions.map((a, i) => (a.act
              ? <button key={a.key} type="button" className={`${i === 0 ? BTN : BTN_GHOST} max-md:flex-1`} onClick={onSplit} data-testid={`uof-setup-${a.key}`}>{a.text}</button>
              : <Link key={a.key} className={`${i === 0 ? BTN : BTN_GHOST} no-underline max-md:flex-1`} to={a.href} data-testid={`uof-setup-${a.key}`}>{a.text}</Link>))}
          </div>
        ) : <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-setup-none">The venture’s founders set the raise and split.</p>}
      </div>
    </Card>
  );
}

/**
 * Home (UF1, UF16, UF17, UF22; D5081, RA-14 and RA-21 A): under the module's header, and the only body the module
 * page draws for this tool. `home` is the plan read and open dialog CycleRoute shares with the header, whose
 * primary action (Set raise & allocation, `homeAction`) opens Edit split here; without it Home reads on its own
 * and draws that action itself. On a phone the header is the bar, so the action is drawn full width here.
 */
export function UseOfFundsHome({ projectId, search = '', api = useOfFundsApi, home = null }) {
  const own = useUseOfFundsHome(home ? null : projectId, api);
  const { read, dialog, setDialog } = home || own;
  const phone = usePhoneWidth();
  const sheet = useSectionSheet();
  const [notice, setNotice] = useState('');
  const saved = (text) => { setDialog(null); setNotice(text); read.reload(); };
  if (!projectId) return null;
  // The header carries the action on a desktop when CycleRoute shares the read; otherwise Home draws it.
  const inHeader = !!home && !phone;
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-3" data-testid="uof-home">
      <PlanFrame read={read} testId="uof-home">
        {(plan) => {
          const base = baseOf(plan);
          const rows = sectionRows(base, base?.hires?.state === 'ok' ? base.hires.items : null);
          const act = (a) => (a === 'edit' ? setDialog('split') : a === 'round' ? setDialog('round') : a === 'deck' ? setDialog('ties') : null);
          const primary = homeAction(read);
          if (planEmpty(plan)) {
            return (
              <>
                <FirstUse plan={plan} onSplit={() => setDialog('split')} />
                {dialog === 'split' ? <EditSplitDialog projectId={projectId} base={base} viewer={planViewer(plan)} api={api} onClose={() => setDialog(null)} onSaved={saved} /> : null}
              </>
            );
          }
          const today = runwayTodayView(plan.runway_today, planViewer(plan));
          return (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone="violet">Base · {base?.name || 'Base'}</Pill>
                {primary && !inHeader ? <button type="button" className={`${BTN} max-md:flex-1`} onClick={() => setDialog(primary.dialog)} data-testid="uof-edit-split-open">{primary.label}</button> : null}
                {!phone ? <ExportMenu projectId={projectId} capabilities={plan.capabilities} api={api} /> : null}
              </div>
              {notice ? <p role="status" className="m-0 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300" data-testid="uof-notice">{notice}</p> : null}
              <PaidForBy link={base?.cap_table_link} latest={plan.ties?.cap_table} canWrite={!!planViewer(plan)?.can_write} onPick={() => setDialog('captable')} onRetry={read.reload} />
              <Tiles plan={plan} onRetry={read.reload} />
              <div className="grid gap-3 md:grid-cols-3">
                <div className="flex min-w-0 flex-col gap-3 md:col-span-2">
                  <Card title="What the raise buys" meta={money(base?.amount_to_raise_cents, base?.currency) ? `${money(base.amount_to_raise_cents, base.currency)} · base scenario` : null} testId="uof-money">
                    <StackBar rows={rows} currency={base?.currency} />
                    {phone ? <SectionCards rows={rows} base={base} sheetTo={sheet.to} /> : <SectionTable rows={rows} base={base} sheetTo={sheet.to} />}
                  </Card>
                  <FoundersAfterCard link={base?.cap_table_link} phone={phone} onRetry={read.reload} />
                  {!phone ? (planViewer(plan)?.mercury === false && plan.runway_today?.sources?.mercury?.state === 'founder_only'
                    ? <p className={`m-0 rounded-lg border border-axal-hairline px-3 py-2 text-[12.5px] ${MUTED} dark:border-gray-800`} data-testid="uof-cash-founder-only">Cash over time uses the founder’s own figures. Mercury figures are visible to the founder only.</p>
                    : <CashCard base={base} title="Cash over time" testId="uof-cash" without={today.state === 'recorded' ? today.value : null} />) : null}
                  {!phone ? <MilestonesFundedCard base={base} search={search} /> : null}
                </div>
                <div className="flex min-w-0 flex-col gap-3">
                  <RunwayCard plan={plan} />
                  {!phone ? <DependenciesCard plan={plan} onOpen={() => setDialog('ties')} /> : null}
                  <NeedsCard plan={plan} onAct={act} />
                </div>
              </div>
              {dialog === 'split' ? <EditSplitDialog projectId={projectId} base={base} viewer={planViewer(plan)} api={api} onClose={() => setDialog(null)} onSaved={saved} /> : null}
              {dialog === 'ties' ? <WhereUsedDialog plan={plan} rows={tiesRows(plan)} onClose={() => setDialog(null)} onRound={() => setDialog('round')} /> : null}
              {dialog === 'captable' ? <CapTableLinkDialog projectId={projectId} scenario={base} api={api} onClose={() => setDialog(null)} onSaved={saved} /> : null}
              {dialog === 'round' ? <RoundSizeDialog projectId={projectId} plan={plan} api={api} onClose={() => setDialog(null)} onSaved={saved} /> : null}
              <SectionSheetHost plan={plan} projectId={projectId} sheet={sheet} api={api} onSaved={saved} />
            </>
          );
        }}
      </PlanFrame>
    </div>
  );
}

/**
 * D6084 (#6084): UF1's `Export ▾` (CSV or PDF), beside Edit split on the
 * desktop as the canvas draws it; the phone toolbar has no Export. It is drawn
 * only when the plan read says `capabilities.export` (#5074's names), which is
 * false while the plan is Unreadable. "Add to the data room" files a dated PDF
 * and says where; it needs `capabilities.add_to_data_room` (a support session
 * reads, and cannot file).
 */
export function ExportMenu({ projectId, capabilities, api = useOfFundsApi }) {
  const [busy, setBusy] = useState(null);
  const [said, setSaid] = useState('');
  if (!capabilities?.export) return null;
  const run = async (key, fn, done) => {
    setBusy(key); setSaid('');
    try { setSaid(done(await fn())); }
    catch (e) { setSaid(userFacingRaiseError(e, { fallback: 'The plan could not be exported. Nothing was downloaded.' })); }
    finally { setBusy(null); }
  };
  const item = 'block w-full rounded-md px-3 py-2 text-left text-[12.5px] font-semibold text-axal-ink hover:bg-axal-ground disabled:opacity-50 dark:text-gray-100 dark:hover:bg-gray-800';
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="uof-export">
      <details className="relative">
        <summary className={`${BTN_GHOST} cursor-pointer list-none`} aria-label="Export as CSV or PDF" data-testid="uof-export-open">{busy ? 'Exporting…' : 'Export ▾'}</summary>
        <div className="absolute left-0 z-20 mt-1 w-64 rounded-lg border border-axal-hairline bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900" role="menu">
          <button type="button" role="menuitem" className={item} disabled={busy != null} data-testid="uof-export-csv"
            onClick={() => run('csv', () => api.exportCsv(projectId), () => 'Downloaded the plan as CSV.')}>CSV · the base scenario</button>
          <button type="button" role="menuitem" className={item} disabled={busy != null} data-testid="uof-export-pdf"
            onClick={() => run('pdf', () => api.exportPdf(projectId), () => 'Downloaded the plan as PDF.')}>PDF · the base scenario</button>
          {capabilities.add_to_data_room ? <button type="button" role="menuitem" className={item} disabled={busy != null} data-testid="uof-export-room"
            onClick={() => run('room', () => api.snapshot(projectId), (out) => `Added to the data room as “${out?.file?.name || 'the plan'}”, under NDA and seen by nobody until you share it.`)}>Add to the data room</button> : null}
        </div>
      </details>
      {said ? <span role="status" className={`text-[12px] ${MUTED}`} data-testid="uof-export-said">{said}</span> : null}
    </div>
  );
}

/** Home's tab bar, and Home's blocks under it (D1177; D5081: the module page draws nothing else for this tool). */
export function UseOfFundsHomeNav({ search = '', projectId = null, api, home = null }) {
  return (
    <>
      <UseOfFundsTabBar active="home" search={search} />
      {projectId ? <UseOfFundsHome projectId={projectId} search={search} api={api} home={home} /> : null}
    </>
  );
}

/** The module read: its Mercury part (founder only) feeds Allocation's actual share and Plan vs actual. */
const useModule = (projectId) => useRead(() => cyclesApi.module('raise', projectId, SLUG, {}), projectId ? `module:${projectId}` : null);

/** Allocation (UF2–UF4): the split, each section against its hires and its actual share, and Edit split. */
function Allocation({ projectId, search, api, phone }) {
  const read = usePlan(projectId, api);
  const mod = useModule(projectId);
  const sheet = useSectionSheet();
  const [dialog, setDialog] = useState(false);
  const [notice, setNotice] = useState('');
  const [view, setView] = useState('chart');
  return (
    <PlanFrame read={read} testId="uof-allocation">
      {(plan) => {
        const base = baseOf(plan);
        const rows = sectionRows(base, base?.hires?.state === 'ok' ? base.hires.items : null);
        const mercury = mod.data?.parts?.mercury;
        const actual = planVsActual(base, mercury, 3);
        const over = rows.filter((r) => r.overBudget);
        return (
          <>
            {notice ? <p role="status" className="m-0 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300" data-testid="uof-notice">{notice}</p> : null}
            <div className="grid gap-3 md:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-3 md:col-span-2">
                <Card title="The split" meta={<ChartToggle id="uof-split" view={view} onChange={setView} />} testId="uof-split-card">
                  {view === 'chart' ? <StackBar rows={rows} currency={base?.currency} testId="uof-split-stack" /> : (
                    <table className="w-full border-collapse text-left text-[12.5px]" data-testid="uof-split-table">
                      <tbody>{rows.map((r) => <tr key={r.key}><td className="px-2 py-1">{r.label}</td><td className={`px-2 py-1 ${MONO}`}>{r.share != null ? `${r.share}%` : NOT_RECORDED}</td><td className={`px-2 py-1 ${MONO}`}>{money(r.amountCents, base?.currency) || NOT_RECORDED}</td></tr>)}</tbody>
                    </table>
                  )}
                </Card>
                {phone ? (
                  <Card title="Sections" testId="uof-section-list">
                    <ul className="m-0 flex list-none flex-col p-0">{rows.map((r) => (
                      <li key={r.key} className="flex items-center gap-2 border-t border-axal-hairline py-2 first:border-0 dark:border-gray-800">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${SECTION_BG[r.key]}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1"><span className="block text-[13px] font-bold text-axal-ink dark:text-gray-100">{r.label}</span>
                          <span className={`${MONO} text-[11.5px] ${MUTED}`}>{r.share != null ? `${r.share}%` : NOT_RECORDED} · {money(r.amountCents, base?.currency) || NOT_RECORDED} · {money(r.monthlyCents, base?.currency) ? `${money(r.monthlyCents, base?.currency)} a month` : 'a month Not recorded'}</span></span>
                        <Link to={sheet.to(r.key)} aria-label={`Open ${r.label}`} className={`${BTN_GHOST} w-11`} data-testid={`uof-open-section-${r.key}`}>›</Link>
                      </li>
                    ))}</ul>
                  </Card>
                ) : (
                  <Card title="Allocation" testId="uof-allocation-table">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[860px] border-collapse text-left text-[12.5px]">
                        <thead><tr>{['Section', 'Share', 'Amount', `Monthly over ${base?.target_runway_months ?? '—'} months`, 'Milestones', 'Hires', 'Hires’ cost against the amount', 'Actual share · last 3 months'].map((h) => (
                          <th key={h} className={`border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800 ${EYEBROW}`}>{h}</th>))}</tr></thead>
                        <tbody>{rows.map((r) => {
                          const a = actual.rows.find((x) => x.key === r.key);
                          return (
                            <tr key={r.key} data-testid="uof-allocation-row">
                              <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800"><Link className={LINK} to={sheet.to(r.key)} data-testid={`uof-open-section-${r.key}`}>{r.label}</Link></td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{r.share != null ? `${r.share}%` : <NotRecorded />}</td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{money(r.amountCents, base?.currency) || <NotRecorded />}</td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{money(r.monthlyCents, base?.currency) || <NotRecorded />}</td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{r.milestones || <span className={MUTED}>None</span>}</td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{r.hires == null ? <span className={MUTED}>Unreadable</span> : r.hires || <span className={MUTED}>None</span>}</td>
                              <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{!r.hires ? <span className={MUTED}>No hires</span>
                                : <span className={r.overBudget ? 'font-bold text-amber-800 dark:text-amber-300' : ''}>{money(r.hireCostCents, base?.currency) || NOT_RECORDED} of {money(r.amountCents, base?.currency) || NOT_RECORDED}<span className={`block text-[11px] ${MUTED}`}>a year</span></span>}</td>
                              <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`} data-testid={`uof-actual-${r.key}`}>{a?.actual != null ? <>{`${a.actual}%`}<span className={`block text-[11px] ${MUTED}`}>⇄ Connector · Mercury</span></> : <span className={MUTED}>{planViewer(plan)?.mercury === false ? 'Founder only' : NOT_RECORDED}</span>}</td>
                            </tr>
                          );
                        })}</tbody>
                      </table>
                    </div>
                    <p className={`m-0 text-[11.5px] ${MUTED}`}>Actual share reads Mercury for the last 3 months, from the categories you mapped. A measured 0% means nothing was spent from it. A row opens its section.</p>
                  </Card>
                )}
                {over.map((r) => (
                  <BlockError key={r.key} tone="amber" testId={`uof-over-${r.key}`}
                    text={`${r.label}: hires cost ${money(r.hireCostCents, base?.currency)} a year; this section has ${money(r.amountCents, base?.currency)}. The split still saves; the warning stays until the hires fit.`} />
                ))}
              </div>
              <Card title="Edit split" testId="uof-edit-card">
                <p className={`m-0 text-[12.5px] ${MUTED}`}>Change the raise, the five shares and your target runway in one dialog. The deck’s Ask slide is marked out of sync when you save.</p>
                <div className="flex items-center justify-between text-[12.5px]"><span>Your target runway</span><span className={MONO}>{base?.target_runway_months ? `${base.target_runway_months} months` : NOT_RECORDED}</span></div>
                {planViewer(plan)?.can_write ? <button type="button" className={BTN_GHOST} onClick={() => setDialog(true)} data-testid="uof-edit-split-open">Edit split</button> : null}
              </Card>
            </div>
            {dialog ? <EditSplitDialog projectId={projectId} base={base} viewer={planViewer(plan)} api={api} onClose={() => setDialog(false)} onSaved={(t) => { setDialog(false); setNotice(t); read.reload(); }} /> : null}
            <SectionSheetHost plan={plan} projectId={projectId} sheet={sheet} api={api} onSaved={(t) => { setNotice(t); read.reload(); }} />
          </>
        );
      }}
    </PlanFrame>
  );
}

/** A milestone's state as the table draws it. */
function msStatePill(st) {
  return <Pill tone={st === 'Funded' ? 'green' : st === 'At risk' ? 'amber' : 'dashed'}>{st === 'Funded' ? '✓ Funded' : st === 'At risk' ? '! At risk' : st === 'Not costed' ? '○ Not costed' : st}</Pill>;
}

/**
 * D5075 part 3 (#5075): on a phone each milestone is a card, the table's columns in its order:
 * the milestone, then Section, By, Cost, State and Source; Edit is a 44px button. The table stays behind View table.
 */
export function MilestoneCards({ ms, states, base, canWrite, onEdit }) {
  return (
    <PhoneCardList label="Milestones" testId="uof-ms-cards" cards={ms.map((m) => {
      const st = states.get(String(m.id)) || (m.cost_cents == null ? 'Not costed' : NOT_RECORDED);
      return {
        key: m.id,
        title: m.label,
        lines: [
          ['Section', sectionOf(m.category_key)?.short || NOT_RECORDED],
          ['By', m.due_on || <NotRecorded />, { mono: true }],
          ['Cost', m.cost_cents == null ? <Pill tone="dashed">○ Not costed</Pill> : money(m.cost_cents, base.currency), { mono: true }],
          ['State', msStatePill(st)],
          ['Source', <Source source={m.source} />, { wide: true }],
        ],
        actions: canWrite ? <button type="button" className={BTN_GHOST} onClick={() => onEdit(m)} aria-label={`Edit ${m.label}`} data-testid="uof-ms-card-edit">Edit</button> : null,
      };
    })} />
  );
}

/**
 * D5075 part 3 (#5075): on a phone each planned hire is a card: the role, then Section (a link to its sheet),
 * From, Cost a year and A month, in the table's order; Edit is a 44px button.
 */
export function HireCards({ hires, sheetTo, canWrite, onEdit }) {
  return (
    <PhoneCardList label="Hires" testId="uof-hire-cards" cards={hires.map((h) => ({
      key: h.id,
      title: h.role || NOT_RECORDED,
      lines: [
        ['Section', sectionOf(h.category_key) ? <Link className={`${LINK} inline-flex min-h-[44px] items-center`} to={sheetTo(h.category_key)}>{sectionOf(h.category_key).short}</Link> : NOT_RECORDED],
        ['From', h.start_month || <NotRecorded />, { mono: true }],
        ['Cost a year', money(h.annual_cents, h.currency) || <NotRecorded />, { mono: true }],
        ['A month', typeof h.annual_cents === 'number' ? money(Math.round(h.annual_cents / 12), h.currency) : <NotRecorded />, { mono: true }],
      ],
      actions: canWrite ? <button type="button" className={BTN_GHOST} onClick={() => onEdit(h)} aria-label={`Edit ${h.role || 'hire'}`} data-testid="uof-hire-card-edit">Edit</button> : null,
    }))} />
  );
}

/** Milestones and hires (UF5, UF6): the summary, payroll from planned hires, and both tables. */
function Milestones({ projectId, search, api }) {
  const read = usePlan(projectId, api);
  const phone = usePhoneWidth();
  const [q, setQ] = useState('');
  const [section, setSection] = useState('');
  const [adding, setAdding] = useState(false);
  const [addingHire, setAddingHire] = useState(false);
  const [editingHire, setEditingHire] = useState(null);
  const [editingMs, setEditingMs] = useState(null);
  const sheet = useSectionSheet();
  const [notice, setNotice] = useState('');
  return (
    <PlanFrame read={read} testId="uof-milestones">
      {(plan) => {
        const base = baseOf(plan);
        const model = base?.model;
        const states = new Map((model?.milestones?.value || []).map((m) => [String(m.id), m.state]));
        const ms = (base?.milestones || [])
          .filter((m) => (!section || m.category_key === section) && (!q.trim() || String(m.label).toLowerCase().includes(q.trim().toLowerCase())))
          .sort((a, b) => String(a.due_on || '9999').localeCompare(String(b.due_on || '9999')));
        const hiresOk = base?.hires?.state === 'ok';
        const hires = hiresOk ? base.hires.items.filter((h) => !section || h.category_key === section) : [];
        const out = model?.cashOut?.value;
        const outMonth = out?.withinHorizon && model?.cashPath?.value ? model.cashPath.value[Math.min(model.cashPath.value.length - 1, Math.ceil(out.months))]?.month : null;
        // Payroll a month: the model's per-section payroll, summed; each change is one step.
        const payroll = model?.sections?.every((s) => Array.isArray(s.payroll?.value)) && model.burn?.value
          ? model.burn.value.map((b, i) => ({ month: b.month, cents: model.sections.reduce((a, s) => a + s.payroll.value[i], 0) })) : null;
        const steps = payroll ? payroll.filter((p, i) => i === 0 || p.cents !== payroll[i - 1].cents) : null;
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2" data-testid="uof-ms-summary">
              <span className={`${MONO} text-[12.5px] text-axal-ink dark:text-gray-100`}>{(base?.milestones || []).length} milestones · {hiresOk ? base.hires.items.length : '—'} hires · {outMonth ? `cash out ${outMonth}` : 'cash out not modelled'}</span>
              {planViewer(plan)?.can_write ? (
                <span className="flex flex-wrap gap-2 max-md:w-full max-md:[&>*]:flex-1">
                  <button type="button" className={BTN} onClick={() => setAdding(true)} data-testid="uof-add-milestone-open">Add milestone</button>
                  {hiresOk ? <button type="button" className={BTN_GHOST} onClick={() => setAddingHire(true)} data-testid="uof-add-hire-open">Add a hire</button> : null}
                </span>
              ) : null}
            </div>
            {notice ? <p role="status" className="m-0 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300" data-testid="uof-notice">{notice}</p> : null}
            <Card title="Payroll from planned hires" meta={<Source source="Modelled" />} testId="uof-payroll">
              {steps ? (
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">{steps.map((s) => <li key={s.month} className="flex justify-between"><span className={MONO}>From {s.month}</span><span className={MONO}>{money(s.cents, base.currency)} a month</span></li>)}</ul>
              ) : <NotRecorded reason={model?.burn?.reason || 'Planned payroll is Not recorded.'} />}
            </Card>
            <div className="flex flex-wrap items-center gap-2">
              <input type="search" className={`${FIELD} max-w-xs`} placeholder="Search milestones" aria-label="Search milestones" value={q} onChange={(e) => setQ(e.target.value)} data-testid="uof-ms-search" />
              <select className={`${FIELD} w-auto`} value={section} onChange={(e) => setSection(e.target.value)} aria-label="Section" data-testid="uof-ms-section">
                <option value="">Section: any</option>{SECTIONS.map((s) => <option key={s.key} value={s.key}>{s.short}</option>)}
              </select>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <Card title="Milestones" testId="uof-ms-table">
                {ms.length === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-ms-none">{(base?.milestones || []).length ? 'No milestone matches.' : 'No milestones yet.'}</p> : (
                  <PhoneTableSwitch phone={phone} testId="uof-ms" cards={<MilestoneCards ms={ms} states={states} base={base} canWrite={!!planViewer(plan)?.can_write} onEdit={setEditingMs} />}>
                  <div className="overflow-x-auto"><table className="w-full min-w-[520px] border-collapse text-left text-[12.5px]">
                    <thead><tr>{['Milestone', 'Section', 'By', 'Cost', 'State', 'Source', ...(planViewer(plan)?.can_write ? [''] : [])].map((h) => <th key={h} className={`border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800 ${EYEBROW}`}>{h}</th>)}</tr></thead>
                    <tbody>{ms.map((m) => {
                      const st = states.get(String(m.id)) || (m.cost_cents == null ? 'Not costed' : NOT_RECORDED);
                      return (
                        <tr key={m.id} data-testid="uof-ms-row">
                          <td className="border-b border-axal-hairline px-2 py-1.5 font-bold dark:border-gray-800">{m.label}</td>
                          <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{sectionOf(m.category_key)?.short || NOT_RECORDED}</td>
                          <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{m.due_on || <NotRecorded />}</td>
                          <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{m.cost_cents == null ? <Pill tone="dashed">○ Not costed</Pill> : money(m.cost_cents, base.currency)}</td>
                          <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800"><Pill tone={st === 'Funded' ? 'green' : st === 'At risk' ? 'amber' : 'dashed'}>{st === 'Funded' ? '✓ Funded' : st === 'At risk' ? '! At risk' : st === 'Not costed' ? '○ Not costed' : st}</Pill></td>
                          <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800"><Source source={m.source} /></td>
                          {planViewer(plan)?.can_write ? <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800"><button type="button" className={BTN_GHOST} onClick={() => setEditingMs(m)} aria-label={`Edit ${m.label}`} data-testid="uof-ms-edit-open">Edit</button></td> : null}
                        </tr>
                      );
                    })}</tbody>
                  </table></div>
                  </PhoneTableSwitch>
                )}
              </Card>
              <Card title="Hires" testId="uof-hires-table">
                {!hiresOk ? <BlockError text={base?.hires?.reason || 'Hires could not be read.'} onRetry={read.reload} />
                  : hires.length === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-hires-none">{base.hires.items.length ? 'No hire in this section.' : `No hires planned.${planViewer(plan)?.can_write ? ' Add a hire to plan its payroll.' : ''}`}</p> : (
                    <PhoneTableSwitch phone={phone} testId="uof-hires" cards={<HireCards hires={hires} sheetTo={sheet.to} canWrite={!!planViewer(plan)?.can_write} onEdit={setEditingHire} />}>
                    <div className="overflow-x-auto"><table className="w-full min-w-[440px] border-collapse text-left text-[12.5px]">
                      <thead><tr>{['Role', 'Section', 'From', 'Cost a year', 'A month', ...(planViewer(plan)?.can_write ? [''] : [])].map((h) => <th key={h} className={`border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800 ${EYEBROW}`}>{h}</th>)}</tr></thead>
                      <tbody>{hires.map((h) => (
                        <tr key={h.id} data-testid="uof-hire-row">
                          <td className="border-b border-axal-hairline px-2 py-1.5 font-bold dark:border-gray-800">{h.role || NOT_RECORDED}</td>
                          <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800">{sectionOf(h.category_key) ? <Link className={LINK} to={sheet.to(h.category_key)}>{sectionOf(h.category_key).short}</Link> : NOT_RECORDED}</td>
                          <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{h.start_month || <NotRecorded />}</td>
                          <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{money(h.annual_cents, h.currency) || <NotRecorded />}</td>
                          <td className={`border-b border-axal-hairline px-2 py-1.5 ${MONO} dark:border-gray-800`}>{typeof h.annual_cents === 'number' ? money(Math.round(h.annual_cents / 12), h.currency) : <NotRecorded />}</td>
                          {planViewer(plan)?.can_write ? <td className="border-b border-axal-hairline px-2 py-1.5 dark:border-gray-800"><button type="button" className={BTN_GHOST} onClick={() => setEditingHire(h)} data-testid="uof-hire-edit-open">Edit</button></td> : null}
                        </tr>
                      ))}</tbody>
                    </table></div>
                    </PhoneTableSwitch>
                  )}
              </Card>
            </div>
            {editingHire ? <EditHireDialog key={editingHire.id} projectId={projectId} hire={editingHire} api={api} onClose={() => setEditingHire(null)} onSaved={(t) => { setEditingHire(null); setNotice(t); read.reload(); }} /> : null}
            {editingMs ? <EditMilestoneDialog key={editingMs.id} projectId={projectId} milestone={editingMs} revision={base?.revision} currency={base?.currency} api={api} onClose={() => setEditingMs(null)} onSaved={(t) => { setEditingMs(null); setNotice(t); read.reload(); }} /> : null}
            {adding ? <AddMilestoneDialog projectId={projectId} revision={base?.revision} api={api} onClose={() => setAdding(false)} onSaved={(t) => { setAdding(false); setNotice(t); read.reload(); }} /> : null}
            {addingHire ? <AddHireDialog projectId={projectId} section={section || 'product'} currency={base?.currency} api={api} onClose={() => setAddingHire(false)} onSaved={(t) => { setAddingHire(false); setNotice(t); read.reload(); }} /> : null}
            <SectionSheetHost plan={plan} projectId={projectId} sheet={sheet} api={api} onSaved={(t) => { setNotice(t); read.reload(); }} />
          </>
        );
      }}
    </PlanFrame>
  );
}

/** Runway (UF7): runway today from its most direct source, the cash path, planned burn and runway after the raise. */
function Runway({ projectId, search, api }) {
  const read = usePlan(projectId, api);
  const [view, setView] = useState('chart');
  return (
    <PlanFrame read={read} testId="uof-runway">
      {(plan) => {
        const base = baseOf(plan);
        const today = runwayTodayView(plan.runway_today, planViewer(plan));
        const after = afterRaiseView(base);
        const others = runwayCandidates(plan.runway_today, plan.forecast);
        const burn = base?.model?.burn?.value;
        const perSection = base?.model?.sections?.every((s) => Array.isArray(s.spend?.value)) ? base.model.sections : null;
        const avg = burn?.length ? Math.round(burn.reduce((a, b) => a + b.spendCents, 0) / burn.length) : null;
        return (
          <>
            <div className="grid gap-3 lg:grid-cols-3">
              <Card testId="uof-runway-today">
                <span className={EYEBROW}>Runway today</span>
                {today.value ? <span className={today.state === 'founder_only' ? `text-[15px] ${MUTED}` : `${MONO} text-[32px] font-extrabold text-axal-ink dark:text-gray-100`} data-testid="uof-runway-today-value">{today.value}</span>
                  : <NotRecorded reason={today.sub} testId="uof-runway-today-none" />}
                {today.value && today.state !== 'founder_only' ? <><Pill tone="violet">{today.sub}</Pill>{today.cash && today.burn ? <p className={`m-0 text-[12.5px] ${MUTED}`}>Cash {today.cash} at {today.burn} net burn a month.</p> : null}</> : today.value ? <p className={`m-0 text-[12px] ${MUTED}`}>{today.sub}</p> : null}
                {others.length ? (
                  <div className="flex flex-col gap-1.5 border-t border-axal-hairline pt-2 dark:border-gray-800" data-testid="uof-runway-others">
                    <span className={EYEBROW}>Other runways we found</span>
                    {others.map((o) => (
                      <div key={o.key} className="flex flex-wrap items-center justify-between gap-1 text-[12.5px]" data-testid={`uof-runway-other-${o.forecast ? 'forecast' : o.key}`}>
                        <span className="text-axal-ink dark:text-gray-100">{o.label}{o.value ? ` · ${o.value}` : ''}<span className={`block text-[11px] ${MUTED}`}>{o.source}{o.reason ? ` · ${o.reason}` : ''}</span></span>
                        {o.used ? <Pill tone="green">✓ Used</Pill> : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                <p className={`m-0 text-[11.5px] ${MUTED}`}>Runway today uses the most direct source. A forecast is a model you set and is never runway today.</p>
              </Card>
              <div className="lg:col-span-2"><CashCard base={base} title="Cash path" testId="uof-cash-path" /></div>
            </div>
            <div className="grid gap-3 lg:grid-cols-3">
              <Card title="Planned burn" className="lg:col-span-2" meta={<span className="flex items-center gap-2"><Source source="Modelled" />{burn ? <ChartToggle id="uof-burn" view={view} onChange={setView} /> : null}</span>} testId="uof-burn">
                {!burn ? <NotRecorded reason={base?.model?.burn?.reason} />
                  : view === 'table' ? (
                    <div className="max-h-64 overflow-auto"><table className="w-full border-collapse text-left text-[12px]" data-testid="uof-burn-table">
                      <thead><tr><th className={`px-2 py-1 ${EYEBROW}`}>Month</th>{SECTIONS.map((s) => <th key={s.key} className={`px-2 py-1 ${EYEBROW}`}>{s.short}</th>)}<th className={`px-2 py-1 ${EYEBROW}`}>Total</th></tr></thead>
                      <tbody>{burn.map((b, i) => <tr key={b.month}><td className={`px-2 py-1 ${MONO}`}>{b.month}</td>{SECTIONS.map((s) => <td key={s.key} className={`px-2 py-1 ${MONO}`}>{perSection ? money(perSection.find((x) => x.key === s.key).spend.value[i], base.currency) : '—'}</td>)}<td className={`px-2 py-1 ${MONO}`}>{money(b.spendCents, base.currency)}</td></tr>)}</tbody>
                    </table></div>
                  ) : (
                    <Columns testId="uof-burn-chart" label={`Planned burn by month from ${burn[0].month}, averaging ${money(avg, base.currency)} a month.`} format={(v) => money(v, base.currency)}
                      groups={burn.slice(0, 12).map((b) => ({ key: b.month, label: b.month.slice(2), values: [{ key: 'total', value: b.spendCents, fill: 'bg-violet-600 dark:bg-violet-400' }] }))} />
                  )}
                {burn ? <p className={`m-0 text-[11.5px] ${MUTED}`}>Planned burn averages {money(avg, base.currency)} a month. {today.burn ? `Net burn today is ${today.burn} (${today.sub?.replace(/^\S+ /, '')}).` : 'Net burn today is Not recorded.'}</p> : null}
              </Card>
              <Card testId="uof-after">
                <span className={EYEBROW}>Runway after the raise</span>
                {after.value ? <span className={`${MONO} text-[32px] font-extrabold text-axal-ink dark:text-gray-100`} data-testid="uof-after-value">{after.value}</span> : <NotRecorded reason={after.sub} />}
                <Source source="Modelled" />
                {after.value && base?.target_runway_months && after.relation === 'exact' ? (
                  <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-after-line">At planned burn the raise lasts {monthsText(Math.abs(after.months - base.target_runway_months))} {after.months >= base.target_runway_months ? 'past' : 'short of'} your target.</p>
                ) : null}
                <div className="flex justify-between text-[12.5px]"><span>Your target</span><span className={MONO}>{base?.target_runway_months ? `${base.target_runway_months} months` : NOT_RECORDED}</span></div>
                <div className="flex justify-between text-[12.5px]"><span>Planned burn</span><span className={MONO}>{avg != null ? `${money(avg, base.currency)} a month` : NOT_RECORDED}</span></div>
                <p className={`m-0 text-[12px] ${MUTED}`}>{FORECAST_LINE} <Link className={LINK} to={forecastHref(search)} data-testid="uof-forecast-link">Forecast ›</Link></p>
              </Card>
            </div>
          </>
        );
      }}
    </PlanFrame>
  );
}

/** Plan vs actual (UF12): planned share against Mercury's actual share, and the categories with their mapping. */
function Actuals({ projectId, api }) {
  const read = usePlan(projectId, api);
  const mod = useModule(projectId);
  const [months, setMonths] = useState(3);
  return (
    <PlanFrame read={read} testId="uof-actuals">
      {(plan) => {
        const base = baseOf(plan);
        const mercury = mod.data?.parts?.mercury;
        if (planViewer(plan)?.mercury === false) {
          return <Card testId="uof-actuals-founder-only"><p className={`m-0 text-[12.5px] ${MUTED}`}>Actual spend comes from the founder’s own Mercury. It is visible to the founder only.</p></Card>;
        }
        if (mod.status === 'loading' && !mod.data) return <Skeleton lines={4} testId="uof-actuals-reading" />;
        if (mod.status === 'unreadable' || mercury?.state === 'unreadable') return <BlockError text="Mercury’s spend could not be read. This is not a claim that nothing was spent." onRetry={mod.reload} testId="uof-actuals-unreadable" />;
        if (!mercury || !Array.isArray(mercury.categories)) {
          return (
            <div className="flex flex-col gap-3" data-testid="uof-actuals-none">
              <Card title="Planned and actual share, by section"><NotRecorded reason="No spend is connected." /></Card>
              <Card>
                <h3 className={H3}>Connect Mercury to see actual spend.</h3>
                <p className={`m-0 text-[12.5px] ${MUTED}`}>Actuals are visible to you only.</p>
                <Link className={`${BTN} w-fit no-underline`} to="/account/connectors/mercury" data-testid="uof-connect-mercury">Connect Mercury</Link>
              </Card>
            </div>
          );
        }
        const pva = planVsActual(base, mercury, months);
        return (
          <>
            <div className="flex flex-wrap items-center gap-2"><span className={EYEBROW}>Window</span>
              <span className="inline-flex rounded-lg border border-axal-hairline p-0.5 text-[12px] font-semibold dark:border-gray-700" role="group" aria-label="Window">
                {[3, 6, 12].map((m) => <button key={m} type="button" aria-pressed={months === m} onClick={() => setMonths(m)} data-testid={`uof-window-${m}`}
                  className={`rounded-md px-2.5 py-1 max-md:min-h-[40px] ${months === m ? 'bg-violet-50 text-axal-ink dark:bg-violet-950 dark:text-gray-100' : MUTED}`}>{m} months</button>)}
              </span>
            </div>
            <Card title="Planned and actual share, by section" meta={<Pill tone="violet">{`⇄ Connector · Mercury${dayText(pva.asOf) ? `, as of ${dayText(pva.asOf)}` : ''}`}</Pill>} testId="uof-pva">
              {mercury.sections === null ? <NotRecorded reason="No Mercury category is mapped to a section yet. Map one below." testId="uof-pva-unmapped" /> : (
                <>
                  <Columns testId="uof-pva-chart" label={`Planned against actual share of spend by section, over the last ${months} months.`} format={(v) => `${v}%`}
                    groups={pva.rows.map((r) => ({ key: r.key, label: r.short, values: [
                      { key: 'planned', value: r.planned, fill: SECTION_BG[r.key] },
                      { key: 'actual', value: r.actual, fill: 'bg-sky-500 dark:bg-sky-400' },
                    ] }))} />
                  <table className="w-full border-collapse text-left text-[12.5px]" data-testid="uof-pva-table">
                    <thead><tr>{['Section', 'Planned share', 'Actual share', 'Spent'].map((h) => <th key={h} className={`border-b border-axal-hairline px-2 py-1 dark:border-gray-800 ${EYEBROW}`}>{h}</th>)}</tr></thead>
                    <tbody>{pva.rows.map((r) => (
                      <tr key={r.key} data-testid={`uof-pva-${r.key}`}><td className="px-2 py-1">{r.label}</td><td className={`px-2 py-1 ${MONO}`}>{r.planned != null ? `${r.planned}%` : NOT_RECORDED}</td>
                        <td className={`px-2 py-1 ${MONO}`}>{r.actual != null ? `${r.actual}%` : NOT_RECORDED}</td><td className={`px-2 py-1 ${MONO}`}>{money(r.actualCents) || NOT_RECORDED}</td></tr>
                    ))}</tbody>
                  </table>
                  <p className={`m-0 text-[11.5px] ${MUTED}`}>Mapped {money(pva.spentCents) || NOT_RECORDED} · Unmapped {money(pva.unmappedCents) || NOT_RECORDED}. A measured 0% means nothing was spent from it. A suggestion changes nothing until you accept it.</p>
                </>
              )}
            </Card>
            <MercuryRaiseFeed slug={SLUG} part={mercury} projectId={projectId} reload={mod.reload} />
          </>
        );
      }}
    </PlanFrame>
  );
}

/** History (UF15): every save with who made it; an admin's change carries an Admin tag. */
function History({ projectId, api }) {
  const [page, setPage] = useState(1);
  const read = useRead(() => api.history(projectId, page), projectId ? `history:${projectId}:${page}` : null);
  const [q, setQ] = useState('');
  const rows = useMemo(() => historyRows(read.data?.items).filter((r) => !q.trim() || r.text.toLowerCase().includes(q.trim().toLowerCase())), [read.data, q]);
  if (read.status === 'loading' && !read.data) return <Skeleton lines={5} testId="uof-history-loading" />;
  if (read.status === 'unreadable') return <BlockError text="The plan’s history could not be read. This is not a claim that nothing changed." onRetry={read.reload} testId="uof-history-unreadable" />;
  const total = read.data?.total ?? 0;
  const size = read.data?.page_size ?? 20;
  return (
    <Card title="History" testId="uof-history">
      <input type="search" className={`${FIELD} max-w-xs`} placeholder="Search changes" aria-label="Search changes" value={q} onChange={(e) => setQ(e.target.value)} data-testid="uof-history-search" />
      {total === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="uof-history-none">No change is recorded for this plan yet.</p> : (
        <ul className="m-0 flex list-none flex-col p-0">{rows.map((r) => (
          <li key={r.id} className="flex items-start gap-2.5 border-t border-axal-hairline py-2 first:border-0 dark:border-gray-800" data-testid="uof-history-row">
            <span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold ${r.admin ? 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200' : 'bg-violet-50 text-axal-violet dark:bg-violet-950 dark:text-violet-300'}`}>{initials(r.who)}</span>
            <span className="min-w-0 flex-1"><span className="block text-[12.5px] text-axal-ink dark:text-gray-100">{r.text}</span>
              <span className={`${MONO} text-[11px] ${MUTED}`}>{r.who}{r.admin ? ' · studio admin' : ''} · {r.at || 'Date not recorded'}</span></span>
            <span className="flex flex-wrap gap-1"><Pill>{r.kind}</Pill>{r.admin ? <Pill tone="neutral" testId="uof-history-admin">◉ Admin</Pill> : null}</span>
          </li>
        ))}</ul>
      )}
      {total > size ? (
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className={`${MONO} ${MUTED}`} data-testid="uof-history-range">{(page - 1) * size + 1}–{Math.min(total, page * size)} of {total}</span>
          <span className="flex gap-2">
            <button type="button" className={BTN_GHOST} disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Previous</button>
            <button type="button" className={BTN_GHOST} disabled={page * size >= total} onClick={() => setPage(page + 1)} data-testid="uof-history-next">Next page ›</button>
          </span>
        </div>
      ) : null}
    </Card>
  );
}

/** A page under a tab (D1178): its phone bar's title. */
const SUB_TITLE = { forecast: 'Forecast', compare: 'Scenarios compared' };

export function UseOfFundsTabPage({ tab, sub = null, projectId, projectStatus = 'ready', onRetryProject, search = '', cards, action, phone = false, api = useOfFundsApi }) {
  const here = TABS.find((t) => t.id === tab) || TABS[0];
  let body;
  // No venture means no read is made: say the venture list failed, never a skeleton.
  if (projectStatus === 'unreadable') body = <Unreadable what="Your ventures" claim="This is not a claim that you have none." onRetry={onRetryProject} />;
  else if (!projectId) body = <div className="h-24 animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" data-testid="uof-loading" />;
  else if (tab === 'allocation') body = <Allocation projectId={projectId} search={search} api={api} phone={phone} />;
  else if (tab === 'milestones') body = <Milestones projectId={projectId} search={search} api={api} />;
  else if (tab === 'runway' && sub === 'forecast') body = <><RunwayForecast projectId={projectId} search={search} /><Forecast projectId={projectId} search={search} api={api} /></>;
  else if (tab === 'runway') body = <Runway projectId={projectId} search={search} api={api} />;
  else if (tab === 'scenarios' && sub === 'compare') body = <><RunwayCompared projectId={projectId} search={search} /><Compare projectId={projectId} search={search} api={api} /></>;
  else if (tab === 'scenarios') body = <Scenarios projectId={projectId} search={search} api={api} />;
  else if (tab === 'actuals') body = <Actuals projectId={projectId} api={api} />;
  else body = <History projectId={projectId} api={api} />;
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid={sub ? `uof-${sub}-page` : `uof-${tab}-page`}>
      {phone
        ? <CycleBar
            back={sub ? { label: here.label, to: tabHref(here, search) } : { label: TITLE, to: `${HOME_PATH}${tabSearch(search)}` }}
            title={SUB_TITLE[sub] || here.label}
            eadwynLabel={`Raise · ${TITLE}`}
          />
        : <CycleHeader cycle="raise" cards={cards} active={SLUG} action={action} title={TITLE} sub={LINE} search={tabSearch(search)} />}
      <UseOfFundsTabBar active={tab} search={search} />
      {body}
    </div>
  );
}
