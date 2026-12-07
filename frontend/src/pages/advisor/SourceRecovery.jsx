import React, { useEffect, useState } from 'react';
import { StateChip } from '../../ui/Honesty';

const control = 'inline-flex min-h-11 items-center rounded-lg border border-axal-hairline px-3 text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:opacity-60 dark:border-gray-700';
const note = 'text-sm text-axal-muted dark:text-gray-400';

const time = (at) => at == null ? null : new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** The owning section keeps the same control mounted through a retry. */
export function SourceRecovery({ source, name, route, onRetry, staleLabel, full = false }) {
  if (!source || !['error', 'unreadable'].includes(source.state)) return null;
  const stale = source.lastGood != null && !source.refused;
  const label = staleLabel || 'Retry ' + name;
  return (
    <div className="my-2 space-y-2 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-source-recovery={name}>
      <p className={note}>
        <StateChip kind={source.refused ? 'refused' : stale ? 'stale' : 'unavailable'} />
        {' '}{source.refused ? 'Access to this section was refused.' : stale
          ? 'Showing the last successful read at ' + time(source.lastGood) + '.'
          : full ? 'This view could not be read.' : name.charAt(0).toUpperCase() + name.slice(1) + ' could not be read.'}
      </p>
      {!source.refused && onRetry && (
        <button type="button" className={control} aria-disabled={source.retrying || undefined}
          onClick={() => { if (!source.retrying) onRetry(); }}>
          {label}
        </button>
      )}
      <details className={note}>
        <summary>Details</summary>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3">
          <dt>Source</dt><dd className="break-all">{route}</dd>
          <dt>Response</dt><dd>{source.status ? 'HTTP ' + source.status : 'No answer'}</dd>
          <dt>Last attempt</dt><dd>{time(source.failedAt) || 'Not recorded'}</dd>
          <dt>Attempts</dt><dd>{source.attempts || 1}</dd>
        </dl>
      </details>
    </div>
  );
}

export function RecoveryLink({ anchor, children }) {
  return <span className={note}><StateChip kind="partial" />{' '}
    <a href={'#' + anchor} className="font-semibold underline underline-offset-2">{children}</a>
  </span>;
}

export function RecoveryBanner({ sources, retry }) {
  if (sources.length < 2) return null;
  const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(sources.map(({ name }) => name));
  const label = 'Retry ' + sources.length + ' sources';
  const waiting = sources.some(({ source }) => source.retrying);
  return (
    <div className="my-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
      <p><StateChip kind="partial" /> {names} could not be read.</p>
      <button type="button" className={control} aria-disabled={waiting || undefined} aria-label={label + ': ' + names}
        onClick={() => { if (!waiting) retry(sources); }}>{label}</button>
    </div>
  );
}

export function useRecoveryFeedback() {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (result?.anchor) document.getElementById?.(result.anchor)?.focus?.();
  }, [result]);

  async function recover(sources) {
    setResult(null);
    const results = await Promise.all(sources.map(({ retry }) => retry()));
    const first = results.findIndex((outcome) => outcome === true);
    const count = results.filter((outcome) => outcome === true).length;
    const current = results.filter((outcome) => outcome !== undefined).length;
    if (!current) return;
    const message = count === current
      ? count === 1 ? sources[first].name + ' updated.' : count + ' sources updated.'
      : count ? count + ' updated. ' + (current - count) + ' could not be read.' : 'The source could not be read. Try again.';
    setResult({ anchor: first >= 0 ? sources[first].anchor : null, message });
  }

  return { recover, announcement: <div role="status" aria-live="polite" className="sr-only">{result?.message}</div> };
}
