import React from 'react';
import { DataState, StateChip } from '../../../ui';
import { CARD, H2, Pill } from './formationEditorParts';
import { BANDS, PARTIES } from './formationConsoleModel';

/** D6701 (#6701) — the small parts the formation queue, case and board share: the party glyph, the age band, and a block that fails alone. */

/** Who it waits on: the canvas's letter in a ring, always beside its words. */
export function Glyph({ party, children }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-axal-ink dark:text-gray-100">
      <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-axal-hairline bg-axal-ground font-mono text-[10.5px] font-bold text-axal-ink dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100">{PARTIES[party]?.glyph || '–'}</span>
      {children}
    </span>
  );
}

/** An age band: its word and glyph, or Not recorded when the Worker gave none. */
export function Band({ band }) {
  const b = BANDS[band];
  return b ? <Pill tone={b.tone} glyph={b.glyph}>{b.label}</Pill> : <StateChip kind="not_recorded" label="Not banded" />;
}

/**
 * One block of a page. `ok` false draws that block alone as Unavailable with
 * Try again; the blocks beside it stay.
 */
export function Block({ title, right, ok = true, what, onRetry, flush = false, active = false, testId, children }) {
  return (
    <section aria-label={title} data-testid={testId} className={active ? `${CARD} !border-amber-400 dark:!border-amber-500` : CARD}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
        <h2 className={H2}>{title}</h2>{right}
      </header>
      {ok ? <div className={flush ? '' : 'flex flex-col gap-2.5 px-4 py-3'}>{children}</div> : (
        <div className="px-4 py-3" data-testid={`${testId}-unavailable`}>
          <DataState size="block" state="unavailable" what={what || title}
            claim="This is not a claim that there is nothing here." onRetry={onRetry} retryLabel="Try again" />
        </div>
      )}
    </section>
  );
}
