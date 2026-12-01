import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Sheet, Unrecorded, Unreadable } from '../../../ui';
import { releaseAdminApi as api } from '../../../lib/api/releaseAdmin.js';
import AdminBoardFrame from '../../admin/AdminBoardFrame';
import {
  BASE_PATH, TABS, AUDIENCES, audienceOf, scopeFrom, scopeSearch, scopeName, lineStateOf, LINE_STATES, summaryOf,
  countWords, servingOf, shortDigest, personName, stamp, readState, refusalOf, isStale, newKey, nameProblem,
} from './releasesModel';

/**
 * HQ › Platform › Releases (D5585 part 23, #5585, #8608): boards WG-21 (Lines, with Register a line and the scope
 * picker) and WG-22 (One release line, with Rename and Re-pin) of the "WorkGraph Release Administration and Review"
 * canvas (D5580-p7), at the owner's route A, `/admin/platform/releases`. Super Admin, HQ only; every read and write goes
 * to /api/admin/work-graph/releases, which answers 404 `release_admin_off` until its owner switches it on, and that is
 * drawn as its own Off state, never an empty list. Writes ask for a TOTP sign-in and a recent step-up (`request()`).
 *
 * The canvas is the layout; the platform is the data. Every figure says what it counts and for which company; a read that
 * fails says so with Try again; a value no store holds reads Not recorded. Outbox, Authorities and Distribution (WG-24 to
 * WG-26), one release (WG-23) and the reviewer's page (WG-27) are later slices.
 */

const CARD = 'rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
const HEAD = 'border-b border-axal-hairline bg-axal-ground/60 px-3 py-2 text-left font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:border-gray-800 dark:bg-gray-800/40 dark:text-gray-400';
const CELL = 'border-b border-axal-hairline px-3 py-2 align-top text-[12px] text-axal-ink dark:border-gray-800 dark:text-gray-100';
const SMALL = 'text-[11px] text-axal-muted dark:text-gray-400';
const MONO = 'font-mono tabular-nums';
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700';
const BTN = `inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-gray-50 disabled:opacity-55 md:min-h-[34px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;
const PRIMARY = `inline-flex min-h-[44px] items-center justify-center rounded-lg bg-emerald-700 px-3 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-55 md:min-h-[34px] dark:bg-emerald-600 dark:hover:bg-emerald-500 ${FOCUS}`;
const INPUT = `min-h-[44px] w-full rounded-lg border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink md:min-h-[36px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 ${FOCUS}`;
const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  bad: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300',
};

function useRead(fn, deps) {
  const [state, setState] = useState({ read: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ read: null, error: null });
    Promise.resolve().then(fn).then(
      (read) => { if (live) setState({ read, error: null }); },
      (error) => { if (live) setState({ read: null, error: error || { status: 0 } }); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);
  return { ...state, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}

export default function ReleasesPage() {
  const { line } = useParams();
  const { search } = useLocation();
  const scopes = useRead(() => api.scopes(), []);
  const status = useRead(() => api.status(), []);
  const scopesState = readState(scopes.read, scopes.error);
  const scope = scopesState.kind === 'read' ? scopeFrom(search, scopes.read.scopes) : null;
  return (
    <AdminBoardFrame workspace="Releases" note="Eadwyn reads this company's release lines. It proposes; nothing here publishes on its own." data-testid="hq-releases-frame">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 p-4 md:p-6">
        {scopesState.kind === 'off' && <Off />}
        {scopesState.kind === 'refused' && <Refused message={scopesState.message} />}
        {scopesState.kind === 'unreadable' && <Unreadable what="the companies with release lines" claim="This is not a claim that no company has release lines." onRetry={scopes.reload} size="block" />}
        {scopesState.kind === 'loading' && <Skeleton rows={4} />}
        {scopesState.kind === 'read' && (
          line
            ? <LineView scope={scope} scopes={scopes.read.scopes} lineUid={line} switches={status.read?.switches} statusError={status.error} />
            : <LinesView scope={scope} scopes={scopes.read.scopes} switches={status.read?.switches} statusError={status.error} onScopesChanged={scopes.reload} />
        )}
      </div>
    </AdminBoardFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Frame parts

function Crumbs({ here, scope }) {
  return (
    <nav aria-label="Breadcrumb" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">
      <Link to="/admin/platform" className={`hover:underline ${FOCUS}`}>Platform</Link> ›{' '}
      {here ? <Link to={`${BASE_PATH}${scopeSearch(scope)}`} className={`hover:underline ${FOCUS}`}>Releases</Link> : <span className="text-axal-ink dark:text-gray-100">Releases</span>}
      {here && <> › <span className="text-axal-ink dark:text-gray-100">{here}</span></>}
    </nav>
  );
}

/** The deployment's three release switches, each with its word (WG-21's chips), read from `/status`. */
function Switches({ switches, error }) {
  if (error) return <span className={SMALL}>Switches <Unrecorded reason="the switch read failed" /></span>;
  if (!switches) return <span className={SMALL}>Reading switches…</span>;
  const one = (name, on) => (
    <span key={name} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${on ? TONE.ok : TONE.muted}`}>
      <span aria-hidden="true">{on ? '●' : '○'}</span>{name} <b>{on ? 'On' : 'Off'}</b>
    </span>
  );
  return <div role="group" aria-label="Release switches on this deployment" className="flex flex-wrap gap-1.5">{one('Admin', switches.admin)}{one('Delivery', switches.delivery)}{one('Public sites', switches.sites)}</div>;
}

/** The company switcher on this page: only companies with release lines (WG-21C), with the tenant id and line count. */
function ScopePicker({ scope, scopes }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (!scopes.length) return null;
  const value = scope ? `${scope.tenantId}:${scope.companyId}` : '';
  return (
    <label className="flex flex-col gap-1 text-[11px] font-semibold text-axal-muted dark:text-gray-400">
      Company
      <select value={value} onChange={(e) => { const [t, c] = e.target.value.split(':'); navigate(`${pathname.startsWith(`${BASE_PATH}/lines/`) ? BASE_PATH : pathname}?tenant=${t}&company=${c}`); }}
        className={`${INPUT} md:w-[320px]`} data-testid="releases-scope">
        {scope?.unlisted && <option value={value}>Company {scope.companyId} · tenant {scope.tenantId} · not listed</option>}
        {scopes.map((s) => (
          <option key={`${s.tenantId}:${s.companyId}`} value={`${s.tenantId}:${s.companyId}`}>
            {s.companyName || `Company ${s.companyId} (name not recorded)`}{s.companyArchived ? ' · archived' : ''} · tenant {s.tenantId} · {countWords(s.lines, 'line', 'lines')}
          </option>
        ))}
      </select>
    </label>
  );
}

function Header({ scope, scopes, switches, statusError, title, sub, here, children }) {
  return (
    <>
      <Crumbs here={here} scope={scope} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          {title}
          <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-400">{sub}</p>
        </div>
        <div className="flex flex-col items-start gap-2 md:items-end">
          <Switches switches={switches} error={statusError} />
          <ScopePicker scope={scope} scopes={scopes} />
          {children}
        </div>
      </header>
    </>
  );
}

function Tabs({ scope, counts }) {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Release administration" className="flex gap-1 overflow-x-auto border-b border-axal-hairline dark:border-gray-800">
      {TABS.map((t) => {
        const on = t.key === 'lines' ? (pathname === BASE_PATH || pathname.startsWith(`${BASE_PATH}/lines`)) : pathname.startsWith(t.path);
        const cls = `min-h-[44px] shrink-0 px-3 py-2 text-[13px] font-semibold md:min-h-0 ${FOCUS} ${on ? 'border-b-2 border-emerald-700 text-axal-ink dark:border-emerald-400 dark:text-white' : 'text-axal-muted dark:text-gray-400'}`;
        if (!t.built) return <span key={t.key} className={`${cls} cursor-not-allowed opacity-60`} aria-disabled="true" title="Built in a later slice">{t.label} <span className="text-[11px] font-normal">· later</span></span>;
        return <Link key={t.key} to={`${t.path}${scopeSearch(scope)}`} aria-current={on ? 'page' : undefined} className={`${cls} hover:text-axal-ink dark:hover:text-white`}>{t.label}{counts?.[t.key] != null && <span className="ml-1.5 text-[11px] font-normal text-axal-muted dark:text-gray-400">{counts[t.key]}</span>}</Link>;
      })}
    </nav>
  );
}

function Foot({ cost, at }) {
  return (
    <p className={`flex flex-wrap gap-x-4 gap-y-1 ${SMALL}`}>
      {cost?.d1Statements != null && <span>Read cost: {countWords(cost.d1Statements, 'D1 statement', 'D1 statements')}</span>}
      {at && <span>Read {at}</span>}
      <span>Writes ask for a TOTP sign-in and a recent step-up</span>
    </p>
  );
}

function Off() {
  return (
    <section className={CARD} role="status" data-testid="releases-off">
      <p className="flex items-center gap-2 text-[14px] font-bold text-axal-ink dark:text-white"><span aria-hidden="true">⏻</span>Release administration is off on this deployment</p>
      <p className={`mt-1 ${SMALL}`}>Its owner turns it on (WORK_GRAPH_RELEASE_ADMIN). Nothing is read while it is off, so nothing is shown as empty.</p>
    </section>
  );
}

function Refused({ message }) {
  return (
    <section className={CARD} role="status" data-testid="releases-refused">
      <p className="flex items-center gap-2 text-[14px] font-bold text-axal-ink dark:text-white"><span aria-hidden="true">⦸</span>Refused</p>
      <p className={`mt-1 ${SMALL}`}>{message || 'Release administration is for Super Admins on HQ.'} A Super Admin can grant access.</p>
    </section>
  );
}

function Skeleton({ rows = 3 }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-2">
      <div className="h-8 w-64 animate-pulse rounded bg-gray-200 dark:bg-gray-800" />
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-12 animate-pulse rounded bg-gray-200 dark:bg-gray-800" />)}
    </div>
  );
}

const Uid = ({ children }) => <code className="rounded bg-gray-100 px-1 font-mono text-[11px] text-gray-800 dark:bg-gray-800 dark:text-gray-200">{children}</code>;

function Digest({ value }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <Unrecorded reason="no digest" />;
  const copy = () => { try { navigator.clipboard?.writeText(value).then(() => setCopied(true), () => {}); } catch { /* no clipboard */ } };
  return (
    <span className="inline-flex items-center gap-1">
      <code className="font-mono text-[11px]">{shortDigest(value)}…</code>
      <button type="button" onClick={copy} className={`min-h-[44px] rounded px-1 text-[11px] font-semibold text-emerald-800 md:min-h-0 dark:text-emerald-300 ${FOCUS}`} aria-label="Copy the full digest">{copied ? '✓ Copied' : '⧉ Copy'}</button>
    </span>
  );
}

const Audience = ({ value }) => { const a = audienceOf(value); return <span className="inline-flex items-center gap-1 font-semibold"><span aria-hidden="true">{a.glyph}</span>{a.label}</span>; };

function StateChip({ kind }) {
  const s = LINE_STATES[kind];
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE[s.tone]}`}><span aria-hidden="true">{s.glyph}</span>{s.label}</span>;
}

function Person({ people, id }) {
  const name = personName(people, id);
  return name ? <span>{name}</span> : <Unrecorded reason="no name the answer could give" />;
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-21 · Lines

function LinesView({ scope, scopes, switches, statusError, onScopesChanged }) {
  const lines = useRead(() => (scope ? api.lines(scope) : Promise.resolve(null)), [scope?.tenantId, scope?.companyId]);
  const st = readState(lines.read, lines.error);
  const [registering, setRegistering] = useState(false);
  const opener = useRef(null);
  const navigate = useNavigate();
  const company = scopeName(scope);
  const sum = summaryOf(st.kind === 'read' ? st.read.lines : []);
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError}
        title={<h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Releases</h1>}
        sub="What each release line in this company publishes, what each release still lacks, and what went out and where. Every change acts only at the version you reviewed.">
        {scope && <button ref={opener} type="button" className={PRIMARY} onClick={() => setRegistering(true)} data-testid="releases-register">Register a line</button>}
      </Header>
      <Tabs scope={scope} counts={st.kind === 'read' ? { lines: countWords(sum.all, 'line', 'lines') } : null} />
      <LinesContent scope={scope} state={st} onRetry={lines.reload} onRegister={() => setRegistering(true)} />
      {registering && scope && (
        <RegisterSheet scope={scope} company={company} opener={opener} onClose={() => setRegistering(false)}
          onRegistered={(uid) => { setRegistering(false); onScopesChanged?.(); navigate(`${BASE_PATH}/lines/${encodeURIComponent(uid)}${scopeSearch(scope)}`); }} />
      )}
    </>
  );
}

/** WG-21's body for one read state (exported for the page's test): the summary strip and the lines, or the state. */
export function LinesContent({ scope, state: st, onRetry, onRegister, now = new Date().toISOString() }) {
  const company = scopeName(scope);
  const list = st.kind === 'read' ? st.read.lines : [];
  const sum = summaryOf(list);
  return (
    <>
      {!scope && <Empty title="No company has release lines yet." body="A line is registered for one company. Choose a company with release lines, or register the first line from a company's own address (?tenant=…&company=…)." />}
      {scope && st.kind === 'off' && <Off />}
      {scope && st.kind === 'refused' && <Refused message={st.message} />}
      {scope && st.kind === 'unreadable' && <Unreadable what={`the release lines of ${company}`} claim={`This is not a claim that ${company} has no release lines.`} onRetry={onRetry} size="block" />}
      {scope && st.kind === 'loading' && <Skeleton rows={4} />}
      {scope && st.kind === 'read' && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="releases-summary">
            <SumTile label="Published" n={sum.published} words={`${sum.published === 1 ? 'line' : 'lines'} in ${company} · the pointer names a release`} chip="published" />
            <SumTile label="Never published" n={sum.never} words={`${sum.never === 1 ? 'line' : 'lines'} in ${company} · the pointer names no release yet`} chip="never" />
            <SumTile label="All lines" n={sum.all} words={`${sum.all === 1 ? 'line' : 'lines'} in ${company} · read ${stamp(now)}`} />
          </div>
          {list.length === 0
            ? <Empty title={`No release lines are recorded for ${company}.`} body="Register a line to start one. A line is created empty; its first release is cut from the work graph." action={<button type="button" className={PRIMARY} onClick={() => onRegister()}>Register a line</button>} />
            : <LinesTable lines={list} people={st.read.people} scope={scope} company={company} />}
          <Foot cost={st.read.cost} />
        </>
      )}
    </>
  );
}

function SumTile({ label, n, words, chip }) {
  return (
    <div className={CARD}>
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">{label}</p>
      <p className="mt-1 flex items-center gap-2"><b className="text-[22px] text-axal-ink dark:text-white">{n}</b>{chip && <StateChip kind={chip} />}</p>
      <p className={SMALL}>{words}</p>
    </div>
  );
}

function Empty({ title, body, action }) {
  return (
    <section className={CARD} data-testid="releases-empty">
      <p className="text-[14px] font-bold text-axal-ink dark:text-white">{title}</p>
      <p className={`mt-1 ${SMALL}`}>{body}</p>
      {action && <div className="mt-3">{action}</div>}
    </section>
  );
}

function LineName({ line }) {
  return line.lineName
    ? <b className="text-[13px]">{line.lineName}</b>
    : <span className="inline-flex items-center gap-1"><Unrecorded reason="no name yet" /><span className={SMALL}>no name yet</span></span>;
}

function LinesTable({ lines, people, scope, company }) {
  return (
    <section className={`${CARD} p-0`} aria-labelledby="ln-h">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 id="ln-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Release lines <span className={SMALL}>· {countWords(lines.length, 'line', 'lines')} in {company} · up to 100</span></h2>
      </div>
      <div className="hidden md:block">
        <table className="w-full border-collapse" data-testid="releases-lines-table">
          <thead><tr>{['Line', 'Audience', 'Project', 'Pointer names', 'Head seq', 'Releases', 'Created', ''].map((h) => <th key={h || 'open'} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.lineAssetUid}>
                <td className={CELL}><div className="flex flex-col gap-0.5"><LineName line={l} /><Uid>{l.lineAssetUid}</Uid></div></td>
                <td className={CELL}><Audience value={l.audience} /></td>
                <td className={CELL}>{l.projectName || (l.projectId ? <Unrecorded reason="the project's name was not found" /> : <span className={SMALL}>No project</span>)}</td>
                <td className={CELL}><div className="flex flex-col items-start gap-1">{l.headManifestUid && <Uid>{l.headManifestUid}</Uid>}<StateChip kind={lineStateOf(l)} /></div></td>
                <td className={`${CELL} ${MONO}`}>{l.headSeq}</td>
                <td className={`${CELL} ${MONO}`}>{l.manifests}</td>
                <td className={CELL}><div className="flex flex-col"><Person people={people} id={l.createdByUserId} /><span className={`${SMALL} ${MONO}`}>{stamp(l.createdAt)}</span></div></td>
                <td className={CELL}><Link to={`/admin/platform/releases/lines/${encodeURIComponent(l.lineAssetUid)}${scopeSearch(scope)}`} className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`}>Open ›</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col md:hidden" data-testid="releases-lines-cards">
        {lines.map((l) => (
          <li key={l.lineAssetUid} className="border-t border-axal-hairline dark:border-gray-800">
            <Link to={`/admin/platform/releases/lines/${encodeURIComponent(l.lineAssetUid)}${scopeSearch(scope)}`} className={`flex min-h-[44px] flex-col gap-1 px-4 py-3 ${FOCUS}`}>
              <span className="flex items-center justify-between gap-2"><LineName line={l} /><StateChip kind={lineStateOf(l)} /></span>
              <span className="flex flex-wrap gap-x-3 text-[12px] text-axal-ink dark:text-gray-200"><Audience value={l.audience} /><span>{l.projectName || 'No project'}</span></span>
              <span className={SMALL}>Head seq {l.headSeq} · {countWords(l.manifests, 'release', 'releases')} · {stamp(l.createdAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className={`flex flex-wrap gap-x-6 gap-y-1 border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>
        <span><b>Head seq</b> how many times the pointer has moved: each publish or re-pin is one move.</span>
        <span><b>Audience</b> set when the line is registered; it never changes.</span>
        <span><b>Withheld</b> shows on the line itself: the list read does not say whether a takedown covers what a pointer names.</span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Sheets

function Refusal({ refusal, onReload }) {
  if (!refusal) return null;
  const stale = isStale(refusal);
  return (
    <div role="alert" className={`rounded-lg border p-3 text-[12px] ${stale ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200' : 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200'}`} data-testid="releases-refusal">
      <p className="font-semibold"><span aria-hidden="true">{stale ? '◷ ' : '⦸ '}</span>{refusal.message}</p>
      <p className="mt-0.5 font-mono text-[10px] opacity-80">{refusal.code}</p>
      {stale && onReload && <button type="button" className={`${BTN} mt-2`} onClick={onReload}>Reload</button>}
    </div>
  );
}

function RegisterSheet({ scope, company, opener, onClose, onRegistered }) {
  const [audience, setAudience] = useState('');
  const [projectId, setProjectId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('line-register'));
  const projects = useRead(() => api.projects(scope), [scope.tenantId, scope.companyId]);
  const pst = readState(projects.read, projects.error);
  const problem = nameProblem(name);
  // A changed request is a new request: a new key, so it is not mistaken for a replay of the last.
  useEffect(() => { key.current = newKey('line-register'); }, [audience, projectId, name]);
  const submit = async (e) => {
    e.preventDefault();
    if (!audience || problem) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.registerLine(scope, { audience, projectId: projectId ? Number(projectId) : null, name: name.trim() || null, idempotencyKey: key.current });
      onRegistered(res.lineAssetUid);
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Register a line" eyebrow={`${company} · tenant ${scope.tenantId}`} label="Register a release line" width={520} testId="releases-register-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <p className={SMALL}>A line is created empty. Its first release is cut from the work graph, not here.</p>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-[12px] font-semibold text-axal-ink dark:text-gray-100">Audience</legend>
          <div className="grid grid-cols-2 gap-2">
            {AUDIENCES.map((a) => (
              <label key={a.key} className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px] ${audience === a.key ? 'border-emerald-700 bg-emerald-50 dark:border-emerald-500 dark:bg-emerald-950' : 'border-axal-hairline dark:border-gray-700'}`}>
                <input type="radio" name="audience" value={a.key} checked={audience === a.key} onChange={() => setAudience(a.key)} className={FOCUS} />
                <span aria-hidden="true">{a.glyph}</span>{a.label}
              </label>
            ))}
          </div>
          <p className="text-[12px] font-semibold text-amber-800 dark:text-amber-300"><span aria-hidden="true">! </span>The audience cannot be changed later.</p>
        </fieldset>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Project · optional
          {pst.kind === 'read' && (
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={INPUT} data-testid="releases-register-project">
              <option value="">No project</option>
              {pst.read.projects.map((p) => <option key={p.id} value={p.id}>{p.name || `Project ${p.id} (name not recorded)`}</option>)}
            </select>
          )}
          {pst.kind === 'loading' && <span className={SMALL}>Reading {company}'s projects…</span>}
          {(pst.kind === 'unreadable' || pst.kind === 'refused' || pst.kind === 'off') && <Unreadable what={`${company}'s projects`} claim="The line can still be registered with no project." onRetry={projects.reload} />}
          <span className={`font-normal ${SMALL}`}>Only projects of {company} are listed.</span>
        </label>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Name · optional
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className={INPUT} aria-invalid={problem ? 'true' : undefined} aria-describedby="rl-name-help" />
          <span id="rl-name-help" className={`font-normal ${problem ? 'text-red-800 dark:text-red-300' : SMALL}`}>{problem || '1 to 120 characters. Without a name the line reads “Not recorded” until renamed.'}</span>
        </label>
        <Refusal refusal={refusal} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !audience || !!problem} data-testid="releases-register-submit">{busy ? 'Registering…' : 'Register line'}</button>
        </div>
      </form>
    </Sheet>
  );
}

function RenameSheet({ scope, line, opener, onClose, onDone }) {
  const [name, setName] = useState(line.lineName || '');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('line-rename'));
  useEffect(() => { key.current = newKey('line-rename'); }, [name]);
  const problem = name.trim() ? nameProblem(name) : 'A name needs at least one character.';
  const submit = async (e) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true); setRefusal(null);
    try { await api.renameLine(scope, line.lineAssetUid, { name: name.trim(), expectedSeq: line.lineNameSeq, idempotencyKey: key.current }); onDone(); }
    catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Rename line" label="Rename this release line" width={520} testId="releases-rename-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className={INPUT} aria-invalid={problem ? 'true' : undefined} />
          <span className={`font-normal ${SMALL}`}>{problem || '1 to 120 characters. Every earlier name is kept.'}</span>
        </label>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
          <dt className={SMALL}>Opened on</dt><dd>name seq {line.lineNameSeq}{line.lineName ? ` · “${line.lineName}”` : ' · no name yet'}</dd>
          {line.audience && <><dt className={SMALL}>Audience</dt><dd><Audience value={line.audience} /> <span className={SMALL}>cannot be changed</span></dd></>}
        </dl>
        <Refusal refusal={refusal} onReload={onDone} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !!problem} data-testid="releases-rename-submit">{busy ? 'Saving…' : 'Save name'}</button>
        </div>
      </form>
    </Sheet>
  );
}

function RepinSheet({ scope, read, opener, onClose, onDone }) {
  const head = read.published?.manifestUid || null;
  const choices = (read.manifests || []).filter((m) => m.manifestUid !== head);
  const [target, setTarget] = useState(choices[0]?.manifestUid || '');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('line-repin'));
  useEffect(() => { key.current = newKey('line-repin'); }, [target]);
  const submit = async (e) => {
    e.preventDefault();
    if (!target) return;
    setBusy(true); setRefusal(null);
    try { await api.repin(scope, read.lineAssetUid, { targetManifestUid: target, expectedManifestUid: head, idempotencyKey: key.current }); onDone(); }
    catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Re-pin an earlier release" label="Re-pin an earlier release on this line" width={560} testId="releases-repin-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
          <dt className={SMALL}>Opened on head</dt><dd>{head ? <Uid>{head}</Uid> : 'No release published'} · head seq {read.headSeq}</dd>
        </dl>
        {choices.length === 0
          ? <p className={SMALL}>There is no other release on this line to re-pin.</p>
          : (
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
              Release to re-pin
              <select value={target} onChange={(e) => setTarget(e.target.value)} className={INPUT}>
                {choices.map((m) => <option key={m.manifestUid} value={m.manifestUid}>{m.manifestUid} · {shortDigest(m.digest)}… · {m.partial ? 'Partial' : 'Full'} · {countWords(m.componentCount, 'piece', 'pieces')} · {stamp(m.createdAt)}</option>)}
              </select>
              <span className={`font-normal ${SMALL}`}>Only a release this line published can be re-pinned; the server refuses any other with its reason.</span>
            </label>
          )}
        <p className="rounded-lg border border-axal-hairline bg-axal-ground/60 p-3 text-[12px] dark:border-gray-800 dark:bg-gray-800/40">This cuts a <b>new release</b> on the current head that pins the chosen release’s pieces again. It needs its own approval and its own Publish. Nothing goes out now.</p>
        <Refusal refusal={refusal} onReload={onDone} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !target} data-testid="releases-repin-submit">{busy ? 'Cutting…' : 'Cut re-pin release'}</button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-22 · One release line

function LineView({ scope, scopes, lineUid, switches, statusError }) {
  const line = useRead(() => (scope ? api.line(scope, lineUid) : Promise.resolve(null)), [scope?.tenantId, scope?.companyId, lineUid]);
  const st = readState(line.read, line.error);
  const [sheet, setSheet] = useState(null);
  const renameRef = useRef(null), repinRef = useRef(null);
  const company = scopeName(scope);
  const read = st.kind === 'read' ? st.read : null;
  const close = () => setSheet(null);
  const done = () => { setSheet(null); line.reload(); };
  const title = read?.lineName
    ? <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-extrabold text-axal-ink dark:text-white">{read.lineName}<RenameButton r={renameRef} onClick={() => setSheet('rename')} /></h1>
    : <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-extrabold text-axal-ink dark:text-white"><span>Line <Uid>{lineUid}</Uid></span>{read && <RenameButton r={renameRef} onClick={() => setSheet('rename')} />}</h1>;
  const sub = read
    ? `${read.lineName ? `Named by ${personName(read.people, read.lineNameSetBy) || 'someone not named here'} on ${stamp(read.lineNameSetAt)} (name seq ${read.lineNameSeq}).` : 'Not named yet.'} Head seq ${read.headSeq}, ${countWords(read.manifests.length, 'release', 'releases')} cut. The audience never changes.`
    : `One release line of ${company}.`;
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError} here={read?.lineName || lineUid} title={title} sub={sub}>
        {read && <button ref={repinRef} type="button" className={PRIMARY} onClick={() => setSheet('repin')} disabled={!read.manifests.length} data-testid="releases-repin">Re-pin an earlier release</button>}
      </Header>
      <Tabs scope={scope} />
      <LineContent scope={scope} state={st} error={line.error} onRetry={line.reload} />
      {sheet === 'rename' && read && <RenameSheet scope={scope} line={{ ...read, audience: read.published?.audience || null }} opener={renameRef} onClose={close} onDone={done} />}
      {sheet === 'repin' && read && <RepinSheet scope={scope} read={read} opener={repinRef} onClose={close} onDone={done} />}
    </>
  );
}

/** WG-22's body for one read state (exported for the page's test): Serving now and the line's releases, or the state. */
export function LineContent({ scope, state: st, error, onRetry }) {
  const company = scopeName(scope);
  const read = st.kind === 'read' ? st.read : null;
  const serving = servingOf(read);
  return (
    <>
      {!scope && <Empty title="This line's company is not chosen." body="Open the line from its company's Lines tab." />}
      {scope && st.kind === 'off' && <Off />}
      {scope && st.kind === 'refused' && <Refused message={st.message} />}
      {scope && st.kind === 'unreadable' && (
        error?.code === 'not_found' || error?.code === 'wrong_tenant'
          ? <Empty title={error.code === 'not_found' ? 'No such release line.' : `This line is not one of ${company}'s.`} body={error.message || ''} action={<Link to={`${BASE_PATH}${scopeSearch(scope)}`} className={BTN}>Back to lines</Link>} />
          : <Unreadable what="this release line" claim="This is not a claim that the line serves nothing." onRetry={onRetry} size="block" />
      )}
      {scope && st.kind === 'loading' && <Skeleton rows={3} />}
      {read && (
        <>
          <ServingNow serving={serving} people={read.people} />
          <ManifestList read={read} company={company} />
          <Foot cost={read.cost} />
        </>
      )}
    </>
  );
}

const RenameButton = ({ r, onClick }) => <button ref={r} type="button" onClick={onClick} className={`${BTN} text-[12px]`} aria-label="Rename this line" data-testid="releases-rename"><span aria-hidden="true">✎ </span>Rename</button>;

function ServingNow({ serving }) {
  if (!serving) return null;
  const border = serving.kind === 'withheld' ? 'border-red-400 dark:border-red-700' : '';
  return (
    <section className={`${CARD} ${border}`} aria-labelledby="sv-h" data-testid="releases-serving">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="sv-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Serving now</h2>
        <StateChip kind={serving.kind === 'withheld' ? 'withheld' : serving.kind === 'serving' ? 'serving' : 'never'} />
      </div>
      {serving.kind === 'serving' && <p className="mt-2 text-[13px]">The line serves <Uid>{serving.manifestUid}</Uid> <Digest value={serving.digest} />, {countWords(serving.pieces, 'piece', 'pieces')}.</p>}
      {serving.kind === 'never' && <p className="mt-2 text-[13px]">The pointer names no release yet, so this line serves nothing. A release is cut from the work graph and published from its own page.</p>}
      {serving.kind === 'withheld' && (
        <>
          <p className="mt-2 text-[13px]"><b>Withheld.</b> The pointer names <Uid>{serving.manifestUid}</Uid>, but {serving.takedowns.length ? 'a takedown covers it or one of its pieces' : 'a piece it pins is tombstoned'}, so this line serves nothing. It never falls back to an older release by itself: a person re-pins one.</p>
          {serving.takedowns.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 text-[12px]">
              {serving.takedowns.map((t) => <li key={t.id}><Uid>takedown {t.id}</Uid> · {t.scope === 'manifest' ? 'the whole release' : <>one piece <Uid>{t.revisionUid}</Uid></>} · {String(t.reasonCode).replace(/_/g, ' ')} · {stamp(t.createdAt)}</li>)}
            </ul>
          )}
          <p className={`mt-1 ${SMALL}`}>Tombstoned pieces: {serving.tombstoned.length ? serving.tombstoned.map((u) => <Uid key={u}>{u}</Uid>) : 'none'}</p>
          <p className={`mt-1 ${SMALL}`}>Permanent: the record is kept and never served, and there is no lift.</p>
        </>
      )}
    </section>
  );
}

function ManifestList({ read, company }) {
  const head = read.published?.manifestUid || null;
  const people = read.people;
  if (!read.manifests.length) return <Empty title="No release has been cut on this line yet." body="A release is cut from the work graph, not here." />;
  return (
    <section className={`${CARD} p-0`} aria-labelledby="ml-h">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 id="ml-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Releases on this line <span className={SMALL}>· {countWords(read.manifests.length, 'release', 'releases')} cut · newest first</span></h2>
        <span className={SMALL}>“Published” marks what the pointer names now</span>
      </div>
      <div className="hidden md:block">
        <table className="w-full border-collapse" data-testid="releases-manifests-table">
          <thead><tr>{['Release · digest', 'Package', 'Pieces', 'Base', 'Re-pin of', 'Author', 'Cut at'].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
          <tbody>
            {read.manifests.map((m) => (
              <tr key={m.manifestUid}>
                <td className={CELL}><div className="flex flex-col gap-0.5"><span className="flex flex-wrap items-center gap-1"><Uid>{m.manifestUid}</Uid>{m.manifestUid === head && <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONE.ok}`}><span aria-hidden="true">▶</span>Published</span>}</span><Digest value={m.digest} /></div></td>
                <td className={CELL}>{m.partial ? <span><span aria-hidden="true">◔ </span>Partial</span> : 'Full'}</td>
                <td className={`${CELL} ${MONO}`}>{m.componentCount}</td>
                <td className={CELL}>{m.baseManifestUid ? <Uid>{m.baseManifestUid}</Uid> : <span className={SMALL}>None · the first release</span>}</td>
                <td className={CELL}>{m.repinOf ? <>Re-pins <Uid>{m.repinOf}</Uid></> : <span className={SMALL}>–</span>}</td>
                <td className={CELL}><Person people={people} id={m.actorUserId} /></td>
                <td className={`${CELL} ${MONO}`}>{stamp(m.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col md:hidden" data-testid="releases-manifests-cards">
        {read.manifests.map((m) => (
          <li key={m.manifestUid} className="flex flex-col gap-1 border-t border-axal-hairline px-4 py-3 dark:border-gray-800">
            <span className="flex flex-wrap items-center gap-1"><Uid>{m.manifestUid}</Uid>{m.manifestUid === head && <span className={`rounded-full border px-2 text-[10px] font-semibold ${TONE.ok}`}>▶ Published</span>}</span>
            <Digest value={m.digest} />
            <span className={SMALL}>{m.partial ? 'Partial' : 'Full'} · {countWords(m.componentCount, 'piece', 'pieces')} · {stamp(m.createdAt)}{m.repinOf ? ` · re-pins ${m.repinOf}` : ''}</span>
          </li>
        ))}
      </ul>
      <p className={`border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>The line read does not say which earlier releases of {company} were published or taken down. A re-pin of one never published, taken down or tombstoned is refused by the server with its reason.</p>
    </section>
  );
}
