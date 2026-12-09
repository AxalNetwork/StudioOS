/**
 * D8793 (#8793, canvas SXP-06, SXP-07, SXP-11 and SXP-12) — what a signed-in tab says about the page sign-in
 * returned it to.
 *
 *   - `ArrivalRestored` (SXP-06): "Restored · Signed in. This is the page you asked for.", once, as a status that does
 *     not take focus, on any kept page the account may open. Companies keeps its own (its filters line, D7178).
 *   - `DestinationNotAvailable` (SXP-07, Q3 A): the kept page is closed to the account that signed in, or it is gone.
 *     One panel and one set of words for both, so it never says which, and nothing from the page is shown. Focus
 *     moves to its h1. It replaces the route guard's silent redirect home on that arrival only.
 *   - `AccountUnreadable` (SXP-06 B): the account read failed before it was ever confirmed in this page load; the page
 *     falls back to what this browser remembers, and says so, with Retry. Never shown as "signed out".
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StateChip } from '../ui/Honesty.jsx';
import { isRestoredArrival, sanitizeNextPath, spendRestoredArrival } from '../lib/pendingNext.js';
import { reportSessionOutcome } from '../lib/sessionEnd.js';

export const ARRIVAL_WORDS = Object.freeze({
  // The same words as Companies' own status (D7178 `RESTORED_LINES.page`); a test keeps them equal.
  restored: 'Signed in. This is the page you asked for.',
  notAvailableWord: 'Not available',
  notAvailableTitle: "That page isn't available to this account",
  notAvailableLine: "The page you were on before signing in isn't open to the account you signed in with, or it has been removed. Nothing from it is shown.",
  home: 'Go to your home',
  switch: 'Sign in with a different account',
  unreadable: "We couldn't confirm your account just now. This page may show less until it loads.",
  retry: 'Retry',
});

/** Pages that draw their own Restored status (D7178's directory line and profile). */
const OWN_RESTORED = [/^\/research\/companies(\/|$)/];
export function drawsOwnRestored(pathname) {
  return OWN_RESTORED.some((re) => re.test(String(pathname || '')));
}

/** Where "Sign in with a different account" goes: `/login` keeps the page (AuthScreen ends this session there). */
export function switchAccountHref(path) {
  const kept = sanitizeNextPath(path);
  return kept ? `/login?next=${encodeURIComponent(kept)}` : '/login';
}

const BTN = 'inline-flex min-h-[44px] items-center rounded-[9px] px-3.5 py-2 text-[13px] font-bold';
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep`;
const SECOND = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;

export function ArrivalRestored({ path }) {
  const [shown, setShown] = useState(() => isRestoredArrival(path));
  // Spent on mount, and counted once: the return worked.
  useEffect(() => {
    if (!shown) return;
    spendRestoredArrival();
    reportSessionOutcome('returned');
  }, [shown]);
  if (!shown) return null;
  const dismiss = () => {
    setShown(false);
    if (typeof document !== 'undefined') document.querySelector('main h1')?.focus?.();
  };
  return (
    <div
      role="status"
      data-testid="arrival-restored"
      className="mb-3 flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[13px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100"
    >
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900 dark:text-emerald-200">
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5l2.5 2.5L10 3.5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        Restored
      </span>
      <span className="min-w-0 flex-1">{ARRIVAL_WORDS.restored}</span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-emerald-800 hover:bg-emerald-100 dark:text-emerald-200 dark:hover:bg-emerald-900"
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}

export function DestinationNotAvailable({ path, home = '/studio' }) {
  const h1 = useRef(null);
  useEffect(() => {
    h1.current?.focus?.();
    spendRestoredArrival();
    reportSessionOutcome('not_available');
  }, []);
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-6 sm:px-6 sm:pt-8" data-testid="destination-not-available">
      <section className="rounded-xl border border-axal-hairline bg-white p-5 dark:border-gray-800 dark:bg-gray-900" aria-labelledby="destination-not-available-h">
        <StateChip kind="refused" label={ARRIVAL_WORDS.notAvailableWord} />
        <h1 id="destination-not-available-h" ref={h1} tabIndex={-1} className="m-0 mt-3 text-[18px] font-extrabold tracking-tight text-axal-ink outline-none dark:text-gray-100">
          {ARRIVAL_WORDS.notAvailableTitle}
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-axal-muted dark:text-gray-400">{ARRIVAL_WORDS.notAvailableLine}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to={home} className={PRIMARY}>{ARRIVAL_WORDS.home}</Link>
          {/* A full load: /login ends this session (AuthScreen) and keeps the page for the next account. */}
          <a href={switchAccountHref(path)} className={SECOND}>{ARRIVAL_WORDS.switch}</a>
        </div>
      </section>
    </main>
  );
}

export function AccountUnreadable({ onRetry, retrying = false }) {
  useEffect(() => { reportSessionOutcome('unreadable'); }, []);
  return (
    <div
      role="alert"
      data-testid="account-unreadable"
      className="mb-3 flex flex-wrap items-center gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[13px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <StateChip kind="unavailable" />
      <span className="min-w-0 flex-1">{ARRIVAL_WORDS.unreadable}</span>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="inline-flex min-h-[44px] items-center rounded-md px-3 text-[13px] font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-60 sm:min-h-[32px] dark:text-amber-100 dark:hover:bg-amber-900"
      >
        {retrying ? 'Retrying…' : ARRIVAL_WORDS.retry}
      </button>
    </div>
  );
}

function RetryAccountRead({ refresh }) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try { await refresh?.({ force: true }); } finally { setRetrying(false); }
  };
  return <AccountUnreadable onRetry={retry} retrying={retrying} />;
}

/** Keep the arrival states and their retry handling behind one lazy boundary. */
export function SessionArrival({ kind, path, home, refresh }) {
  if (kind === 'unreadable') return <RetryAccountRead refresh={refresh} />;
  if (kind === 'not_available') return <DestinationNotAvailable path={path} home={home} />;
  return <ArrivalRestored path={path} />;
}
