import React from 'react';
import { Pill } from '../../ui';
import { Unreadable } from '../../ui/Honesty.jsx';
import { basisReading } from './savedFundBasisRead.js';

/**
 * D10614 part 7 (#10614) — under a saved fund's public record: whether the public facts it relied on when it was saved
 * have moved since. The chips are the approved canvas's own (RSC-01): Affected, and Intact · independent when another
 * list still states the same. Nothing here changes the member's own note, thesis or reads.
 */
const facts = (n) => `${n} public facts`;

export default function SavedFundBasis({ basis }) {
  const r = basisReading(basis);
  if (!r) return null;
  return (
    <section data-testid="fund-saved-basis" data-state={r.kind} aria-label="Since you saved this fund"
      className="mt-3 border-t border-axal-hairline pt-2.5 text-[12px] dark:border-gray-700">
      <h3 className="text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-faint">Since you saved it</h3>
      {r.kind === 'not_recorded' ? (
        <p className="mt-1.5 text-axal-muted">
          <strong className="text-axal-ink dark:text-gray-100">No version recorded.</strong>{' '}
          StudioOS did not record which public facts this fund carried when you saved it, so a change since then cannot be shown.
        </p>
      ) : r.kind === 'unreadable' ? (
        <Unreadable what="The record of what this fund carried when you saved it" claim="This does not mean that nothing changed." />
      ) : r.total === 0 ? (
        <p className="mt-1.5 text-axal-muted">The catalogue held no public fact for this fund on {r.on}, so there is nothing to compare.</p>
      ) : r.kind === 'same' ? (
        <p className="mt-1.5 text-axal-muted"><span aria-hidden="true">✓ </span>{r.total === 1 ? `The one public fact recorded on ${r.on} has not changed.` : `None of the ${facts(r.total)} recorded on ${r.on} has changed.`}</p>
      ) : (
        <>
          <p className="mt-1.5 text-axal-ink dark:text-gray-100">
            {r.total === 1 ? 'The one public fact' : `${r.moved.length} of the ${facts(r.total)}`} recorded on {r.on} changed or can no longer be shown. Your own notes are unchanged.
          </p>
          <ul className="mt-2 space-y-2">
            {r.moved.map((f, i) => (
              <li key={`${f.label}-${i}`}>
                <span className="font-semibold text-axal-ink dark:text-gray-100">{f.label}</span>{' '}
                <Pill tone={f.independent ? 'ok' : 'warn'}>
                  <span aria-hidden="true">{f.independent ? '✓ ' : '▲ '}</span>{f.independent ? 'Intact · independent' : 'Affected'}
                </Pill>
                <span className="mt-0.5 block text-axal-muted">
                  {f.reason}{f.independent ? ' Another list still states the same as when you saved it.' : ''}
                </span>
              </li>
            ))}
          </ul>
          {r.intact ? <p className="mt-2 text-axal-muted"><span aria-hidden="true">✓ </span>The other {r.intact} {r.intact === 1 ? 'has' : 'have'} not changed.</p> : null}
        </>
      )}
    </section>
  );
}
