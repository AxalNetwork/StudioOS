import React, { useId, useState } from 'react';
import { rankRefusal, rankedLine } from '../lib/rankByFit';

const COST = 'Eadwyn ranks this list by meaning and writes one line where it can. It is a view: nothing is saved, and each press uses AI tokens.';
const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const PRESS = 'inline-flex min-h-[32px] items-center justify-center rounded-lg border px-3 text-[12px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 max-lg:min-h-11';
const PRESS_ON = 'border-violet-300 bg-axal-lavender text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200';
const PRESS_OFF = 'cursor-not-allowed border-dashed border-gray-300 bg-gray-50 text-gray-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400';
const FIELD = 'min-h-[32px] rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 max-lg:min-h-11';

const CHIP = {
  good: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  wait: 'border-dotted border-violet-400 bg-white text-violet-800 dark:border-violet-700 dark:bg-gray-950 dark:text-violet-200',
  none: 'border-gray-300 bg-white text-axal-ink dark:border-gray-600 dark:bg-gray-950 dark:text-gray-100',
  bad: 'border-dashed border-red-600 bg-red-50 text-red-800 dark:border-red-500 dark:bg-red-950/40 dark:text-red-300',
};

/** A state's own word, glyph and border: never colour alone. */
export function StateMark({ tone, glyph, children }) {
  return <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-bold ${CHIP[tone]}`}><span aria-hidden="true">{glyph}</span>{children}</span>;
}

/**
 * D10481 part 2 (RKS-11): the free count beside the paid press. `count` is
 * `{ status, line, detail, was, message }`; `status` is counting, changed,
 * counted, empty, refused, unavailable or denied. Only `counted` lets a press run.
 */
export function RankCount({ count, onRetry, id, testid, children = null }) {
  const s = count.status;
  const box = s === 'unavailable'
    ? 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30' : 'border-axal-hairline bg-axal-ground dark:border-gray-700 dark:bg-gray-900';
  const mark = {
    counting: ['wait', '◌', 'Counting'], changed: ['wait', '↻', `Changed · was ${count.was}`], counted: ['good', '✓', 'Counted'],
    empty: ['none', '∅', '0 funds'], refused: ['bad', '✕', 'Count refused'], unavailable: ['bad', '!', 'Unavailable'], denied: ['none', '⊘', 'Denied'],
  }[s];
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-lg border px-3 py-2 ${box}`} data-testid={`${testid}-count`} data-state={s}>
      <div id={id} className="mr-auto flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <StateMark tone={mark[0]} glyph={mark[1]}>{mark[2]}</StateMark>
        {count.line ? <strong className={`text-[13px] ${INK}`}>{count.line}</strong> : null}
        {count.detail ? <span className={`text-[12px] ${MUTED}`}>{count.detail}</span> : null}
      </div>
      {s === 'unavailable' ? <button type="button" className={`${PRESS} border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100`} onClick={onRetry} data-testid={`${testid}-count-retry`}>Try again</button> : null}
      {children}
    </div>
  );
}

/** Which funds a press ranks: one tab stop, the arrow keys move between the choices. */
export function RankScopeChoice({ value, onChange, options, testid }) {
  const name = useId();
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={`mb-1 p-0 text-[12px] font-bold ${INK}`}>Rank which funds</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label key={o.value} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border-2 px-3 py-2 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-violet-600 ${value === o.value
            ? 'border-violet-600 bg-axal-lavender dark:border-violet-500 dark:bg-violet-950/40' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-950'}`}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className="mt-0.5 accent-violet-600" data-testid={`${testid}-scope-${o.value}`} />
            <span className="min-w-0"><span className={`block text-[13px] ${INK}`}><strong>{o.label}</strong> · {o.size}</span>
              {o.detail ? <span className={`block text-[12px] ${MUTED}`}>{o.detail}</span> : null}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function RankWords({ label, value, onChange, testid }) {
  return (
    <label className={`flex flex-col gap-1 text-[12px] font-bold ${INK}`}>{label}
      <input type="text" maxLength={300} value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} w-full font-normal`} data-testid={`${testid}-query`} />
    </label>
  );
}

/**
 * #3938 (D1478 task 4, part 8): "Rank by fit", the page button for every
 * match-row press (RA11, LE10, IN10, GR4, GR17, NE1). `run(query)` is the page's
 * client call; `onRanked(answer)` hands the Worker's `{ rows }` to the page,
 * which reorders its own list with `applyRank` (`lib/rankByFit.js`), and
 * `onRanked(null)` puts it back. Nothing is saved: a ranking is a view of the
 * list the page already shows, and the press is the member's own, charged as
 * a run. `ranked` and `total` are the page's counts for the line below.
 *
 * `needsQuery`: the press refuses without words of the member's own (GR17's
 * need), so the button waits for them.
 *
 * D10481 part 2 (#10481): a page that can say which funds a press would rank
 * passes `scope` (`{ value, onChange, options }`), `count` (`RankCount`) and
 * `onRetryCount`. The press then waits for a count it can show. `query` and
 * `onQuery` hold the words in the page when two places offer the same press;
 * `pressOnly` leaves the words and the scope to a place that draws them itself
 * (`RankWords`, `RankScopeChoice`).
 */
export default function RankByFit({ run, onRanked, ranked = null, total = 0, label = 'What are you looking for? (optional)', needsQuery = false, testid = 'rank-by-fit',
  scope = null, count = null, onRetryCount = null, query: heldQuery, onQuery, pressOnly = false, before = null }) {
  const [ownQuery, setOwnQuery] = useState('');
  const query = heldQuery ?? ownQuery;
  const setQuery = onQuery || setOwnQuery;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const press = async () => {
    setBusy(true); setError('');
    try { onRanked(await run(query.trim())); } catch (e) { setError(rankRefusal(e)); } finally { setBusy(false); }
  };
  if (count) {
    const waits = count.status !== 'counted';
    const button = (
      // Never `disabled`: a press that waits stays in the tab order and reads out why.
      <button type="button" aria-disabled={waits || busy} aria-describedby={`${id}-count ${id}-cost`} onClick={() => { if (!waits && !busy) press(); }}
        className={`${PRESS} ${waits ? PRESS_OFF : PRESS_ON} max-sm:w-full`} data-testid={`${testid}-run`}>{busy ? 'Ranking…' : 'Rank by fit'}</button>
    );
    return (
      <div className="flex min-w-0 flex-col gap-2.5" data-testid={testid}>
        {pressOnly ? null : (
          <div className="grid min-w-0 grid-cols-1 items-end gap-3 lg:grid-cols-[230px_minmax(0,1fr)]">
            <RankWords label={label} value={query} onChange={setQuery} testid={testid} />
            <RankScopeChoice {...scope} testid={testid} />
          </div>
        )}
        <RankCount count={count} onRetry={onRetryCount} id={`${id}-count`} testid={testid}>{count.status === 'denied' ? null : <>{before}{button}</>}</RankCount>
        {error && <p className="m-0 text-[12px] font-semibold text-red-700 dark:text-red-300" role="alert" data-testid={`${testid}-error`}><span aria-hidden="true">! </span>{error}</p>}
        <p id={`${id}-cost`} className={`m-0 text-[11.5px] ${MUTED}`}>{COST}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid={testid}>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text" maxLength={300} aria-label={label} placeholder={label} value={query} onChange={(e) => setQuery(e.target.value)}
          className="min-h-[32px] w-56 rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
          data-testid={`${testid}-query`}
        />
        <button
          type="button" disabled={busy || (needsQuery && !query.trim())} onClick={press}
          className="inline-flex min-h-[32px] items-center justify-center rounded-lg border border-violet-300 bg-axal-lavender px-3 text-[12px] font-bold text-violet-800 disabled:opacity-50 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200"
          data-testid={`${testid}-run`}
        >{busy ? 'Ranking…' : 'Rank by fit'}</button>
        {ranked != null && (
          <button type="button" className="text-[12px] font-semibold text-axal-muted underline dark:text-gray-400" onClick={() => onRanked(null)} data-testid={`${testid}-clear`}>Usual order</button>
        )}
      </div>
      <p className="m-0 text-[11.5px] text-axal-muted dark:text-gray-400">{COST}</p>
      {ranked != null && <p className="m-0 text-[12px] font-semibold text-axal-ink dark:text-gray-100" role="status" data-testid={`${testid}-done`}>{rankedLine(ranked, total)}</p>}
      {error && <p className="m-0 text-[12px] text-red-700 dark:text-red-300" role="alert" data-testid={`${testid}-error`}>{error}</p>}
    </div>
  );
}
