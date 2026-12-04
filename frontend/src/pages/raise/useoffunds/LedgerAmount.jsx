import { StateChip } from '../../../ui/Honesty.jsx';
import { exactAmount, lineWord } from './ledgerModel.js';

const MONO = 'font-mono tabular-nums';
const ZERO = 'rounded border-[1.5px] border-gray-900 bg-white px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-[.06em] text-axal-ink dark:border-gray-100 dark:bg-gray-900 dark:text-gray-100';
const TAG = 'rounded border border-axal-hairline px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-[.06em] text-axal-ink dark:border-gray-700 dark:text-gray-200';

/**
 * D5836 part 2 (#5836, RA-41, RA-44): one ledger amount with its state word, shared by the ledger cards and the
 * Reconcile sheet. A zero keeps 0.00 and Zero; a negative keeps its minus and Negative; an absent or unreadable line
 * draws its chip and never a number.
 */
export default function Amount({ l, big = false }) {
  if (l.state === 'absent') return <StateChip kind="not_recorded" />;
  if (l.state === 'unreadable') return <StateChip kind="unavailable" label="Unreadable" />;
  const word = lineWord(l);
  return (
    <span className="flex flex-none items-baseline gap-1.5">
      <span className={`${MONO} ${big ? 'text-[24px] font-bold' : 'text-[13px] font-semibold'} whitespace-nowrap text-axal-ink dark:text-gray-100`} data-testid="ledger-amount">{exactAmount(l.amount)}</span>
      {word === 'Zero' && <span className={ZERO}>Zero</span>}
      {word === 'Negative' && <span className={TAG}>Negative</span>}
    </span>
  );
}
