import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { quickbooksApi } from '../../lib/api/quickbooks.js';
import { connectorsApi } from '../../lib/api/connectors.js';
import { accountCompaniesApi } from '../../lib/api/accountCompanies.js';
import { financialStatementsApi } from '../../lib/api/financialStatements.js';
import { StateChip } from '../../ui/Honesty.jsx';
import Lightbox from '../../ui/Lightbox';
import { BTN } from './AccountCenter';
import ConnectorMark from './ConnectorMark';
import LedgerSyncSheet from '../raise/useoffunds/LedgerSyncSheet.jsx';
import { Incomplete } from '../raise/useoffunds/FromYourLedger.jsx';
import { dayText, stampText } from '../raise/useoffunds/ledgerModel.js';
import {
  DISCONNECT_FAILED, ENV_WORD, SIGN_IN_FAILED, connectionState, revocationFailed, editableVentures, fromRaise, ledgerHref, moveWarning,
  signInParams, signInReturn, statementRows, ventureName, ventureParam,
} from './quickbooksConnectorModel.js';

/**
 * D5836 part 3 (#5836, Raise v2 RA-38, RA-39, RA-40, RA-45 A, RA-46 B): the QuickBooks Online connector page at
 * `/account/connectors/quickbooks`, in place of the generic band and Your connection. The viewer's own one connection
 * (`GET /api/quickbooks/connection`): its status, venture, environment, Connected on, last complete sync and last
 * failure; the statements read for its venture; Manage with Sync now (the ledger's Sync sheet), Connect again and
 * Disconnect as Scope → Review → Result. Connecting chooses a venture the viewer can edit, and warns first when it moves
 * the connection from another venture (owner's Q4 A). The sign-in comes back here, or to Use of funds when it started
 * there, with its venture. The catalogue's own description and details are drawn below (`children`).
 */
const H2 = 'text-[15px] font-extrabold tracking-[-.01em] text-axal-ink dark:text-gray-100';
const CARD = 'flex min-w-0 flex-col gap-3 rounded-axal-sm border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
const DL = 'grid grid-cols-[170px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px] max-sm:grid-cols-[120px_minmax(0,1fr)]';
const DT = 'text-axal-muted dark:text-gray-400';
const DD = 'm-0 min-w-0 break-words text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';
const MUTED = 'text-[12px] text-axal-muted dark:text-gray-400';
const TAG = 'rounded border border-axal-hairline px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-[.06em] text-axal-ink dark:border-gray-700 dark:text-gray-200';
const OK = 'inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2 py-px text-[11px] font-bold text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300';
const AMBER = 'inline-flex items-center rounded-full border-[1.5px] border-dashed border-amber-500 bg-amber-50 px-2 py-px text-[11px] font-bold text-amber-800 dark:border-amber-500/60 dark:bg-amber-500/10 dark:text-amber-300';
const STATUS_TAG = { active: [OK, 'Active'], reconnect: [AMBER, 'Needs reconnect'], no_venture: [AMBER, 'Needs attention'], no_env: [AMBER, 'Needs attention'] };

/** The three reads: the connection, the viewer's ventures, and the bound venture's statements. */
function useReads() {
  const [conn, setConn] = useState(undefined);
  const [projects, setProjects] = useState(undefined);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setConn(undefined);
    quickbooksApi.connection().then((v) => { if (seq.current === n) setConn(v); }, (e) => { if (seq.current === n) setConn({ error: { status: e?.status ?? null } }); });
    accountCompaniesApi.projects().then((v) => { if (seq.current === n) setProjects(v?.projects ?? []); }, () => { if (seq.current === n) setProjects(null); });
  }, []);
  useEffect(() => { load(); }, [load]);
  return { conn, projects, reload: load };
}
function useStatements(projectId, round) {
  const [read, setRead] = useState(undefined);
  useEffect(() => {
    if (!projectId) { setRead(undefined); return undefined; }
    let live = true;
    setRead(undefined);
    financialStatementsApi.latest(projectId).then((v) => { if (live) setRead(v?.items ?? []); }, () => { if (live) setRead(null); });
    return () => { live = false; };
  }, [projectId, round]);
  return read;
}

export default function QuickBooksConnector({ p, back, phone = false, tagline = '', onChanged, children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { conn, projects, reload } = useReads();
  // Read once at mount, then stripped: the sign-in's return and the venture the address named.
  const [landing] = useState(() => ({ ret: signInReturn(location.search), venture: ventureParam(location.search), raise: fromRaise(location.search) }));
  useEffect(() => {
    if (!landing.ret) return;
    const q = new URLSearchParams(location.search);
    ['oauth', 'provider', 'reason'].forEach((k) => q.delete(k));
    navigate({ pathname: location.pathname, search: q.toString() ? `?${q}` : '', hash: location.hash }, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [round, setRound] = useState(0);
  const st = connectionState(conn);
  const bound = st.conn?.project_id ?? null;
  const statements = useStatements(st.state === 'active' ? bound : null, round);
  const [connecting, setConnecting] = useState(false);
  const [sync, setSync] = useState(false);
  const [lastSync, setLastSync] = useState(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const syncButton = useRef(null);
  // RA-39 step 3: back from Intuit, the first Sync sheet opens on the venture it was connected to.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!opened && landing.ret?.ok && st.state === 'active' && Number(bound) === Number(landing.ret.projectId)) { setOpened(true); setSync(true); }
  }, [opened, landing, st.state, bound]);

  const ventures = Array.isArray(projects) ? editableVentures(projects) : projects;
  const boundName = ventureName(projects, bound);
  const named = landing.venture ? ventureName(projects, landing.venture) : null;
  const elsewhere = st.state === 'active' && landing.venture && Number(landing.venture) !== Number(bound) ? landing.venture : null;
  const changed = () => { reload(); setRound((r) => r + 1); onChanged?.(); };
  const synced = (result) => { setSync(false); setLastSync(result); changed(); };
  const canSync = st.primary === 'sync';
  const raiseBack = landing.raise && (landing.venture || bound);

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="connector-page" data-state="ready" data-key="quickbooks" data-qb-state={st.state}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {back}
        {raiseBack && (
          <>
            <span aria-hidden="true" className="text-axal-faint dark:text-gray-600">|</span>
            <Link to={ledgerHref(landing.venture || bound)} className={`${BTN.link} text-[13px] max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center`} data-testid="qb-back-raise">‹ Back to Use of funds</Link>
          </>
        )}
      </div>
      <header data-testid="connector-page-band" className="flex min-w-0 flex-wrap items-center gap-4 rounded-axal-sm bg-axal-ground p-5 dark:bg-gray-800/60">
        <ConnectorMark p={p} size={phone ? 36 : 52} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className={`${phone ? 'text-[19px]' : 'text-2xl'} font-extrabold tracking-axal-heading text-axal-ink dark:text-gray-100`}>{p.display_name}</h1>
          {tagline && <p className="min-w-0 break-words text-[13.5px] leading-snug text-axal-muted dark:text-gray-400" data-testid="connector-page-tagline">{tagline}</p>}
          <div className="flex flex-wrap items-center gap-1.5" data-testid="qb-tags">
            {p.status === 'beta' && <span className={TAG}>Beta</span>}
            {st.conn?.environment === 'sandbox' && <span className={TAG}>Sandbox</span>}
            {!p.tier && !phone && <span className={TAG}>Free</span>}
            <span className={TAG}>Read only</span>
          </div>
        </div>
      </header>

      {landing.ret && (landing.ret.ok
        ? (st.state === 'active' && (
          <div role="status" className="rounded-axal-sm border border-emerald-300 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200" data-testid="qb-connected">
            <b>Connected{boundName ? ` to ${boundName}` : ''}.</b> Nothing was read yet. Choose what to sync.
          </div>
        ))
        : <p role="alert" className="m-0 rounded-axal-sm border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200" data-testid="qb-signin-failed">{SIGN_IN_FAILED}</p>)}

      {st.conn?.environment === 'sandbox' && !phone && (
        <div role="status" className="rounded-axal-sm border border-axal-hairline bg-white px-3 py-2 text-[13px] dark:border-gray-800 dark:bg-gray-900" data-testid="qb-sandbox">
          <b className="text-axal-ink dark:text-gray-100">Sandbox connection</b> <span className={MUTED}>This connection reads a QuickBooks sandbox company, not a live company’s books.</span>
        </div>
      )}

      {lastSync?.state === 'incomplete' && <Incomplete result={lastSync} onRetry={() => setSync(true)} />}

      <QuickBooksConnectionCard st={st} boundName={boundName} projects={projects} onRetry={reload} />

      {elsewhere && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-axal-sm border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-200" data-testid="qb-other-venture">
          <span><span className={AMBER}>Other venture</span> Your QuickBooks is connected to <b>{boundName ?? 'another venture'}</b>, not {named ?? 'this one'}.</span>
          <button type="button" className={BTN.ghost} onClick={() => setConnecting(true)} data-testid="qb-connect-here">Connect to {named ?? 'this venture'}</button>
        </div>
      )}

      {st.state === 'active' && !phone && <StatementsCard name={boundName} read={statements} projectId={bound} />}

      {st.conn && (
        <section className={CARD} aria-labelledby="qb-manage">
          <h2 id="qb-manage" className={H2}>Manage</h2>
          <ManageRow title="Sync now" text="Read statements for the periods you choose. Nothing in QuickBooks changes." hidden={phone}>
            <button type="button" ref={syncButton} className={canSync ? BTN.primary : BTN.ghost} disabled={!canSync} onClick={() => setSync(true)} data-testid="qb-sync">Sync now</button>
          </ManageRow>
          <ManageRow title="Connect again" text={`Sign in with Intuit again, for this or another venture.${st.conn.connected_at ? ` Connected on stays ${dayText(String(st.conn.connected_at).slice(0, 10))}.` : ''}`} phone={phone}>
            <button type="button" className={canSync ? BTN.ghost : BTN.primary} onClick={() => setConnecting(true)} data-testid="qb-connect-again">Connect again</button>
          </ManageRow>
          <ManageRow title="Disconnect" text="Revokes the grant at Intuit. Statements already read stay, with their versions." phone={phone}>
            <button type="button" className={BTN.ghost} onClick={() => setDisconnecting(true)} disabled={!p.connection?.uid} data-testid="qb-disconnect">Disconnect…</button>
          </ManageRow>
        </section>
      )}

      {(st.state === 'none' || connecting) && (
        <ConnectPanel conn={st.conn} ventures={ventures} preferred={landing.venture ?? bound} raise={landing.raise} onCancel={st.conn ? () => setConnecting(false) : null} onRetry={reload} />
      )}

      {children}

      {phone && st.conn && (
        <div className="sticky bottom-0 -mx-[22px] border-t border-axal-hairline bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-950">
          <button type="button" className={`${BTN.primary} w-full min-h-[44px]`} disabled={!canSync} onClick={() => setSync(true)} data-testid="qb-sync-phone">Sync now</button>
        </div>
      )}

      {sync && canSync && (
        <LedgerSyncSheet projectId={bound} connection={st.conn} onSynced={synced} onClose={() => { setSync(false); syncButton.current?.focus?.(); }} />
      )}
      {disconnecting && (
        <DisconnectFlow uid={p.connection?.uid} env={st.conn?.environment} name={boundName} count={Array.isArray(statements) ? statements.length : null} projectId={bound}
          onClose={() => setDisconnecting(false)} onDone={changed} />
      )}
    </div>
  );
}

function ManageRow({ title, text, children, hidden = false, phone = false }) {
  if (hidden) return null;
  return (
    <div className={`flex items-center justify-between gap-3 border-t border-axal-hairline pt-3 first-of-type:border-0 dark:border-gray-800 ${phone ? 'flex-col items-stretch' : ''}`}>
      <div className="flex min-w-0 flex-col">
        <b className="text-[13px] text-axal-ink dark:text-gray-100">{title}</b>
        {!phone && <span className={MUTED}>{text}</span>}
      </div>
      {children}
    </div>
  );
}

/** Your connection: the facts of the one connection, each Not recorded with its reason when the read does not hold it. */
export function QuickBooksConnectionCard({ st, boundName, projects, onRetry }) {
  if (st.state === 'loading') {
    return (
      <section className={CARD} aria-busy="true" data-testid="qb-loading">
        <span className="sr-only" role="status">Loading the connection</span>
        {['40%', '100%', '85%', '100%'].map((w, i) => <span key={i} className="block h-3.5 rounded bg-gray-200 dark:bg-gray-700" style={{ width: w }} />)}
      </section>
    );
  }
  if (st.state === 'unreadable') {
    return (
      <section role="alert" className={CARD} data-testid="qb-unreadable">
        <span className="flex items-center gap-2"><StateChip kind="unavailable" label="Unreadable" /><b className="text-[13px] text-axal-ink dark:text-gray-100">The connection couldn’t be read.</b></span>
        <p className={`${MUTED} m-0`}>It is not “not connected”. The description and details still show.</p>
        <button type="button" className={`${BTN.ghost} self-start`} onClick={onRetry} data-testid="qb-retry">Try again</button>
      </section>
    );
  }
  if (st.state === 'none') return null;
  const c = st.conn;
  const [cls, word] = STATUS_TAG[st.state];
  return (
    <section className={CARD} aria-labelledby="qb-conn">
      <h2 id="qb-conn" className={H2}>Your connection</h2>
      <dl className={DL} data-testid="qb-connection">
        <dt className={DT}>Status</dt><dd className={DD}><span className={cls} data-testid="qb-status">{word}</span></dd>
        <dt className={DT}>QuickBooks company</dt>
        <dd className={DD}>{c.realm_bound ? 'A QuickBooks company is connected' : <StateChip kind="not_recorded" label="No company bound" />}</dd>
        <dt className={DT}>Venture</dt>
        <dd className={DD} data-testid="qb-venture">{!c.project_id
          ? <StateChip kind="not_recorded" label="Not connected to a venture" />
          : boundName ?? (projects === null ? <StateChip kind="unavailable" label="Unreadable" /> : projects === undefined ? '…' : 'A venture you can no longer open')}</dd>
        <dt className={DT}>Environment</dt>
        <dd className={DD} data-testid="qb-env">{ENV_WORD[c.environment] ?? (
          <span className="flex flex-col"><StateChip kind="not_recorded" /><small className={MUTED}>An older connection does not say whether it reads the sandbox or production.</small></span>
        )}</dd>
        <dt className={DT}>Connected on</dt>
        <dd className={DD}>{c.connected_at ? <><span className={MONO}>{dayText(String(c.connected_at).slice(0, 10))}</span> <span className={MUTED}>first connect; reconnecting keeps it</span></> : <StateChip kind="not_recorded" />}</dd>
        <dt className={DT}>Last complete sync</dt>
        <dd className={DD} data-testid="qb-last-sync">{c.last_complete_sync_at ? <span className={MONO}>{stampText(c.last_complete_sync_at)}</span> : <StateChip kind="not_recorded" label="Not synced yet" />}</dd>
        <dt className={DT}>Last failure</dt>
        <dd className={DD} data-testid="qb-failure">{st.failure
          ? <span className="flex flex-col"><span>{st.failure.sentence || 'The QuickBooks request could not be completed.'}</span><small className={`${MONO} ${MUTED}`}>{st.failure.code}</small></span>
          : <span className={`${MONO} ${MUTED}`}>None</span>}</dd>
      </dl>
      {st.state === 'reconnect' && <p className="m-0 text-[12.5px] text-amber-800 dark:text-amber-200" data-testid="qb-reconnect-note">QuickBooks no longer accepts this connection. Connect QuickBooks again.</p>}
    </section>
  );
}

/** Statements read for the bound venture: the latest revision of each, as Use of funds draws them. */
export function StatementsCard({ name, read, projectId }) {
  const rows = Array.isArray(read) ? statementRows(read) : [];
  const title = `Statements read for ${name ?? 'this venture'}`;
  return (
    <section className={CARD} aria-labelledby="qb-stm" data-testid="qb-statements">
      <h2 id="qb-stm" className={H2}>{title}</h2>
      {read === undefined && <span role="status" className={MUTED}>Reading the statements…</span>}
      {read === null && <span className="flex items-center gap-2 text-[13px]" data-testid="qb-statements-unreadable"><StateChip kind="unavailable" label="Unreadable" /> The statements couldn’t be read. This is not “no statements”.</span>}
      {Array.isArray(read) && !rows.length && <span className="flex items-center gap-2 text-[13px]" data-testid="qb-statements-none"><StateChip kind="not_recorded" label="No statements yet" /> Nothing has been read for this venture. Sync now reads the first.</span>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-[12.5px]">
            <caption className="sr-only">{title}</caption>
            <thead><tr className={DT}>{['Report', 'Latest period', 'Basis', 'Revision', 'Read on'].map((h) => <th key={h} scope="col" className="py-1.5 pr-4 font-semibold">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.uid} className="border-t border-axal-hairline text-axal-ink dark:border-gray-800 dark:text-gray-100" data-testid="qb-statement-row">
                  <th scope="row" className="py-1.5 pr-4 font-bold">{r.report}{r.corrected && <span className={`${AMBER} ml-2`}>{r.corrected}</span>}</th>
                  <td className={`${MONO} py-1.5 pr-4`}>{r.period}</td>
                  <td className="py-1.5 pr-4">{r.basis}</td>
                  <td className={`${MONO} py-1.5 pr-4`}>{r.revision}</td>
                  <td className={`${MONO} py-1.5 pr-4`}>{r.read ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {projectId && <Link to={ledgerHref(projectId)} className={`${BTN.link} self-start`} data-testid="qb-open-raise">Open in Raise › Use of funds ›</Link>}
    </section>
  );
}

/** RA-39 step 1: the venture to connect, then Intuit's sign-in; the move warning (Q4 A) comes first when it moves. */
export function ConnectPanel({ conn, ventures, preferred, raise, onCancel, onRetry, initialWarn = null }) {
  const list = Array.isArray(ventures) ? ventures : [];
  const [chosen, setChosen] = useState(() => (list.find((v) => v.id === Number(preferred)) ?? list[0])?.id ?? null);
  useEffect(() => { if (chosen == null && list.length) setChosen((list.find((v) => v.id === Number(preferred)) ?? list[0]).id); }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [warn, setWarn] = useState(initialWarn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const venture = list.find((v) => v.id === chosen) ?? null;
  const go = async () => {
    if (!venture || busy) return;
    setBusy(true); setError(false); setWarn(null);
    try {
      const out = await connectorsApi.oauthStart('quickbooks', signInParams(venture.id, raise), venture.company_id ? { companyId: venture.company_id } : undefined);
      const url = new URL(out?.authorize_url);
      if (url.origin !== 'https://appcenter.intuit.com' || url.username || url.password) throw new Error('unsafe');
      window.location.assign(url.href);
    } catch { setError(true); setBusy(false); }
  };
  const signIn = () => { const m = moveWarning(conn, chosen); if (m) setWarn(m); else go(); };
  const nameOf = (vid) => list.find((v) => v.id === Number(vid))?.name ?? 'another venture';
  return (
    <section className={CARD} aria-labelledby="qb-connect" data-testid="qb-connect">
      <h2 id="qb-connect" className={H2}>Choose the venture to connect</h2>
      <p className={`${MUTED} m-0`}>Only ventures you can edit are listed. A venture where you are an advisor or investor is not listed.</p>
      {ventures === undefined && <span role="status" className={MUTED}>Reading your ventures…</span>}
      {ventures === null && (
        <span role="alert" className="flex flex-wrap items-center gap-2 text-[13px]"><StateChip kind="unavailable" label="Unreadable" /> Your ventures couldn’t be read.
          <button type="button" className={BTN.ghost} onClick={onRetry}>Try again</button></span>
      )}
      {Array.isArray(ventures) && !list.length && <span className="flex items-center gap-2 text-[13px]" data-testid="qb-no-ventures"><StateChip kind="not_recorded" label="No venture you can edit" /> QuickBooks connects to a venture you found or are on the team of.</span>}
      {list.length > 0 && (
        <div role="radiogroup" aria-label="Venture" className="flex flex-col gap-1.5" data-testid="qb-ventures">
          {list.map((v) => (
            <button key={v.id} type="button" role="radio" aria-checked={v.id === chosen} onClick={() => setChosen(v.id)} data-testid={`qb-venture-${v.id}`}
              className={`flex min-h-[44px] items-center justify-between gap-2 rounded-axal-sm border px-3 text-left text-[13px] ${v.id === chosen
                ? 'border-violet-600 bg-violet-50 text-violet-900 dark:border-violet-400 dark:bg-violet-400/10 dark:text-violet-100'
                : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}>
              <b>{v.name}</b><small className={MUTED}>{v.seat}</small>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN.primary} disabled={!venture || busy} onClick={signIn} data-testid="qb-sign-in">{busy ? 'Opening sign-in…' : 'Sign in with Intuit'}</button>
        {onCancel && <button type="button" className={BTN.ghost} onClick={onCancel}>Cancel</button>}
      </div>
      <p className={`${MUTED} m-0`}>Opens Intuit in this tab. Nothing is read until you sync.</p>
      {error && <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="qb-sign-in-error">Intuit’s sign-in could not be opened. Try again.</p>}
      {warn && (
        <Lightbox label={`Move your QuickBooks to ${nameOf(warn.to)}?`} title={`Move your QuickBooks to ${nameOf(warn.to)}?`} onClose={() => setWarn(null)} width={560} testId="qb-move"
          footer={(
            <>
              <button type="button" className={BTN.ghost} onClick={() => setWarn(null)}>Cancel</button>
              <button type="button" className={BTN.primary} onClick={go} disabled={busy} data-testid="qb-move-continue">Continue</button>
            </>
          )}>
          <div className="flex flex-col gap-3 px-5 py-4 text-[13px] text-axal-ink dark:text-gray-200" data-testid="qb-move-body">
            <p className="m-0">Connecting moves your QuickBooks from {nameOf(warn.from)} to {nameOf(warn.to)}. {nameOf(warn.from)}’s syncs stop; statements already read stay.</p>
            <dl className={DL}>
              <dt className={DT}>Now connected to</dt><dd className={DD}>{nameOf(warn.from)}</dd>
              <dt className={DT}>After</dt><dd className={DD}><b>{nameOf(warn.to)}</b></dd>
              <dt className={DT}>Connected on</dt><dd className={DD}>{conn?.connected_at ? <span className={MONO}>{dayText(String(conn.connected_at).slice(0, 10))} · does not change</span> : 'does not change'}</dd>
            </dl>
          </div>
        </Lightbox>
      )}
    </section>
  );
}

/** RA-40 B: Disconnect as Scope → Review → Result; Intuit not confirming keeps the connection (503). */
export function DisconnectFlow({ uid, env, name, count, projectId, onClose, onDone, initialStep = 'scope', initialIntuit = true }) {
  const [step, setStep] = useState(initialStep);
  const [busy, setBusy] = useState(false);
  const [intuit, setIntuit] = useState(initialIntuit);
  const go = async () => {
    setBusy(true);
    try { await connectorsApi.disconnect(uid); setStep('done'); onDone?.(); }
    // Only the Worker's 503 `quickbooks_revocation_failed` is Intuit not confirming; anything else is said plainly.
    catch (e) { setIntuit(revocationFailed(e)); setStep('failed'); }
    finally { setBusy(false); }
  };
  const titles = { scope: 'Disconnect QuickBooks Online?', review: 'Review the disconnection', done: 'QuickBooks Online is disconnected', failed: 'Disconnect failed' };
  const footer = {
    scope: <><button type="button" className={BTN.ghost} onClick={onClose}>Cancel</button><button type="button" className={BTN.primary} onClick={() => setStep('review')} data-testid="qb-disconnect-review">Review</button></>,
    review: <><button type="button" className={BTN.ghost} onClick={() => setStep('scope')} disabled={busy}>Back</button><button type="button" className={BTN.dangerSolid} onClick={go} disabled={busy} data-testid="qb-disconnect-confirm">{busy ? 'Disconnecting…' : 'Disconnect'}</button></>,
    done: <button type="button" className={BTN.ghost} onClick={onClose}>Close</button>,
    failed: <><button type="button" className={BTN.ghost} onClick={onClose}>Close</button><button type="button" className={BTN.primary} onClick={go} disabled={busy} data-testid="qb-disconnect-retry">Try again</button></>,
  }[step];
  return (
    <Lightbox label={titles[step]} title={titles[step]} eyebrow={step === 'scope' ? '1 Scope › 2 Review › 3 Result' : step === 'review' ? '2 Review · of 3' : '3 Result'} onClose={onClose} width={480} testId="qb-disconnect-flow" focusKey={step} footer={footer}>
      <div className="flex flex-col gap-3 px-5 py-4 text-[13px] text-axal-ink dark:text-gray-200" data-testid={`qb-disconnect-${step}`}>
        {step === 'scope' && (
          <dl className={DL}>
            <dt className={DT}>Connection</dt><dd className={DD}>Yours{ENV_WORD[env] ? ` · ${ENV_WORD[env]}` : ''}</dd>
            <dt className={DT}>Venture</dt><dd className={DD}>{name ?? <StateChip kind="not_recorded" />}</dd>
            <dt className={DT}>Statements</dt><dd className={DD}>{count == null ? 'Already read ones stay' : `${count} read · they stay`}</dd>
          </dl>
        )}
        {step === 'review' && (
          <>
            <p className="m-0">Revokes the grant at Intuit. Statements already read stay, with their versions.</p>
            <p className={`${MUTED} m-0`}>Sync now stops for {name ?? 'this venture'} until someone connects again. Pins on these statements stay.</p>
          </>
        )}
        {step === 'done' && (
          <div role="status" className="flex flex-col gap-1">
            <b>QuickBooks Online is disconnected.</b>
            <span>Intuit confirmed. {count == null ? 'The statements already read stay' : `The ${count} statement${count === 1 ? '' : 's'} read stay`} in Use of funds.</span>
            {projectId && <Link to={ledgerHref(projectId)} className={`${BTN.link} self-start`}>Open Use of funds</Link>}
          </div>
        )}
        {step === 'failed' && (
          <div role="alert" className="flex flex-col gap-1 rounded-axal-sm border border-red-200 bg-red-50 px-3 py-2 text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200" data-testid="qb-disconnect-failed-note">
            {intuit ? <><b>{DISCONNECT_FAILED.title}</b><span>{DISCONNECT_FAILED.body}</span></> : <><b>{DISCONNECT_FAILED.other}</b><span>{DISCONNECT_FAILED.body}</span></>}
          </div>
        )}
      </div>
    </Lightbox>
  );
}
