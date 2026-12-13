import BuildFacts from './BuildFacts.jsx';
import { Children, useState } from 'react';
import { Link } from 'react-router-dom';
import { EadwynButton, PhoneBar, PhoneRows, Unreadable } from '../../ui';
import { CardBody, GrowSubsections } from './CycleOverview';
import { growTabCounts } from './growOverviewModel.js';
import { recordHref, recordId, rowLinks } from './recordModel.js';
import { cardView, cellView, cycleOf, isPlainClick, optionLabel, recordsCount, safeHref } from './cycleModel';
import { verdictInterviewLine } from './validatePhone.js';
import { phoneStateRow } from './BuildStates.jsx';
import { dominantAdd, fewCountLabel, moduleStage, progressiveFor } from './progressiveList.js';
import { ExportButton, Sources } from './CycleModulePage.jsx';
import { openAskPanel, useAskPanel } from '../../ui/eadwynPanel.js';
import { asksCountLabel } from './buildEadwyn.js';
import { buildOutcome } from './buildNav.js';
import { GrowReportingLink } from './GrowRelated.jsx';

/**
 * D703 (#1665) — a module as a pushed page on a phone (CMM:40, CO:259-261),
 * taking `CycleModulePage`'s props:
 *   · `CycleBar`: "‹ <Cycle>", the module, the card's caption, and the page's
 *     Eadwyn button labelled "<Cycle> · <Module>";
 *   · "One next thing": the card's `next`, else the Add label, with the
 *     module's own Add as a 52px CTA (none when the module has no Add);
 *   · the chart, "<Module> · at a glance" with its range, in #1655's wrapper
 *     (480px, scrolling sideways in the cycle column);
 *   · the table's search, filters and sort, then one group "<records> ·
 *     <count>": each row's first cell as its title, the second as its
 *     description and the first toned cell as its pill. A row opens its record
 *     exactly when the desktop table links it (`rowLinks`), else its Edit;
 *     any other row is plain;
 *   · paging, the module's tool links as handed, then `children`.
 * `CycleRoute` renders it below 1024px on a module route, in place of
 * `CycleModulePage`, with the same props (#1665's PR 2c).
 */

/** The cycle body's gutter below `lg` (`CycleRoute`'s `cycle-route-body`): an action page draws it itself. */
export const PHONE_GUTTER = 'px-[22px] pt-[14px] pb-[18px]';

/**
 * #1661's `PhoneBar`, lifted out of the body's gutter and kept at the top of
 * the scroll area (CO:24-25), with the body's 14px under it.
 */
export function CycleBar({ back, title, sub, eadwynLabel, more }) {
  return (
    <div className="sticky top-0 z-10 -mx-[22px] -mt-[14px] mb-[14px]" data-testid="cycle-bar">
      <PhoneBar back={back} title={title} sub={sub} eadwynLabel={eadwynLabel}
        action={more ? <div className="flex shrink-0 items-center gap-2">{more}{eadwynLabel && <EadwynButton label={eadwynLabel} />}</div> : undefined} />
    </div>
  );
}

/** A record cell's tone as a `ui/Pill` tone. */
const PILL_TONE = { v1: 'info', v2: 'info', v3: 'info', ok: 'ok', warn: 'warn', bad: 'danger', grey: 'neutral', muted: 'neutral' };
const CONTROL = 'rounded-full border border-gray-200 bg-white px-[11px] py-[5px] text-[12px] font-semibold text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';

/** One table row as a phone row: the first cell, the second, and the first toned cell as its pill. */
export function phoneRow(cols, row) {
  const cells = cols.map((c) => cellView(row?.cells?.[c.key]));
  const title = cells[0] ? cells[0].text : 'Not recorded';
  const second = cells[1];
  const toned = cells.find((v) => !v.nr && v.tone);
  const target = row?.cells?.target;
  const comparison = row?.cells?.vs_target;
  const targetLine = target?.separateLink === true ? `Target: ${cellView(target).text}${typeof comparison === 'string' ? ` · ${comparison}` : ''}` : null;
  return {
    title,
    // #6006: the title cell's first note (a theme's rank reason) follows the second cell on a phone.
    description: [second?.text, cells[0]?.note?.[0], targetLine].filter(Boolean).join(' · ') || undefined,
    pill: toned ? { label: toned.text, tone: PILL_TONE[toned.tone] || 'neutral' } : undefined,
  };
}

/** The Add the desktop page would draw first: `add` as handed, else the read's own. */
function firstAdd(add, records) {
  const list = Array.isArray(add) ? add : [add || records?.add].filter(Boolean);
  return list.find((a) => a?.text && (a.onClick || safeHref(a.href))) || null;
}

/**
 * D5077 (#5077, BD24 A): Ask, folded, on a phone module with nothing recorded yet: one row naming how
 * many asks this module has. It opens the one Ask panel (a bottom sheet here), whose chips lead with
 * them; no model, price or allowance is drawn inline. Nothing where Ask does not serve the viewer.
 */
export function PhoneAskEntryView({ asks, available, onOpen }) {
  const n = Array.isArray(asks) ? asks.filter((a) => typeof a === 'string' && a.trim()).length : 0;
  if (!available || n === 0 || typeof onOpen !== 'function') return null;
  return (
    <button type="button" onClick={onOpen} data-testid="phone-module-ask"
      className="mt-[18px] flex min-h-[52px] w-full items-center gap-3 rounded-[14px] border border-gray-200 bg-white px-4 text-left dark:border-gray-800 dark:bg-gray-900">
      <span className="flex min-w-0 flex-1 flex-col">
        <b className="text-[14px] text-gray-900 dark:text-gray-100">Ask Eadwyn</b>
        <span className="text-[12.5px] text-gray-600 dark:text-gray-400">{asksCountLabel(asks)}</span>
      </span>
      <span aria-hidden="true" className="text-[18px] text-gray-500 dark:text-gray-400">›</span>
    </button>
  );
}

function PhoneAskEntry({ asks }) {
  const ask = useAskPanel();
  return <PhoneAskEntryView asks={asks} available={ask.available} onOpen={() => openAskPanel()} />;
}

/** #6865: a page's own header action on a phone, a 44px target (Link, or a button when it opens in place). */
function OwnAction({ action }) {
  const className = 'inline-flex min-h-[44px] items-center rounded-[9px] bg-axal-violet px-3.5 text-[13px] font-bold text-white hover:bg-axal-violet-deep dark:bg-violet-600 dark:hover:bg-violet-500';
  if (action.onClick) return <button type="button" className={className} onClick={action.onClick} disabled={!!action.disabled} data-testid="phone-module-action">{action.label}</button>;
  const href = safeHref(action.href);
  if (!href) return null;
  return <Link to={href} className={className} data-testid="phone-module-action" aria-haspopup={action.onOpen ? 'dialog' : undefined}
    onClick={action.onOpen ? (e) => { if (isPlainClick(e)) { e.preventDefault(); action.onOpen(); } } : undefined}>{action.label}</Link>;
}

function Cta({ add }) {
  const className = 'mt-6 flex min-h-[52px] w-full items-center justify-center rounded-[14px] bg-violet-700 px-4 text-[15px] font-bold text-white hover:bg-violet-800 dark:bg-violet-600 dark:hover:bg-violet-500';
  if (add.onClick) return <button type="button" onClick={add.onClick} className={className} data-testid="phone-module-cta">{add.text}</button>;
  return <Link to={safeHref(add.href)} state={add.state} className={className} data-testid="phone-module-cta"
    onClick={add.onOpen ? (e) => { if (isPlainClick(e)) { e.preventDefault(); add.onOpen(); } } : undefined}>{add.text}</Link>;
}

export default function PhoneModulePage({
  cycle, slug, moduleName, data, status = data ? 'ready' : 'loading', message = '', onRetry,
  records, recordsStatus, recordsMessage, query = {}, onQuery, onRetryRecords, add, rowAction, tool, tools = [], children, search = '', subnav = null, more = null, aboveRecords = null, header = undefined, showRecords = true, onExport = undefined,
  // D6031: a module's own phone row (Prototype / MVP's carries Due, Test, Built and Tested); `phoneRow` by default.
  phoneRow: rowOf = phoneRow,
  showAboveRecordsWhenEmpty = false,
  // D5077 (#5077): the Sources region's parts and its action, and the module's Eadwyn asks (BD24 A).
  sources = null, sourcesAction = null, asks = null,
  // D5081 (#5081, RA-14): a tool that owns its page; its `subnav` is the page, as on the desktop (`CycleModulePage`).
  owned = null,
  // D6049 (#6049, RA-16): a module that owns its page (Fundraising readiness) draws `home(...)` in place of
  // One next thing, the chart and the rows, with the bar's line (`sub`) its own; the same props as the desktop page.
  home = null, sub = undefined,
  // #6865 (D6865-p3): the header action a module that owns its page names for itself (Feedback's Add feedback),
  // as the desktop header draws it. A module's generic Add stays the page's own CTA on a phone.
  ownAction = null,
}) {
  const [text, setText] = useState(query.q || '');
  const meta = cycleOf(cycle);
  if (!meta) return null;
  const cycleName = meta.name;
  const card = data?.card || null;
  const view = cardView(card);
  const interviewLine = verdictInterviewLine(data);
  // A refused or unreadable read sends no card, so the cycle's own list names it (never its slug).
  const name = card?.name || data?.module?.name || moduleName || slug;
  const recs = records ?? data?.records;
  const bar = header === undefined ? (
    // D5081 part 4 (#5081): a tool that owns its page says its own line, as the desktop header does, never the
    // caption of the generic card it no longer draws.
    <CycleBar back={{ label: cycleName, to: `/${meta.key}${search}` }} title={name} sub={sub !== undefined ? (sub || undefined) : owned ? owned.sub : (meta.key === 'build' && buildOutcome(slug)) || card?.caption || undefined}
      eadwynLabel={`${cycleName} · ${name}`} />
  ) : header;
  // A module that is also a tool draws its own tabs here (D906: Investor
  // narrative), in every state: each tab has its own read.
  // D4866 (#4866, GR-10, GR-16): a Grow module keeps Reporting, Grow's utility, one tap away on a phone too.
  // #6865 (D6865-p3): a page's own header action (Feedback's Add feedback) leads that row, as on the desktop header.
  const own = ownAction?.label ? <OwnAction action={ownAction} /> : null;
  const utility = meta.key === 'grow' ? <>{own}<GrowReportingLink search={search} /></> : own;
  // #6865 (D6865-p3, GR-29A): Grow's area row (Customers: Pipeline · Accounts · Feedback) on a phone too, as the
  // desktop header draws it; a module in no group draws none.
  const areaRow = meta.key === 'grow' ? <GrowSubsections search={search} active={slug} counts={growTabCounts(slug, data)} /> : null;
  const tabs = (subnav || more || utility || areaRow) ? <div className="mb-[14px] flex min-w-0 flex-col gap-2">{(more || utility) && <div className="flex flex-wrap justify-end gap-2">{utility}{more}</div>}{areaRow}{subnav}</div> : null;

  if (status === 'unreadable') {
    return <div data-testid="phone-module" data-cycle={meta.key} data-module={slug}>{bar}{tabs}
      <Unreadable what={name} claim={message || 'This is not a claim that nothing is recorded.'} onRetry={onRetry} />
    </div>;
  }
  if (status === 'refused') {
    // #1704: the Worker's own sentence (Verdict for a partner), with no chart, no rows and no CTA.
    return <div data-testid="phone-module" data-cycle={meta.key} data-module={slug}>{bar}{tabs}
      <p role="status" className="m-0 rounded-xl border border-gray-200 bg-gray-50 p-4 text-[13px] text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300" data-testid="phone-module-refused">{message}</p>
    </div>;
  }

  if (owned) {
    return <div className="flex min-w-0 flex-col" data-testid="phone-module" data-cycle={meta.key} data-module={slug} data-owned="true">{bar}{tabs}
      {Children.toArray(children).length > 0 && <div className="mt-[18px] flex min-w-0 flex-col gap-3">{children}</div>}
    </div>;
  }

  const rStatus = recordsStatus || (recs ? 'ready' : status);
  // D5076: the same stages as the desktop table (progressiveList.js).
  const progressive = progressiveFor(meta.key, slug);
  const stage = progressive && showRecords && status === 'ready' && rStatus === 'ready' ? moduleStage(recs, query, progressive) : 'many';
  const zero = stage === 'zero';
  // D5077: what the caller handed besides the sources (Eadwyn's bands); a list of nulls and falses is none.
  const hasChildren = Children.toArray(children).length > 0;
  const controls = stage === 'many';
  const addOne = zero ? dominantAdd(add, recs, progressive, (a) => a.onClick || safeHref(a.href)) : firstAdd(add, recs);
  const headline = zero ? progressive.heading : card?.next?.text || addOne?.text || null;
  const cols = Array.isArray(recs?.cols) ? recs.cols : [];
  const rows = Array.isArray(recs?.rows) ? recs.rows : [];
  const filters = Array.isArray(recs?.filters) ? recs.filters : [];
  const sorts = Array.isArray(recs?.sorts) ? recs.sorts : [];
  const count = recordsCount(recs);
  const title = data?.module?.records_title || name;
  const set = (patch) => onQuery?.({ ...query, page: 1, ...patch });
  const searching = !!(query.q || Object.values(query.filter || {}).some(Boolean));
  const toolLinks = [tool, ...tools].flat().filter((item) => safeHref(item?.href)); // D6010: `tool` may be several
  const group = {
    label: `${title} · ${controls ? count.label : fewCountLabel(recs, progressive)}`,
    testid: 'phone-module-records',
    rows: rows.map((r, i) => {
      const base = rowOf(cols, r);
      const href = rowLinks(recs, r) ? recordHref(meta.key, slug, recordId(r), search) : null;
      // D6000 (#6000, VA03m): a `primary` action (Retry on a failed transcription) takes the row's tap ahead of its record.
      const own = typeof rowAction === 'function' ? rowAction(r) : null;
      const act = !href || own?.primary === true ? own : null;
      const tap = act?.text && typeof act.onClick === 'function' ? { onClick: act.onClick } : null;
      return {
        // D4846 part 2 (#6032, BD14m): a row whose pill is a state draws that state's chip, as the desktop cell does.
        key: r.id ?? i, ...phoneStateRow(base), testid: 'phone-module-row',
        // The action's own word stands where the pill was, so the row says what a tap does.
        ...(act?.primary === true && tap ? { ...tap, pill: undefined, value: act.text, description: [base.description, base.pill?.label].filter(Boolean).join(' · ') || undefined }
          : href ? { to: href } : tap || {}),
      };
    }),
  };
  if (typeof home === 'function') {
    const rowHref = (row) => (rowLinks(recs, row) ? recordHref(meta.key, slug, recordId(row), search) : null);
    return (
      <div className="flex min-w-0 flex-col" data-testid="phone-module" data-cycle={meta.key} data-module={slug} data-owned="true">
        {bar}
        {tabs}
        {/* D6038: the same extras as the desktop home; a `drawsTools` home draws the doors itself.
            D5078 (#5078): a home that `placesSources` draws the Sources region itself (Operating systems › Tools). */}
        {home({ card, records: recs, recordsStatus: rStatus, recordsMessage, add, rowHref, onRetry, onRetryRecords: onRetryRecords || onRetry, search, phone: true,
          query, onQuery, rowAction, onExport, tools: toolLinks, phoneRows: group,
          sources: sources ? <Sources phone action={sourcesAction}>{sources}</Sources> : null })}
        {!home.drawsTools && toolLinks.map((item) => (
          <Link key={item.href} to={item.href} className="mt-3 text-[13px] font-bold text-violet-700 hover:underline dark:text-violet-300" data-testid="phone-module-tool">
            {item.label || `Open ${name}`}
          </Link>
        ))}
        {hasChildren && <div className="mt-[18px] flex min-w-0 flex-col gap-3">{children}</div>}
        {sources && !home.placesSources && <Sources phone action={sourcesAction}>{sources}</Sources>}
      </div>
    );
  }


  return (
    <div className="flex min-w-0 flex-col" data-testid="phone-module" data-cycle={meta.key} data-module={slug} data-stage={progressive ? stage : undefined}>
      {bar}
      {tabs}
      {headline && (
        <section data-testid="phone-module-next" aria-labelledby="phone-module-next-title">
          <p className="m-0 flex min-h-[40px] items-center text-[10px] font-extrabold uppercase tracking-[.12em] text-violet-700 dark:text-violet-300">One next thing</p>
          <h2 id="phone-module-next-title" className="m-0 mt-2 text-[29px] font-black leading-[1.15] tracking-[-.032em] text-gray-900 [text-wrap:balance] dark:text-gray-100">{headline}</h2>
          {zero && <p className="m-0 mt-2 text-[14px] leading-relaxed text-gray-700 dark:text-gray-300" data-testid="phone-module-outcome">{progressive.outcome}</p>}
          {addOne && <Cta add={addOne} />}
        </section>
      )}
      <section className={`${headline ? 'mt-[22px]' : ''} min-w-0`.trim()} data-testid="phone-module-chart" data-state={view.state}>
        <div className="mb-2.5 flex items-baseline justify-between gap-2">
          <h2 className="m-0 text-[10px] font-extrabold uppercase tracking-[.12em] text-gray-700 dark:text-gray-300">{name} · at a glance</h2>
          {card?.range && <span className="text-[10.5px] text-gray-600 dark:text-gray-400">{card.range}</span>}
        </div>
        <CardBody card={zero && card?.next ? { ...card, next: null } : card} onRetry={onRetry} search={search} />
        {/* D757 §2.6 (#1928): Verdict's interview evidence since the last decision, writers only. */}
        {interviewLine && <p className="m-0 mt-2.5 text-[13px] font-semibold text-gray-900 dark:text-gray-100" data-testid="verdict-interview-line">{interviewLine}</p>}
      </section>

      <BuildFacts cycle={cycle} slug={slug} data={data} status={status} />
      {/* Partnerships can have a pending proposal before the first partner exists. */}
      {showRecords && aboveRecords && (!zero || showAboveRecordsWhenEmpty) && <div className="mt-[22px]">{aboveRecords}</div>}
      {showRecords && <>{!zero && <>
      {controls && <div className="mt-[22px] flex flex-col gap-2" data-testid="phone-module-controls">
        <form role="search" onSubmit={(e) => { e.preventDefault(); set({ q: text.trim() }); }}>
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} aria-label={`Search ${title}`} placeholder={`Search ${String(title || '').toLowerCase()}…`}
            className="w-full rounded-[10px] border border-gray-200 bg-white px-3 py-2.5 text-[14px] text-gray-900 placeholder:text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
        </form>
        {(filters.length > 0 || sorts.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {filters.map((f) => (
              <select key={f.key} aria-label={f.label} className={CONTROL} value={query.filter?.[f.key] || ''}
                onChange={(e) => set({ filter: { ...(query.filter || {}), [f.key]: e.target.value } })}>
                <option value="">{f.label}: all</option>
                {(f.options || []).map((o) => <option key={o.value} value={o.value}>{optionLabel(o)}</option>)}
              </select>
            ))}
            {sorts.length > 0 && (
              <select aria-label="Sort" className={CONTROL} value={query.sort || sorts[0].key} onChange={(e) => set({ sort: e.target.value })}>
                {sorts.map((s) => <option key={s.key} value={s.key}>Sort: {s.label}</option>)}
              </select>
            )}
          </div>
        )}
      </div>}

      <div className="-mx-[22px] mt-[18px]">
        {rStatus === 'unreadable' && <div className="px-[22px]"><Unreadable what={`The ${String(title || 'records').toLowerCase()}`} claim={recordsMessage || 'This is not a claim that there are none.'} onRetry={onRetryRecords || onRetry} /></div>}
        {rStatus === 'loading' && <div className="flex flex-col gap-2 px-[22px]" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-[56px] rounded bg-gray-100 dark:bg-gray-800" />)}</div>}
        {rStatus === 'ready' && <PhoneRows groups={[group]} />}
        {/* D6124: the table's Export, under its rows as the desktop draws it beside Add. */}
        {rStatus === 'ready' && rows.length > 0 && typeof onExport === 'function' && <div className="mt-2 flex flex-wrap items-center gap-2 px-[22px]"><ExportButton onExport={onExport} className={CONTROL} /></div>}
        {rStatus === 'ready' && rows.length === 0 && (
          <p className="m-0 px-[22px] text-[13px] text-gray-600 dark:text-gray-400" data-testid="phone-module-empty">{searching ? 'Nothing matches this search.' : 'No records yet.'}</p>
        )}
      </div>
      {/* D6043 (#6043): Export from the 'few' stage on, under the list, full width. */}
      {rStatus === 'ready' && count.pages > 1 && (
        <nav aria-label="Pages" className="mt-2 flex items-center justify-between gap-2" data-testid="phone-module-pages">
          <button type="button" className={CONTROL} disabled={count.page <= 1} onClick={() => onQuery?.({ ...query, page: count.page - 1 })} aria-label="Previous page">‹</button>
          <span className="text-[12px] text-gray-600 dark:text-gray-400">Page {count.page} of {count.pages}</span>
          <button type="button" className={CONTROL} disabled={count.page >= count.pages} onClick={() => onQuery?.({ ...query, page: count.page + 1 })} aria-label="Next page">›</button>
        </nav>
      )}
      </>}</>}
      {toolLinks.map((item) => (
        <Link key={item.href} to={item.href} className="mt-3 text-[13px] font-bold text-violet-700 hover:underline dark:text-violet-300" data-testid="phone-module-tool">
          {item.label || `Open ${name}`}
        </Link>
      ))}
      {zero && <PhoneAskEntry asks={asks} />}
      {zero
        ? (hasChildren || sources) && <Sources phone zero action={sourcesAction} drafts={hasChildren} fold={progressive?.fold}>{children}{sources}</Sources>
        : <>
          {hasChildren && <div className="mt-[18px] flex min-w-0 flex-col gap-3">{children}</div>}
          {sources && <Sources phone action={sourcesAction}>{sources}</Sources>}
        </>}
    </div>
  );
}
