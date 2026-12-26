import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api';
import { connectorsApi } from '../../../lib/api/connectors';
import { deckEditorApi } from '../../../lib/api/deckEditor';
import { deckImagesApi } from '../../../lib/api/deckImages';
import { newDeckApi } from '../../../lib/api/newDeck';
import { reportError } from '../../../lib/log';
import { railPressHeaders } from '../../../lib/railPage';
import { Lightbox } from '../../../ui';
import { useRailOption } from '../../../ui/railCrumbs';
import BuildProgress, { BuildAnnouncer } from './BuildProgress';
import { markSeen, narrativeOutline } from './deckV2Adapter';
import { cardTitles, narrativePrice, runReviewHref } from './buildRunModel';
import { BlockGrid, gridBlocks } from './BlockGrid';
import { ACCEPT_ALL, DISCARD, HOLD, NOT_ON } from './deckV2Model';
import { THEME_LABELS, cardColours } from './editorModel';
import { faceTheme } from './deckFace';
import { useThemeFonts } from './useThemeFonts';
import { placeImage } from './imageModel';
import {
  DISCARD_SENTENCE, FAST_TITLE, KEEP_ONE, KEPT_LINE, NEW_PATH, NOT_ON_STUDIOOS, PRICE_RETRY, PROPOSAL_LINE, RELOAD_LATEST, STALE_GONE, TITLES_ONLY_LINE, aiTokens,
  buildSentence, canConfirm, canRegenerate, cardQuoteBody, fastBrief, fastPathLine, isStale, priceNote, priceState, quoteUidOf, refusalOf, regenerateSentence, regeneratedLine, withBase,
} from './newDeckModel';
import {
  ACCEPT_ALL_PRESENT, ACCEPT_LINE, ACCEPT_THEME_LINE, ALREADY_KEPT, FAST_LINE, FAST_UNREAD, KIT_UNREAD, LEFT_OUT, NOTHING_TICKED, PROPOSED, REVIEW_TITLE, SAVED_LINE,
  SAVED_THEMED_LINE, THEME_FAILED, LOCKS_KEPT_TITLE,
  acceptBody, buildingLine, defaultTicks, flipTick, freshnessRows, imageAsk, imagesHold, imagesOffer, keptAlready, leftOut, readableOverlay, readyLine, reviewCards,
  themeChoices, themePick, themeToWrite,
} from './oneClickModel';
import { presentHref } from './presentExportModel';
import { EDIT_PATH, STUDIO_PATH } from './pitchStudioModel';

/**
 * D1604 (#3716, pd1, pd2b, pd2c, plan §3) — "Generate from my data", the
 * one-click, and the proposal review it lands on.
 *
 *   OneClickBuild   the brief from the context read (#3877's `inferred`, else
 *                   `fast_path`; never a literal of the client's), the quote,
 *                   the connectors' freshness with Sync now, then Build:
 *                   a dialog that says what it does and holds, the build
 *                   and BuildProgress while it runs, then Review. Drawn on the
 *                   studio's home (Start from) and on top of New deck, where
 *                   it builds with the page's own audience, length and sources.
 *                   D9105 (#9105, the owner's (a)): the build is a run. Its
 *                   price is `POST /api/decks/narrative/outline`'s quote and
 *                   the press is `POST /api/decks/narrative/build` (through
 *                   `deckV2Adapter.narrativeOutline`), which answers the run's
 *                   `batch_uid` at once; BuildProgress follows the run with
 *                   Stop (Esc, the dialog's own Escape), and its Review marks
 *                   the run seen and opens `RunReview` on New deck. The
 *                   narrative build plans its own cards from the venture's
 *                   stage and the audience: length, round and exclusions are
 *                   not sent (the route takes none of them).
 *   ProposalReview  "Your deck · Proposed": every card drawn on The Grid in the
 *                   theme it will carry, each ticked unless its only content
 *                   is "Not recorded on StudioOS yet" (the missing-data cut,
 *                   `oneClickModel.js`), the "Left out · add data to include"
 *                   list with where to record each figure, the theme line with
 *                   Change, the ready line, then Accept all, Accept all and
 *                   present, and Discard. Accept keeps the ticked cards as the
 *                   new version in one press (`keep-slides` with `save`), then
 *                   writes the picked theme (`PUT /api/decks/:id`) when it
 *                   differs from the version's, which saves one more version,
 *                   and the review says so before the press. A card the
 *                   proposal already kept is locked in ("Already kept"): main's
 *                   keep-slides saves it whatever is sent. Nothing is saved
 *                   before Accept.
 *                   New deck's outline build lands here too.
 *   ImagesOffer     after Accept: the images plan (`GET /api/decks/:id/images/plan`),
 *                   "Add pictures to N cards", one quote per card summed into
 *                   one hold line, then each picture as a proposal with Accept
 *                   all and Discard. Accept keeps them as card backgrounds and
 *                   saves the version once.
 */

const BTN = 'inline-flex min-h-[36px] items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-bold disabled:cursor-not-allowed disabled:opacity-50 dark:disabled:opacity-50';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep dark:bg-violet-600 dark:text-white dark:hover:bg-violet-500`;
const CARD = 'rounded-[12px] border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900';
const LAV = 'rounded-[12px] border border-axal-lavender-edge bg-axal-lavender dark:border-violet-800 dark:bg-violet-950/30';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const SMALL = 'text-[11.5px] text-axal-muted dark:text-gray-400';
const LINK = 'text-[12px] font-bold text-axal-violet hover:underline dark:text-violet-300';
const PILL = 'inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-bold';
const PILL_VIO = `${PILL} border-axal-lavender-edge bg-axal-lavender text-axal-violet dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300`;
const PILL_MU = `${PILL} border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400`;
const SELECT = 'rounded-[8px] border border-axal-hairline bg-white px-2 py-1 text-[12px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';

/** Where a built proposal is reviewed: New deck, reopened on it. */
export const reviewHref = (q, id) => `${NEW_PATH}${q}${q ? '&' : '?'}proposal=${encodeURIComponent(id)}`;

/** A refusal in the Worker's words, with its plan link ("See plans") and its top-up, as `refusalOf` gives them. */
export function RefusalLine({ refusal, testId, onReload = null }) {
  if (!refusal) return null;
  return (
    <span role="alert" className="text-[12px] font-semibold text-axal-violet dark:text-violet-300" data-testid={testId}>
      {refusal.message}{' '}
      {refusal.link ? <Link to={refusal.link.href} className="underline">{refusal.link.text}</Link> : null}
      {refusal.topUp ? <a href={refusal.topUp.href} className="underline">{refusal.topUp.text}</a> : null}
      {refusal.reload && onReload ? <button type="button" className="underline" onClick={onReload} data-testid={`${testId}-reload`}>{RELOAD_LATEST}</button> : null}
    </span>
  );
}

/**
 * #3877's freshness: each connector the deck reads, as of when, and Sync now
 * on one that is out of date. Drawn only when the context read carries it.
 */
export function FreshnessLines({ ctx, testId = 'pitch-fresh' }) {
  const rows = freshnessRows(ctx);
  const [state, setState] = useState({});
  if (!rows.length) return null;
  const sync = async (r) => {
    setState((s) => ({ ...s, [r.provider]: 'busy' }));
    try { await connectorsApi.sync(r.uid); setState((s) => ({ ...s, [r.provider]: 'started' })); } catch (e) { setState((s) => ({ ...s, [r.provider]: 'failed' })); reportError('pitch-oneclick:sync', e); }
  };
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Connectors" data-testid={testId}>
      {rows.map((r) => (
        <li key={r.provider} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]" data-testid={`${testId}-${r.provider}`}>
          <span className={r.stale ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-axal-muted dark:text-gray-400'}>{r.line}</span>
          {r.stale && r.uid && state[r.provider] !== 'started' ? (
            <button type="button" className={LINK} disabled={state[r.provider] === 'busy'} onClick={() => sync(r)} data-testid={`${testId}-${r.provider}-sync`}>
              {state[r.provider] === 'busy' ? 'Syncing…' : 'Sync now'}
            </button>
          ) : null}
          {state[r.provider] === 'started' ? <span role="status" className="text-axal-muted dark:text-gray-400">Sync started. Build once it finishes to use the new figures.</span> : null}
          {state[r.provider] === 'failed' ? <span role="alert" className="text-axal-destructive dark:text-red-400">The sync could not start. Try again.</span> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * The one-click. `ctx` is the context read when the page already has it
 * (New deck); without it the component reads it. `brief` overrides the read's
 * brief with the page's own choices; `exclude` is the sources left unticked.
 * `onBuilt(reply)` replaces the default landing on the review.
 */
export default function OneClickBuild({
  projectId, q = '', ctx: given = null, brief: chosen = null, exclude = null, testId = 'pitch-studio-fast', as: Tag = 'li',
  title = FAST_TITLE, line = FAST_LINE, onBuilt = null, children = null,
}) {
  const navigate = useNavigate();
  const [read, setRead] = useState(given ? { status: 'ok', data: given } : { status: 'loading', data: null });
  // D4597 (#4597): the price is a state (loading, unavailable, free, metered, stale), never a missing quote read as "free".
  const [slot, setSlot] = useState({ status: 'loading' });
  const price = narrativePrice(slot);
  // D1540: a stale pinned quote (used, lapsed, or another run's) asks for the price again.
  const [requote, setRequote] = useState(0);
  const [open, setOpen] = useState(false);
  const [startedAt, setStartedAt] = useState(null);
  const [refusal, setRefusal] = useState(null);
  // D9105: the run the build started ({ deckId, batchUid }), its end, and Stop for the dialog's Escape.
  const [run, setRun] = useState(null);
  const [ended, setEnded] = useState(null);
  const stopRef = useRef(null);
  const pressKey = useRef(null);
  const ctx = given || read.data;
  const brief = chosen || (read.status === 'ok' || given ? fastBrief(ctx) : null);
  const ex = Array.isArray(exclude) ? exclude : [];
  const exKey = ex.join(',');
  const starting = startedAt != null;
  const following = run != null && !ended;
  const busy = starting || following;
  // D1509 (#3760): `grid_generate` off for this member — the one press cannot run, and says so before it is pressed.
  const switchedOff = ctx?.grid_generate === false;
  // The venture's round, as New deck's own Build sends it: the brief's when the page gives one, else the read's.
  const roundRef = brief && brief.round_ref !== undefined ? brief.round_ref : ctx?.round?.uid ?? null;
  useRailOption(busy ? 'deck:build' : null, 'Build deck');

  useEffect(() => {
    if (given) return undefined;
    let live = true;
    setRead({ status: 'loading', data: null });
    newDeckApi.context(projectId)
      .then((c) => { if (live) setRead({ status: 'ok', data: c }); }, (e) => { if (live) setRead({ status: 'error', data: null }); reportError('pitch-oneclick:context', e); });
    return () => { live = false; };
  }, [projectId, given]);

  useEffect(() => {
    if (!brief || switchedOff) return undefined;
    let live = true;
    // Any change to what the price depends on (audience, length, round, exclusions) drops the old quote at once.
    setSlot({ status: 'loading' });
    // D9105: the narrative build holds only its own plan's quote, so the price is the outline's.
    narrativeOutline({ projectId, audience: brief.audience }).then((a) => {
      if (!live) return;
      if (a?.available === true) setSlot({ status: 'ok', outline: a.value });
      else { setSlot({ status: 'failed', message: a?.unreadable ? a.reason : null }); if (a?.unreadable) reportError('pitch-oneclick:quote', a); }
    });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, brief?.audience, brief?.length, roundRef, exKey, requote, switchedOff]);

  const outline = slot.status === 'ok' ? slot.outline : null;
  const byUid = useMemo(() => cardTitles(outline), [outline]);
  const titles = useMemo(() => {
    if (Array.isArray(outline?.cards) && outline.cards.length) return outline.cards.map((c) => c.title).filter(Boolean);
    const rows = brief ? ctx?.standard?.[brief.length] : null;
    return Array.isArray(rows) ? rows.map((r) => (typeof r === 'object' && r ? r.title : null)).filter(Boolean) : [];
  }, [outline, ctx, brief?.length]);
  const cardCount = titles.length || brief?.cards || null;

  const build = async () => {
    // Nothing metered runs on a price that was not read, accepted and pinned.
    if (!brief || !canConfirm(price) || busy) return;
    setStartedAt(Date.now()); setRefusal(null); setEnded(null);
    // One key per press: a retried press is the same build and is never held twice.
    if (!pressKey.current) pressKey.current = `oneclick-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    // D1540: the quote shown is pinned; the build holds no more than it.
    const a = await narrativeOutline({ projectId, audience: brief.audience, run: true, quoteUid: quoteUidOf(price), idempotencyKey: pressKey.current });
    setStartedAt(null);
    if (a?.available === true && a.value?.batch_uid) {
      pressKey.current = null;
      setRun({ deckId: a.value.deck_id, batchUid: a.value.batch_uid });
      return;
    }
    const why = { code: a?.code ?? null, message: a?.reason || 'The build could not start. Nothing was charged.' };
    // A stale quote: price it again, and ask again. The dialog is closed so the new price is read first.
    if (why.code === 'quote_stale' || why.code === 'quote_required') { pressKey.current = null; setSlot({ status: 'stale' }); setRequote((k) => k + 1); }
    if (why.code !== 'build_in_flight') pressKey.current = null;
    setRefusal(why); setOpen(false); reportError('pitch-oneclick:build', a);
  };

  /** The run ended: its state is announced; Review marks it seen and opens it. */
  const onEnded = (r) => setEnded(r);
  const review = async () => {
    if (!run) return;
    const seen = await markSeen(run.batchUid);
    if (seen?.available !== true) reportError('pitch-oneclick:seen', seen);
    const landed = { deck_id: run.deckId, batch_uid: run.batchUid };
    setOpen(false); setRun(null); setEnded(null); setRequote((k) => k + 1);
    if (onBuilt) onBuilt(landed); else navigate(runReviewHref(NEW_PATH, q, run.deckId, run.batchUid));
  };
  const close = () => {
    if (starting) return;
    // The build continues after the dialog closes; its proposals wait, and the studio's banner brings them back.
    setOpen(false); setRun(null); setEnded(null);
  };

  const wrap = Tag === 'li'
    ? 'flex flex-wrap items-center justify-between gap-3 border-t border-axal-hairline py-3 first:border-t-0 dark:border-gray-700'
    : `${LAV} flex flex-wrap items-center justify-between gap-3 p-4`;
  return (
    <Tag className={wrap} data-testid={testId}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={`text-[13.5px] font-bold ${INK}`}>{title}</span>
        <span className={MUTED}>{line}</span>
        <span className={SMALL} data-testid={`${testId}-line`}>{fastPathLine(price, brief)}</span>
        {brief?.why ? <span className={SMALL} data-testid={`${testId}-why`}>{brief.why}</span> : null}
        {switchedOff ? <span className={SMALL} data-testid={`${testId}-off`}>{NOT_ON}</span> : null}
        {read.status === 'error' && !given ? <span className={SMALL} data-testid={`${testId}-unread`}>{FAST_UNREAD}</span> : null}
        {children}
        <FreshnessLines ctx={ctx} testId={`${testId}-fresh`} />
        <RefusalLine refusal={refusal} testId={`${testId}-refusal`} />
      </div>
      <button type="button" className={PRIMARY} onClick={() => setOpen(true)} disabled={!brief || switchedOff}
        aria-busy={read.status === 'loading' && !given ? 'true' : undefined} data-testid={`${testId}-build`}>Build</button>
      {open ? (
        <Lightbox label={title} title={title} width={560} onClose={close} onEscape={following ? () => stopRef.current?.() : close} testId={`${testId}-dialog`}
          footer={busy || run ? null : (
            <div className="flex justify-end gap-2">
              <button type="button" className={GHOST} onClick={() => setOpen(false)}>Cancel</button>
              <button type="button" className={PRIMARY} onClick={build} disabled={!canConfirm(price)} data-testid={`${testId}-run`}>Build deck</button>
            </div>
          )}>
          {/* Mounted with the dialog and empty until the build starts, so the change is announced. */}
          <BuildAnnouncer text={ended ? ended.state_line : busy ? buildingLine(cardCount) : ''} testId={`${testId}-announce`} />
          {busy || run ? (
            <BuildProgress cards={cardCount} titles={titles} startedAt={startedAt} batchUid={run?.batchUid ?? null} cardTitles={byUid}
              escRef={stopRef} onEnded={onEnded} onReview={review} />
          ) : (
            <div className="flex flex-col gap-2">
              <p className={`m-0 ${MUTED}`} data-testid={`${testId}-sentence`}>{buildSentence(price, cardCount)}</p>
              {price.kind === 'metered' ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid={`${testId}-hold`}>{HOLD(aiTokens(price.hold))}</span> : null}
              {priceNote(price) && price.kind !== 'loading' ? (
                <button type="button" className={GHOST} onClick={() => setRequote((k) => k + 1)} data-testid={`${testId}-reprice`}>{PRICE_RETRY}</button>
              ) : null}
            </div>
          )}
        </Lightbox>
      ) : null}
    </Tag>
  );
}

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

/**
 * "Your deck · Proposed" (pd2c, §3.2 steps 6 and 7). `versions` is the
 * versions read's list, for the base version's theme; `items` the sources
 * read's, for where each missing figure is recorded; `built` the build's
 * reply when the page just ran it.
 *
 * D897 §10 (#3659): card by card. Keep keeps one card now on the Worker;
 * Regenerate rebuilds just that card, its quote first. Every write sends back
 * the `proposal_hash` the page last read, and a 409 `proposal_changed`
 * (another tab) offers Reload the latest.
 */
export function ProposalReview({ projectId, q = '', proposal: given, items = [], versions = [], built = null, audience = null, onSaved = null }) {
  const navigate = useNavigate();
  const [kit, setKit] = useState({ status: 'loading', data: null });
  const [picked, setPicked] = useState(null);
  // D897 §9 (#3659): the proposal as this page last read or wrote it, and its hash, which every write sends back.
  const [proposal, setProposal] = useState(given);
  const [hash, setHash] = useState(built?.proposal_hash ?? given?.proposal_hash ?? null);
  const [regen, setRegen] = useState(null);
  const [lines, setLines] = useState({});
  const [gone, setGone] = useState(false);
  const cards = useMemo(() => reviewCards(proposal, items), [proposal, items]);
  const locked = useMemo(() => keptAlready(proposal), [proposal]);
  const [ticks, setTicks] = useState(() => defaultTicks(reviewCards(given, []), given));
  const [busy, setBusy] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [discarding, setDiscarding] = useState(false);
  const [saved, setSaved] = useState(null);
  useRailOption(busy === 'regenerate' ? 'deck:build' : null, 'Regenerate card');

  /** A write's reply: the proposal and hash it wrote become the page's. */
  const took = (r) => { if (r?.proposal) setProposal(r.proposal); if (r?.proposal_hash) setHash(r.proposal_hash); };
  /** A refusal; another tab's move is said as such, with the way to read the latest. */
  const refused = (e) => { setRefusal(refusalOf(e)); return !isStale(e); };

  /** Read the proposal again after another tab moved it: the same one with its new hash, or gone. */
  const reloadLatest = async () => {
    setBusy('reload'); setRefusal(null);
    try {
      const read = await api.deckListVersions(projectId);
      const p = read?.proposal;
      if (p && String(p.id) === String(proposal.id)) { setProposal(p); setHash(p.proposal_hash ?? null); setTicks(defaultTicks(reviewCards(p, []), p)); setLines({}); }
      else setGone(true);
    } catch (e) { setRefusal(refusalOf(e)); reportError('pitch-review:reload', e); } finally { setBusy(null); }
  };

  /** Keep one card now, on the Worker: it is locked, survives a rebuild or a reload, and Accept saves it. */
  const keepOne = async (index) => {
    setBusy(`keep-${index}`); setRefusal(null);
    try { took(await newDeckApi.keepSlides(proposal.id, withBase({ indexes: [index] }, hash))); setTicks((t) => new Set([...t, index])); }
    catch (e) { if (refused(e)) reportError('pitch-review:keep-one', e); } finally { setBusy(null); }
  };

  /** Regenerate: its quote first, in the dialog; nothing runs until Confirm. */
  const askRegenerate = async (c) => {
    setRegen({ index: c.index, title: c.title, quote: null });
    try {
      const quote = await newDeckApi.quote(cardQuoteBody(projectId, proposal, c.index));
      setRegen((r) => (r && r.index === c.index ? { ...r, quote } : r));
    } catch (e) {
      setRegen((r) => (r && r.index === c.index ? { ...r, quote: { ai: false, message: refusalOf(e)?.message } } : r));
    }
  };
  const regenerate = async () => {
    const index = regen?.index;
    if (!Number.isInteger(index)) return;
    setBusy('regenerate'); setRefusal(null);
    try {
      const r = await newDeckApi.regenerateCard(proposal.id, withBase({ index }, hash), railPressHeaders('deck:build'));
      took(r);
      setLines((l) => ({ ...l, [index]: regeneratedLine(r) }));
      setRegen(null);
    } catch (e) { if (refused(e)) reportError('pitch-review:regenerate', e); setRegen(null); } finally { setBusy(null); }
  };

  useEffect(() => {
    let live = true;
    deckEditorApi.brandKit(projectId).then((d) => { if (live) setKit({ status: 'ok', data: d }); },
      (e) => { if (live) setKit({ status: 'error', data: null }); reportError('pitch-review:brand-kit', e); });
    return () => { live = false; };
  }, [projectId]);

  const base = (versions || []).find((v) => v && String(v.id) === String(proposal?.base_deck_id)) || null;
  const baseTheme = base?.theme ?? null;
  const pick = themePick(baseTheme, kit);
  const theme = picked ? { kind: picked, background: null } : pick?.theme || null;
  const colours = cardColours(theme, kit.data?.kit);
  useThemeFonts(faceTheme(theme));
  const out = leftOut(cards, ticks, locked);
  const choices = themeChoices(kit, baseTheme);
  const willWrite = themeToWrite(theme, baseTheme) != null;
  const kept = cards.length - out.length;
  const worded = built?.wording?.by === 'Eadwyn' || (!built && cards.some((c) => {
    const h = (c.slide?.blocks || []).find((b) => b?.kind === 'text' && b.style === 'heading');
    return h?.text && h.text !== c.title;
  }));

  const flip = (i) => setTicks((s) => flipTick(s, i, locked));

  const accept = async (present) => {
    const asked = acceptBody(ticks);
    if (!asked) return;
    // D1510 (#3761): Accept all and present says so, for the funnel's last step.
    const body = present ? { ...asked, present: true } : asked;
    setBusy(present ? 'present' : 'accept'); setRefusal(null);
    try {
      const r = await newDeckApi.keepSlides(proposal.id, withBase(body, hash));
      let deck = r?.deck || null;
      if (!deck) throw new Error('The cards could not be saved. Nothing was changed.');
      const write = themeToWrite(theme, baseTheme);
      let themeFailed = false;
      let cardsVersion = null;
      if (write) {
        // Main's keep-slides takes no theme, so the theme is one more version on top (ACCEPT_THEME_LINE).
        cardsVersion = deck.version ?? null;
        try {
          const d = await api.deckUpdate(deck.id, { slides: deck.slides, title: deck.title, theme: write });
          deck = d?.deck || d || deck;
        } catch (e) { themeFailed = true; cardsVersion = null; reportError('pitch-review:theme', e); }
      }
      onSaved?.(deck);
      if (present && !themeFailed) { navigate(presentHref(projectId, deck.id)); return; }
      // D8770-p4 (#8770): a template's theme was applied on save; each locked brand-kit part it kept is listed.
      setSaved({ deck, themeFailed, cardsVersion, locksKept: Array.isArray(r?.brand_locks_kept) ? r.brand_locks_kept : [] });
    } catch (e) { if (refused(e)) reportError('pitch-review:accept', e); } finally { setBusy(null); }
  };

  const discard = async () => {
    setBusy('discard'); setRefusal(null);
    try { await api.deckDiscardProposal(proposal.id); navigate(`${STUDIO_PATH}${q}`); } catch (e) { setRefusal(refusalOf(e)); setDiscarding(false); reportError('pitch-review:discard', e); } finally { setBusy(null); }
  };

  if (saved) {
    return (
      <section className={`${CARD} flex flex-col gap-3 p-4`} aria-label={REVIEW_TITLE} data-testid="pitch-review-saved">
        <span role="status" className={`text-[14px] font-extrabold ${INK}`} data-testid="pitch-review-saved-line">
          {saved.cardsVersion != null ? SAVED_THEMED_LINE(saved.cardsVersion, saved.deck.version ?? '?') : SAVED_LINE(saved.deck.version ?? '?')}
        </span>
        {saved.themeFailed ? <span role="alert" className={MUTED} data-testid="pitch-review-theme-failed">{THEME_FAILED}</span> : null}
        {saved.locksKept?.length ? (
          <div data-testid="pitch-review-locks-kept">
            <span className={`text-[13px] font-bold ${INK}`}>{LOCKS_KEPT_TITLE}</span>
            <ul className={`mt-1 list-disc pl-5 ${MUTED}`}>
              {saved.locksKept.map((k) => <li key={k.part} data-part={k.part}>{k.line}</li>)}
            </ul>
          </div>
        ) : null}
        <span className="flex flex-wrap gap-2">
          <Link to={presentHref(projectId, saved.deck.id)} className={PRIMARY} data-testid="pitch-review-present">Present</Link>
          <Link to={`${EDIT_PATH}${q}`} className={GHOST} data-testid="pitch-review-edit">Open in the editor ›</Link>
        </span>
        <ImagesOffer deck={saved.deck} onDeck={(d) => setSaved((s) => ({ ...s, deck: d }))} />
      </section>
    );
  }

  if (gone) {
    return (
      <section className={`${CARD} flex flex-col items-start gap-3 p-4`} role="alert" data-testid="pitch-review-gone">
        <span className={`text-[14px] font-bold ${INK}`}>{STALE_GONE}</span>
        <Link to={`${STUDIO_PATH}${q}`} className={LINK}>Back to the studio ›</Link>
      </section>
    );
  }

  if (!cards.length) {
    return <div className={`${CARD} p-5 ${MUTED}`} role="alert" data-testid="pitch-review-empty">This proposal has no cards yet.</div>;
  }

  return (
    <section className={`${LAV} flex flex-col gap-3 p-4`} aria-label={REVIEW_TITLE} data-testid="pitch-new-proposal">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className={`text-[15px] font-extrabold ${INK}`}>{REVIEW_TITLE}</span>
            <span className={PILL_VIO}>{PROPOSED}</span>
          </span>
          <span className={`text-[12.5px] ${INK}`}><b>{worded ? 'Proposed by Eadwyn.' : 'Built from your records.'}</b> {worded ? PROPOSAL_LINE : TITLES_ONLY_LINE}{audience ? ` For ${audience}.` : ''}</span>
          <span className="flex flex-wrap items-center gap-2 text-[12px]" data-testid="pitch-review-theme">
            <span className={INK}>{picked ? `Theme: ${THEME_LABELS[picked]}` : pick ? pick.line : 'Theme: reading your brand kit…'}</span>
            <label className="flex items-center gap-1.5 text-axal-muted dark:text-gray-400">
              <span>Change</span>
              <select className={SELECT} aria-label="Change the theme" value={theme?.kind || ''} disabled={!pick} onChange={(e) => setPicked(e.target.value || null)} data-testid="pitch-review-theme-change">
                {choices.map((k) => <option key={k} value={k}>{THEME_LABELS[k]}</option>)}
              </select>
            </label>
          </span>
          {pick?.from === 'unread' && !picked ? <span className={SMALL} data-testid="pitch-review-kit-unread">{KIT_UNREAD}</span> : null}
          <span className={`text-[12.5px] font-semibold ${INK}`} data-testid="pitch-review-ready">{readyLine(kept, out.length)}</span>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <span className="flex flex-wrap justify-end gap-1.5">
            <button type="button" className={PRIMARY} onClick={() => accept(true)} disabled={!kept || Boolean(busy)} data-testid="pitch-review-accept-present">
              {busy === 'present' ? 'Saving…' : ACCEPT_ALL_PRESENT}
            </button>
            <button type="button" className={GHOST} onClick={() => accept(false)} disabled={!kept || Boolean(busy)} data-testid="pitch-review-accept">
              {busy === 'accept' ? 'Saving…' : `${ACCEPT_ALL} (${kept})`}
            </button>
            <button type="button" className={GHOST} onClick={() => setDiscarding(true)} disabled={Boolean(busy)} data-testid="pitch-review-discard">{DISCARD}</button>
          </span>
          <span className={`${SMALL} max-w-[360px] text-right`} data-testid="pitch-review-accept-line">{kept ? (willWrite ? ACCEPT_THEME_LINE : ACCEPT_LINE) : NOTHING_TICKED}</span>
        </div>
      </div>
      <RefusalLine refusal={refusal} testId="pitch-review-refusal" onReload={reloadLatest} />
      {built?.cost?.charged_microusd != null ? (
        <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-review-charged">The build used {aiTokens(built.cost.charged_microusd)} in AI tokens. Nothing more is charged to accept it.</span>
      ) : null}
      <ol className="m-0 grid list-none items-stretch gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {cards.map((c) => {
          const on = ticks.has(c.index) || locked.has(c.index);
          const fixed = locked.has(c.index);
          const blocks = gridBlocks(c.slide);
          return (
            <li key={c.index} className={`${CARD} flex flex-col gap-2 p-2.5 ${on ? '' : 'opacity-60'}`} data-testid={`pitch-review-card-${c.index}`}>
              <div className="relative aspect-video overflow-hidden rounded-[6px] border border-axal-hairline dark:border-gray-700" style={{ background: colours.bg, color: colours.ink, fontFamily: colours.body }} aria-hidden="true">
                {blocks.length ? <BlockGrid blocks={blocks} colours={colours} testId={`pitch-review-blocks-${c.index}`} /> : (
                  <span className="absolute inset-0 flex items-center justify-center p-3 text-center text-[13px] font-bold">{c.title}</span>
                )}
              </div>
              <label className="flex items-start gap-2 text-[12px]">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-axal-violet disabled:opacity-60 dark:disabled:opacity-60" checked={on} disabled={fixed} onChange={() => flip(c.index)}
                  aria-label={`Include card ${c.n} · ${c.title}`} data-testid={`pitch-review-tick-${c.index}`} />
                <span className="flex min-w-0 flex-col">
                  <span className={`font-semibold ${INK}`}><span className="font-mono text-axal-muted dark:text-gray-400">{c.n}</span> {c.title}</span>
                  {fixed ? <span className={SMALL} data-testid={`pitch-review-kept-${c.index}`}>{ALREADY_KEPT}</span> : null}
                  {fixed ? <span className={SMALL} data-testid={`pitch-review-kept-line-${c.index}`}>{KEPT_LINE}</span> : null}
                  {lines[c.index] ? <span role="status" className={SMALL} data-testid={`pitch-review-regenerated-${c.index}`}>{lines[c.index]}</span> : null}
                  {c.emptyOnly ? <span className={SMALL}>Nothing on this card is recorded yet.</span> : null}
                  {c.partial ? <span className={SMALL} data-testid={`pitch-review-partial-${c.index}`}>A figure here is not recorded: it reads {NOT_ON_STUDIOOS}, never 0.</span> : null}
                </span>
              </label>
              {/* D897 §9 (#3659): one card at a time: keep it now, or rebuild just it (its price first). */}
              {!fixed ? (
                <span className="flex flex-wrap gap-1.5">
                  <button type="button" className={GHOST} onClick={() => keepOne(c.index)} disabled={Boolean(busy)} aria-label={`${KEEP_ONE} card ${c.n} · ${c.title}`} data-testid={`pitch-review-keep-${c.index}`}>
                    {busy === `keep-${c.index}` ? 'Keeping…' : KEEP_ONE}
                  </button>
                  {canRegenerate(proposal, c.index) ? (
                    <button type="button" className={GHOST} onClick={() => askRegenerate(c)} disabled={Boolean(busy)} aria-label={`Regenerate card ${c.n} · ${c.title}`} data-testid={`pitch-review-regenerate-${c.index}`}>
                      Regenerate
                    </button>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {out.length ? (
        <section className={`${CARD} flex flex-col gap-2 p-3.5`} aria-label={LEFT_OUT} data-testid="pitch-review-left-out">
          <span className={`text-[13px] font-extrabold ${INK}`}>{LEFT_OUT}</span>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {out.map((c) => (
              <li key={c.index} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" data-testid={`pitch-review-left-${c.index}`}>
                <span className={INK}><span className="font-mono text-axal-muted dark:text-gray-400">{c.n}</span> {c.title}</span>
                {c.gaps.length ? c.gaps.map((g) => (g.href ? (
                  <Link key={g.key} to={g.href} className={LINK}>{`Add ${g.label}${g.module ? ` in ${g.module}` : ''} ›`}</Link>
                ) : <span key={g.key} className={PILL_MU}>{`${g.label} · ${NOT_ON_STUDIOOS}`}</span>)) : <span className={SMALL}>You unticked it.</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {regen ? (
        <Lightbox label="Regenerate this card" title="Regenerate this card" width={500} onClose={() => busy !== 'regenerate' && setRegen(null)} testId="pitch-review-regenerate-dialog"
          footer={(
            <div className="flex justify-end gap-2">
              <button type="button" className={GHOST} onClick={() => setRegen(null)} disabled={busy === 'regenerate'}>Cancel</button>
              <button type="button" className={PRIMARY} onClick={regenerate} disabled={busy === 'regenerate' || !canConfirm(priceState(regen.quote ? { status: 'ok', quote: regen.quote } : { status: 'loading' }, { pinned: false }))} data-testid="pitch-review-regenerate-confirm">
                {busy === 'regenerate' ? 'Working…' : regen.quote?.ai ? `Regenerate · ${aiTokens(regen.quote.hold_microusd)}` : 'Regenerate'}
              </button>
            </div>
          )}>
          <div className="flex flex-col gap-2">
            <p className={`m-0 ${MUTED}`} data-testid="pitch-review-regenerate-sentence">{regenerateSentence(regen.quote, regen.title)}</p>
            {regen.quote?.ai ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-review-regenerate-hold">{HOLD(aiTokens(regen.quote.hold_microusd))}</span> : null}
            {regen.quote && !canConfirm(priceState({ status: 'ok', quote: regen.quote }, { pinned: false })) ? (
              <button type="button" className={GHOST} onClick={() => askRegenerate({ index: regen.index, title: regen.title })} data-testid="pitch-review-regenerate-reprice">{PRICE_RETRY}</button>
            ) : null}
          </div>
        </Lightbox>
      ) : null}
      {discarding ? (
        <Lightbox label="Discard this proposal" title="Discard this proposal" width={480} onClose={() => !busy && setDiscarding(false)} testId="pitch-review-discard-dialog"
          footer={(
            <div className="flex justify-end gap-2">
              <button type="button" className={GHOST} onClick={() => setDiscarding(false)} disabled={Boolean(busy)}>Cancel</button>
              <button type="button" className={`${BTN} bg-axal-destructive text-white hover:opacity-90 dark:bg-red-600 dark:text-white`} onClick={discard} disabled={Boolean(busy)} data-testid="pitch-review-discard-confirm">{busy === 'discard' ? 'Discarding…' : DISCARD}</button>
            </div>
          )}>
          <p className={`m-0 ${MUTED}`}>{DISCARD_SENTENCE}</p>
        </Lightbox>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Pictures, after Accept
// ---------------------------------------------------------------------------

/**
 * §3.2 step 8: the images plan on the saved version. Nothing is drawn until
 * the founder asks; each picture is then a proposal, kept only on Accept.
 */
export function ImagesOffer({ deck, onDeck }) {
  const [plan, setPlan] = useState({ status: 'loading', data: null });
  const [stage, setStage] = useState('idle');
  const [quotes, setQuotes] = useState(null);
  const [drawn, setDrawn] = useState([]);
  const [refusal, setRefusal] = useState(null);
  const [done, setDone] = useState(null);
  useRailOption(stage === 'running' ? 'deck:image' : null, 'Generate');

  useEffect(() => {
    let live = true;
    deckImagesApi.plan(deck.id).then((d) => { if (live) setPlan({ status: 'ok', data: d }); },
      (e) => { if (live) setPlan({ status: 'error', data: null }); reportError('pitch-review:images-plan', e); });
    return () => { live = false; };
  // The plan is read once for the version Accept saved; a version the pictures save is not re-planned.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const offer = plan.status === 'ok' ? imagesOffer(plan.data) : null;
  if (plan.status !== 'ok' || !offer) return null;
  if (offer.off) return <span className={SMALL} data-testid="pitch-images-off">{offer.line}</span>;
  const direction = plan.data.direction;

  const price = async () => {
    setStage('quoting'); setRefusal(null);
    try {
      const qs = await Promise.all(offer.cards.map((c) => deckImagesApi.quote(deck.id, imageAsk(c, direction))));
      setQuotes(qs); setStage('quoted');
    } catch (e) { setRefusal(refusalOf(e)); setStage('idle'); reportError('pitch-review:images-quote', e); }
  };

  const generate = async () => {
    setStage('running'); setRefusal(null);
    const got = [];
    for (const c of offer.cards) {
      try {
        // Each card is its own run and its own charge; a refusal stops the rest.
        const r = await deckImagesApi.generate(deck.id, imageAsk(c, direction), railPressHeaders('deck:image'));
        for (const image of r?.images || []) got.push({ index: c.index, image });
        if (r?.stopped) break;
      } catch (e) { setRefusal(refusalOf(e)); reportError('pitch-review:images-generate', e); break; }
    }
    setDrawn(got); setStage(got.length ? 'proposed' : 'idle');
  };

  const keepAll = async () => {
    setStage('keeping'); setRefusal(null);
    try {
      const overlay = readableOverlay();
      let slides = Array.isArray(deck.slides) ? deck.slides.slice() : [];
      for (const { index, image } of drawn) {
        const r = await deckImagesApi.keep(image.uid, { use: 'card', overlay });
        const placed = placeImage({ card: slides[index], theme: deck.theme }, r?.image || image, 'card');
        if (placed.card) slides = slides.map((s, i) => (i === index ? placed.card : s));
      }
      const d = await api.deckUpdate(deck.id, { slides, title: deck.title });
      const next = d?.deck || d || deck;
      onDeck?.(next); setDone(next); setDrawn([]); setStage('done');
    } catch (e) { setRefusal(refusalOf(e)); setStage('proposed'); reportError('pitch-review:images-keep', e); }
  };

  const discardAll = async () => {
    setStage('keeping');
    for (const { image } of drawn) {
      try { await deckImagesApi.discard(image.uid); } catch (e) { reportError('pitch-review:images-discard', e); }
    }
    setDrawn([]); setStage('idle');
  };

  const hold = imagesHold(quotes);
  return (
    <section className={`${CARD} flex flex-col gap-2 p-3.5`} aria-label="Pictures" data-testid="pitch-images-offer">
      <span className={`text-[13px] font-extrabold ${INK}`}>{offer.line}</span>
      <span className={SMALL}>One illustration style for the whole deck, in its palette. No text, figures or people go into a picture.</span>
      {stage === 'idle' || stage === 'quoting' ? (
        <button type="button" className={`${GHOST} self-start`} onClick={price} disabled={stage === 'quoting'} data-testid="pitch-images-price">{stage === 'quoting' ? 'Pricing…' : 'See the price'}</button>
      ) : null}
      {stage === 'quoted' ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-images-hold">{hold || (quotes?.find((x) => x?.ai === false)?.message || 'The price could not be worked out.')}</span>
          {hold ? <button type="button" className={PRIMARY} onClick={generate} data-testid="pitch-images-generate">Generate</button> : null}
        </div>
      ) : null}
      {stage === 'running' ? <span role="status" className={MUTED}>Drawing the pictures, one card at a time…</span> : null}
      {drawn.length && (stage === 'proposed' || stage === 'keeping') ? (
        <>
          <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4" data-testid="pitch-images-proposed">
            {drawn.map(({ index, image }) => (
              <li key={image.uid} className="flex flex-col gap-1">
                <img src={image.url} alt={image.alt || ''} className="aspect-video w-full rounded-[6px] object-cover" />
                <span className="flex items-center justify-between gap-1 text-[11px]"><span className={INK}>Card {String(index + 1).padStart(2, '0')}</span><span className={PILL_VIO}>{PROPOSED}</span></span>
              </li>
            ))}
          </ul>
          <span className="flex flex-wrap gap-2">
            <button type="button" className={PRIMARY} onClick={keepAll} disabled={stage === 'keeping'} data-testid="pitch-images-accept">{ACCEPT_ALL}</button>
            <button type="button" className={GHOST} onClick={discardAll} disabled={stage === 'keeping'} data-testid="pitch-images-discard">{DISCARD}</button>
          </span>
        </>
      ) : null}
      {stage === 'done' && done ? <span role="status" className={MUTED} data-testid="pitch-images-done">{`The pictures are on the cards, saved as v${done.version ?? '?'}.`}</span> : null}
      <RefusalLine refusal={refusal} testId="pitch-images-refusal" />
    </section>
  );
}

