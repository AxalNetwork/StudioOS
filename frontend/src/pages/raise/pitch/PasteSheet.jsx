/**
 * D9788 (#9788, PS-17 A): ⋯ › This deck › Paste from another deck. The founder
 * picks one of this venture's other saved versions (`GET
 * /api/decks/by-project/:pid`, read when the sheet opens; Q2 A), chooses
 * up to 60 of its cards and the card to paste after, and Paste asks the Worker
 * for the cards (`POST /api/decks/:id/paste`, saves nothing). The editor places
 * them; this sheet never edits the deck. No model runs here and Eadwyn makes
 * no choice: the founder picks every card.
 */
import React, { useEffect, useMemo, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { DataState } from '../../../ui/Honesty.jsx';
import { api } from '../../../lib/api';
import { pasteCards } from './deckV2Adapter';
import { cardTitle } from './editorModel';
import {
  CARDS_UNREAD, DECKS_UNREAD, ONE_DECK, ONE_DECK_NEXT, PASTE_MAX, PASTE_PICKER, PASTE_SUB, PASTE_TITLE, READ_ONLY, STILL_WORKS,
  chooseAll, chosenLine, pasteButton, pasteRefusal, pasteSources, pastingLine, sourceCards, sourceLabel, toggleChoice,
} from './pasteModel';

const BTN = 'inline-flex min-h-[36px] items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-bold max-sm:min-h-[44px]';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep disabled:opacity-50`;
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const EYE = 'font-mono text-[10px] font-bold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const ROW = 'flex min-h-[44px] w-full items-center gap-2.5 rounded-[9px] border px-3 py-2 text-left';
/** The two reads, module-level so an effect does not see a new function on every render. */
const readDeck = (id) => api.deckGet(id).then((r) => r?.deck || r);
const readDecks = (pid) => api.deckListVersions(pid);
const saved = (at) => (at ? String(at).slice(0, 10) : null);

export default function PasteSheet({ deckId, projectId, cards, after: initialAfter, readOnly = false, onPasted, onNewDeck, onClose, read = readDeck, listDecks = readDecks, paste = pasteCards }) {
  // Q2 A: this venture's saved versions, read when the sheet opens (`GET /api/decks/by-project/:pid`).
  const [decks, setDecks] = useState({ status: 'loading' });
  const [decksTick, setDecksTick] = useState(0);
  useEffect(() => {
    let live = true;
    setDecks({ status: 'loading' });
    Promise.resolve().then(() => listDecks(projectId)).then(
      (r) => { if (live) setDecks(Array.isArray(r?.versions) ? { status: 'ok', list: r.versions } : { status: 'error' }); },
      () => { if (live) setDecks({ status: 'error' }); },
    );
    return () => { live = false; };
  }, [projectId, decksTick, listDecks]);
  const list = useMemo(() => pasteSources(decks.list, deckId), [decks, deckId]);
  const [from, setFrom] = useState(null);
  const [source, setSource] = useState({ status: 'idle' });
  const [tick, setTick] = useState(0);
  const [chosen, setChosen] = useState([]);
  const [after, setAfter] = useState(initialAfter);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);

  useEffect(() => {
    if (from == null) { setSource({ status: 'idle' }); return undefined; }
    let live = true;
    setSource({ status: 'loading' });
    Promise.resolve().then(() => read(from.id)).then(
      (deck) => { if (live) setSource({ status: 'ok', cards: sourceCards(deck) }); },
      () => { if (live) setSource({ status: 'error' }); },
    );
    return () => { live = false; };
  }, [from, tick, read]);

  const order = source.status === 'ok' ? source.cards.map((c) => c.uid) : [];
  const pick = (v) => { setFrom(v); setRefusal(null); };
  const go = async () => {
    setRefusal(null);
    // The Worker refuses these two itself; the sheet says so first and keeps every choice.
    if (!from) { setRefusal(pasteRefusal({ available: false, code: 'from_deck_required' })); return; }
    if (!chosen.length || chosen.length > PASTE_MAX) { setRefusal(pasteRefusal({ available: false, code: 'cards_required' })); return; }
    setBusy(true);
    const r = await paste(deckId, Number(from.id), chosen);
    setBusy(false);
    if (!r?.available) { setRefusal(pasteRefusal(r, chosen.length)); return; }
    onPasted({ cards: Array.isArray(r.value?.cards) ? r.value.cards : [], missing: Math.max(0, Number(r.value?.missing) || 0), asked: chosen.length, source: from, after });
  };

  const footer = readOnly ? null : (
    <div className="flex w-full flex-wrap items-center gap-2" data-testid="paste-footer">
      <span className={`mr-auto font-mono text-[12px] ${MUTED}`} aria-live="polite" data-testid="paste-chosen">{chosenLine(chosen.length)}</span>
      <label className={`flex items-center gap-2 ${MUTED}`}>
        Paste after
        <select className="min-h-[36px] rounded-[9px] border border-axal-hairline bg-white px-2 text-[12.5px] text-axal-ink max-sm:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          value={after} onChange={(e) => setAfter(Number(e.target.value))} data-testid="paste-after">
          {cards.length === 0 ? <option value={-1}>the start</option> : null}
          {cards.map((c, i) => <option key={i} value={i}>{`card ${i + 1} · ${cardTitle(c, i)}`}</option>)}
        </select>
      </label>
      <button type="button" className={GHOST} onClick={onClose}>Cancel</button>
      <button type="button" className={PRIMARY} disabled={busy || source.status !== 'ok'} onClick={go} data-testid="paste-go">{busy ? pastingLine(chosen.length) : pasteButton(after)}</button>
    </div>
  );

  let body;
  if (readOnly) body = <DataState state="refused" size="block" claim={READ_ONLY} data-testid="paste-read-only" />;
  else if (decks.status === 'loading') {
    body = <div className="flex flex-col gap-2" aria-busy="true" data-testid="paste-decks-loading"><DataState state="loading" size="block" /><span className={MUTED} aria-live="polite">Reading this venture’s decks…</span></div>;
  } else if (decks.status === 'error') {
    body = <DataState state="unavailable" size="block" claim={`${DECKS_UNREAD} ${STILL_WORKS}`} onRetry={() => setDecksTick((t) => t + 1)} retryLabel="Try again" data-testid="paste-decks-unread" />;
  } else if (!list.length) {
    body = (
      <section className="flex flex-col items-start gap-2" aria-labelledby="paste-empty" data-testid="paste-empty">
        <span className={EYE}>{PASTE_TITLE}</span>
        <h3 id="paste-empty" className="m-0 text-[15px] font-bold text-axal-ink dark:text-gray-100">{ONE_DECK}</h3>
        <p className={`m-0 ${MUTED}`}>{ONE_DECK_NEXT}</p>
        {onNewDeck ? <button type="button" className={GHOST} onClick={onNewDeck}>New deck</button> : null}
      </section>
    );
  } else {
    body = (
      <div className="grid gap-4 md:grid-cols-[260px_minmax(0,1fr)] md:items-start">
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Deck to paste from" data-testid="paste-picker">
          <span className={EYE}>{PASTE_PICKER}</span>
          {list.map((v) => {
            const on = from?.id === v.id;
            return (
              <button key={v.id} type="button" role="radio" aria-checked={on} onClick={() => pick(v)} data-testid={`paste-deck-${v.id}`}
                className={`${ROW} ${on ? 'border-axal-violet bg-axal-lavender dark:border-violet-400 dark:bg-violet-950/40' : 'border-axal-hairline bg-white hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:hover:bg-gray-800'}`}>
                <span className="flex min-w-0 flex-col">
                  <b className="truncate text-[12.5px] text-axal-ink dark:text-gray-100">{sourceLabel(v)}</b>
                  <span className={`font-mono text-[11px] ${MUTED}`}>{saved(v.created_at) ? `saved ${saved(v.created_at)}` : 'Saved date not recorded'}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          {from == null ? <p className={`m-0 ${MUTED}`}>Pick a deck to see its cards.</p> : null}
          {source.status === 'loading' ? <div aria-busy="true"><DataState state="loading" size="block" /></div> : null}
          {source.status === 'error' ? <DataState state="unavailable" size="block" claim={`${CARDS_UNREAD} ${STILL_WORKS}`} onRetry={() => setTick((t) => t + 1)} retryLabel="Try again" data-testid="paste-cards-unread" /> : null}
          {source.status === 'ok' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-[13px] text-axal-ink dark:text-gray-100">{`${sourceLabel(from)} · ${source.cards.length} ${source.cards.length === 1 ? 'card' : 'cards'}`}</b>
                {source.cards.length ? <button type="button" className={GHOST} onClick={() => setChosen(chooseAll(order))} data-testid="paste-all">{`Choose all ${Math.min(source.cards.length, PASTE_MAX)}`}</button> : null}
              </div>
              {source.cards.length === 0 ? <p className={`m-0 ${MUTED}`} data-testid="paste-no-cards">This deck has no cards to paste.</p> : (
                <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3" aria-label={`Cards in ${sourceLabel(from)}`} data-testid="paste-cards">
                  {source.cards.map((c) => {
                    const on = chosen.includes(c.uid);
                    return (
                      <li key={c.uid}>
                        <label className={`${ROW} cursor-pointer ${on ? 'border-axal-violet bg-axal-lavender dark:border-violet-400 dark:bg-violet-950/40' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
                          <input type="checkbox" className="h-5 w-5 shrink-0" checked={on} onChange={() => { setChosen((x) => toggleChoice(x, c.uid, order)); setRefusal(null); }} data-testid={`paste-card-${c.n}`} />
                          <span className="min-w-0 break-words text-[12.5px] text-axal-ink dark:text-gray-100"><span className="font-mono">{c.n}</span> {c.title}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : null}
          {refusal ? (
            <div role="alert" data-testid={`paste-${refusal.kind}`}>
              <DataState state={refusal.kind} size="block" claim={refusal.text} onRetry={refusal.kind === 'unavailable' ? go : undefined} retryLabel="Try again" />
              {refusal.next ? <span className={MUTED}>{refusal.next}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <Sheet label={PASTE_TITLE} title={PASTE_TITLE} sub={PASTE_SUB} width={760} footer={footer} onClose={onClose} testId="pitch-sheet-paste">
      <div className="px-5 py-4" data-testid="paste-body">{body}</div>
    </Sheet>
  );
}
