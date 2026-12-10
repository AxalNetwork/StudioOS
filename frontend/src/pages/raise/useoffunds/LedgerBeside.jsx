/**
 * D5836 part 5 (#5836, Raise v2 RA-42, RA-42 B case 3, RA-45 D): Beside Mercury and Stripe, inside Reconcile a line.
 * One ledger total set beside the founder's own Mercury and Stripe, each with its own exact amount and period: never
 * subtracted or summed. The founder only (owner's Q3 A): a refusal draws no block, a failed read says Unreadable.
 * `initial` hands in the read for a server render, which runs no effect.
 */
import { useEffect, useState } from 'react';
import { financialStatementsApi } from '../../../lib/api/financialStatements.js';
import { besideFailure, besideRowView } from './ledgerBesideModel.js';

const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  warn: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  muted: 'border-axal-hairline bg-gray-50 text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300',
};
const H3 = 'm-0 text-[11px] font-bold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';

function useBeside(projectId, uid, sourceKey, initial, api) {
  const [state, setState] = useState(initial ?? { kind: 'loading' });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (initial && round === 0) return undefined;
    let live = true;
    setState({ kind: 'loading' });
    api.beside(projectId, uid, sourceKey).then(
      (read) => { if (live) setState({ kind: 'read', read }); },
      (e) => { if (live) setState({ kind: besideFailure(e) }); },
    );
    return () => { live = false; };
  }, [api, projectId, uid, sourceKey, round, initial]);
  return { state, retry: () => setRound((n) => n + 1) };
}

export default function LedgerBeside({ projectId, uid, sourceKey, phone = false, initial = null, api = financialStatementsApi }) {
  const { state, retry } = useBeside(projectId, uid, sourceKey, initial, api);
  if (state.kind === 'hidden') return null;
  const rows = state.kind === 'read' && Array.isArray(state.read?.rows) ? state.read.rows : [];
  // RA-45 D: the phone draws only the rows that hold a figure.
  const shown = phone ? rows.filter((r) => r?.state === 'value') : rows;
  const title = phone ? `Beside ${shown.map((r) => (r.source === 'stripe' ? 'Stripe' : 'Mercury')).filter((v, i, a) => a.indexOf(v) === i).join(' and ') || 'Mercury and Stripe'}` : 'Beside Mercury and Stripe';
  return (
    <section className="flex flex-col gap-2" aria-label="Beside Mercury and Stripe" data-testid="ledger-beside">
      <h3 className={H3}>{title}</h3>
      {state.kind === 'loading' && <p role="status" className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">Reading Mercury and Stripe…</p>}
      {state.kind === 'unreadable' && (
        <p role="alert" className="m-0 text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="ledger-beside-unreadable">
          Mercury and Stripe could not be read beside this line.{' '}
          <button type="button" onClick={retry} className="inline-flex min-h-[34px] items-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">Try again</button>
        </p>
      )}
      {state.kind === 'read' && (shown.length ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-axal-hairline rounded-lg border border-axal-hairline p-0 dark:divide-gray-800 dark:border-gray-800">
          {shown.map((r) => {
            const v = besideRowView(r, state.read.ledger);
            return (
              <li key={`${r.source}-${r.label}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 text-[12.5px] max-lg:min-h-[44px]" data-testid="ledger-beside-row" data-source={r.source} data-state={r.state}>
                <span className="font-semibold text-axal-ink dark:text-gray-100">{v.label}</span>
                <span className="justify-self-end font-mono tabular-nums text-axal-ink dark:text-gray-100">{v.value != null ? `${v.value} ${v.currency}` : null}</span>
                <span className="col-span-2 flex flex-wrap items-center gap-2">
                  <span className={`inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11px] font-bold ${TONE[v.chip.tone]}`} data-testid="ledger-beside-chip">{v.chip.word}</span>
                  {v.note ? <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{v.note}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">Neither Mercury nor Stripe records a figure beside this line.</p>)}
    </section>
  );
}
