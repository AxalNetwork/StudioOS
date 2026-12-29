import React from 'react';
import { Link } from 'react-router-dom';
import { StateChip } from '../../../ui';
import { CARD, EYE, H2, INPUT, MONO, Pill, SUB, TD, TH } from '../lab/labParts';

/**
 * D6702 (#6702) — what the five formation editors (HQI-05 to HQI-09) draw
 * with: the page head with its breadcrumb and actions, a card, the lock line
 * an admin without Super Admin rights reads beside a disabled control, the
 * reason field every write asks for, and one table that becomes a list of
 * cards on a phone so no table is wider than the screen. The class strings
 * are the Lab desks' (`../lab/labParts`), so HQ's admin pages read as one
 * family, each with its `dark:` pair.
 */

export { CARD, EYE, H2, INPUT, MONO, Pill, SUB };

export const BTN = 'inline-flex lg:whitespace-nowrap min-h-[44px] items-center justify-center gap-1.5 rounded-[8px] border border-axal-hairline bg-white px-3 text-[13px] font-semibold text-axal-ink hover:bg-axal-ground disabled:cursor-not-allowed disabled:opacity-55 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 lg:min-h-[34px]';
export const BTN_P = 'inline-flex lg:whitespace-nowrap min-h-[44px] items-center justify-center gap-1.5 rounded-[8px] border border-axal-violet bg-axal-violet px-3 text-[13px] font-semibold text-white hover:bg-axal-violet-deep disabled:cursor-not-allowed disabled:opacity-55 dark:border-violet-500 dark:bg-violet-600 dark:hover:bg-violet-500 lg:min-h-[34px]';
export const BTN_D = 'inline-flex lg:whitespace-nowrap min-h-[44px] items-center justify-center gap-1.5 rounded-[8px] border border-red-300 bg-white px-3 text-[13px] font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-55 dark:border-red-800 dark:bg-gray-900 dark:text-red-300 dark:hover:bg-red-950/40 lg:min-h-[34px]';

/** "Formation › Partners › [Partner]". The last crumb is the page and is not a link. */
export function Crumbs({ items, testId = 'formation-crumbs' }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-[12px] text-axal-muted dark:text-gray-400" data-testid={testId}>
      {items.map((c, i) => (
        <React.Fragment key={c.label}>
          {i ? <span aria-hidden="true">›</span> : null}
          {c.to && i < items.length - 1
            ? <Link to={c.to} className="font-semibold text-axal-violet hover:underline dark:text-violet-300">{c.label}</Link>
            : <span aria-current={i === items.length - 1 ? 'page' : undefined}>{c.label}</span>}
        </React.Fragment>
      ))}
    </nav>
  );
}

/** The page head: eyebrow, title, the facts line under it, and the actions on the right (below on a phone). */
export function PageHead({ eye, title, facts, actions, testId }) {
  return (
    <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between" data-testid={testId}>
      <div className="min-w-0">
        {eye ? <span className={EYE}>{eye}</span> : null}
        <h1 className="m-0 text-[22px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">{title}</h1>
        {facts ? <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-axal-muted dark:text-gray-400">{facts}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Card({ title, right, children, flush = false, testId }) {
  return (
    <section className={CARD} data-testid={testId} aria-label={typeof title === 'string' ? title : undefined}>
      {title ? (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
          <h2 className={H2}>{title}</h2>{right}
        </header>
      ) : null}
      <div className={flush ? '' : 'flex flex-col gap-2.5 px-4 py-3'}>{children}</div>
    </section>
  );
}

/** The lock line beside a control an admin without Super Admin rights cannot use. */
export function Lock({ children = 'Super Admin only', testId }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-axal-muted dark:text-gray-400" data-testid={testId}>
      <svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12"><rect x="2.5" y="5.5" width="7" height="5" rx="1" fill="currentColor" /><rect x="4" y="2" width="4" height="5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
      {children}
    </span>
  );
}

/** A disabled control and its reason, said beside it (never only on hover). */
export function Blocked({ label, reason, testId, primary = false }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className={primary ? BTN_P : BTN} disabled aria-describedby={`${testId}-why`} data-testid={testId}>{label}</button>
      <span id={`${testId}-why`} className="text-[12px] font-semibold text-axal-muted dark:text-gray-400" data-testid={`${testId}-why`}>{reason}</span>
    </span>
  );
}

/** The reason every write asks for: labelled, its rule said before anything is refused. */
export function ReasonField({ value, onChange, testId, placeholder = 'Why are you doing this?', help = 'Kept in the audit log with your name.' }) {
  const id = `${testId}-input`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={EYE}>Reason <span aria-label="required">*</span></label>
      <textarea id={id} rows={3} value={value} maxLength={500} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} data-testid={testId} aria-describedby={`${id}-help`}
        className={`${INPUT} py-2 leading-normal`} />
      <p id={`${id}-help`} className={SUB}>{help}</p>
    </div>
  );
}

/** A labelled input of any kind. */
export function Input({ label, value, onChange, type = 'text', testId, help, ...rest }) {
  const id = `${testId}-input`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={EYE}>{label}</label>
      <input id={id} type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={INPUT} data-testid={testId} {...rest} />
      {help ? <p className={SUB}>{help}</p> : null}
    </div>
  );
}

export function Choice({ label, value, onChange, options, testId, placeholder = 'Choose…' }) {
  const id = `${testId}-input`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={EYE}>{label}</label>
      <select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={INPUT} data-testid={testId}>
        <option value="" disabled>{placeholder}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

/** A status word as a pill; the glyph only beside the word. */
export function Status({ map, value, testId }) {
  const s = map[value];
  if (!s) return <StateChip kind="not_recorded" data-testid={testId} />;
  return <Pill tone={s.tone} glyph={s.glyph} testId={testId}>{s.label}</Pill>;
}

/**
 * One table, or on a phone one card per row: `cols` are `{ key, label }`,
 * each row is `{ key, cells: { [col]: node }, testId }`. The first column is
 * the card's title.
 */
export function Rows({ cols, rows, phone, caption, testId, empty }) {
  if (!rows.length) return <p className={`${SUB} px-4 py-3`} data-testid={`${testId}-empty`}>{empty}</p>;
  if (phone) {
    return (
      <ul className="m-0 flex list-none flex-col gap-2 p-3" data-testid={testId} aria-label={caption}>
        {rows.map((r) => (
          <li key={r.key} className="rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" data-testid={r.testId}>
            <div className="text-[14px] font-bold text-axal-ink dark:text-gray-100">{r.cells[cols[0].key]}</div>
            <dl className="m-0 mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {cols.slice(1).map((c) => (r.cells[c.key] == null ? null : (
                <React.Fragment key={c.key}>
                  <dt className="text-[11.5px] font-semibold text-axal-muted dark:text-gray-400">{c.label}</dt>
                  <dd className="m-0 min-w-0 break-words text-[13px] text-axal-ink dark:text-gray-100">{r.cells[c.key]}</dd>
                </React.Fragment>
              )))}
            </dl>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table className="w-full border-collapse" data-testid={testId}>
      {caption ? <caption className="sr-only">{caption}</caption> : null}
      <thead>
        <tr className="border-b border-axal-hairline dark:border-gray-700">
          {cols.map((c) => <th key={c.key} scope="col" className={TH}>{c.label || <span className="sr-only">Action</span>}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={`border-b border-axal-hairline last:border-0 dark:border-gray-800 ${r.current ? 'bg-axal-ground dark:bg-gray-800' : ''}`} data-testid={r.testId}>
            {cols.map((c) => <td key={c.key} className={TD}>{r.cells[c.key]}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A day as "2 Sep 2026" in mono, or Not recorded with its reason. */
export function Day({ text, missing = 'Not recorded', testId }) {
  return text ? <span className={MONO} data-testid={testId}>{text}</span> : <StateChip kind="not_recorded" label={missing} data-testid={testId} />;
}
