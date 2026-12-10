import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { financialStatementsApi } from '../../../lib/api/financialStatements.js';
import { quickbooksApi } from '../../../lib/api/quickbooks.js';
import { connectorsApi } from '../../../lib/api/connectors.js';
import { StateChip } from '../../../ui/Honesty.jsx';
import { isSentence } from '../../../lib/raiseErrors.js';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import {
  connectHref, correctedLabel, ledgerState, lineName, quickbooksOffered,
  sectionGroups, showingChoices, stampText, statementMeta, supportedRows, REPORT_TITLE, providerName, sentName,
} from './ledgerModel.js';
import LedgerReconcileSheet from './LedgerReconcileSheet.jsx';
import Amount from './LedgerAmount.jsx';
import LedgerSyncSheet from './LedgerSyncSheet.jsx';
import { SIGN_IN_FAILED, signInReturn } from '../../account/quickbooksConnectorModel.js';

/**
 * D5836 part 2 (#5836, Raise v2 RA-41, RA-43, RA-44, RA-45 C, RA-46 A): "From your ledger" on Use of funds Home,
 * under From Mercury (owner's Q1 A). The venture's accounting statements as the Worker read them
 * (routes/financial_statements.ts), each with the figures it supports, its lines by section, and its revision.
 *
 *   · Founder, team member or admin: the statements. Sync now only for a viewer whose own active QuickBooks
 *     connection is bound to this venture (owner's Q3 A; the Worker refuses any other sync).
 *   · Advisor or investor: the read answers 404 like a stranger's, so the part says Refused with no figure or count.
 *   · A failed read says Unavailable with Try again; it is never "no statements".
 *
 * Amounts are the Worker's exact strings, grouped by text: never summed, rounded, converted or used for runway.
 */
const PART = 'flex min-w-0 scroll-mt-4 flex-col gap-3 border-t border-axal-hairline pt-4 dark:border-gray-800';
const CARD = 'flex min-w-0 flex-col gap-3 rounded-xl border border-axal-hairline bg-white px-4 py-3.5 dark:border-gray-800 dark:bg-gray-900';
const MONO = 'font-mono tabular-nums';
const META = `${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`;
const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const H2 = 'm-0 text-[15px] font-extrabold tracking-[-.015em] text-axal-ink dark:text-gray-100';
const H3 = 'm-0 text-[14px] font-extrabold text-axal-ink dark:text-gray-100';
const BODY = 'm-0 text-[12.5px] leading-[1.5] text-axal-ink dark:text-gray-200';
const BTN = 'inline-flex min-h-[34px] items-center justify-center rounded-lg bg-axal-violet px-3 text-[12.5px] font-bold text-white disabled:opacity-50 max-lg:min-h-[44px] dark:bg-violet-400 dark:text-gray-950';
const BTN2 = 'inline-flex min-h-[34px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground disabled:opacity-50 max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const LINK = 'font-semibold text-axal-violet hover:text-axal-violet-deep dark:text-violet-300 dark:hover:text-violet-200';
const TAG = 'rounded border border-axal-hairline px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-[.06em] text-axal-ink dark:border-gray-700 dark:text-gray-200';
const PHONE_LINES = 4;
/** An amber, dashed word tag: Corrected, Different period, Other venture. A word, never colour alone. */
const AMBER = 'inline-flex items-center rounded-full border-[1.5px] border-dashed border-amber-500 bg-amber-50 px-2 py-px text-[11px] font-bold text-amber-800 dark:border-amber-500/60 dark:bg-amber-500/10 dark:text-amber-300';

/** The three reads, each `undefined` while loading and `{ error }` when it failed. */
function useLedgerReads(projectId) {
  const [reads, setReads] = useState({ statements: undefined, connection: undefined, available: undefined });
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setReads({ statements: undefined, connection: undefined, available: undefined });
    const put = (key) => (value) => { if (seq.current === n) setReads((r) => ({ ...r, [key]: value })); };
    const fail = (key) => (error) => put(key)({ error: { status: error?.status ?? null, code: error?.code ?? null } });
    financialStatementsApi.latest(projectId).then(put('statements'), fail('statements'));
    quickbooksApi.connection().then(put('connection'), fail('connection'));
    connectorsApi.available().then(put('available'), fail('available'));
  }, [projectId]);
  useEffect(() => { if (projectId) load(); }, [projectId, load]);
  return [reads, load];
}

export default function FromYourLedger({ projectId }) {
  const [reads, reload] = useLedgerReads(projectId);
  const phone = usePhoneWidth();
  const location = useLocation();
  const navigate = useNavigate();
  // D5836 part 3 (RA-39, RA-47): QuickBooks' sign-in started from here comes back here; read once, then stripped.
  const [returned] = useState(() => signInReturn(location.search));
  useEffect(() => {
    if (!returned) return;
    const q = new URLSearchParams(location.search);
    ['oauth', 'provider', 'reason'].forEach((k) => q.delete(k));
    navigate({ pathname: location.pathname, search: q.toString() ? `?${q}` : '', hash: '#from-your-ledger' }, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!projectId) return null;
  return <LedgerPart projectId={projectId} reads={reads} reload={reload} phone={phone} returned={returned} />;
}

/** The part drawn from its three reads; exported so a test can hand the reads in (a server render runs no effect). */
export function LedgerPart({ projectId, reads, reload, phone, today, returned = null }) {
  const [showing, setShowing] = useState(null);
  const [line, setLine] = useState(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [lastSync, setLastSync] = useState(null);
  const syncButton = useRef(null);
  const offered = quickbooksOffered(reads.available);
  const state = ledgerState({ statements: reads.statements, connection: reads.connection, offered, projectId });
  const choices = useMemo(() => showingChoices(reads.statements?.items), [reads.statements]);
  const choice = choices.find((c) => c.key === showing) ?? choices[0] ?? null;

  const openSync = () => setSyncOpen(true);
  const synced = (result) => { setSyncOpen(false); setLastSync(result); reload(); };
  const ownSync = state.sync === 'own';
  // Back from Intuit with this venture bound: say so, and open the first Sync sheet once (RA-39 step 3).
  const connectedHere = !!returned?.ok && ownSync && Number(returned.projectId) === Number(projectId);
  const [autoOpened, setAutoOpened] = useState(false);
  useEffect(() => { if (connectedHere && !autoOpened) { setAutoOpened(true); setSyncOpen(true); } }, [connectedHere, autoOpened]);
  return (
    <section id="from-your-ledger" className={PART} data-testid="ledger-part" data-state={state.part} aria-labelledby="from-your-ledger-title"
      aria-busy={state.part === 'loading' ? 'true' : undefined}>
      <Header state={state} phone={phone} choices={choices} choice={choice} onShow={setShowing} onSync={openSync} syncRef={syncButton} projectId={projectId} />
      {connectedHere && (
        <p role="status" className="m-0 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200" data-testid="ledger-connected">
          <b>QuickBooks is connected to this venture.</b> Nothing was read yet. Choose what to sync.
        </p>
      )}
      {returned && !returned.ok && <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="ledger-signin-failed">{SIGN_IN_FAILED}</p>}
      {lastSync?.state === 'incomplete' && <Incomplete result={lastSync} onRetry={openSync} />}
      <Body state={state} phone={phone} choice={choice} projectId={projectId} onRetry={reload} onLine={setLine} onSync={openSync} />
      {line && (
        <LedgerReconcileSheet projectId={projectId} statement={line.statement} line={line.line} phone={phone} onClose={() => setLine(null)} />
      )}
      {syncOpen && (
        <LedgerSyncSheet projectId={projectId} connection={state.conn} today={today} onClose={() => { setSyncOpen(false); syncButton.current?.focus?.(); }} onSynced={synced} />
      )}
      {phone && ownSync && state.part === 'statements' && (
        <button type="button" className={`${BTN} w-full`} onClick={openSync} data-testid="ledger-sync-phone">Sync now</button>
      )}
    </section>
  );
}

function Header({ state, phone, choices, choice, onShow, onSync, syncRef, projectId }) {
  const conn = state.conn;
  const env = conn?.environment === 'sandbox' ? 'Sandbox' : null;
  const loaded = state.part === 'statements';
  const refused = state.part === 'refused';
  return (
    <div className="flex flex-wrap items-start justify-between gap-2.5">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="from-your-ledger-title" className={H2}>
          From your ledger
          {!refused && <span className={`${META} ml-1.5 font-normal`}>· QuickBooks Online ·</span>}
          {!refused && env && <span className={`${TAG} ml-1.5 align-middle`} data-testid="ledger-env">{env}</span>}
        </h2>
        {loaded && state.sync === 'own' && (
          <span className={META} data-testid="ledger-last-sync">
            {conn.last_complete_sync_at ? `Last complete sync ${stampText(conn.last_complete_sync_at)} · your connection` : 'No complete sync yet · your connection'}
          </span>
        )}
        {loaded && state.sync === 'none' && (
          <span className={META} data-testid="ledger-connect-own">To sync, connect your own QuickBooks to this venture. <Link className={LINK} to={connectHref(projectId)}>Connect QuickBooks</Link></span>
        )}
        {loaded && state.sync === 'elsewhere' && (
          <span className={META} data-testid="ledger-elsewhere-line">Your QuickBooks is connected to another venture. Sync now is not offered here. <Link className={LINK} to={connectHref(projectId)}>Connect it to this venture</Link></span>
        )}
        {loaded && state.sync === 'unknown' && (
          <span className={META} data-testid="ledger-connection-unavailable">Your QuickBooks connection could not be read, so Sync now is not offered.</span>
        )}
      </div>
      {loaded && (
        <div className="flex flex-wrap items-center gap-2 max-lg:w-full">
          {choices.length > 1 && (
            <label className="flex items-center gap-1.5 text-[12.5px] font-semibold text-axal-ink max-lg:w-full dark:text-gray-200">
              <span>Showing:</span>
              <select value={choice?.key ?? ''} onChange={(e) => onShow(e.target.value)} data-testid="ledger-showing"
                className="min-h-[34px] rounded-lg border border-axal-hairline bg-white px-2 text-[12.5px] max-lg:min-h-[44px] max-lg:flex-1 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
                {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </label>
          )}
          {choices.length === 1 && <span className="text-[12.5px] font-semibold text-axal-ink dark:text-gray-200" data-testid="ledger-showing-one">Showing: {choice?.label}</span>}
          {!phone && state.sync === 'own' && <button type="button" ref={syncRef} className={BTN2} onClick={onSync} data-testid="ledger-sync">Sync now</button>}
        </div>
      )}
    </div>
  );
}

function Body({ state, phone, choice, projectId, onRetry, onLine, onSync }) {
  switch (state.part) {
    case 'loading':
      return (
        <div className="flex flex-col gap-2" data-testid="ledger-loading">
          <span className="sr-only" role="status">Loading your ledger</span>
          {['50%', '70%', '100%', '100%', '100%'].map((w, i) => <span key={i} className={`block rounded-[5px] bg-gray-200 dark:bg-gray-700 ${i === 2 ? 'h-[34px]' : 'h-3'}`} style={{ width: w }} />)}
        </div>
      );
    case 'refused':
      return (
        <div className="flex flex-col gap-1.5" data-testid="ledger-refused">
          <span><StateChip kind="refused" /></span>
          <p className={BODY}>Ledger figures are for this venture’s team. The founder can share a figure with you as evidence.</p>
        </div>
      );
    case 'unavailable':
      return (
        <div role="alert" className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 dark:border-red-500/40 dark:bg-red-500/10" data-testid="ledger-unavailable">
          <div className="flex flex-col gap-0.5">
            <span className="flex items-center gap-1.5"><StateChip kind="unavailable" /><b className="text-[12.5px] text-red-800 dark:text-red-200">Your ledger statements couldn’t be read.</b></span>
            <span className="text-[12px] text-red-800 dark:text-red-200">From Mercury and the plan still show. This is not “no statements”.</span>
          </div>
          <button type="button" className={BTN2} onClick={onRetry} data-testid="ledger-retry">Try again</button>
        </div>
      );
    case 'not_offered':
      return (
        <div className="flex flex-col gap-1.5" data-testid="ledger-not-offered">
          <span><StateChip kind="not_recorded" label="Not offered yet" /></span>
          <p className={BODY}>QuickBooks Online is not offered yet: Axal VC’s Intuit app is waiting for approval.</p>
        </div>
      );
    case 'connect':
      return (
        <div className="flex flex-col items-start gap-2" data-testid="ledger-connect">
          <StateChip kind="not_recorded" label="Not connected" />
          <p className={BODY}>Read this venture’s profit and loss and balance sheet from QuickBooks Online, and check any figure against exactly what it says.</p>
          <Link className={BTN} to={connectHref(projectId)} data-testid="ledger-connect-link">Connect QuickBooks</Link>
        </div>
      );
    case 'nothing_yet':
      return (
        <div className="flex flex-col items-start gap-2" data-testid="ledger-nothing-yet">
          <StateChip kind="not_recorded" label="No statements yet" />
          <p className={BODY}>Your QuickBooks is connected to this venture. No statement has been read yet.</p>
          <button type="button" className={BTN} onClick={onSync} data-testid="ledger-sync-first">Sync now</button>
        </div>
      );
    case 'elsewhere':
      return (
        <div className="flex flex-col items-start gap-2" data-testid="ledger-elsewhere">
          <span className={AMBER}>Other venture</span>
          <p className={BODY}>Your QuickBooks is connected to another venture. No statement has been read for this one, and Sync now is not offered here.</p>
          <Link className={LINK} to={connectHref(projectId)}>Connect it to this venture</Link>
        </div>
      );
    default:
      return (
        <>
          <p className={`${META} m-0`}>Amounts exactly as QuickBooks sent them. Never summed, rounded or converted, and never used for runway or burn. The ledger sits beside Mercury and your typed inputs; it replaces neither.</p>
          <div className={`grid items-start gap-4 ${phone ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {choice?.pl && <Statement s={choice.pl} phone={phone} onLine={onLine} />}
            {choice?.bs && <Statement s={choice.bs} phone={phone} onLine={onLine} />}
          </div>
        </>
      );
  }
}

/** One statement card: its period, basis, currency and revision; the figures it supports; its lines by section. */
function Statement({ s, phone, onLine }) {
  const [all, setAll] = useState(false);
  const corrected = correctedLabel(s);
  const groups = sectionGroups(s);
  const count = groups.reduce((n, g) => n + g.lines.length, 0);
  let shown = 0;
  const id = `ledger-${s.uid}`;
  return (
    <section className={CARD} aria-labelledby={`${id}-title`} data-testid={`ledger-statement-${s.report}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 id={`${id}-title`} className={H3}>{REPORT_TITLE[s.report]}</h3>
          <span className={META} data-testid="ledger-statement-meta">{statementMeta(s, { short: phone })}</span>
        </div>
        {corrected && <span className={AMBER} data-testid="ledger-corrected">{corrected}</span>}
      </div>
      {s.basis === 'unknown' && <p className={`${META} m-0`}>QuickBooks did not say cash or accrual. Shown as it came; never guessed.</p>}
      {s.period_mismatch && (
        <p className={`${META} m-0`} data-testid="ledger-period-differs"><span className={AMBER}>Different period</span> QuickBooks returned a different period than the one asked for; the period above is the one it returned.</p>
      )}
      <Supported s={s} phone={phone} />
      <div className="flex flex-col" role="list" aria-label={`${REPORT_TITLE[s.report]} lines`}>
        {groups.map((g) => {
          const lines = g.lines.filter(() => all || !phone || shown++ < PHONE_LINES);
          if (!lines.length) return null;
          return (
            <div key={g.section} className="flex flex-col">
              <span className={`${EYEBROW} mt-2 font-mono`} role="presentation">{g.section}</span>
              {lines.map((l) => (
                <div role="listitem" key={l.source_key}>
                  <button type="button" aria-haspopup="dialog" aria-label={lineName(l)} onClick={() => onLine({ statement: s, line: l })} data-testid={`ledger-line-${l.source_key}`}
                    className="flex min-h-[32px] w-full items-baseline justify-between gap-3 rounded-md px-1.5 py-1 text-left hover:bg-axal-ground max-lg:min-h-[44px] dark:hover:bg-gray-800">
                    <span className="flex min-w-0 flex-col">
                      <span className={`text-[12.5px] text-axal-ink dark:text-gray-100 ${l.total ? 'font-bold' : ''}`}>{l.label}</span>
                      {l.reason && <small className="text-[11px] text-axal-muted dark:text-gray-400">{l.reason}</small>}
                    </span>
                    <Amount l={l} />
                  </button>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {phone && !all && count > PHONE_LINES && (
        <button type="button" className={`${LINK} min-h-[44px] text-left text-[12.5px]`} onClick={() => setAll(true)} data-testid="ledger-all-lines">All {count} lines ›</button>
      )}
      <div className={`flex flex-wrap justify-between gap-2 ${META}`}>
        <span>Source {providerName(s.provider)}{s.imported_at ? ` · Read ${stampText(s.imported_at)}` : ''}</span>
        <span>Select a line to check it</span>
      </div>
    </section>
  );
}

function Supported({ s, phone }) {
  const rows = supportedRows(s);
  if (!rows.length) return null;
  return (
    <div aria-label="Figures this statement supports" role="group" data-testid="ledger-supported"
      className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2.5 dark:border-violet-400/40 dark:bg-violet-400/10">
      {rows.map((r) => {
        const f = r.figure;
        return (
          <div key={r.key} className="flex flex-wrap items-baseline justify-between gap-2" data-testid={`ledger-figure-${r.key}`}>
            <span className="flex min-w-0 flex-col">
              <span className="text-[12.5px] font-bold text-axal-ink dark:text-gray-100">{r.word}</span>
              {!phone && <small className={META}>{r.provenance}</small>}
            </span>
            {f.state === 'recorded' && <Amount l={{ state: /[1-9]/.test(f.amount) ? 'value' : 'zero', amount: f.amount }} />}
            {(f.state === 'not_recorded' || f.state === 'absent') && <span className="flex flex-col items-end"><StateChip kind="not_recorded" /><small className={META}>{f.reason}</small></span>}
            {f.state === 'unreadable' && <span className="flex flex-col items-end"><StateChip kind="unavailable" label="Unreadable" /><small className={META}>{f.reason}</small></span>}
          </div>
        );
      })}
    </div>
  );
}

/** A sync that stopped part-way: what was kept and what was not read, in the Worker's own sentence. */
export function Incomplete({ result, onRetry }) {
  // The Worker reads the statements in the order sent and stops at the first failure: the first `written.length` were kept.
  const sent = result.sent || [];
  const n = (result.written || []).length;
  const kept = sent.slice(0, n).map(sentName);
  const missed = sent.slice(n).map(sentName);
  return (
    <div role="status" className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 dark:border-amber-500/50 dark:bg-amber-500/10" data-testid="ledger-incomplete">
      <div className="flex flex-col gap-0.5 text-[12.5px] text-amber-900 dark:text-amber-200">
        <span className="flex items-center gap-1.5"><StateChip kind="partial" label="Incomplete" /><b>{isSentence(result.failed?.message) ? result.failed.message : 'The QuickBooks request could not be completed.'}</b></span>
        {kept.length > 0 && <span>Kept: {kept.join(', ')}.</span>}
        {missed.length > 0 && <span>Not read: {missed.join(', ')}.</span>}
      </div>
      <button type="button" className={BTN2} onClick={onRetry} data-testid="ledger-incomplete-retry">Try again</button>
    </div>
  );
}

