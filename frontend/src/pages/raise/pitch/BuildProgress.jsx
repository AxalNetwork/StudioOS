import React, { useCallback, useEffect, useRef, useState } from 'react';
import { deckBatchesApi } from '../../../lib/api/deckBatches';
import { reportError } from '../../../lib/log';
import { batch as readBatch, cancelBatch } from './deckV2Adapter';
import { buildingLine, elapsedLine } from './oneClickModel';
import {
  CHARGED_NOTE, CLOSE_LINE, NOT_YOUR_RUN, NO_STEPS, REVIEW_PROPOSAL, RUN_UNREAD, STOPPING, STOP_LABEL, STOP_NAME, STREAM_LOST,
  chargedLine, followEvent, runEnded, runGroups,
} from './buildRunModel';

/**
 * D1604 (#3716, pd2b, plan §3.3) and D9105 (#9105) — the build's progress.
 *
 * Both build presses start the build through `POST /api/decks/narrative/build`
 * (the owner's (a) on #9105), which answers a `batch_uid` at once while the
 * run goes on. Until that answer arrives the panel draws the cards the build
 * will write and the time so far. With the run's uid it follows the run:
 *
 *   · the run's Server-Sent Events (`deckBatchesApi.events`, D1502 part 2);
 *     a 503 `runtime_unavailable`, a lost stream or a stream that ends before
 *     the run does falls back to reading the run (`batch(uid)`) every few
 *     seconds, so the panel is never blank;
 *   · pd2b's rows, one group per card and one row per area: the element, its
 *     model (or "No model · free"), its state, its seconds and its cost, each
 *     "—" until the run records it;
 *   · "Charged so far X of Y held" from the run's own figures, Stop (Esc) and
 *     the charged/released line, and "You can close this page…";
 *   · Stop calls `cancelBatch(uid)`: the button reads "Stopping" while it
 *     waits, the panel then shows the run's final state line ("Stopped") and
 *     what it charged. 403 `not_your_run` hides Stop and says so in the
 *     Worker's words; any other refusal keeps the panel and Stop, with the
 *     Worker's sentence.
 *
 * Esc stops the build only where the parent binds it: `escRef.current` is set
 * to Stop, and the one-click's dialog passes it as the Lightbox's `onEscape`
 * (so an Escape a nested menu or confirmation already handled closes that
 * first, never the build); inline (New deck) the panel answers Esc while
 * focus is inside it.
 *
 * The polite live region is `BuildAnnouncer`, which the dialog mounts empty
 * before the build starts and fills when it starts: a live region inserted
 * together with its text, or held under `aria-busy`, is not read. Nothing
 * here sets `aria-busy`. The parent announces the final state through it
 * (`onEnded(run)` hands it the run's `state_line`).
 */

const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const MONO = 'font-mono text-[11.5px] text-axal-muted dark:text-gray-400';
const BTN = 'inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-bold disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[36px] dark:disabled:opacity-50';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep dark:bg-violet-600 dark:text-white dark:hover:bg-violet-500`;
const PILL = 'inline-flex w-fit items-center justify-self-end rounded-full border px-2 py-0.5 text-[10.5px] font-bold sm:justify-self-start';
const TONE = {
  done: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  running: 'border-axal-lavender-edge bg-axal-lavender text-axal-violet dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
  waiting: 'border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400',
  failed: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
  stopped: 'border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400',
};
const POLL_MS = 2500;

/** The dialog's polite live region: mounted before the build, empty, then given its line when the build starts. */
export function BuildAnnouncer({ text = '', testId = 'pitch-build-announce' }) {
  return <span role="status" aria-live="polite" className="sr-only" data-testid={testId}>{text}</span>;
}

/**
 * Follows one run: its stream first, the read as the fallback. Answers
 * `{ run, live, unread }`, and `setRun` for Stop's answer.
 */
export function useRunFollow(uid, { pollMs = POLL_MS } = {}) {
  const [run, setRun] = useState(null);
  const [live, setLive] = useState(true);
  const [unread, setUnread] = useState(false);
  const ended = useRef(false);
  useEffect(() => { ended.current = runEnded(run); }, [run]);
  useEffect(() => {
    if (!uid) return undefined;
    let alive = true;
    let timer = null;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const readOnce = async () => {
      const a = await readBatch(uid);
      if (!alive) return null;
      if (a?.available === true) { setRun(a.value); setUnread(false); return a.value; }
      setUnread(true);
      return null;
    };
    const poll = async () => {
      const r = await readOnce();
      if (alive && !runEnded(r) && !ended.current) timer = setTimeout(poll, pollMs);
    };
    (async () => {
      try {
        await deckBatchesApi.events(uid, (e) => {
          if (!alive) return;
          setRun((old) => followEvent(old, e));
          if (e?.event === 'batch_done') readOnce();
        }, { signal: ctrl?.signal });
      } catch (e) {
        if (!alive) return;
        if (e?.status !== 503) reportError('pitch-build:events', e);
        setLive(false);
      }
      // The stream ended (or was never there): read the run until it has ended.
      if (alive && !ended.current) poll();
    })();
    return () => { alive = false; if (timer) clearTimeout(timer); ctrl?.abort(); };
  }, [uid, pollMs]);
  return { run, setRun, live, unread };
}

/** pd2b's one row: area and state on the first line at 390, model, seconds and cost on the next; one line from `sm`. */
function StepRow({ row, testId }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 border-t border-axal-hairline px-3 py-2 text-[12.5px] sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_110px_70px_80px] dark:border-gray-700" data-testid={testId}>
      <span className={`order-1 min-w-0 truncate ${INK}`}>{row.element}</span>
      <span className={`${PILL} order-2 sm:order-3 ${TONE[row.state] || TONE.waiting}`} data-testid={`${testId}-state`}>{row.pill}</span>
      <span className="order-3 col-span-2 flex min-w-0 flex-wrap gap-x-3 sm:contents">
        <span className={`min-w-0 truncate sm:order-2 ${row.model ? INK : 'text-axal-muted dark:text-gray-400'}`}>{row.model || 'No model · free'}</span>
        <span className={`${MONO} sm:order-4`}>{row.seconds}</span>
        <span className={`font-mono text-[11.5px] sm:order-5 ${INK}`}>{row.cost}</span>
      </span>
    </li>
  );
}

/** The run, followed: pd2b. */
function RunPanel({ uid, titles, escRef, onEnded, onReview, inline, testId }) {
  const { run, setRun, live, unread } = useRunFollow(uid);
  const [stop, setStop] = useState({ status: 'idle', message: null });
  const panel = useRef(null);
  const ended = runEnded(run);
  const told = useRef(false);
  // Inline, the panel takes focus when the run starts, so Esc reaches it.
  useEffect(() => { if (inline) panel.current?.focus?.(); }, [inline]);

  useEffect(() => {
    if (ended && !told.current) { told.current = true; onEnded?.(run); }
  }, [ended, run, onEnded]);

  const press = useCallback(async () => {
    if (ended || stop.status === 'busy' || stop.status === 'refused') return;
    setStop({ status: 'busy', message: null });
    const a = await cancelBatch(uid);
    if (a?.available === true) { setRun(a.value); setStop({ status: 'idle', message: null }); return; }
    if (a?.code === 'not_your_run' || a?.status === 403) { setStop({ status: 'refused', message: NOT_YOUR_RUN }); return; }
    setStop({ status: 'failed', message: a?.reason || 'The build could not be stopped. Try again.' });
    reportError('pitch-build:stop', a);
  }, [uid, ended, stop.status, setRun]);

  useEffect(() => {
    if (!escRef) return undefined;
    escRef.current = press;
    return () => { if (escRef.current === press) escRef.current = null; };
  }, [escRef, press]);

  const onKeyDown = inline ? (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    press();
  } : undefined;

  const groups = runGroups(run, titles);
  const charged = chargedLine(run);
  const stopping = stop.status === 'busy' || run?.state === 'cancelling';
  const canStop = !ended && stop.status !== 'refused';
  return (
    <div ref={panel} tabIndex={inline ? -1 : undefined} className="flex flex-col gap-2.5 outline-none" onKeyDown={onKeyDown} data-testid={`${testId}-run`}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <span className={`text-[14px] font-extrabold ${INK}`} data-testid={`${testId}-state`}>{ended ? run.state_line : 'Building your deck'}</span>
        <span className="flex flex-wrap items-center gap-2.5">
          {charged ? <span className={`font-mono text-[12px] font-semibold ${INK}`} data-testid={`${testId}-charged`}>{charged}</span> : null}
          {canStop ? (
            <button type="button" className={GHOST} aria-label={STOP_NAME} onClick={press} disabled={stopping} data-testid={`${testId}-stop`}>
              {stopping ? STOPPING : STOP_LABEL}
            </button>
          ) : null}
        </span>
      </div>
      <span className={MUTED}>{CHARGED_NOTE}</span>
      {stop.message ? <span role="alert" className="text-[12px] font-semibold text-axal-violet dark:text-violet-300" data-testid={`${testId}-stop-line`}>{stop.message}</span> : null}
      {!live && !ended ? <span className={MUTED} data-testid={`${testId}-polling`}>{STREAM_LOST}</span> : null}
      {unread ? <span className={MUTED} data-testid={`${testId}-unread`}>{RUN_UNREAD}</span> : null}
      {run && !groups.length ? <span className={MUTED} data-testid={`${testId}-empty`}>{NO_STEPS}</span> : null}
      {groups.map((g, gi) => (
        <section key={g.card_uid || gi} className="flex flex-col overflow-hidden rounded-[10px] border border-axal-hairline dark:border-gray-700" aria-label={g.title} data-testid={`${testId}-card-${gi}`}>
          <span className={`bg-axal-ground px-3 py-2 text-[12.5px] font-bold dark:bg-gray-800 ${INK}`}>{g.title}</span>
          <ul className="m-0 list-none p-0">
            {g.rows.map((r, ri) => <StepRow key={r.key} row={r} testId={`${testId}-row-${gi}-${ri}`} />)}
          </ul>
        </section>
      ))}
      {ended ? (
        onReview ? <span className="flex justify-end"><button type="button" className={PRIMARY} onClick={onReview} data-testid={`${testId}-review`}>{REVIEW_PROPOSAL}</button></span> : null
      ) : <span className={MUTED} data-testid={`${testId}-close`}>{CLOSE_LINE}</span>}
    </div>
  );
}

export default function BuildProgress({
  cards = null, titles = [], startedAt = null, batchUid = null, cardTitles = {}, escRef = null, onEnded = null, onReview = null, inline = false,
  testId = 'pitch-build-progress',
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt == null || batchUid) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt, batchUid]);
  return (
    <section className="flex min-w-0 flex-col gap-2.5" data-testid={testId}>
      {batchUid ? (
        <RunPanel uid={batchUid} titles={cardTitles} escRef={escRef} onEnded={onEnded} onReview={onReview} inline={inline} testId={testId} />
      ) : (
        <>
          <span className={`text-[14px] font-extrabold ${INK}`}>Building your deck</span>
          <span className={MUTED} data-testid={`${testId}-line`}>{buildingLine(cards)}</span>
          {startedAt != null ? <span className={MONO} aria-hidden="true">{elapsedLine(now - startedAt)}</span> : null}
          {titles.length ? (
            <ol className="m-0 grid list-none grid-cols-1 gap-1 p-0 sm:grid-cols-2" data-testid={`${testId}-cards`}>
              {titles.map((t, i) => (
                <li key={`${t}-${i}`} className="flex items-center gap-2 rounded-[8px] border border-axal-hairline px-2.5 py-1.5 text-[12px] dark:border-gray-700">
                  <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{String(i + 1).padStart(2, '0')}</span>
                  <span className={INK}>{t}</span>
                </li>
              ))}
            </ol>
          ) : null}
          <span className={MUTED}>Starting the build. Each card's areas appear here as the run takes them. Nothing is saved until you save the proposal.</span>
        </>
      )}
    </section>
  );
}
