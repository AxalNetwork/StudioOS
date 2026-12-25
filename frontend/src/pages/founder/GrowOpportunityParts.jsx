/** D10640 parts 7 to 11 (#10640) — what a founder's and an operating partner's opportunity list, detail and forms draw alike: a dated state's chips, and the buttons and boxes. */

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

// ── The list, as a table and as phone cards
const STATES = [['next', 'Next action'], ['criterion', 'Buyer criterion'], ['scope', 'Scope'], ['deliverables', 'Deliverables'], ['collection', 'Collection'], ['renewal', 'Renewal']];
/** The table's own columns, in step with COR-01, so every state fits beside an open rail at 1440. */
const WIDTHS = ['16%', '16.5%', '15.5%', '12%', '12.5%', '13%', '14.5%'];

/** The customer's name opens the detail; the rest of the row stays plain text. */
function OpenButton({ row, onOpen }) {
  return <button type="button" onClick={() => onOpen(row.uid)} data-testid={`opportunity-open-${row.uid}`} className="-my-1 min-h-[28px] max-w-full cursor-pointer break-words border-0 bg-transparent p-0 py-1 text-left font-extrabold text-violet-800 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-500 max-lg:min-h-[44px] dark:text-violet-300">{row.name}</button>;
}
export function OpportunityTable({ rows, of, onOpen }) {
  const TH = 'px-1.5 py-2 text-left text-[10px] font-extrabold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400';
  return <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Opportunities table">
    <table className="w-full min-w-[860px] table-fixed border-collapse text-[12.5px] leading-snug text-axal-ink dark:text-gray-100">
      <caption className="sr-only">Opportunities for {of}, one row each, with their dated states</caption>
      <colgroup>{WIDTHS.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
      <thead><tr><th scope="col" className={`${TH} pl-4`}>Opportunity · owner</th>{STATES.map(([k, label]) => <th key={k} scope="col" className={TH}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.uid} data-testid={`opportunity-${r.uid}`} className="border-t border-axal-hairline align-top dark:border-gray-800">
        <th scope="row" className="py-3 pl-4 pr-1.5 text-left font-normal"><OpenButton row={r} onOpen={onOpen} /><span className={`${MUTED} block`}>{r.who}</span></th>
        {STATES.map(([k]) => <td key={k} className="break-words px-1.5 py-3"><Cell cell={r[k]} /></td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}
export function OpportunityCards({ rows, onOpen }) {
  return <ul className="m-0 list-none divide-y divide-axal-hairline p-0 dark:divide-gray-800">{rows.map((r) => <li key={r.uid} data-testid={`opportunity-${r.uid}`} className="px-4 py-3 text-[13px] text-axal-ink dark:text-gray-100">
    <h3 className="m-0 text-[14px]"><OpenButton row={r} onOpen={onOpen} /></h3><p className={`m-0 ${MUTED}`}>{r.who}</p>
    <dl className="m-0 mt-2 grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 gap-y-2">{STATES.map(([k, label]) => <div key={k} className="contents"><dt className={MUTED}>{label}</dt><dd className="m-0 min-w-0 break-words"><Cell cell={r[k]} /></dd></div>)}</dl>
  </li>)}</ul>;
}
