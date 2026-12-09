/**
 * D9789 (#9789, canvas D4839-p2 boards PS-18 A and B, PS-19, PS-20 A and B, PS-21 D and G, PS-22) — Button presses on
 * Share & analytics: each button of the version with its words, its card, its presses and the visits that pressed it,
 * from `GET /api/decks/:id/button-clicks` through `deckV2Adapter.buttonClicks` (D1545). Five states, kept apart:
 * loading; Unavailable (the clicks, or the version's cards) with Try again, never 0; No buttons in this version, with
 * no row and no 0; the measured zero, drawn as zeros under a line that says so; and the rows, a deleted button keeping
 * its row and presses above visits drawn as they are. On a phone the rows are cards with 44px targets. The readings
 * are `buttonsPanelModel.js`.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState, StateChip } from '../../../ui/Honesty.jsx';
import { buttonClicks } from './deckV2Adapter.js';
import {
  CARDS_UNREADABLE, CARD_NOT_RECORDED, CLICKS_UNREADABLE, COUNTING, GONE, NOT_YET, NO_BUTTONS, NO_BUTTONS_HOW, TITLE,
  buttonRows, clicksOf, editorHref, panelState, scopeLine, zeroLine,
} from './buttonsPanelModel.js';

const CARD = 'rounded-[12px] border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const TH = 'px-3 py-2 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-axal-faint dark:text-gray-400';
const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] border border-axal-hairline bg-white px-3.5 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground sm:min-h-[36px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const SKEL = 'animate-pulse rounded-[6px] bg-axal-hairline dark:bg-gray-800';

const Name = ({ row }) => (row.gone
  ? <span className="font-semibold italic text-axal-muted dark:text-gray-400" data-testid="buttons-gone">{GONE}</span>
  : <b className={INK}>{row.label}</b>);
const CardCell = ({ row }) => (row.card
  ? <span className={MUTED}>{row.card}</span>
  : <StateChip kind="not_recorded" label={CARD_NOT_RECORDED} />);
const Count = ({ value, testId }) => (value == null
  ? <span className="text-[12px] text-axal-muted dark:text-gray-400" data-testid={testId}
      title="The read lists the 200 most-pressed buttons; this one is not among them.">Not recorded</span>
  : <span className={`font-mono ${value === 0 ? 'font-extrabold' : ''} ${INK}`} data-testid={testId}>{value}</span>);

/** The table at 640px and up; cards on a phone (PS-21 D). */
export function ButtonRows({ rows }) {
  return (
    <>
      <table className="hidden w-full text-left text-[12.5px] sm:table" data-testid="buttons-table">
        <thead>
          <tr className="border-b border-axal-hairline dark:border-gray-700">
            <th scope="col" className={TH}>Button</th>
            <th scope="col" className={TH}>Card</th>
            <th scope="col" className={`${TH} text-right`}>Presses</th>
            <th scope="col" className={`${TH} text-right`}>Visits that pressed it</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-axal-hairline dark:divide-gray-800">
          {rows.map((r) => (
            <tr key={r.key} data-testid="buttons-row">
              <td className="px-3 py-2.5"><Name row={r} /></td>
              <td className="px-3 py-2.5"><CardCell row={r} /></td>
              <td className="px-3 py-2.5 text-right"><Count value={r.presses} testId="buttons-presses" /></td>
              <td className="px-3 py-2.5 text-right"><Count value={r.visits} testId="buttons-visits" /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col gap-2 sm:hidden" data-testid="buttons-cards">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-col gap-1 rounded-[12px] border border-axal-hairline p-3 text-[12.5px] dark:border-gray-700">
            <Name row={r} />
            <CardCell row={r} />
            <div className="mt-1 flex gap-4">
              <span className="flex flex-col"><small className="text-[11px] text-axal-muted dark:text-gray-400">Presses</small><Count value={r.presses} /></span>
              <span className="flex flex-col"><small className="text-[11px] text-axal-muted dark:text-gray-400">Visits that pressed it</small><Count value={r.visits} /></span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The panel as drawn from two reads, so a test can hold every state: `clicks` (the adapter's answer in a read) and
 * `deck` (the version's own read, holding its cards).
 */
export function ButtonsPanelView({ clicks, deck, version = null, projectId = null, onRetry = () => {}, onRetryDeck = onRetry }) {
  const state = panelState(clicks, deck);
  const rows = state === 'zero' || state === 'rows' ? buttonRows(deck.data?.slides, clicksOf(clicks)) : [];
  const zero = state === 'zero' ? zeroLine(rows.length, version) : null;
  return (
    <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="buttons-panel-title" data-testid="buttons-panel" data-state={state}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="buttons-panel-title" className={`m-0 text-[14px] font-extrabold ${INK}`}>{TITLE}</h3>
        <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400" data-testid="buttons-scope">{scopeLine(version)}</span>
      </div>

      {state === 'loading' ? (
        <div className="flex flex-col gap-2" aria-busy="true" data-testid="buttons-loading">
          <span className={`${SKEL} h-3.5 w-full`} /><span className={`${SKEL} h-3.5 w-full`} /><span className={`${SKEL} h-3.5 w-3/5`} />
          <span role="status" className="font-mono text-[11px] text-axal-muted dark:text-gray-400">Reading button presses…</span>
        </div>
      ) : null}

      {state === 'clicks-unreadable' || state === 'cards-unreadable' ? (
        <div data-testid="buttons-unreadable">
          <DataState state="unavailable" {...(state === 'clicks-unreadable' ? CLICKS_UNREADABLE : CARDS_UNREADABLE)}
            onRetry={state === 'clicks-unreadable' ? onRetry : onRetryDeck} retryLabel="Try again" announce="always" />
        </div>
      ) : null}

      {state === 'no-buttons' ? (
        <div className="flex flex-col items-start gap-2" data-testid="buttons-none">
          <p className={`m-0 text-[13px] font-bold ${INK}`}>{NO_BUTTONS}</p>
          <p className={`m-0 ${MUTED}`}>{NO_BUTTONS_HOW}</p>
          <Link to={editorHref(projectId)} className={BTN} data-testid="buttons-open-editor">Open the editor</Link>
        </div>
      ) : null}

      {zero ? (
        <p role="status" className={`m-0 ${MUTED}`} data-testid="buttons-zero"><b className={INK}>{zero.title}</b> {zero.body}</p>
      ) : null}

      {rows.length ? (
        <>
          <ButtonRows rows={rows} />
          {state === 'rows' ? <p className="m-0 text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="buttons-counting">{COUNTING}</p> : null}
          <p className="m-0 text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="buttons-not-yet">{NOT_YET}</p>
        </>
      ) : null}
    </section>
  );
}

/** The live panel: reads the clicks for the version on screen; `deck` is the studio's read of that version. */
export default function ButtonsPanel({ deckId, deck, version = null, projectId = null, onRetryDeck = () => {} }) {
  const [clicks, setClicks] = useState({ status: 'loading', data: null });
  const load = useCallback(() => {
    if (deckId == null) return () => {};
    let alive = true;
    setClicks({ status: 'loading', data: null });
    buttonClicks(deckId).then(
      (data) => { if (alive) setClicks({ status: 'ok', data }); },
      () => { if (alive) setClicks({ status: 'error', data: null }); },
    );
    return () => { alive = false; };
  }, [deckId]);
  useEffect(() => load(), [load]);
  return <ButtonsPanelView clicks={clicks} deck={deck} version={version} projectId={projectId} onRetry={load} onRetryDeck={onRetryDeck} />;
}
