import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api';
import { capTableHolderApi } from '../../../lib/api/capTableHolder';
import { capTableRecordApi } from '../../../lib/api/capTableRecord';
import { useAuth } from '../../../hooks/useAuthSync';
import { Lightbox, Unreadable } from '../../../ui';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { PhoneCardList, PhoneTableSwitch } from '../../../ui/phone/PhoneCardList';
import { Tag } from './CapTableTag';
import { HOME_PATH, PHONE_HOLDERS, harbour, isFirstUse, recordStanding, setupActions, tabSearch } from './capTableModel';
import CapTableExport from './CapTableExport';
import HolderDrawer from './HolderDrawer';
import ProposalDrawer from './ProposalDrawer';
import { AskForAccess } from './InvestorCapTablePanel';
import { CorrectDialog, RecordDialog, VoidDialog } from './IssuanceDialogs';
import { ClassDialog, CurrencyDialog } from './ShareClassDialogs';
import { REMOVE_NOTE, classStanding, currencyLine } from './shareClassModel';
import { proposalHref } from './historyModel';
import {
  AS_OF_NONE, COFOUNDER_LINE, EMPTY_LINE, EMPTY_TITLE, EXPLORER_LINE, EXPLORER_TITLE, FD_LEGEND, MODEL_LINE, MODEL_TITLE,
  OTHER_LINE, OTHER_TITLE, PLANS_PATH, PLAN_LINE, SAVE_BLOCKED, UNREADABLE_LINE,
  asOf, bars, byClass, cartaChip, harbourChip, holderCards, instruments, needsYou, proposalsFromModel, tiles, whoOwns,
} from './overviewModel';
import { raiseReadState, raiseToolRefusal, userFacingRaiseError } from '../../../lib/raiseErrors.js';

/**
 * D1022 (#2859, part 7 of #2432) — Overview's record blocks (CT1, CT1c, CT16,
 * CT19–CT22, CT24) and the holder drawer (CT2), drawn under the tool's tabs on
 * the Cap table module page. Every figure comes from a read; see
 * `overviewModel.js`. Each read answers alone: a failed one says so where its
 * block would be, and a failed record read offers nothing to save.
 *
 * D1025 (#2862, part 10): the tool bar's Record an issuance (a co-founder's
 * Propose) opens `/raise/cap-table/new`, the dialog over Overview (CT12a);
 * Needs you opens each proposal's drawer at `/raise/cap-table/proposal/<id>`
 * (CT11); the holder drawer's rows offer Void (CT12b) to the owner and
 * Correct (CT12c) to an admin. `open` says which of the first two the address
 * asks for.
 *
 * D1028 (#2865, CT23a–b): below 1024px Overview is a column. The tool bar's
 * one action fills its row; then Needs you, the Outstanding / Fully diluted
 * switch, the group bar, Who owns as cards and the rest of the side column.
 * A holder is a page of its own (`HolderDrawer` with `page`), and every
 * dialog and drawer is a bottom sheet.
 */

const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-200';
const MUTED = 'text-axal-muted dark:text-gray-400';
const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const LINK = 'font-semibold text-axal-violet hover:text-axal-violet-deep dark:text-violet-400 dark:hover:text-violet-300';
const TH = 'px-3 py-2 text-left text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const TD = 'px-3 py-2 align-top text-[12.5px] text-axal-ink dark:text-gray-200';
const MONO = 'font-mono tabular-nums';
const BTN = 'inline-flex min-h-[32px] items-center justify-center rounded-[9px] px-3 text-[12.5px] font-bold disabled:opacity-50';
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep`;
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800`;
const CHIP = {
  good: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-400/45 dark:bg-emerald-400/10 dark:text-emerald-400',
  warn: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-300/55 dark:bg-amber-300/10 dark:text-amber-300',
  bad: 'border-red-200 bg-red-50 text-red-700 dark:border-red-400/50 dark:bg-red-400/10 dark:text-red-400',
  muted: 'border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400',
};
const BAR_FILL = {
  founders: 'bg-violet-600 dark:bg-violet-400',
  investors: 'bg-teal-600 dark:bg-teal-400',
  people: 'bg-amber-500 dark:bg-amber-400',
  other: 'bg-slate-500 dark:bg-slate-400',
  pool: 'bg-[repeating-linear-gradient(45deg,#c4b5fd_0_4px,#ede9fe_4px_8px)] dark:bg-[repeating-linear-gradient(45deg,#6d28d9_0_4px,#312e81_4px_8px)]',
};

/** One read, answering alone: loading, ready, refused (403 or 404) or error. */
function useRead(load, key, reload) {
  const [state, setState] = useState({ status: 'loading', data: null });
  useEffect(() => {
    if (key == null) return undefined;
    let alive = true;
    setState({ status: 'loading', data: null });
    Promise.resolve().then(() => load(key))
      .then((data) => { if (alive) setState({ status: 'ready', data }); })
      .catch((error) => { if (alive) setState({ status: raiseReadState(error, 'error'), data: null, error }); });
    return () => { alive = false; };
  }, [load, key, reload]);
  return state;
}

const readRecord = (id) => capTableRecordApi.read(id);
const readCompare = (id) => api.getCapTableCompare(id);
const read409a = (id) => api.get409a(id);
const readIntegrations = () => api.integrationsList();
const readGrants = (id) => capTableHolderApi.grants(id);

function Chip({ chip, testId }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold ${CHIP[chip.tone] || CHIP.muted}`} title={chip.title || undefined} data-testid={testId}>{chip.text}</span>;
}

function Block({ title, tag, aside, children, testId }) {
  return (
    <section className={CARD} data-testid={testId}>
      {title ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
          <h2 className={`m-0 flex items-center gap-2 text-[15px] font-extrabold tracking-[-.015em] ${INK}`}>{title} {tag}</h2>
          {aside}
        </div>
      ) : null}
      <div className="px-4 py-3">{children}</div>
    </section>
  );
}

function Center({ mark, title, line, children, testId }) {
  return (
    <div className={`${CARD} flex flex-col items-center gap-2 px-6 py-10 text-center`} data-testid={testId}>
      <span className={`text-[22px] ${MUTED}`} aria-hidden="true">{mark}</span>
      <p className={`m-0 text-[15px] font-extrabold ${INK}`}>{title}</p>
      <p className={`m-0 text-[12.5px] ${MUTED}`}>{line}</p>
      {children ? <div className="mt-1 flex flex-wrap justify-center gap-2">{children}</div> : null}
    </div>
  );
}

function Seg({ options, value, onChange, label, testId }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[9px] border border-axal-hairline p-0.5 dark:border-gray-700" data-testid={testId}>
      {options.map(([id, text]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)}
          className={`rounded-[7px] px-2.5 py-1 text-[11.5px] font-bold ${value === id ? 'bg-axal-violet text-white' : MUTED}`}
          data-testid={`${testId}-${id}`}>{text}</button>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────── the tool bar

function ToolBar({ record, harbourRead, cartaRead, need, role, plan, onRecord, phone = false, noAction = false, exporter = null }) {
  const failed = record.status === 'error';
  const loading = record.status === 'loading';
  const chips = loading
    ? [{ text: 'Reading…', tone: 'muted' }, cartaChip(null, 'loading'), harbourChip(null, 'loading')]
    : failed
      ? [{ text: 'As of · could not be read', tone: 'warn' }]
      : [
        { text: record.status === 'ready' ? asOf(record.data) : AS_OF_NONE, tone: 'muted' },
        cartaChip(cartaRead.data, cartaRead.status),
        harbourChip(harbourRead.data, harbourRead.status),
        ...(need?.count ? [{ text: `● ${need.meta}`, tone: 'warn' }] : []),
      ];
  let actions = null;
  if (failed) actions = <span className={`text-[12.5px] font-semibold ${MUTED}`} data-testid="captable-save-blocked">{SAVE_BLOCKED}</span>;
  else if (!plan && role !== 'reader') {
    actions = (
      <>
        <span className="inline-flex min-h-[30px] items-center rounded-full border border-axal-lavender-edge bg-axal-lavender px-3 text-[12.5px] font-bold text-axal-violet dark:border-[#4c3a8a] dark:bg-[#211f3d] dark:text-violet-400" data-testid="captable-plan-gate">{PLAN_LINE}</span>
        <Link className={GHOST} to={PLANS_PATH}>See plans</Link>
      </>
    );
  // D5081 part 3 (#5081): where the page's one primary is drawn elsewhere (`noAction`), the tool bar does not
  // draw it again; the plan gate and the blocked save still say why nothing can be recorded.
  } else if (noAction) actions = null;
  else if (onRecord && role === 'owner') actions = <button type="button" className={`${PRIMARY}${phone ? ' flex-1' : ''}`} onClick={() => onRecord('record')} data-testid="captable-record">Record an issuance</button>;
  else if (onRecord && role === 'cofounder') actions = <button type="button" className={`${PRIMARY}${phone ? ' flex-1' : ''}`} onClick={() => onRecord('propose')} data-testid="captable-propose">Propose an issuance</button>;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2" data-testid="captable-toolbar">
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((c, i) => <Chip key={i} chip={c} testId={`captable-chip-${i}`} />)}
      </div>
      {actions || exporter ? <div className={`flex flex-wrap items-center gap-2${phone ? ' w-full' : ''}`} data-testid="captable-toolbar-actions">{actions}{exporter}</div> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────── Needs you

function NeedsYou({ need, role, onReview }) {
  if (!need.count) return null;
  return (
    <Block title="Needs you" aside={<span className="font-mono text-[11.5px] font-bold text-amber-700 dark:text-amber-300" data-testid="captable-needs-meta">{need.meta}</span>} testId="captable-needs">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {need.rows.map((r) => (
          <li key={r.uid} className="flex flex-wrap items-center gap-2 border-b border-axal-ground pb-2 last:border-b-0 last:pb-0 dark:border-gray-700" data-testid="captable-need">
            <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${CHIP.muted}`}>{r.pill}</span>
            <span className={`min-w-0 flex-1 text-[12.5px] ${INK}`}>{r.lead} {r.text}</span>
            <button type="button" className={GHOST} onClick={() => onReview(r)} data-testid="captable-need-review">{role === 'owner' ? 'Review' : 'Open'}</button>
          </li>
        ))}
      </ul>
      {need.count > need.rows.length ? <p className={`m-0 mt-2 text-[11.5px] ${MUTED}`}>{need.count - need.rows.length} more wait in the record.</p> : null}
    </Block>
  );
}

// ─────────────────────────────────────────────────────────── Who owns

/**
 * D9794 (#9794, RA-49): By class carries the classes' own actions — Add a class (the block's one primary),
 * each row's menu with Edit and a disabled Remove, and the record's currency with Change — for the owner and an
 * admin on the plan. A co-founder reads them; below the plan the plan line stands in.
 */
/** A class's counts from `by_class`, for the Edit sheet's note; null when they cannot be counted. */
function countsOf(record, uid) {
  const bc = record?.by_class;
  return bc?.available !== false && Array.isArray(bc?.rows) ? bc.rows.find((r) => r.uid === uid) || null : null;
}

function ClassTools({ record, act }) {
  const cur = currencyLine(record);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline pt-3 dark:border-gray-700" data-testid="captable-class-tools">
      <span className={`flex flex-wrap items-center gap-2 text-[12.5px] ${INK}`} data-testid="captable-currency-line">
        {cur.text}
        {act?.writes ? <button type="button" className={`${LINK} min-h-[44px] sm:min-h-0`} onClick={act.onCurrency} data-testid="captable-currency-change">Change</button> : null}
      </span>
      {act?.writes ? <button type="button" className={`${PRIMARY} min-h-[44px] sm:min-h-[32px]`} onClick={act.onAdd} data-testid="captable-class-add">Add a class</button>
        : <span className={`text-[11.5px] ${MUTED}`} data-testid="captable-class-readonly">{act?.plan === false ? PLAN_LINE : 'The owner changes the share classes. You can read them.'}</span>}
    </div>
  );
}

function ClassMenu({ c, act }) {
  const [open, setOpen] = useState(false);
  if (!act?.writes || !c.row) return null;
  return (
    <span className="relative inline-block">
      <button type="button" className={`${GHOST} min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px]`} aria-haspopup="menu" aria-expanded={open}
        aria-label={`Actions for ${c.name}`} onClick={() => setOpen((o) => !o)} data-testid="captable-class-menu">⋯</button>
      {open ? (
        <span role="menu" className={`${CARD} absolute right-0 z-10 mt-1 flex w-[220px] flex-col p-1 shadow-lg`} data-testid="captable-class-menu-list">
          <button type="button" role="menuitem" className={`min-h-[44px] rounded-[8px] px-2.5 text-left text-[12.5px] font-semibold ${INK} hover:bg-axal-ground sm:min-h-[32px] dark:hover:bg-gray-800`}
            onClick={() => { setOpen(false); act.onEdit(c); }} data-testid="captable-class-edit">Edit</button>
          <button type="button" role="menuitem" aria-disabled="true" disabled className={`min-h-[44px] rounded-[8px] px-2.5 text-left text-[12.5px] font-semibold ${MUTED} opacity-60 sm:min-h-[32px]`}
            title={REMOVE_NOTE} data-testid="captable-class-remove">Remove class</button>
          <span className={`px-2.5 pb-1.5 text-[11px] ${MUTED}`} data-testid="captable-class-remove-note">{REMOVE_NOTE}</span>
        </span>
      ) : null}
    </span>
  );
}

function WhoOwns({ record, search, view, setView, basis, setBasis, bare = false, phone = false, classAct = null }) {
  const owns = whoOwns(record, basis, search);
  const classes = byClass(record);
  const toggles = (
    <span className="flex flex-wrap gap-2">
      {view === 'holder' ? <Seg label="Count" options={[['out', 'Outstanding'], ['fd', 'Fully diluted']]} value={basis} onChange={setBasis} testId="captable-basis" /> : null}
      <Seg label="Group by" options={[['holder', 'By holder'], ['class', 'By class']]} value={view} onChange={setView} testId="captable-view" />
    </span>
  );
  if (view === 'class') {
    const uncounted = <p className={`m-0 mb-2 text-[12px] ${MUTED}`} data-testid="captable-by-class-uncounted">{classes.sentence || 'The counts by class cannot be made from the record.'} The classes are listed; their counts are not.</p>;
    return (
      <Block title="By class" tag={<Tag kind="record" />} aside={toggles} testId="captable-by-class">
        {phone && classes.available && classes.counted === false ? uncounted : null}
        {!classes.available ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="captable-by-class-unavailable">{classes.sentence || 'The classes cannot be counted.'}</p> : (
          <PhoneTableSwitch phone={phone} testId="captable-class" cards={<ClassCards rows={classes.rows} foot={classes.foot} classAct={classAct} />}>
            <div className="relative overflow-x-auto">
              {classes.counted === false && !phone ? uncounted : null}
              <table className="w-full border-collapse">
                <thead><tr className="border-b border-axal-hairline dark:border-gray-700">{['Class', 'Authorized', 'Issued', 'Outstanding', 'Price per share', 'Liquidation preference', 'Conversion ratio', 'Holders'].map((c) => <th key={c} className={TH}>{c}</th>)}{classAct?.writes ? <th className={TH}><span className="sr-only">Actions</span></th> : null}</tr></thead>
                <tbody>
                  {classes.rows.map((c) => (
                    <tr key={c.uid} className="border-b border-axal-ground last:border-b-0 dark:border-gray-700" data-testid="captable-class-row">
                      <td className={`${TD} font-bold`}>{c.name}</td>
                      <td className={`${TD} ${MONO}`}>{c.authorized}</td>
                      <td className={`${TD} ${MONO}`}>{c.issued}</td>
                      <td className={`${TD} ${c.kind === 'option_pool' ? MUTED : MONO}`}>{c.outstanding}</td>
                      <td className={`${TD} ${MONO}`}>{c.price}</td>
                      <td className={TD}>{c.preference}</td>
                      <td className={`${TD} ${MONO}`}>{c.ratio}</td>
                      <td className={`${TD} ${MONO}`}>{c.holders}</td>
                      {classAct?.writes ? <td className={`${TD} text-right`}><ClassMenu c={c} act={classAct} /></td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
              {classes.foot ? <p className={`m-0 mt-2 text-[11.5px] ${MUTED}`} data-testid="captable-by-class-foot">{classes.foot}</p> : null}
            </div>
          </PhoneTableSwitch>
        )}
        <ClassTools record={record} act={classAct} />
      </Block>
    );
  }
  return (
    <Block title="Who owns the company" tag={<Tag kind="record" />} aside={bare ? null : toggles} testId="captable-who-owns">
      {!owns.available ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="captable-who-owns-unavailable">{owns.sentence || 'Who owns cannot be counted from the record.'}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr className="border-b border-axal-hairline dark:border-gray-700">{['Holder', 'Class', basis === 'out' ? 'Shares' : 'Shares and options', '% fully diluted', '% outstanding', 'Source', 'Last change'].map((c) => <th key={c} className={TH}>{c}</th>)}</tr></thead>
            <tbody>
              {owns.groups.map((g) => (
                <React.Fragment key={g.id}>
                  <tr className="bg-axal-ground dark:bg-gray-800/60" data-testid="captable-group">
                    <td className={`${TD} ${EYEBROW} !text-axal-ink dark:!text-gray-200`}>{g.label}</td>
                    <td className={TD} />
                    <td className={`${TD} ${MONO} font-extrabold`}>{g.shares.toLocaleString('en-US')}</td>
                    <td className={`${TD} ${MONO} font-extrabold`}>{g.pctFd}</td>
                    <td className={`${TD} ${MONO} ${g.pctOut === '—' ? MUTED : 'font-extrabold'}`}>{g.pctOut}</td>
                    <td className={TD} /><td className={TD} />
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.key} className="border-b border-axal-ground last:border-b-0 dark:border-gray-700" data-testid="captable-holder-row">
                      <td className={`${TD} font-bold`}>{r.href ? <Link className={LINK} to={r.href}>{r.name}</Link> : r.name}</td>
                      <td className={TD}>{r.classes}</td>
                      <td className={`${TD} ${MONO}`}>{r.shares.toLocaleString('en-US')}</td>
                      <td className={`${TD} ${MONO}`}>{r.pctFd}</td>
                      <td className={`${TD} ${MONO} ${r.pctOut === '—' ? MUTED : ''}`} title={r.pctOut === '—' ? 'Not outstanding: options and the unallocated pool are left out.' : undefined}>{r.pctOut}</td>
                      <td className={TD}>{r.source}</td>
                      <td className={`${TD} ${MONO}`}>{r.changed}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          {owns.grantedLine ? <p className={`m-0 mt-2 text-[11.5px] ${MUTED}`}>{owns.grantedLine}</p> : null}
          {owns.fdSentence ? <p className="m-0 mt-2 text-[11.5px] text-amber-800 dark:text-amber-300" data-testid="captable-fd-sentence">{owns.fdSentence}</p> : null}
          <p className={`m-0 mt-2 text-[11.5px] ${MUTED}`} data-testid="captable-who-owns-foot">{owns.foot}</p>
        </div>
      )}
    </Block>
  );
}

// ─────────────────────────────────────────────────────────── the side column

function Bars({ list }) {
  return (
    <Block title="Ownership by group" testId="captable-bars">
      <div className="flex flex-col gap-3">
        {list.map((b) => (
          <div key={b.label} className="flex flex-col gap-1" data-testid={b.modelled ? 'captable-bar-after' : 'captable-bar'}>
            <span className={`flex flex-wrap items-center gap-1.5 text-[11.5px] font-bold ${INK}`}>{b.label} <Tag kind={b.modelled ? 'modelled' : 'record'} /></span>
            {b.parts ? (
              <div className="flex h-[18px] w-full overflow-hidden rounded-[4px]" role="img" aria-label={`${b.label}: ${b.parts.map((p) => `${p.label} ${p.pct.toFixed(2)}%`).join(', ')}`}>
                {b.parts.map((p) => <span key={p.id} className={`${BAR_FILL[p.id] || BAR_FILL.other} h-full`} style={{ width: `${p.pct}%` }} title={`${p.label} · ${p.pct.toFixed(2)}%`} />)}
              </div>
            ) : (
              <div className={`flex min-h-[18px] items-center rounded-[4px] border border-dashed border-gray-300 px-2 text-[10.5px] ${MUTED} dark:border-gray-600`} data-testid="captable-bar-note">{b.note}</div>
            )}
          </div>
        ))}
        {list[0].parts ? (
          <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0">
            {list[0].parts.map((p) => <li key={p.id} className={`flex items-center gap-1 text-[11px] ${MUTED}`}><span className={`inline-block h-2.5 w-2.5 rounded-sm ${BAR_FILL[p.id] || BAR_FILL.other}`} />{p.label} {p.pct.toFixed(2)}%</li>)}
          </ul>
        ) : null}
        <p className={`m-0 text-[11px] ${MUTED}`}>{FD_LEGEND}</p>
      </div>
    </Block>
  );
}

function Side({ record, compare, harbourRead, search, retry, withBars = true }) {
  const t = tiles(record.data);
  const list = bars(record.data, compare.status === 'ready' ? compare.data : null);
  const inst = instruments(record.data);
  const h = harbourRead.status === 'ready' ? harbour(harbourRead.data) : null;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="captable-side">
      <span className="flex flex-wrap items-center gap-2"><Tag kind="record" /><span className={`font-mono text-[11px] ${MUTED}`}>{asOf(record.data)}</span></span>
      <div className="grid grid-cols-2 gap-2" data-testid="captable-tiles">
        {t.map((x) => (
          <div key={x.label} className={`${CARD} flex flex-col gap-0.5 px-3 py-2.5`} data-testid="captable-tile">
            <span className={EYEBROW}>{x.label}</span>
            <span className={`${MONO} text-[17px] font-extrabold ${INK}`}>{x.value}</span>
            <span className={`text-[11px] ${MUTED}`}>{x.sub}</span>
          </div>
        ))}
      </div>
      {compare.status === 'error' ? <div data-testid="captable-after-unreadable"><Unreadable what="Your model" claim="The bars from the record still draw." onRetry={retry} /></div> : null}
      {withBars ? <Bars list={list} /> : null}
      <Block title="Outstanding instruments" aside={<span className={`font-mono text-[11.5px] ${MUTED}`}>{inst.length}</span>} testId="captable-instruments">
        {inst.length === 0 ? <p className={`m-0 text-[12.5px] ${MUTED}`}>No SAFE or note is on record.</p> : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {inst.map((i) => (
              <li key={i.uid} className="flex flex-col" data-testid="captable-instrument">
                <span className={`text-[12.5px] font-bold ${INK}`}>{i.holder} <span className={`ml-1 text-[10.5px] font-semibold ${MUTED}`}>{i.source}</span></span>
                <span className={`font-mono text-[11.5px] ${MUTED}`}>{i.line}</span>
              </li>
            ))}
          </ul>
        )}
        <Link className={`${LINK} mt-2 inline-block text-[12px]`} to={`${HOME_PATH}/instruments${tabSearch(search)}`}>Open Instruments</Link>
      </Block>
      <Block title="409A" testId="captable-409a-line">
        {harbourRead.status === 'loading' ? <p className={`m-0 text-[12px] ${MUTED}`}>Reading…</p>
          : !h ? <div data-testid="captable-409a-line-unreadable"><Unreadable what="409A" claim="This is not a claim that none is on file." onRetry={retry} /></div>
            : (
              <div className="flex flex-col gap-0.5 text-[12.5px]">
                <span className={`font-bold ${INK}`}>{h.reason}</span>
                <span className={`font-mono text-[11.5px] ${MUTED}`}>FMV {h.fmv} per common share · {h.provider}</span>
              </div>
            )}
      </Block>
    </div>
  );
}

// ─────────────────────────────────────────────────────────── the phone (D1028, CT23a)

/**
 * D5075 part 3 (#5075): By class on a phone, one class a card: the class, then Authorized, Issued,
 * Outstanding, Price per share, Liquidation preference, Conversion ratio and Holders, in the table's order.
 */
export function ClassCards({ rows, foot, classAct = null }) {
  return (
    <>
      <PhoneCardList label="Share classes" testId="captable-class-cards" cards={rows.map((c) => ({
        key: c.uid,
        title: c.name,
        badge: classAct?.writes && c.row ? <span className="ml-auto"><ClassMenu c={c} act={classAct} /></span> : null,
        lines: [
          ['Authorized', c.authorized, { mono: true }],
          ['Issued', c.issued, { mono: true }],
          ['Outstanding', c.outstanding, { mono: c.kind !== 'option_pool' }],
          ['Price per share', c.price, { mono: true }],
          ['Liquidation preference', c.preference, { wide: true }],
          ['Conversion ratio', c.ratio, { mono: true }],
          ['Holders', c.holders, { mono: true }],
        ],
      }))} />
      {foot ? <p className={`m-0 text-[11.5px] ${MUTED}`} data-testid="captable-class-cards-foot">{foot}</p> : null}
    </>
  );
}

/** Who owns as cards: one holder a card, its share by the switch, six before "Show more". */
function HolderCards({ record, basis, search, table = false, onTable = null }) {
  const [all, setAll] = useState(false);
  const v = holderCards(whoOwns(record, basis, search), basis, all ? Infinity : PHONE_HOLDERS);
  return (
    <Block title="Who owns the company" tag={<Tag kind="record" />} testId="captable-holder-cards">
      {!v.available ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="captable-who-owns-unavailable">{v.sentence || 'Who owns cannot be counted from the record.'}</p> : (
        <>
          <ul className="m-0 flex list-none flex-col p-0">
            {v.cards.map((c) => {
              const body = (
                <>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={`w-fit rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${CHIP.muted}`}>{c.pill}</span>
                    <span className={`text-[13px] font-bold ${INK}`}>{c.name}</span>
                    <span className={`text-[12px] ${MUTED}`}>{c.line}</span>
                  </span>
                  <span className={`${MONO} shrink-0 text-[13px] font-bold ${INK}`} title={v.label}>{c.value}</span>
                </>
              );
              const row = 'flex items-start justify-between gap-3 py-2.5';
              return (
                <li key={c.key} className="border-t border-axal-hairline first:border-t-0 dark:border-gray-700" data-testid="captable-holder-card">
                  {c.href ? <Link className={`${row} no-underline`} to={c.href} data-testid="captable-holder-card-link">{body}</Link> : <div className={row}>{body}</div>}
                </li>
              );
            })}
          </ul>
          {v.foot ? (
            <p className={`m-0 mt-1 flex flex-wrap items-center gap-2 text-[11.5px] ${MUTED}`} data-testid="captable-holder-cards-foot">
              {v.foot}
              {v.more ? <button type="button" className={GHOST} onClick={() => setAll(true)} data-testid="captable-holder-cards-more">Show more</button> : null}
            </p>
          ) : null}
          {onTable && v.cards.length ? (
            <button type="button" className={`${GHOST} mt-2 w-full`} aria-expanded={table} aria-controls="captable-who-owns-table-box" onClick={onTable} data-testid="captable-holder-view-table">{table ? 'Hide table' : 'View table'}</button>
          ) : null}
        </>
      )}
    </Block>
  );
}

/** CT23a below the tool bar: the switch, the group bar, the cards (or By class), then the side column without its bars. */
function PhoneOverview({ record, compare, harbourRead, search, retry, view, setView, basis, setBasis, classAct = null }) {
  // D5075 (RA-26 B): the holders' table, with its source and last change, one press away; it scrolls inside its own box.
  const [table, setTable] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="captable-phone-overview">
      <div className="flex flex-col gap-2" data-testid="captable-show">
        <span className={EYEBROW}>Show</span>
        <span className="flex flex-wrap gap-2">
          {view === 'holder' ? <Seg label="Count" options={[['out', 'Outstanding'], ['fd', 'Fully diluted']]} value={basis} onChange={setBasis} testId="captable-basis" /> : null}
          <Seg label="Group by" options={[['holder', 'By holder'], ['class', 'By class']]} value={view} onChange={setView} testId="captable-view" />
        </span>
      </div>
      <Bars list={bars(record.data, compare.status === 'ready' ? compare.data : null)} />
      {view === 'class'
        ? <WhoOwns record={record.data} search={tabSearch(search)} view={view} setView={setView} basis={basis} setBasis={setBasis} phone classAct={classAct} />
        : (
          <>
            <HolderCards record={record.data} basis={basis} search={tabSearch(search)} table={table} onTable={() => setTable((t) => !t)} />
            {table ? <div id="captable-who-owns-table-box"><WhoOwns record={record.data} search={tabSearch(search)} view={view} setView={setView} basis={basis} setBasis={setBasis} bare /></div> : null}
          </>
        )}
      <Side record={record} compare={compare} harbourRead={harbourRead} search={search} retry={retry} withBars={false} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────── the page

/** The skeleton CT20 draws while the record reads: the table and the tiles, never a number. */
function Reading() {
  return (
    <div className="grid gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" data-testid="captable-overview-loading" aria-busy="true">
      <div className="h-64 animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" />
      <div className="grid grid-cols-2 gap-2">
        {['Founders', 'Investors', 'Pool granted', 'Pool unallocated'].map((l) => (
          <div key={l} className={`${CARD} flex flex-col gap-0.5 px-3 py-2.5`}><span className={EYEBROW}>{l}</span><span className={`text-[11px] ${MUTED}`}>Reading…</span></div>
        ))}
      </div>
    </div>
  );
}

function FromModel({ projectId, scenario, recordCurrency, onClose, onDone, onSetUsd = null }) {
  const list = proposalsFromModel(scenario, recordCurrency);
  const currencyMismatch = recordCurrency !== 'USD' && scenario?.inputs?.safes?.length > 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true); setError(null);
    let made = 0;
    try {
      for (const body of list) { await capTableRecordApi.propose(projectId, body); made += 1; }
      setBusy(false); onDone();
    } catch (e) {
      setBusy(false);
      setError(`${made} of ${list.length} became proposals; then: ${userFacingRaiseError(e, { fallback: 'the next one was refused' })}. What was proposed stays in Needs you.`);
    }
  };
  const founders = list.filter((b) => b.kind === 'founding').length;
  return (
    <Lightbox label="Record them from the model" title="Record them from the model?" width={540} onClose={() => !busy && onClose()} testId="captable-from-model" phone="sheet"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={GHOST} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={PRIMARY} onClick={run} disabled={busy || !list.length} data-testid="captable-from-model-run">{busy ? 'Proposing…' : 'Propose them'}</button>
        </div>
      )}>
      <div className="flex flex-col gap-2 text-[13px]">
        <p className={`m-0 ${INK}`} data-testid="captable-from-model-says">
          {list.length
            ? `${founders} founder${founders === 1 ? '' : 's'}' shares and ${list.length - founders} SAFE${list.length - founders === 1 ? '' : 's'} or note${list.length - founders === 1 ? '' : 's'} from your saved model become proposals, with the figures the model holds.`
            : currencyMismatch ? 'There are no founders to propose from your saved model.' : 'Your saved model holds no founder or SAFE to propose.'}
        </p>
        {currencyMismatch ? (
          <p className={`m-0 ${MUTED}`} data-testid="captable-from-model-usd">
            The saved model uses US dollars. Its instruments require a cap-table record in USD.
            {/* D9794 (#9794, RA-53): the way back to USD, through the same currency sheet. */}
            {onSetUsd ? <> <button type="button" className={`${LINK} min-h-[44px] sm:min-h-0`} onClick={onSetUsd} disabled={busy} data-testid="captable-from-model-set-usd">Set the record to USD</button></> : null}
          </p>
        ) : null}
        <p className={`m-0 ${MUTED}`}>Nothing counts until you record each one in Needs you, where you add its class, date and document. You and your co-founders see the proposals; nobody else does.</p>
        {error ? <p role="alert" className="m-0 font-semibold text-red-700 dark:text-red-400" data-testid="captable-from-model-error">{error}</p> : null}
      </div>
    </Lightbox>
  );
}

/**
 * D5081 part 3 (#5081, RA-20): `home` is the record read CycleRoute holds (`useCapTableHome`), so the module
 * header's action and these blocks read once; without it the block reads the record itself. `headerActs` says the
 * header carries Record an issuance, so the tool bar does not draw it twice on a desktop.
 */
export function CapTableOverview({ projectId, search = '', holderId = null, open = null, onRefused = null, home = null, headerActs = false }) {
  const { user } = useAuth() || {};
  const navigate = useNavigate();
  const phone = usePhoneWidth();
  const [reload, setReload] = useState(0);
  const explorer = String(user?.role || '').toLowerCase() === 'exploring';
  const key = explorer ? null : projectId || null;
  const ownRecord = useRead(readRecord, home ? null : key, reload);
  const record = home ? home.record : ownRecord;
  const homeRetry = home?.retry;
  const retry = useCallback(() => { setReload((n) => n + 1); homeRetry?.(); }, [homeRetry]);
  const compare = useRead(readCompare, key, reload);
  const harbourRead = useRead(read409a, key, reload);
  const cartaRead = useRead(readIntegrations, key, reload);
  const grants = useRead(readGrants, key, reload);
  const [view, setView] = useState('holder');
  const [basis, setBasis] = useState('fd');
  const [fromModel, setFromModel] = useState(false);
  const [voiding, setVoiding] = useState(null);
  const [correcting, setCorrecting] = useState(null);
  // D9794 (#9794): the share-class sheets — `{ mode: 'add' }`, `{ mode: 'edit', row }` or `{ mode: 'currency', preset }`.
  const [classSheet, setClassSheet] = useState(null);
  // D5079 (#5079): the record read is this tool's authoritative read. When it
  // is refused, the page around this block must stop drawing the cap table's
  // own data — its card, its Holders list, Eadwyn's proposals and Evidence —
  // because "not allowed to read" is not "read and empty". The refusal is
  // reported up rather than acted on here: this block does not own the page.
  const refused = record.status === 'refused';
  useEffect(() => { onRefused?.(raiseToolRefusal(refused, 'this cap table')); }, [onRefused, refused]);
  useEffect(() => () => onRefused?.(null), [onRefused]);

  if (explorer) {
    return (
      <Center mark="⊘" title={EXPLORER_TITLE} line={EXPLORER_LINE} testId="captable-explorer">
        <Link className={PRIMARY} to="/exploring">Set up your profile</Link>
        <Link className={GHOST} to="/">Go to your home</Link>
      </Center>
    );
  }
  if (!projectId) return <Reading />;
  // D5074: the owner records; a co-founder proposes; anyone else who reads (an advisor, an admin) reads only. Each
  // is the record read's capability map, the one every record write refuses from; nothing here infers it.
  const standing = recordStanding(record);
  const { role, plan, admin } = standing;
  const need = record.status === 'ready' ? needsYou(record.data) : null;
  const closeDrawer = () => navigate(`${HOME_PATH}${tabSearch(search)}`);
  const onRecord = () => navigate(`${HOME_PATH}/new${tabSearch(search)}`);
  const writes = standing.writes;
  // D5081 part 3: on a desktop the module header carries Record an issuance; on first use the empty card's set-up
  // actions are the page's one primary (D5076). Either way the tool bar draws none. On a phone the header is the
  // bar, with no action, so Record an issuance stays in the tool bar, full width.
  const noAction = headerActs && (!phone || isFirstUse(record));
  const recordMode = role === 'cofounder' ? 'propose' : 'record';
  const done = () => { setVoiding(null); setCorrecting(null); retry(); };
  const cls = classStanding(standing);
  const classAct = { ...cls, onAdd: () => setClassSheet({ mode: 'add' }), onEdit: (c) => setClassSheet({ mode: 'edit', row: c.row }), onCurrency: () => setClassSheet({ mode: 'currency' }) };
  const classDone = () => { setClassSheet(null); retry(); };
  const classDialogs = classSheet && record.status === 'ready' && cls.writes ? (
    classSheet.mode === 'currency'
      ? <CurrencyDialog projectId={projectId} record={record.data} admin={admin} preset={classSheet.preset || ''} onClose={() => setClassSheet(null)} onDone={classDone}
        onEditClass={(c) => setClassSheet({ mode: 'edit', row: c })} />
      : <ClassDialog projectId={projectId} record={record.data} admin={admin} cls={classSheet.mode === 'edit' ? classSheet.row : null}
        counts={classSheet.mode === 'edit' ? countsOf(record.data, classSheet.row?.uid) : null} onClose={() => setClassSheet(null)} onDone={classDone} />
  ) : null;
  const leave = () => { closeDrawer(); retry(); };

  const holderDrawer = holderId != null ? (
    <HolderDrawer projectId={projectId} holderId={holderId} record={record} grants={grants} role={role} onClose={closeDrawer} page={phone}
      onVoid={standing.can('record') && plan ? setVoiding : null} onCorrect={standing.can('correct') && plan ? setCorrecting : null} />
  ) : null;
  const rowDialogs = (
    <>
      {voiding ? <VoidDialog projectId={projectId} record={record.data} row={voiding} admin={admin} onClose={() => setVoiding(null)} onDone={done} /> : null}
      {correcting ? <CorrectDialog projectId={projectId} record={record.data} row={correcting} onClose={() => setCorrecting(null)} onDone={done} /> : null}
    </>
  );
  // D1028 (CT23b): on a phone the holder is the page; nothing of Overview is drawn behind it.
  if (phone && holderDrawer) return <div className="flex min-w-0 flex-col" data-testid="captable-holder-full">{holderDrawer}{rowDialogs}</div>;

  let body;
  if (record.status === 'loading') body = <Reading />;
  else if (record.status === 'refused') {
    // D5079 (#5079): an admin's read-only support path exists, so the refusal
    // names its door instead of leaving them with nothing to do. The door is
    // the reason-gated read; it grants nothing by itself. D5074: a refused read carries no capability map, so this
    // one link reads the account: it only opens a door the Worker gates (the reasoned support read), never a write.
    const admin = String(user?.role || '').toLowerCase() === 'admin';
    const supportRequired = record.error?.code === 'scoped_cap_table_required';
    body = (
      <Center mark="⊘" title={supportRequired ? 'Admin access requires a support reason.' : OTHER_TITLE}
        line={supportRequired ? 'Open the recorded cap table in the read-only support view. The founder will see your reason.' : OTHER_LINE}
        testId="captable-other-company">
        {!supportRequired ? <Link className={GHOST} to={HOME_PATH}>Switch company</Link> : null}
        {admin ? <Link className={GHOST} to={`/cap-tables/${encodeURIComponent(String(projectId))}`} data-testid="captable-other-company-support">Open for support, with a reason</Link>
          : <AskForAccess projectId={projectId} testId="captable-other-company" />}
      </Center>
    );
  } else if (record.status === 'error') {
    body = (
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 px-4 py-3`} role="alert" data-testid="captable-record-unreadable">
        <span className="text-[13px] font-semibold text-red-700 dark:text-red-400">{UNREADABLE_LINE}</span>
        <button type="button" className={GHOST} onClick={retry}>Try again</button>
      </div>
    );
  } else {
    const empty = record.data?.by_holder?.reason === 'nothing_recorded';
    const model = compare.status === 'ready' ? compare.data?.canonical || null : null;
    const offer = role === 'owner' && plan && !(need?.count);
    body = (
      <div className="flex flex-col gap-3.5">
        {role === 'cofounder' ? <p className={`m-0 rounded-[10px] border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] ${INK} dark:border-gray-700 dark:bg-gray-800`} data-testid="captable-cofounder">{COFOUNDER_LINE}</p> : null}
        <NeedsYou need={need} role={role} onReview={(r) => navigate(proposalHref(r.uid, tabSearch(search)))} />
        {empty ? (
          model ? (
            <Center mark="◇" title={MODEL_TITLE} line={MODEL_LINE} testId="captable-empty-model">
              {offer ? <button type="button" className={PRIMARY} onClick={() => setFromModel(true)} data-testid="captable-from-model-open">Record them from the model</button> : null}
            </Center>
          ) : (
            <Center mark="+" title={EMPTY_TITLE} line={EMPTY_LINE} testId="captable-empty">
              {/* D5081 part 3 (#5081): first use collapses to its set-up actions, the first the page's one primary (D5076). */}
              {setupActions(record, { search }).map((a, i) => (
                <Link key={a.key} className={i === 0 ? PRIMARY : GHOST} to={a.href} data-testid={`captable-setup-${a.key}`}>{a.label}</Link>
              ))}
            </Center>
          )
        ) : (
          phone ? <PhoneOverview record={record} compare={compare} harbourRead={harbourRead} search={search} retry={retry} view={view} setView={setView} basis={basis} setBasis={setBasis} classAct={classAct} /> : (
            <div className="grid gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <WhoOwns record={record.data} search={tabSearch(search)} view={view} setView={setView} basis={basis} setBasis={setBasis} classAct={classAct} />
              <Side record={record} compare={compare} harbourRead={harbourRead} search={search} retry={retry} />
            </div>
          )
        )}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-testid="captable-overview">
      {/* D5079 (#5079): the tool bar reads the record's As of, its 409A and its
          Carta state, and offers Record an issuance. None of that belongs
          above a refusal: it is the record speaking, and a write on a record
          this viewer may not read. */}
      {refused ? null : <ToolBar record={record} harbourRead={harbourRead} cartaRead={cartaRead} need={need} role={role} plan={plan} onRecord={writes ? onRecord : null} phone={phone} noAction={noAction}
        exporter={record.status === 'ready' && !isFirstUse(record) ? <CapTableExport projectId={projectId} className={GHOST} testId="captable-export-open" refused={!standing.can('export')} onRefreshPage={retry} /> : null} />}
      {body}
      {open?.kind === 'record' && record.status === 'ready' && writes ? (
        <RecordDialog projectId={projectId} record={record.data} mode={recordMode} admin={admin} onClose={closeDrawer} onDone={leave} />
      ) : null}
      {open?.kind === 'record' && record.status === 'ready' && !writes ? (
        <Lightbox label="Record an issuance" title="Record an issuance" onClose={closeDrawer} testId="captable-record-closed" phone="sheet">
          <p className={`m-0 text-[13px] ${INK}`}>{plan ? 'Only the owner records, and a co-founder proposes. You can read this cap table.' : PLAN_LINE}</p>
        </Lightbox>
      ) : null}
      {open?.kind === 'proposal' ? (
        <ProposalDrawer projectId={projectId} id={open.id} role={role} record={{ ...record, retry }} onClose={closeDrawer} onDone={leave} />
      ) : null}
      {rowDialogs}
      {classDialogs}
      {fromModel ? <FromModel projectId={projectId} scenario={compare.data?.canonical} recordCurrency={record.data?.currency?.code ?? null} onClose={() => setFromModel(false)} onDone={() => { setFromModel(false); retry(); }}
        onSetUsd={cls.writes ? () => { setFromModel(false); setClassSheet({ mode: 'currency', preset: 'USD' }); } : null} /> : null}
      {holderDrawer}
    </div>
  );
}
