/** D9206 (#9206): HQ strip link presentation and shared context, without the platform model. */
import React, { useContext } from 'react';
import { StripStates } from './hqStripContext.js';
import { Link, useLocation } from 'react-router-dom';
import { stripItemFor, stripGroupStart, outsidePlatform, PLATFORM_HOME } from '../lib/hqStrips.js';
import { STATUS } from '../lib/platformStatus.js';

const TONE = {
  ok: 'border-emerald-300 text-emerald-800 dark:border-emerald-700 dark:text-emerald-300',
  warn: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300',
  bad: 'border-red-300 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950 dark:text-red-300',
  unknown: 'border-dashed border-gray-400 text-gray-700 dark:border-gray-500 dark:text-gray-200',
  neutral: 'border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300',
};

/** One state in the strip: its symbol and its word, from the overview's vocabulary. */
export function StripState({ s, of, title }) {
  const x = STATUS[s] || STATUS.Unknown;
  return (
    <span
      className={`ml-1.5 inline-flex items-center gap-0.5 rounded-full border px-1.5 text-[10px] font-bold leading-4 ${TONE[x.tone]}`}
      data-status={s}
      data-testid="hq-strip-state"
      title={title}
    >
      <span aria-hidden="true">{x.sym}</span>
      <span><span className="sr-only">{of}: </span>{s === 'Reading' ? 'Reading' : s}</span>
    </span>
  );
}

/** "Lives elsewhere in HQ": the console's address is outside Platform's (finding 13). */
export function ElsewhereInHq({ to }) {
  const path = String(to).split('#')[0];
  return (
    <span
      className="ml-1.5 inline-block rounded border border-gray-300 px-1 align-middle font-mono text-[9px] font-bold leading-[14px] text-gray-500 dark:border-gray-600 dark:text-gray-400"
      title={`Lives at ${path}, outside Platform's addresses`}
      data-testid="hq-elsewhere"
    >
      <span aria-hidden="true">HQ</span>
      <span className="sr-only">, at {path}, outside Platform</span>
    </span>
  );
}

export function StripLink({ to, children }) {
  const location = useLocation();
  const strip = useContext(StripStates);
  const selected = stripItemFor(location.pathname) === to;
  const group = strip ? stripGroupStart(to) : null;
  let state = null;
  if (strip) {
    if (to === PLATFORM_HOME) state = strip.snap ? strip.snap.health.state : 'Reading';
    else state = strip.snap?.byRoute[to] || null;
  }
  return (
    <>
      {group && (
        <span
          className="ml-2 inline-flex items-center whitespace-nowrap border-l border-gray-200 pl-3 pr-0.5 pt-2 pb-2.5 text-[10px] font-extrabold uppercase tracking-[.08em] text-gray-500 dark:border-gray-800 dark:text-gray-400"
          data-testid="hq-strip-group"
        >
          {group}
        </span>
      )}
      <Link
        to={to}
        aria-current={selected ? 'page' : undefined}
        className={`relative inline-flex items-center whitespace-nowrap text-xs px-3 pt-2 pb-2.5 rounded-t-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#881337] focus-visible:ring-offset-2 ${
          selected
            ? 'font-bold text-[#881337] dark:text-rose-300 shadow-[inset_0_-2px_0_#881337]'
            : 'font-semibold text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100'
        }`}
      >
        {children}
        {strip && outsidePlatform(to) && <ElsewhereInHq to={to} />}
        {state && (
          <StripState
            s={state}
            of={to === PLATFORM_HOME ? 'Platform health' : 'State'}
            title={to === PLATFORM_HOME && strip.snap?.at ? `Platform health, observed ${strip.snap.at.toISOString().slice(11, 16)} UTC` : undefined}
          />
        )}
      </Link>
    </>
  );
}

