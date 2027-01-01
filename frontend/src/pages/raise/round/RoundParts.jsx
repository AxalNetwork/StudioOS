import { useId } from 'react';
import { BTN_GHOST, MUTED } from '../useoffunds/UseOfFundsParts';
import { StateChip } from '../../../ui/Honesty.jsx';

/** D10647 part 3 (#10647): what the round review's cards, checklist and dialogs share. */
export const BOX = 'flex min-w-0 flex-col gap-3 rounded-xl border border-axal-hairline bg-white px-[18px] py-4 max-md:px-3.5 dark:border-gray-800 dark:bg-gray-900';
export const H2 = 'm-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100';
export const INK = 'text-axal-ink dark:text-gray-100';
export const TH = 'whitespace-nowrap border-b border-axal-hairline px-2.5 py-2 text-left font-mono text-[10.5px] font-bold uppercase tracking-[.06em] text-axal-muted dark:border-gray-800 dark:text-gray-400';
export const TD = 'border-b border-axal-hairline px-2.5 py-2.5 align-middle text-[12.5px] text-axal-ink dark:border-gray-800 dark:text-gray-100';
export const NUM = 'whitespace-nowrap text-right font-mono tabular-nums';
const EDGE = {
  solid: 'border border-gray-400 bg-gray-50 text-gray-900 dark:border-gray-500 dark:bg-gray-800 dark:text-gray-100',
  dashed: 'border-[1.5px] border-dashed border-gray-400 bg-transparent text-gray-900 dark:border-gray-500 dark:text-gray-100',
  dotted: 'border-[1.5px] border-dotted border-gray-400 bg-transparent text-gray-600 dark:border-gray-500 dark:text-gray-300',
  violet: 'border-[1.5px] border-dashed border-violet-600 bg-white text-violet-800 dark:border-violet-400 dark:bg-gray-900 dark:text-violet-200',
  amber: 'border border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-500 dark:bg-amber-500/10 dark:text-amber-200',
  double: 'border-[3px] border-double border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200',
  green: 'border-2 border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-400 dark:bg-emerald-500/10 dark:text-emerald-200',
};
/** A state as its glyph, its word and its own border; the glyph is never the only thing heard. */
export function Chip({ chip: [glyph, word, edge], testId }) {
  return <span className={`inline-flex w-fit items-center gap-[5px] whitespace-nowrap rounded-full px-2 text-[11.5px] font-bold leading-[1.6] ${EDGE[edge]}`} data-testid={testId}><span aria-hidden="true">{glyph}</span>{word}</span>;
}

/** A button that stays focusable and says why it is off (RRV-08). `why` null means it is on. */
export function WhyButton({ why, onClick, children, className = BTN_GHOST, testId, showWhy = true, buttonRef }) {
  const id = useId();
  return (
    <>
      <button ref={buttonRef} type="button" className={`${className} ${why ? 'cursor-not-allowed opacity-60' : ''}`} aria-disabled={why ? 'true' : undefined} aria-describedby={why ? id : undefined}
        onClick={(e) => { if (!why) onClick(e); }} data-testid={testId}>{children}</button>
      {why ? <span id={id} className={showWhy ? `text-[12px] ${MUTED}` : 'sr-only'}>{why}</span> : null}
    </>
  );
}

/** A block the Worker could not read, or has nothing for, with its own reason. Neither is ever a zero. */
export function BlockNote({ block, testId }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <StateChip kind={block.state === 'unreadable' ? 'unavailable' : 'not_recorded'} />
      <span className={`text-[12.5px] ${MUTED}`}>{block.reason}</span>
    </div>
  );
}
export function Missing({ children = 'Not recorded' }) { return <StateChip kind="not_recorded" label={children} />; }
export function ErrorLine({ children, testId }) { return children ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid={testId}>{children}</p> : null; }
