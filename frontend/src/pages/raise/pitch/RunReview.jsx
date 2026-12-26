import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api';
import { deckAreasApi } from '../../../lib/api/deckAreas';
import { reportError } from '../../../lib/log';
import { BlockGrid, gridBlocks } from './BlockGrid';
import { cardColours } from './editorModel';
import { faceTheme } from './deckFace';
import { useThemeFonts } from './useThemeFonts';
import { refusalOf } from './newDeckModel';
import { EDIT_PATH, STUDIO_PATH } from './pitchStudioModel';
import {
  DISCARD_PROPOSAL, FIRST_VERSION_SAVE, PROPOSED_BY, SAVE_AS_VERSION, chosenVariant, proposedCards, waitingCount,
} from './buildRunModel';

/**
 * D9105 (#9105, PD-2 pd2c) — "Your deck · Proposed": what one deck build
 * proposed, opened from the build's own panel or from the return banner.
 *
 * The build (`POST /api/decks/narrative/build`) saved its planned cards as a
 * version that is not current and wrote one proposal per area under its run.
 * The review reads both: the version (`GET /api/decks/:id`) and the run's
 * proposals (`deckAreasApi.proposals(deckId, batch_uid)`, as the area runs are
 * read). Each card is drawn with every finished area's proposal placed in its
 * area (`proposedCards`); an area that failed or was stopped stays empty.
 *
 *   Save as a version      saves those cards as the deck's new current version
 *                          (`api.deckUpdate` on the current version, the one
 *                          save path), then records each area's proposal as
 *                          accepted. D9438 (#9438): a venture with no saved
 *                          version saves onto the build's own deck instead,
 *                          which the Worker makes its first version.
 *   Discard this proposal  discards every open proposal of the run. No deck
 *                          version changes.
 *
 * Nothing is saved before Save as a version.
 */

const BTN = 'inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-bold disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[36px] dark:disabled:opacity-50';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep dark:bg-violet-600 dark:text-white dark:hover:bg-violet-500`;
const CARD = 'rounded-[12px] border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const PILL = 'inline-flex items-center rounded-full border border-axal-lavender-edge bg-axal-lavender px-2 py-0.5 text-[10.5px] font-bold text-axal-violet dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300';

export default function RunReview({ q = '', deckId, batchUid, versions = [], testId = 'pitch-run-review' }) {
  const navigate = useNavigate();
  const [read, setRead] = useState({ status: 'loading', deck: null, proposals: [], done: true });
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let live = true;
    setRead((r) => ({ ...r, status: 'loading' }));
    Promise.all([api.deckGet(deckId).then((r) => r?.deck || r), deckAreasApi.proposals(deckId, batchUid)]).then(
      ([deck, p]) => { if (live) setRead({ status: 'ok', deck, proposals: Array.isArray(p?.proposals) ? p.proposals : [], done: p?.done !== false }); },
      (e) => { if (live) setRead({ status: 'error', deck: null, proposals: [], done: true }); reportError('pitch-run-review:read', e); },
    );
    return () => { live = false; };
  }, [deckId, batchUid, tick]);

  const cards = useMemo(() => proposedCards(read.deck?.slides, read.proposals), [read.deck, read.proposals]);
  const colours = cardColours(read.deck?.theme ?? null, null);
  useThemeFonts(faceTheme(read.deck?.theme));
  const base = (versions || []).find((v) => v && (v.is_current || v.current) && String(v.id) !== String(deckId)) || null;
  const waiting = waitingCount(read.proposals);

  const save = async () => {
    if (busy) return;
    setBusy('save'); setRefusal(null);
    try {
      const d = read.deck || {};
      // D9438: onto the current version; with none, onto the build's own deck, which saves the venture's first.
      await api.deckUpdate(base ? base.id : deckId, { slides: cards, title: d.title || undefined, ...(d.theme ? { theme: d.theme } : {}), ...(d.audience ? { audience: d.audience } : {}) });
      // The save is the version; each placed proposal is then recorded as accepted, so #3761 reads the outcome.
      for (const p of read.proposals.filter((x) => x.state === 'ready')) {
        const v = chosenVariant(p);
        if (!v) continue;
        try { await deckAreasApi.accept(deckId, p.card_uid, p.area_id, p.uid, v.n, { all: true }); } catch (e) { reportError('pitch-run-review:accept', e); }
      }
      navigate(`${EDIT_PATH}${q}`);
    } catch (e) { setRefusal(refusalOf(e)); reportError('pitch-run-review:save', e); } finally { setBusy(null); }
  };

  const discard = async () => {
    if (busy) return;
    setBusy('discard'); setRefusal(null);
    try {
      for (const p of read.proposals.filter((x) => ['ready', 'running', 'failed'].includes(x.state))) await deckAreasApi.discard(deckId, p.uid);
      navigate(`${STUDIO_PATH}${q}`);
    } catch (e) { setRefusal(refusalOf(e)); reportError('pitch-run-review:discard', e); setTick((t) => t + 1); } finally { setBusy(null); setConfirming(false); }
  };

  if (read.status === 'loading' && !read.deck) {
    return <div className={`${CARD} h-60 animate-pulse`} aria-hidden="true" data-testid={`${testId}-loading`} />;
  }
  if (read.status === 'error') {
    return (
      <section className={`${CARD} flex flex-col items-start gap-2 p-4`} data-testid={`${testId}-unread`}>
        <span className={MUTED}>This proposal could not be read.</span>
        <button type="button" className={GHOST} onClick={() => setTick((t) => t + 1)}>Try again</button>
      </section>
    );
  }
  return (
    <section className={`${CARD} flex min-w-0 flex-col gap-3 p-4`} aria-labelledby={`${testId}-title`} data-testid={testId}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={`${testId}-title`} className={`m-0 text-[15px] font-extrabold ${INK}`}>Your deck</h2>
        <span className={PILL}>Proposed</span>
      </div>
      {!read.done ? <span className={MUTED} data-testid={`${testId}-running`}>Some areas are still building. They join the proposal as they finish.</span> : null}
      <ol className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-3 lg:grid-cols-4" data-testid={`${testId}-cards`}>
        {cards.map((c, i) => {
          const blocks = gridBlocks(c);
          return (
            <li key={c.uid || i} className="flex min-w-0 flex-col gap-1">
              <div className="relative aspect-video overflow-hidden rounded-[6px] border border-axal-hairline dark:border-gray-700" style={{ background: colours.bg, color: colours.ink, fontFamily: colours.body }} aria-hidden="true">
                {blocks.length ? <BlockGrid blocks={blocks} colours={colours} testId={`${testId}-blocks-${i}`} /> : (
                  <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-[12px] font-bold">{c.title}</span>
                )}
              </div>
              <span className={`truncate text-[12px] font-semibold ${INK}`}><span className="font-mono text-axal-muted dark:text-gray-400">{String(i + 1).padStart(2, '0')}</span> {c.title}</span>
            </li>
          );
        })}
      </ol>
      <p className={`m-0 ${MUTED}`}>{PROPOSED_BY}{waiting ? ` ${waiting} ${waiting === 1 ? 'area is' : 'areas are'} placed for you to save.` : ''}</p>
      {refusal ? <span role="alert" className="text-[12px] font-semibold text-axal-violet dark:text-violet-300" data-testid={`${testId}-refusal`}>{refusal.message}</span> : null}
      {!base ? <span className={MUTED} data-testid={`${testId}-first-version`}>{FIRST_VERSION_SAVE}</span> : null}
      {confirming ? (
        <div role="group" aria-label="Discard this proposal" className="flex flex-col gap-2 rounded-[10px] border border-axal-hairline p-3 sm:flex-row sm:items-center sm:justify-between dark:border-gray-700" data-testid={`${testId}-confirm`}>
          <span className={MUTED}>Every proposed area of this build is discarded. No deck version changes.</span>
          <span className="flex flex-col gap-2 sm:flex-row">
            <button type="button" className={GHOST} onClick={() => setConfirming(false)} disabled={Boolean(busy)}>Keep it</button>
            <button type="button" className={PRIMARY} onClick={discard} disabled={Boolean(busy)} data-testid={`${testId}-discard-confirm`}>{busy === 'discard' ? 'Discarding…' : DISCARD_PROPOSAL}</button>
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" className={PRIMARY} onClick={save} disabled={Boolean(busy) || !cards.length} data-testid={`${testId}-save`}>{busy === 'save' ? 'Saving…' : SAVE_AS_VERSION}</button>
          <button type="button" className={GHOST} onClick={() => setConfirming(true)} disabled={Boolean(busy)} data-testid={`${testId}-discard`}>{DISCARD_PROPOSAL}</button>
        </div>
      )}
    </section>
  );
}
