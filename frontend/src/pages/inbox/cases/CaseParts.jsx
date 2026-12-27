/**
 * D10633 (#10633, canvas NRD-01 to NRD-07) — the pieces the list and the case page share: a record's chip, a notice,
 * an action that explains why it is off, the five records and the changes between two revisions.
 *
 * Every chip is a glyph, a word and a border, so none is told apart by colour alone.
 */
import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { CARD, DD, FOCUS, H2, MUTED, PRIMARY, SECONDARY, TAG } from '../../research/study/StudyParts.jsx';
import { VIEWS, itemWords, listHref, recordChips } from './caseRead.js';

export const BODY = 'text-[13px] text-axal-ink dark:text-gray-100';
export const EYEBROW = 'text-[11px] font-extrabold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';
export const LINK = 'font-bold text-violet-700 hover:underline dark:text-violet-300';
export const PRESSED = 'aria-pressed:border-violet-400 aria-pressed:bg-violet-50 aria-pressed:text-violet-800 dark:aria-pressed:border-violet-500 dark:aria-pressed:bg-violet-950 dark:aria-pressed:text-violet-200';

const TONES = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  pending: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
  bad: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
  change: 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-200',
  none: 'border-dashed border-gray-400 bg-white italic text-axal-muted dark:border-gray-500 dark:bg-gray-900 dark:text-gray-300',
  gone: 'border-gray-900 bg-axal-ground text-axal-ink dark:border-gray-200 dark:bg-gray-800 dark:text-gray-100',
  unrecorded: 'border-dotted border-gray-500 bg-white text-axal-muted dark:border-gray-400 dark:bg-gray-900 dark:text-gray-300',
};
export function Chip({ tone, glyph, words, className = '', ...rest }) {
  return <span className={`${TAG} ${TONES[tone]} max-w-full !whitespace-normal ${className}`} {...rest}><span aria-hidden="true">{glyph}</span>{words}</span>;
}

const NOTICES = {
  plain: 'border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200',
  good: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100',
  change: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100',
  bad: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100',
};
const GLYPHS = { plain: 'i', good: '✓', change: 'Δ', bad: '!' };
export const Notice = React.forwardRef(function Notice({ tone = 'plain', glyph, title, children, actions, ...rest }, ref) {
  return (
    <div ref={ref} className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[12.5px] ${NOTICES[tone]} ${FOCUS}`} {...rest}>
      <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-[1.5px] border-current text-[11px] font-extrabold">{glyph ?? GLYPHS[tone]}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 break-words">
        <p>{title ? <b>{title} </b> : null}{children}</p>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
});

/** A read still running, in words. The bars are decoration. */
export function Loading({ children, testid }) {
  return (
    <section className={CARD} aria-busy="true" data-testid={testid}>
      <p className={MUTED}>{children}</p>
      <div aria-hidden="true" className="flex flex-col gap-2.5">{['w-3/5', 'w-full', 'w-4/5', 'w-2/5'].map((w) => <div key={w} className={`h-3 rounded-md bg-gray-100 dark:bg-gray-800 ${w}`} />)}</div>
    </section>
  );
}

/** An action that stays focusable while it is off and reads its reason. `block` is the reason in words, or null. */
export function ActionButton({ primary = false, block, describedBy, busy, onClick, children, className = '', ...rest }) {
  const off = Boolean(block) || busy;
  return (
    <button type="button" className={`${primary ? PRIMARY : SECONDARY} gap-1.5 aria-disabled:cursor-not-allowed ${block ? '!border !border-dashed !border-gray-400 !bg-axal-ground !text-axal-muted dark:!border-gray-500 dark:!bg-gray-800 dark:!text-gray-300' : 'aria-disabled:opacity-60'} ${className}`}
      aria-disabled={off ? 'true' : undefined} aria-describedby={block ? describedBy : undefined} onClick={(e) => { if (!off) onClick(e); }} {...rest}>
      {block ? <span aria-hidden="true">⊘</span> : null}{children}
    </button>
  );
}

const NAMES = { delivered: 'Delivered', read: 'Read', assigned: 'Assigned', decided: 'Decided', effect: 'Effect confirmed' };
/** The list row's chips: assigned is the Waiting on column there. */
export function RowChips({ row, zone, phone }) {
  const chips = recordChips(row, zone);
  const keys = row.as === 'former' ? ['assigned', 'read', 'decided'] : ['delivered', 'read', 'decided', 'effect'];
  const shown = phone ? keys.filter((k) => k !== 'delivered' || row.records.delivered.state !== 'done' || row.records.delivered.times > 1) : keys;
  return <span className="flex flex-wrap gap-1">{shown.map((k) => <Chip key={k} {...chips[k]} />)}</span>;
}

/** NRD-02 and NRD-03: the five records, as a list beside the case or as one strip under a decision. */
export function FiveRecords({ c, strip = false, children }) {
  const chips = recordChips(c, c.time_zone, { at: true });
  return (
    <section className={CARD} aria-labelledby="case-records-h" data-testid="case-records">
      <h2 id="case-records-h" className={H2}>Five separate records</h2>
      <dl className={strip ? 'grid grid-cols-2 gap-1.5 xl:grid-cols-5' : 'flex flex-col'}>
        {Object.keys(NAMES).map((key) => (
          <div key={key} className={strip ? 'flex min-w-0 flex-col items-start gap-1 rounded-lg border border-axal-hairline p-2 dark:border-gray-700' : 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-700'} data-testid={`case-record-${key}`}>
            <dt className={MUTED}>{NAMES[key]}</dt><dd className={DD}><Chip {...chips[key]} /></dd>
          </div>
        ))}
      </dl>
      {children ?? <p className={MUTED}>Reading or a delivery problem never moves the case. Only a decision does, and its effect is confirmed separately.</p>}
    </section>
  );
}

const Item = ({ item }) => <><b className="break-words">{item.name || 'Name not recorded'}</b>{itemWords(item) ? <span className="break-words"> · {itemWords(item)}</span> : null}</>;
const MARKS = { added: { tone: 'ok', glyph: '+', words: 'Added' }, removed: { tone: 'bad', glyph: '−', words: 'Removed' }, changed: { tone: 'change', glyph: '~', words: 'Changed' }, same: { tone: 'none', glyph: '=', words: 'Same' } };
const entries = (n) => `${n} entr${n === 1 ? 'y' : 'ies'}`;

/** What changed between two revisions: a table on a wide screen, one card a change on a phone. */
export function Changes({ c, phone }) {
  const { from, to, added, removed, changed, same } = c.change;
  const gone = <i className={MUTED}>Removed. The reason was not recorded.</i>, absent = <i className={MUTED}>Not on the list</i>;
  const rows = [...added.map((i) => ['added', i.key, absent, <Item item={i} />]), ...removed.map((i) => ['removed', i.key, <Item item={i} />, gone]),
    ...changed.map((x) => ['changed', x.after.key, <Item item={x.before} />, <Item item={x.after} />])];
  if (phone) {
    return (
      <div className="flex flex-col gap-2.5" data-testid="case-changes">
        <ul className="flex flex-col gap-2.5">
          {rows.map(([kind, key, before, after]) => (
            <li key={`${kind}:${key}`} className={`flex flex-col items-start gap-1.5 rounded-xl border border-axal-hairline bg-white px-3.5 py-3 dark:border-gray-700 dark:bg-gray-900 ${BODY}`}>
              <Chip {...MARKS[kind]} />
              {kind === 'added' ? <span>{after}</span> : <span>{kind === 'changed' ? <span className={MUTED}>Before: </span> : null}{before}</span>}
              {kind === 'changed' ? <span><span className={MUTED}>Now: </span>{after}</span> : null}
              {kind === 'removed' ? gone : null}
            </li>
          ))}
        </ul>
        <p className={MUTED}>= {entries(same)} unchanged.</p>
      </div>
    );
  }
  const cell = 'break-words border-t border-axal-hairline px-4 py-2.5 align-top dark:border-gray-700';
  return (
    <table className={`w-full table-fixed border-collapse text-left ${BODY}`} data-testid="case-changes">
      <thead><tr className="bg-axal-ground text-[11px] text-axal-muted dark:bg-gray-950 dark:text-gray-400">
        <th scope="col" className="w-[118px] px-4 py-2 font-bold">Change</th><th scope="col" className="px-4 py-2 font-bold">Revision {from}{from === c.sent_revision ? ' (sent)' : ''}</th><th scope="col" className="px-4 py-2 font-bold">Revision {to} (now)</th>
      </tr></thead>
      <tbody>
        {rows.map(([kind, key, before, after]) => <tr key={`${kind}:${key}`}><td className={cell}><Chip {...MARKS[kind]} /></td><td className={cell}>{before}</td><td className={cell}>{after}</td></tr>)}
        <tr><td className={cell}><Chip {...MARKS.same} /></td><td className={cell}><span className={MUTED}>{entries(same)}</span></td><td className={cell}><span className={MUTED}>{entries(same)}, unchanged</span></td></tr>
      </tbody>
    </table>
  );
}

/** Every item of the current revision. */
export function WholeList({ items, empty = 'This revision holds no entries.' }) {
  if (!items.length) return <p className={`${MUTED} px-4 py-3`}>{empty}</p>;
  return <ul className={`flex flex-col ${BODY}`} data-testid="case-items">{items.map((i) => <li key={i.key} className="break-words border-t border-axal-hairline px-4 py-2.5 first:border-t-0 dark:border-gray-700"><Item item={i} />{i.reason || i.key === 'request' ? null : <span className={`block ${MUTED}`}>Reason not recorded</span>}</li>)}</ul>;
}

/** NRD-01 and NRD-05: the inbox's three views. On a phone they are one row that scrolls sideways. */
/* `count` is how many cases wait on the reader, or null where the cases were not read. */
export function ViewSwitch({ view, count = null }) {
  const nav = useRef(null);
  // On a phone the row may be scrolled past the view in use; bring it in without moving the page.
  useEffect(() => {
    const on = nav.current?.querySelector?.('[aria-current="page"]');
    if (on) nav.current.scrollLeft = Math.max(0, on.offsetLeft + on.offsetWidth - nav.current.offsetLeft - nav.current.clientWidth + 8);
  }, [view, count]);
  return (
    <nav ref={nav} aria-label="Inbox views" className="flex max-w-full gap-1.5 overflow-x-auto p-0.5 lg:shrink-0 [scrollbar-width:none]" data-testid="inbox-views">
      {VIEWS.map(([key, words]) => (
        <Link key={key} to={listHref(key)} aria-current={view === key ? 'page' : undefined}
          className={`${SECONDARY} shrink-0 whitespace-nowrap aria-[current=page]:border-violet-300 aria-[current=page]:bg-violet-50 aria-[current=page]:text-violet-800 dark:aria-[current=page]:border-violet-700 dark:aria-[current=page]:bg-violet-950 dark:aria-[current=page]:text-violet-200`}>
          {words}{key === 'mine' && count !== null ? ` · ${count}` : ''}
        </Link>
      ))}
    </nav>
  );
}
