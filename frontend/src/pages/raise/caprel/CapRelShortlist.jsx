import { useEffect, useRef } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import RankByFit, { RankScopeChoice, RankWords, StateMark } from '../../../ui/RankByFit';
import { applyRank } from '../../../lib/rankByFit';
import ResponsiveRecords, { RecordLabel } from './ResponsiveRecords.jsx';
import { COST_LINE, FULL_LINE, chequeRange, funds, placesLine, rankedScopeLine, tickPlace, warmCount } from './capRelShortlist.js';

/**
 * D10481 part 2 (#10481): the review sheet (RKS-03, RKS-04, P3, P4, S1 to S6) and
 * the ranked shortlist (RKS-05, P5) that Match opens. Match holds the ticks,
 * the scope and the count; these two draw them.
 */
const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600';
const BTN_S = `inline-flex min-h-11 items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12px] font-semibold text-axal-ink hover:bg-gray-50 lg:min-h-[32px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${RING}`;
const LINK = `inline-flex min-h-11 items-center rounded px-1 text-[12.5px] font-bold text-violet-700 lg:min-h-[28px] dark:text-violet-300 ${RING}`;
const TH = `font-mono text-[10.5px] font-semibold uppercase tracking-wide ${MUTED}`;

export function FitMark({ fit }) {
  const [tone, glyph] = { fits: ['border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300', '✓'],
    outside: ['border-gray-200 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300', '–'],
  }[fit?.code] || ['border-dashed border-amber-500 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300', '?'];
  const word = fit?.label || { fits: 'Fits', outside: 'Outside' }[fit?.code] || 'Unclear';
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold ${tone}`}><span aria-hidden="true">{glyph}</span><span data-testid="caprel-match-fit">{word}</span></span>;
}

function TickCard({ t, place, gone, onRemove }) {
  const cheque = chequeRange(t.fund.mandate);
  const warm = warmCount(t.fund);
  return (
    <li className={`rounded-xl border px-3.5 py-2.5 ${gone ? 'border-dashed border-red-600 dark:border-red-500' : 'border-axal-hairline dark:border-gray-800'}`} data-testid="caprel-shortlist-fund">
      <div className="flex flex-wrap items-center gap-2">
        <strong className={`text-[13px] ${INK}`}>{t.fund.name}</strong><span className={`text-[12px] ${MUTED}`}>{place}</span>
        {gone ? null : <FitMark fit={t.fund.fit} />}
        <button type="button" className={`${LINK} ml-auto`} aria-label={`Remove ${t.fund.name} from your shortlist`} onClick={() => onRemove([t.uid])} data-testid="caprel-shortlist-remove">Remove</button>
      </div>
      {gone ? (
        <><StateMark tone="bad" glyph="✕">No longer in the directory you can see</StateMark>
          <p className={`m-0 mt-1.5 text-[12px] ${MUTED}`}>Not counted and not sent to Eadwyn. Its cheque range and warm paths are not shown.</p></>
      ) : (
        <dl className="m-0 mt-1 grid grid-cols-2 gap-2">
          <div><dt className={TH}>Cheque range</dt><dd className={`m-0 text-[12.5px] ${INK}`} data-testid="caprel-shortlist-cheque">
            {cheque.state === 'range' ? <span className="font-mono font-semibold">{cheque.text}</span> : <span className={`italic ${MUTED}`}><span aria-hidden="true">{cheque.state === 'none' ? '○ ' : '! '}</span>{cheque.text}</span>}</dd></div>
          <div><dt className={TH}>Warm paths</dt><dd className={`m-0 text-[12.5px] ${INK}`} data-testid="caprel-shortlist-warm">{warm ? <span className="font-mono font-semibold">{warm}</span> : <><span aria-hidden="true">∅ </span>0 warm paths</>}</dd></div>
        </dl>
      )}
    </li>
  );
}

/** Your shortlist: what each fund is ranked on, a Remove per fund, then the same scope, count and press as the page. */
export function ShortlistSheet({ ticks, listAt, missing, onRemove, onClose, rankProps, phone, opener }) {
  const gone = ticks.filter((t) => missing.includes(t.uid));
  const names = gone.map((t) => t.fund.name).join(', ');
  const places = placesLine(ticks, listAt);
  const top = useRef(null);
  return (
    <Sheet label="Your shortlist" title={`Your shortlist · ${funds(ticks.length)}`} width={520} testId="caprel-shortlist" onClose={onClose} initialFocus={top} returnFocusTo={opener}
      sub={ticks.length ? `Ticked ${places.startsWith('page') ? 'on ' : ''}${places}. Each fund is read again from the fund directory before it is counted, so a fund you could not see on Match is never ranked.` : null}
      footer={<RankByFit {...rankProps} testid="caprel-shortlist-rank" pressOnly before={phone ? null : <button type="button" className={BTN_S} onClick={onClose} data-testid="caprel-shortlist-back">Back to Match</button>} />}>
      <div className="flex flex-col gap-2.5 p-5">
        <h3 ref={top} tabIndex={-1} className={`m-0 text-[12px] font-bold outline-none ${INK}`}>{ticks.length ? 'The funds you ticked' : 'No funds in your shortlist'}</h3>
        {gone.length ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[12.5px] text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" data-testid="caprel-shortlist-refused">
            <strong className="block"><span aria-hidden="true">! </span>{gone.length === 1 ? 'One fund' : funds(gone.length)} can no longer be counted</strong>
            <p className="m-0 mb-2 mt-1">{names} {gone.length === 1 ? 'is' : 'are'} not in the fund directory you can see now, so the count was refused. Nothing was ranked and nothing was charged.</p>
            <button type="button" className={BTN_S} onClick={() => onRemove(gone.map((t) => t.uid))} data-testid="caprel-shortlist-remove-gone">Remove {gone.length === 1 ? 'it' : 'them'} and count again</button>
          </div>
        ) : null}
        {ticks.length ? (
          <>
            <p className={`m-0 rounded-xl border border-violet-200 bg-axal-lavender px-3.5 py-2.5 text-[12px] ${INK} dark:border-violet-900 dark:bg-violet-950/30`}><strong className="block">What Eadwyn reads for each fund</strong>
              Its name, focus, Fit, where it is based, its cheque range with the currency, and how many warm paths you have. Never the name of anyone you know.</p>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {ticks.map((t) => <TickCard key={t.uid} t={t} place={tickPlace(t, listAt)} gone={missing.includes(t.uid)} onRemove={onRemove} />)}
            </ul>
            <p className={`m-0 text-[12px] ${MUTED}`}>{FULL_LINE}</p>
          </>
        ) : <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="caprel-shortlist-empty">Tick funds on any page of Match to add them here.</p>}
        {phone ? <RankWords label={rankProps.label} value={rankProps.query} onChange={rankProps.onQuery} testid="caprel-shortlist-rank" /> : null}
        <RankScopeChoice {...rankProps.scope} testid="caprel-shortlist-rank" />
      </div>
    </Sheet>
  );
}

/** "Ranked N funds: <scope>", with the count the run itself answered. */
export function RankedBanner({ result, placed }) {
  const { answer, scope, counted } = result;
  const n = answer.candidates;
  return (
    <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12.5px] text-axal-ink dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-gray-100" data-testid="caprel-match-ranked">
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><StateMark tone="good" glyph="✓">Ranked</StateMark><strong>{rankedScopeLine(n, scope)}</strong>
        <span>{placed ? `Ranked by fit: ${placed} of ${n} first, best first.` : 'Eadwyn found nothing on this list to rank first. The list is as it was.'}{' '}
          {n === counted ? `The same ${n} the count showed before the press.` : `The count showed ${counted} before the press; the directory changed in between.`}</span></span>
    </div>
  );
}

/** The shortlist in ranked order. A fund the run left out of its top stays, unnumbered, after the ones it placed. */
export function RankedShortlist({ result, listAt, page, tracked, onAdd, onClear }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus?.(); }, []);
  const { ticks, words, scope, answer } = result;
  const shown = applyRank(ticks, (t) => t.uid, answer);
  const facts = [['Scope', `Your shortlist · ${placesLine(ticks, listAt)}`], ['Candidates', answer.candidates], ['Top shown', shown.ranked], ['Your words', words || 'None typed']];
  return (
    <div data-testid="caprel-shortlist-result" data-scope={scope}>
      <div className="flex flex-wrap items-center gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
        <h3 ref={heading} tabIndex={-1} className={`m-0 mr-auto text-[14px] font-extrabold outline-none ${INK}`}>Your shortlist, ranked by fit</h3>
        <button type="button" className={BTN_S} onClick={onClear} data-testid="caprel-match-usual">Usual order</button>
      </div>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <RankedBanner result={result} placed={shown.ranked} />
        <dl className="m-0 flex flex-wrap gap-x-7 gap-y-2">{facts.map(([k, v]) => <div key={k}><dt className={TH}>{k}</dt><dd className={`m-0 text-[13px] font-semibold ${INK}`}>{v}</dd></div>)}</dl>
        <p className={`m-0 text-[11.5px] ${MUTED}`}>{COST_LINE}</p>
      </div>
      <ResponsiveRecords>
        <table role="table" className="w-full min-w-[820px] border-collapse text-left text-[12.5px]">
          <thead role="rowgroup"><tr role="row" className="border-y border-axal-hairline bg-axal-ground dark:border-gray-800 dark:bg-gray-950">
            {['Rank', 'Fund · why it fits', 'Page', 'Headquarters', 'Fit', 'Warm path', 'Action'].map((h) => <th role="columnheader" key={h} className={`px-3 py-2 ${TH}`}>{h === 'Action' ? <span className="sr-only">Action</span> : h}</th>)}
          </tr></thead>
          <tbody role="rowgroup">
            {shown.list.map((t, i) => (
              <tr role="row" key={t.uid} className="border-b border-axal-hairline align-top last:border-0 dark:border-gray-800" data-testid="caprel-shortlist-ranked-row">
                <td role="cell" className="px-3 py-2.5"><RecordLabel>Rank</RecordLabel>{i < shown.ranked
                  ? <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-violet-200 bg-axal-lavender px-1 font-bold text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200">{i + 1}</span>
                  : <span className={MUTED}>Not in the top {shown.ranked}</span>}</td>
                <td role="cell" className="px-3 py-2.5"><RecordLabel>Fund</RecordLabel><div className={`font-bold ${INK}`}>{t.fund.name}</div>
                  <div className={shown.lineFor(t) ? 'text-violet-800 dark:text-violet-300' : MUTED}>{shown.lineFor(t) || 'No line written for this fund.'}</div></td>
                <td role="cell" className={`px-3 py-2.5 ${INK}`}><RecordLabel>Page</RecordLabel>{t.key === listAt ? t.page : 'Other filters'}</td>
                <td role="cell" className={`px-3 py-2.5 ${INK}`}><RecordLabel>Headquarters</RecordLabel>{t.fund.hq || 'Not recorded'}</td>
                <td role="cell" className="px-3 py-2.5"><RecordLabel>Fit</RecordLabel><FitMark fit={t.fund.fit} /></td>
                <td role="cell" className={`px-3 py-2.5 ${t.fund.warm_paths?.length ? INK : MUTED}`}><RecordLabel>Warm path</RecordLabel>{t.fund.warm_paths?.length ? t.fund.warm_paths.map((w) => w.sentence).join('; ') : '—'}</td>
                <td role="cell" className="px-3 py-2.5 text-right">{tracked(t.fund)
                  ? <span className={`text-[12px] font-semibold ${MUTED}`}>In your pipeline</span>
                  : <button type="button" className={BTN_S} onClick={() => onAdd(t.fund)}>Add to pipeline</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ResponsiveRecords>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline px-4 py-2.5 text-[12px] dark:border-gray-800">
        <span className={MUTED}>Only your shortlist was ranked. The other funds on each page keep their usual order.</span>
        <button type="button" className={BTN_S} onClick={onClear}>Back to page {page}</button>
      </div>
    </div>
  );
}
