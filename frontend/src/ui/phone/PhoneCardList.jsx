import React, { useState } from 'react';

/**
 * D5075 part 3 (#5075): a table's rows as cards on a phone, in the pattern of
 * Instruments (#8370) and the Data room's Files (#8865). A card is a list item;
 * its first column is the card's title and every other column is a `dt`/`dd`
 * pair in the table's column order, so a screen reader hears each label before
 * its value. Long names and figures wrap instead of widening the page. The
 * caller formats every value (Not recorded stays a word, never 0).
 */

const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';
const GHOST = 'inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';

/**
 * cards: [{ key, title, badge?, lines: [[term, value, { mono?, wide? }?]], actions? }]
 * A line whose value is `null` or `undefined` is left out (a column the row does not have).
 */
export function PhoneCardList({ label, testId, cards }) {
  return (
    <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0" aria-label={label} data-testid={testId}>
      {cards.map((c) => (
        <li key={c.key} className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid={`${testId}-card`}>
          <span className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <span className={`min-w-0 break-words text-[13.5px] font-bold [overflow-wrap:anywhere] ${INK}`} data-testid={`${testId}-card-title`}>{c.title}</span>
            {c.badge || null}
          </span>
          <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12.5px]">
            {c.lines.filter(([, v]) => v !== null && v !== undefined).map(([term, value, opts]) => (
              <div key={term} className={`flex min-w-0 flex-col${opts?.wide ? ' col-span-2' : ''}`}>
                <dt className={EYEBROW}>{term}</dt>
                <dd className={`m-0 break-words [overflow-wrap:anywhere] ${opts?.mono ? MONO : ''} ${INK}`}>{value}</dd>
              </div>
            ))}
          </dl>
          {c.actions ? <span className="flex flex-wrap gap-2 [&>*]:min-h-[44px]">{c.actions}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * On a phone: the cards, then View table, a real button with `aria-expanded`
 * and `aria-controls` that opens the table below in its own scrolling box.
 * Off a phone: the table alone, unchanged.
 */
export function PhoneTableSwitch({ phone, cards, testId, children }) {
  const [open, setOpen] = useState(false);
  if (!phone) return children;
  const box = `${testId}-table-box`;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`${testId}-phone`}>
      {cards}
      <button type="button" className={GHOST} aria-expanded={open} aria-controls={box} onClick={() => setOpen((o) => !o)} data-testid={`${testId}-view-table`}>
        {open ? 'Hide table' : 'View table'}
      </button>
      {open ? <div id={box} className="min-w-0">{children}</div> : null}
    </div>
  );
}
