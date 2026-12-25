/** D10640 parts 7 to 9 (#10640) — what the opportunity list, its detail and its forms draw alike: a dated state's chips, and the buttons and boxes. */

export const MUTED = 'text-[11.5px] leading-snug text-axal-muted dark:text-gray-400';
export const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900';
/** Each tone has its own border as well as its colour, and every chip carries a word. */
const TONES = {
  plain: 'border-transparent text-gray-600 dark:text-gray-400',
  good: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300',
  sent: 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-900/20 dark:text-violet-300',
  part: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  bad: 'border-red-700 bg-red-50 text-red-800 dark:border-red-400 dark:bg-red-900/20 dark:text-red-300',
  unrecorded: 'border-dashed border-gray-400 text-gray-700 dark:border-gray-500 dark:text-gray-300',
  denied: 'border-gray-900 text-gray-900 dark:border-gray-200 dark:text-gray-100',
};

export function Chip({ tone, glyph, word }) {
  return <span className={`inline-flex max-w-full items-center gap-1 rounded-full border py-px text-[11px] font-bold leading-[1.6] ${tone === 'plain' ? '' : 'px-1.5'} ${TONES[tone]}`}><span aria-hidden="true">{glyph}</span>{word}</span>;
}
export function Cell({ cell }) {
  return <div className="flex flex-col items-start gap-0.5">
    {(cell.chips || (cell.chip ? [cell.chip] : [])).map((c) => <Chip key={c.word} {...c} />)}
    {cell.text && <span className={cell.quiet ? 'text-axal-muted dark:text-gray-400' : ''}>{cell.text}</span>}
    {cell.note && <span className={MUTED}>{cell.note}</span>}
    {cell.on && <span className={`${MUTED} tabular-nums`}>{cell.on}</span>}
  </div>;
}

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border px-3.5 text-[13px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 disabled:opacity-60';
export const PLAIN = `${BTN} border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100`;
export const PRIMARY = `${BTN} border-violet-700 bg-violet-700 text-white dark:border-violet-600 dark:bg-violet-600`;
export const INPUT = 'mt-1 block min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-[14px] text-axal-ink aria-[invalid=true]:border-red-700 dark:border-gray-500 dark:bg-gray-900 dark:text-gray-100 dark:aria-[invalid=true]:border-red-400';
export const LABEL = 'block text-[12.5px] font-bold text-axal-ink dark:text-gray-100';
export const HINT = 'm-0 text-[12px] text-axal-muted dark:text-gray-400';
export const ERROR = 'm-0 text-[12.5px] font-bold text-red-800 dark:text-red-300';

const SECTION = `${CARD} grid gap-3 p-4`;
const H3 = 'm-0 text-[14px] font-extrabold text-axal-ink outline-none dark:text-gray-100';
export const BODY = 'm-0 break-words text-[13px] leading-snug text-axal-ink dark:text-gray-100';

/** One labelled value in a two-column list (`FACTS`). */
export const FACTS = 'm-0 grid grid-cols-[116px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px] text-axal-ink dark:text-gray-100';
export function Fact({ label, cell }) {
  return <div className="contents"><dt className={MUTED}>{label}</dt><dd className="m-0 min-w-0 break-words"><Cell cell={cell} /></dd></div>;
}
/** One section of the detail, named by its heading. */
export function Section({ id, title, children }) {
  return <section className={SECTION} aria-labelledby={id} data-testid={id}><h3 id={id} className={H3}>{title}</h3>{children}</section>;
}
