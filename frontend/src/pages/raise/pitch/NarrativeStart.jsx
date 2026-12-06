/**
 * D9262 (#9262, RAN-24 part 2; canvas "Raise v2 Investor Narrative" RAN24b, RAN27f, RAN30) — New deck's start for
 * `/raise/pitch/new?project_id=<id>&from=narrative`, the studio half of the narrative's "Build a deck from v[n]"
 * (part 1, `raise/narrative/BuildDeckDialog.jsx`).
 *
 *   Read     the deck outline again (`narrativeOutline({ projectId })`, nothing runs), drawn with part 1's own words:
 *            the cards, the cards left out and why, the price, and "Built from narrative v[n]".
 *   Confirm  the one build (`narrativeOutline({ run: true, quoteUid, idempotencyKey })`). The key is made on the first
 *            press and kept, so a press retried after a failure is the same build; `replayed: true` says so.
 *   Follow   the run inline with `BuildProgress` (its Server-Sent Events, the read it falls back to, and Stop through
 *            `cancelBatch`), then Review opens `RunReview` for the run's proposals (`?build=&batch=`), as every build
 *            on this page does. After the build: "Review v[n]" and the Decks tab, where Make current already is.
 *   Refusals `quote_stale`, `nothing_to_run` and `build_in_flight` each in RAN27f's sentence, from the adapter's
 *            `.code` and `.data`; each says nothing was charged. A 404 or 403 is the refused state.
 *
 * The build saves a new version that is not current; the founder's current deck is unchanged until they make it so.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { reportError } from '../../../lib/log';
import BuildProgress, { BuildAnnouncer } from './BuildProgress';
import { markSeen, narrativeOutline } from './deckV2Adapter';
import { cardTitles } from './buildRunModel';
import { outlineLine, outlineState, priceLine } from '../narrative/buildDeckModel';
import {
  NOT_CURRENT, READ_AGAIN, REPLAYED, buildKeyStore, buildRefusal, builtFrom, builtRun, decksHref, reviewHref, reviewLabel,
} from './narrativeStartModel';
import { STUDIO_PATH } from './pitchStudioModel';
import { HOME_PATH as NARRATIVE_PATH } from '../narrative/narrativeModel';

const BTN = 'inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-normal rounded-[9px] px-3.5 text-[12.5px] font-bold disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[36px] dark:disabled:opacity-50';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep dark:bg-violet-600 dark:text-white dark:hover:bg-violet-500`;
const CARD = 'rounded-[12px] border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900';
const LAV = 'rounded-[12px] border border-axal-lavender-edge bg-axal-lavender dark:border-violet-800 dark:bg-violet-950/30';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const LINK = 'inline-flex min-h-[44px] items-center text-[12.5px] font-bold text-axal-violet hover:underline sm:min-h-0 dark:text-violet-300';
const H2 = `m-0 text-[15px] font-extrabold ${INK}`;

function RefusalBox({ refusal, q, onRefresh }) {
  return (
    <div role="alert" className={`${LAV} flex flex-col gap-1.5 px-3.5 py-2.5`} data-testid="narrative-start-refusal" data-code={refusal.code ?? ''}>
      <span className={`text-[13px] font-bold ${INK}`}>{refusal.title}</span>
      {refusal.lines.length ? <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{refusal.lines.map((l) => <li key={l} className={MUTED}>{l}</li>)}</ul> : null}
      <span className="flex flex-wrap gap-3">
        {refusal.refresh ? <button type="button" className={GHOST} onClick={onRefresh} data-testid="narrative-start-refresh"><RefreshCw size={14} aria-hidden="true" /> {READ_AGAIN}</button> : null}
        {refusal.studio ? <Link to={`${STUDIO_PATH}${q}`} className={LINK}>Open the studio ›</Link> : null}
      </span>
    </div>
  );
}

export default function NarrativeStart({ projectId, q, onLanded }) {
  const [answer, setAnswer] = useState(null);
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [run, setRun] = useState(null);
  const [ended, setEnded] = useState(null);
  const key = useRef(null);
  if (!key.current) key.current = buildKeyStore();
  const lock = useRef(false);

  useEffect(() => {
    let alive = true;
    setAnswer(null);
    narrativeOutline({ projectId }).then((r) => { if (alive) setAnswer(r); });
    return () => { alive = false; };
  }, [projectId, reads]);
  const state = useMemo(() => outlineState(answer), [answer]);
  const outline = state.kind === 'ready' ? state.outline : null;

  /** A new price is a new build: the key is dropped and the outline read again. */
  const refresh = useCallback(() => { key.current.reset(); setRefusal(null); setReads((n) => n + 1); }, []);

  const confirm = async () => {
    if (lock.current || run || !outline?.quote?.quote_uid) return;
    lock.current = true;
    setBusy(true); setRefusal(null);
    try {
      const a = await narrativeOutline({ projectId, run: true, quoteUid: outline.quote.quote_uid, idempotencyKey: key.current.take() });
      const r = a?.available === true ? builtRun(a.value) : null;
      if (r) { setRun(r); return; }
      const why = buildRefusal(a);
      if (!why.keepKey) key.current.reset();
      setRefusal(why);
      reportError('pitch-new:narrative-build', a);
    } finally { lock.current = false; setBusy(false); }
  };

  const review = async () => {
    if (!run) return;
    const seen = await markSeen(run.batchUid);
    if (seen?.available !== true) reportError('pitch-new:seen', seen);
    onLanded({ deck_id: run.deckId, batch_uid: run.batchUid });
  };

  if (state.kind === 'loading') return <div className="h-60 animate-pulse rounded-[12px] bg-axal-hairline dark:bg-gray-800" aria-hidden="true" data-testid="narrative-start-loading" />;
  if (state.kind === 'refused') {
    return (
      <section className={`${CARD} flex flex-col items-start gap-2 p-5`} data-testid="narrative-start-refused" role="alert">
        <span className={`text-[14px] font-bold ${INK}`}>Only the venture’s founders build a deck from the narrative.</span>
        <span className={MUTED}>Nothing was read, run or charged.</span>
        <Link to={`${STUDIO_PATH}${q}`} className={LINK}>Back to the studio ›</Link>
      </section>
    );
  }
  if (state.kind === 'unreadable') {
    return (
      <section className={`${CARD} flex flex-col items-start gap-2 p-5`} data-testid="narrative-start-unreadable" role="alert">
        <span className={`text-[14px] font-bold ${INK}`}>Your investor narrative could not be read right now.</span>
        <span className={MUTED}>No price is shown and nothing was charged. This is not a claim that the narrative is empty.</span>
        <button type="button" className={GHOST} onClick={refresh}><RefreshCw size={14} aria-hidden="true" /> Try again</button>
      </section>
    );
  }
  if (state.kind === 'empty') {
    return (
      <section className={`${CARD} flex flex-col items-start gap-2 p-5`} data-testid="narrative-start-empty">
        <span className={`text-[14px] font-bold ${INK}`}>{state.line}</span>
        <Link to={`${NARRATIVE_PATH}${q}`} className={LINK}>Open the investor narrative ›</Link>
      </section>
    );
  }

  const cards = Array.isArray(outline.cards) ? outline.cards : [];
  const leftOut = Array.isArray(outline.left_out) ? outline.left_out : [];
  const price = priceLine(outline);
  const from = builtFrom(run?.narrativeVersion ?? state.version);

  return (
    <div className="flex flex-col gap-4" data-testid="narrative-start">
      <section className={`${CARD} flex min-w-0 flex-col gap-3 p-4`} aria-labelledby="narrative-start-title">
        <span className="font-mono text-[11px] uppercase tracking-wider text-axal-muted dark:text-gray-400">From your investor narrative</span>
        <h2 id="narrative-start-title" className={H2}>{from}</h2>
        <p className={`m-0 ${MUTED}`} data-testid="narrative-start-outline">{outlineLine(outline)}</p>
        {state.warning ? <p className={`m-0 ${MUTED}`}>{state.warning}</p> : null}
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5" data-testid="narrative-start-cards">
          {cards.map((c, i) => <li key={`${c?.card ?? i}`} className={`text-[13px] ${INK}`}>{c?.title || c?.card || 'Untitled card'}</li>)}
        </ol>
        {leftOut.length ? (
          <div className="flex flex-col gap-1" data-testid="narrative-start-left-out">
            <span className={`text-[12.5px] font-bold ${INK}`}>Left out</span>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{leftOut.map((l, i) => <li key={i} className={MUTED}>{[l?.title, l?.line].filter(Boolean).join(': ') || 'Not recorded'}</li>)}</ul>
          </div>
        ) : null}
      </section>

      {refusal ? <RefusalBox refusal={refusal} q={q} onRefresh={refresh} /> : null}

      {run ? (
        <section className={`${CARD} flex min-w-0 flex-col gap-3 p-4`} data-testid="narrative-start-run" aria-labelledby="narrative-start-run-title">
          <h2 id="narrative-start-run-title" className={H2}>Building your deck</h2>
          <BuildAnnouncer text={ended?.state_line || ''} testId="narrative-start-announce" />
          {run.replayed ? <p className={`m-0 ${MUTED}`} data-testid="narrative-start-replayed">{REPLAYED}</p> : null}
          <BuildProgress cards={cards.length} titles={cards.map((c) => c?.title || c?.card || '')} startedAt={null}
            batchUid={run.batchUid} cardTitles={cardTitles(outline)} inline onEnded={setEnded} onReview={review} />
          <p className={`m-0 ${MUTED}`}>{NOT_CURRENT}</p>
          <span className="flex flex-wrap gap-x-4">
            <Link to={reviewHref(projectId, run.deckId)} className={LINK} data-testid="narrative-start-review">{reviewLabel(run.version)} ›</Link>
            <Link to={decksHref(projectId)} className={LINK} data-testid="narrative-start-decks">Make it current in Decks ›</Link>
          </span>
        </section>
      ) : (
        <section className={`${CARD} flex min-w-0 flex-col gap-3 p-4`} data-testid="narrative-start-confirm" aria-labelledby="narrative-start-price-title">
          <h2 id="narrative-start-price-title" className={H2}>Price</h2>
          <p className={`m-0 ${MUTED}`} data-testid="narrative-start-price">{price || 'The outline gave no price, so the build cannot be confirmed. Read the price again.'}</p>
          <p className={`m-0 ${MUTED}`}>The build saves a new deck version that is not current. {NOT_CURRENT}</p>
          <span className="flex flex-wrap gap-2">
            <button type="button" className={PRIMARY} onClick={confirm} disabled={busy || !outline?.quote?.quote_uid} data-testid="narrative-start-go">
              {busy ? 'Starting…' : `Confirm and build from v${state.version}`}
            </button>
            {!outline?.quote?.quote_uid ? <button type="button" className={GHOST} onClick={refresh}>{READ_AGAIN}</button> : null}
          </span>
        </section>
      )}
    </div>
  );
}
