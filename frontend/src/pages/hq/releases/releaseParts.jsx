// D5585 part 24 (#5585, #8608): the release administration pages' shared parts — the frame (crumbs, switches, company
// picker, tabs, foot), the Off, Refused and loading states, the id, digest, audience, person and refusal marks, and the
// one read hook. HQ › Platform › Releases (`ReleasesPage.jsx`, WG-21 and WG-22) and one release (`ReleaseView.jsx`,
// WG-23) both draw from here, so every board of the canvas reads the same.
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Unrecorded } from '../../../ui';
import {
  BASE_PATH, TABS, audienceOf, scopeSearch, LINE_STATES, countWords, shortDigest, personName, isStale,
} from './releasesModel';

export const CARD = 'rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-800 dark:bg-gray-900';

export const HEAD = 'border-b border-axal-hairline bg-axal-ground/60 px-3 py-2 text-left font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:border-gray-800 dark:bg-gray-800/40 dark:text-gray-400';

export const CELL = 'border-b border-axal-hairline px-3 py-2 align-top text-[12px] text-axal-ink dark:border-gray-800 dark:text-gray-100';

export const SMALL = 'text-[11px] text-axal-muted dark:text-gray-400';

export const MONO = 'font-mono tabular-nums';

export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700';

export const BTN = `inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-gray-50 disabled:opacity-55 md:min-h-[34px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;

export const PRIMARY = `inline-flex min-h-[44px] items-center justify-center rounded-lg bg-emerald-700 px-3 text-[13px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-55 md:min-h-[34px] dark:bg-emerald-600 dark:hover:bg-emerald-500 ${FOCUS}`;

export const INPUT = `min-h-[44px] w-full rounded-lg border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink md:min-h-[36px] dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 ${FOCUS}`;

export const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  bad: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
};

export function useRead(fn, deps) {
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

/**
 * Platform › Releases, then `trail`: the places below it, each `{ label, to }` (a link) or `{ label }` (where you are).
 * `here` is the one-step form the line page uses.
 */
export function Crumbs({ here, trail, scope }) {
  const steps = trail || (here ? [{ label: here }] : []);
  return (
    <nav aria-label="Breadcrumb" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">
      <Link to="/admin/platform" className={`hover:underline ${FOCUS}`}>Platform</Link> ›{' '}
      {steps.length ? <Link to={`${BASE_PATH}${scopeSearch(scope)}`} className={`hover:underline ${FOCUS}`}>Releases</Link> : <span className="text-axal-ink dark:text-gray-100">Releases</span>}
      {steps.map((st, i) => (
        <span key={i}> › {st.to ? <Link to={st.to} className={`hover:underline ${FOCUS}`}>{st.label}</Link> : <span className="text-axal-ink dark:text-gray-100">{st.label}</span>}</span>
      ))}
    </nav>
  );
}

export function Switches({ switches, error }) {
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
export function ScopePicker({ scope, scopes }) {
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

export function Header({ scope, scopes, switches, statusError, title, sub, here, trail, children }) {
  return (
    <>
      <Crumbs here={here} trail={trail} scope={scope} />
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

export function Tabs({ scope, counts }) {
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

export function Foot({ cost, at }) {
  return (
    <p className={`flex flex-wrap gap-x-4 gap-y-1 ${SMALL}`}>
      {cost?.d1Statements != null && <span>Read cost: {countWords(cost.d1Statements, 'D1 statement', 'D1 statements')}</span>}
      {at && <span>Read {at}</span>}
      <span>Writes ask for a TOTP sign-in and a recent step-up</span>
    </p>
  );
}

export function Off() {
  return (
    <section className={CARD} role="status" data-testid="releases-off">
      <p className="flex items-center gap-2 text-[14px] font-bold text-axal-ink dark:text-white"><span aria-hidden="true">⏻</span>Release administration is off on this deployment</p>
      <p className={`mt-1 ${SMALL}`}>Its owner turns it on (WORK_GRAPH_RELEASE_ADMIN). Nothing is read while it is off, so nothing is shown as empty.</p>
    </section>
  );
}

export function Refused({ message }) {
  return (
    <section className={CARD} role="status" data-testid="releases-refused">
      <p className="flex items-center gap-2 text-[14px] font-bold text-axal-ink dark:text-white"><span aria-hidden="true">⦸</span>Refused</p>
      <p className={`mt-1 ${SMALL}`}>{message || 'Release administration is for Super Admins on HQ.'} A Super Admin can grant access.</p>
    </section>
  );
}

export function Skeleton({ rows = 3 }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-2">
      <div className="h-8 w-64 animate-pulse rounded bg-gray-200 dark:bg-gray-800" />
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-12 animate-pulse rounded bg-gray-200 dark:bg-gray-800" />)}
    </div>
  );
}

export const Uid = ({ children }) => <code className="rounded bg-gray-100 px-1 font-mono text-[11px] text-gray-800 dark:bg-gray-800 dark:text-gray-200">{children}</code>;

export function Digest({ value }) {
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

export const Audience = ({ value }) => { const a = audienceOf(value); return <span className="inline-flex items-center gap-1 font-semibold"><span aria-hidden="true">{a.glyph}</span>{a.label}</span>; };

export function StateChip({ kind }) {
  const s = LINE_STATES[kind];
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE[s.tone]}`}><span aria-hidden="true">{s.glyph}</span>{s.label}</span>;
}

export function Person({ people, id }) {
  const name = personName(people, id);
  return name ? <span>{name}</span> : <Unrecorded reason="no name the answer could give" />;
}

export function Empty({ title, body, action }) {
  return (
    <section className={CARD} data-testid="releases-empty">
      <p className="text-[14px] font-bold text-axal-ink dark:text-white">{title}</p>
      <p className={`mt-1 ${SMALL}`}>{body}</p>
      {action && <div className="mt-3">{action}</div>}
    </section>
  );
}

export function Refusal({ refusal, onReload }) {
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
