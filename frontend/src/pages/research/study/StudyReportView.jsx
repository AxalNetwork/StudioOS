/**
 * D7735 (#7735, canvas D7703-p3 RST-25) — one read-only report renderer, drawn from a report payload alone (the live
 * assembly or a frozen version as the Worker returns it), so the reviewer's page (#7736) can reuse it.
 *
 * This first slice draws the twelve parts as an outline: each part's state as the Worker gives it (recorded, Not
 * recorded with its reason, withheld with its reason) and, where the part has items, how many. The part bodies in full
 * are the rest of #7735.
 */
import React from 'react';
import { DataState, StateChip } from '../../../ui/Honesty';
import { CARD, H2, MUTED } from './StudyParts.jsx';
import { reportView } from './studyReportRead.js';

function PartLine({ row }) {
  let status;
  if (row.state === 'recorded') {
    status = (
      <span className="text-[13px] text-axal-ink dark:text-gray-100">
        Recorded{row.count != null ? ` · ${row.count} ${row.count === 1 ? 'item' : 'items'}` : ''}
        {row.withheldItems ? <span className="text-amber-800 dark:text-amber-300"> · {row.withheldItems} withheld</span> : null}
      </span>
    );
  } else if (row.state === 'withheld') {
    status = <span className="text-[13px] text-amber-800 dark:text-amber-300" data-testid={`report-part-withheld-${row.key}`}>Withheld: {row.reason}</span>;
  } else if (row.state === 'not_recorded') {
    status = <DataState state="not_recorded" reason={row.reason ?? undefined} reasonVisible={Boolean(row.reason)} />;
  } else {
    status = <StateChip kind="not_applicable" label="Not in this read" />;
  }
  return (
    <li className="grid gap-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:gap-3" data-testid={`report-part-${row.key}`} data-part-state={row.state}>
      <span className="text-[13px] font-bold text-axal-ink dark:text-white">{row.n} · {row.title}</span>
      {status}
    </li>
  );
}

/** `read` is `{ status: 'loading' | 'ok' | 'failed', value, error }`; `onRetry` reads it again. */
export default function StudyReportView({ read, onRetry, what = 'The report' }) {
  const v = reportView(read);
  if (v.state === 'loading') return <section className={CARD} data-testid="study-report"><DataState state="loading" size="block" /></section>;
  if (v.state === 'unavailable') {
    return (
      <section className={CARD} data-testid="study-report">
        <DataState state="unavailable" size="block" what={what} onRetry={onRetry} />
      </section>
    );
  }
  return (
    <article className={CARD} aria-label="Report" data-testid="study-report" data-report-version={v.frozen ? v.version : 'live'}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-bold uppercase tracking-wide text-axal-muted dark:text-gray-400" data-testid="report-eyebrow">
          {v.frozen ? `Version ${v.version} · frozen` : 'Assembled now · not a version'}
        </span>
        <span className={MUTED}>{v.frozen ? [v.date, v.author].filter(Boolean).join(' · ') : 'as the Worker assembles it, in its order'}</span>
      </div>
      {v.later != null ? (
        <p role="status" className="rounded-lg border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200" data-testid="report-later-version">
          A newer version exists{typeof v.later === 'number' ? `: ${v.later}` : ''}. This version stays as it was taken.
        </p>
      ) : null}
      <h3 className={H2}>Twelve parts</h3>
      <ol className="divide-y divide-axal-hairline dark:divide-gray-700" data-testid="report-parts">
        {v.rows.map((row) => <PartLine key={row.key} row={row} />)}
      </ol>
    </article>
  );
}
