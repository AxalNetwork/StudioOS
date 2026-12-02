// D6130 part 3 (#6130): History — canvas `Axal VC Fund v2 and LP Workspace`,
// VF-12 (desktop) and VF-17E (phone): what happened on the reader's position,
// built only from dated records (`historyRows` in `lib/fundShelfModel.js`),
// newest first, grouped by month, each row linked to where its record is read.
// The footer names what is not tracked yet.
import React, { useMemo } from 'react';
import { Unreadable } from '../../../ui';
import { historyRows, NOT_TRACKED } from '../../../lib/fundShelfModel';
import { CARD, LBL, MONO } from './FundWorkspaceSupport';

const SUB = `${MONO} text-[11px] text-gray-500 dark:text-gray-400`;

export default function FundHistorySection({ portal, notices, booklet, application }) {
  const h = useMemo(() => historyRows({ portal, notices, booklet, application }), [portal, notices, booklet, application]);
  return (
    <section id="history" aria-labelledby="fund-history-heading" tabIndex={-1} className="scroll-mt-6 space-y-3" data-testid="section-history">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="fund-history-heading" tabIndex={-1} data-section-heading="" className={LBL}>History</h2>
        <span className={SUB}>built from dated records · newest first{h.loading ? ' · reading…' : ''}</span>
      </div>
      {h.unreadable.map((what) => (
        <div key={what} data-testid={`history-unreadable-${what.replace(/\s+/g, '-').toLowerCase()}`}>
          <Unreadable what={what} claim="This is not a claim that nothing happened." />
        </div>
      ))}
      {h.rows.length === 0 ? (
        <div className={`${CARD} p-4 text-[12.5px] text-gray-500 dark:text-gray-400`} data-testid="history-empty">
          {h.loading ? 'Reading your history…' : 'Nothing dated is recorded on your position yet.'}
        </div>
      ) : (
        <ol className={`${CARD} overflow-hidden`} aria-label="What happened on your position">
          {h.groups.map((g) => (
            <li key={g.month}>
              <div className="bg-gray-50 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.08em] text-gray-500 dark:bg-gray-800/60 dark:text-gray-400">{g.month}</div>
              <ol>
                {g.rows.map((r, i) => (
                  <li key={`${r.on}-${i}`} className="grid min-h-[48px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-t border-gray-100 px-4 py-2 dark:border-gray-800 sm:grid-cols-[96px_20px_minmax(0,1fr)_auto]" data-testid="history-row">
                    <span className={`${SUB} sm:order-none`}>{r.date}</span>
                    <span aria-hidden="true" className="hidden text-gray-400 sm:block">{r.mark}</span>
                    <span className="min-w-0 text-[13px] text-gray-900 dark:text-gray-100">{r.text}</span>
                    {r.href
                      ? <a href={r.href} className="inline-flex min-h-[44px] items-center px-2 text-[12.5px] font-bold text-violet-700 underline dark:text-violet-300" aria-label={`${r.action}: ${r.text}`}>{r.action}</a>
                      : <span />}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}
      <p className="text-[11.5px] text-gray-500 dark:text-gray-400" data-testid="history-not-tracked">{NOT_TRACKED}</p>
    </section>
  );
}
