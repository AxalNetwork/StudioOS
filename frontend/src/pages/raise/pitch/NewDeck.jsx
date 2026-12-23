import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, GripVertical, RefreshCw } from 'lucide-react';
import { api } from '../../../lib/api';
import { newDeckApi } from '../../../lib/api/newDeck';
import { reportError } from '../../../lib/log';
import { railPressHeaders } from '../../../lib/railPage';
import { useAuth } from '../../../hooks/useAuthSync';
import { Lightbox, WorkerRail } from '../../../ui';
import { useRailOption } from '../../../ui/railCrumbs';
import PitchPage from './PitchPage';
import BuildProgress, { BuildAnnouncer } from './BuildProgress';
import { FreshnessLines, ProposalReview } from './OneClickBuild';
import { SourcesStep, useDeckSources } from './SourcesBoards';
import { EDIT_PATH, READ_ONLY, STUDIO_PATH, asList, isReadOnly, ventureQuery } from './pitchStudioModel';
import {
  MESSAGE_HINT, MESSAGE_LABEL, MESSAGE_MAX, NOT_ON_STUDIOOS, NO_ROUND, PRICE_RETRY, PROPOSED_BY_EADWYN, RELOAD_LATEST, ROUND_LINK, addRow, aiTokens,
  buildSentence, canConfirm, chipsFor, editRow, estimateLine, fastBrief, moveRow, outlineSentence, priceNote, priceState, quoteUidOf, refusalOf, removeRow, roundLine, rowWarning, rowsForStage, stageOf, stageOrders, startOptions,
} from './newDeckModel';
import { audienceLabel, buildingLine } from './oneClickModel';
import TemplateChooser from './TemplateChooser';
import { templateSentence } from './templatesModel';
import { availability, markSeen, narrativeOutline } from './deckV2Adapter';
import RunReview from './RunReview';
import NarrativeStart from './NarrativeStart';
import { narrativeStart } from './narrativeStartModel';
import { cardTitles, narrativePrice, planLine } from './buildRunModel';
import { HOLD, LATER } from './deckV2Model';
import { markRecommended } from './studioActionsModel';
import { deckRail } from './deckRailGroups';
import HeaderAsk from '../../../ui/HeaderAsk.jsx';

/**
 * D6056 / PS-03 — one New deck stepper with the existing pinned price model.
 * Audience, sources and outline stay mounted when moving between steps.
 * The standard-outline shortcut enters the same price and generation flow.
 * Template previews and their apply-method confirmation stay with Start from.
 * A template fill lands on ProposalReview, where nothing is saved before Accept.
 *
 * D9105 (#9105, the owner's (a)): Build deck is a run. Its price is
 * `POST /api/decks/narrative/outline`'s quote and the press is
 * `POST /api/decks/narrative/build` (`deckV2Adapter.narrativeOutline`), which
 * answers the run's `batch_uid` at once. BuildProgress follows the run inline
 * (pd2b: the rows, Stop (Esc) while focus is in the panel, the charge), and its
 * Review marks the run seen and opens `RunReview` (pd2c) at
 * `?build=<deck_id>&batch=<uid>`, as the studio's return banner does.
 *
 * D9438 (#9438): the plan read and the press send this page's outline rows,
 * length, round and the records left out (`narrativeOutline`'s `outline`,
 * `length`, `roundRef`, `exclude`), so the build plans the founder's cards in
 * their order, and the price is for exactly what is built. The price panel
 * says how many cards the outline gives and which it leaves out, and why.
 *
 * D9262 (#9262): `?from=narrative` opens `NarrativeStart`, the studio half of the narrative's hand-off.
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
const PILL_OK = `${PILL} border-emerald-200 bg-emerald-50 text-axal-positive dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300`;
const PILL_MU = `${PILL} border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400`;
const INPUT = 'w-full rounded-[8px] border border-axal-hairline bg-white px-2.5 py-1.5 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const H2 = `m-0 text-[15px] font-extrabold ${INK}`;

const RAIL = { outline: 'deck:outline', build: 'deck:build', template: 'form:deck-template' };

/** pd2's stage chips, in order; the inferred stage (#3877) is the one pressed. */
export const STAGES = Object.freeze([
  { id: 'pre_seed', label: 'Pre-seed' }, { id: 'seed', label: 'Seed' }, { id: 'series_a', label: 'Series A' }, { id: 'later', label: 'Series B+' },
]);

/** The outline a length starts from: the context read's standard rows, never a list of the client's. */
const standardRows = (ctx, length) => (Array.isArray(ctx?.standard?.[length]) ? ctx.standard[length].filter((r) => r && typeof r === 'object' && r.card) : []);

/**
 * #6065 (pd23, "Outline by stage · reorder"): the stage chips and Reorder for stage. It moves the rows on this page and
 * nothing else: no card is added or dropped, no model runs, and Undo puts back the order it replaced. Any later edit to
 * the outline drops the Undo, so it never takes that edit back.
 */
function StageOrder({ ctx, rows, onRows }) {
  const stages = stageOrders(ctx);
  const [stage, setStage] = useState(() => stageOf(ctx));
  const [said, setSaid] = useState(null);
  const [undo, setUndo] = useState(null);
  if (!stages.length) return null;
  const at = stages.find((s) => s.id === stage) || null;
  const undoable = undo && undo.after === rows;
  const run = () => {
    const after = rowsForStage(rows, at.order);
    if (after === rows) { setUndo(null); setSaid(`Already in the ${at.label} order.`); return; }
    setUndo({ before: rows, after });
    setSaid(`In the ${at.label} order. Every card is kept.`);
    onRows(after);
  };
  const back = () => { onRows(undo.before); setUndo(null); setSaid('The earlier order is back.'); };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="pitch-new-stage-order">
      <span className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Stage for the order">
        <span className="text-[12px] font-bold text-axal-muted dark:text-gray-400">Stage</span>
        {stages.map((s) => (
          <button key={s.id} type="button" aria-pressed={s.id === stage} onClick={() => { setStage(s.id); setSaid(null); }} data-testid={`pitch-new-order-${s.id}`}
            className={`min-h-[30px] rounded-full border px-2.5 text-[11.5px] font-semibold max-sm:min-h-[44px] ${s.id === stage ? 'border-axal-violet text-axal-violet dark:border-violet-400 dark:text-violet-300' : 'border-axal-hairline text-axal-ink dark:border-gray-700 dark:text-gray-200'}`}>
            {s.label}
          </button>
        ))}
      </span>
      <button type="button" className={GHOST} disabled={!at || rows.length < 2} onClick={run} data-testid="pitch-new-reorder">Reorder for stage</button>
      {undoable ? <button type="button" className={GHOST} onClick={back} data-testid="pitch-new-reorder-undo">Undo reorder</button> : null}
      <span className={MUTED} role="status" data-testid="pitch-new-reorder-said">{said ?? (at ? '' : 'Choose a stage to put the cards in its order.')}</span>
    </div>
  );
}

/** One read into its state, ignoring an answer that arrives after the page moved on. */
function useRead(load, deps) {
  const [state, setState] = useState({ status: 'loading', data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ status: 'loading', data: null });
    Promise.resolve().then(load).then(
      (data) => { if (live) setState({ status: 'ok', data }); },
      (e) => { if (live) setState({ status: 'error', data: null, error: e }); reportError('pitch-new:read', e); },
    );
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, retry: () => setTick((t) => t + 1) };
}

export default function NewDeck() {
  const { user } = useAuth() || {};
  const readOnly = isReadOnly(user);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('project_id');
  const projects = useRead(() => api.listProjects(), []);
  const list = asList(projects.data, 'items', 'projects');
  const project = list.find((p) => String(p.id) === String(requested)) || list[0] || null;
  const projectId = project?.id ?? null;
  const q = ventureQuery(projectId || requested);

  useEffect(() => {
    if (projectId == null || String(projectId) === String(requested)) return;
    setParams((old) => { const next = new URLSearchParams(old); next.set('project_id', String(projectId)); return next; }, { replace: true });
  }, [projectId, requested, setParams]);

  const railGroups = useMemo(() => deckRail(null), []);
  const rail = <WorkerRail workspace="Raise" role="founder" groups={railGroups} note="New deck fills every figure from your records. Eadwyn writes the outline and the wording; each run shows its cost first." data-testid="pitch-new-rail" />;

  let body;
  if (readOnly) body = <Notice text={READ_ONLY} q={q} testId="pitch-new-readonly" />;
  else if (projects.status === 'error') body = <Failed text="Your ventures could not be read." onRetry={projects.retry} />;
  else if (projects.status === 'loading') body = <div className="h-60 animate-pulse rounded-[12px] bg-axal-hairline dark:bg-gray-800" aria-hidden="true" data-testid="pitch-new-loading" />;
  else if (!projectId) body = <Notice text="No venture to build a deck for yet." q="" testId="pitch-new-no-venture" />;
  else body = <Flow key={projectId} projectId={projectId} q={q} navigate={navigate} params={params} setParams={setParams} />;

  return (
    <PitchPage rail={rail} crumb={{ query: q, trail: 'New deck' }} ask={{ projectId, readOnly }} testId="pitch-new">
      <div className="flex flex-col gap-5 pb-24 lg:pb-10">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className={`m-0 text-[24px] font-extrabold leading-tight tracking-[-.02em] ${INK}`}>New deck</h1>
          </div>
          <HeaderAsk />
        </header>
        {body}
      </div>
    </PitchPage>
  );
}

function Notice({ text, q, testId }) {
  return (
    <div className={`${CARD} flex flex-col items-start gap-3 p-6`} data-testid={testId}>
      <span className={`text-[14px] font-bold ${INK}`}>{text}</span>
      <Link to={`${STUDIO_PATH}${q}`} className={LINK}>Back to the studio ›</Link>
    </div>
  );
}

function Failed({ text, onRetry }) {
  return (
    <div className={`${CARD} flex flex-col items-start gap-2.5 p-5`} role="alert">
      <span className={`text-[13.5px] font-bold ${INK}`}>{text}</span>
      {onRetry ? <button type="button" className={GHOST} onClick={onRetry}><RefreshCw size={14} aria-hidden="true" /> Try again</button> : null}
    </div>
  );
}

function Refusal({ refusal }) {
  if (!refusal) return null;
  return (
    <div role="alert" className={`${LAV} flex flex-col gap-1.5 px-3.5 py-2.5`} data-testid="pitch-new-refusal">
      <span className={`text-[12.5px] font-semibold ${INK}`}>{refusal.message}</span>
      <span className="flex flex-wrap gap-3">
        {refusal.link ? <Link to={refusal.link.href} className={LINK}>{refusal.link.text}</Link> : null}
        {refusal.topUp ? <a href={refusal.topUp.href} className={LINK}>{refusal.topUp.text}</a> : null}
        {refusal.reload ? <button type="button" className={LINK} onClick={() => window.location.reload()} data-testid="pitch-new-reload">{RELOAD_LATEST}</button> : null}
      </span>
    </div>
  );
}

/** The dialog every run opens: what it does and holds, then Confirm or Cancel; a build shows its progress while it runs. */
function Confirm({ inline = false, title, sentence, action, hold = null, ready = true, onReprice = null, busy, progress = null, announce = null, onConfirm, onClose }) {
  if (inline) return (
    <section className={`${CARD} flex min-w-0 flex-col gap-4 p-4`} data-testid="pitch-new-dialog" aria-labelledby="pitch-new-price-title">
      <h2 id="pitch-new-price-title" className={H2}>{busy ? 'Generating your deck' : title}</h2>
      <BuildAnnouncer text={busy ? announce : ''} testId="pitch-new-announce" />
      {busy ? progress : <>
        <p className={`m-0 ${MUTED}`}>{sentence}</p>
        {hold ? <span className="font-mono text-xs" data-testid="pitch-new-dialog-hold">{hold}</span> : null}
        {onReprice ? <button type="button" className={GHOST} onClick={onReprice} data-testid="pitch-new-reprice">{PRICE_RETRY}</button> : null}
        <button type="button" className={`${PRIMARY} whitespace-normal`} onClick={onConfirm} disabled={!ready} data-testid="pitch-new-confirm">{action}</button>
      </>}
    </section>
  );
  return (
    <Lightbox label={title} title={title} width={540} onClose={() => !busy && onClose()} testId="pitch-new-dialog"
      footer={busy && progress ? null : (
        <div className="flex justify-end gap-2">
          <button type="button" className={GHOST} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={PRIMARY} onClick={onConfirm} disabled={busy || !ready} data-testid="pitch-new-confirm">{busy ? 'Working…' : action}</button>
        </div>
      )}>
      {/* The build's live region, mounted empty with the dialog and filled when the build starts. */}
      {announce != null ? <BuildAnnouncer text={busy ? announce : ''} testId="pitch-new-announce" /> : null}
      {busy && progress ? progress : (
        <div className="flex flex-col gap-2">
          <p className={`m-0 ${MUTED}`}>{sentence}</p>
          {hold ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-new-dialog-hold">{hold}</span> : null}
          {!ready && onReprice ? <button type="button" className={GHOST} onClick={onReprice} data-testid="pitch-new-reprice">{PRICE_RETRY}</button> : null}
        </div>
      )}
    </Lightbox>
  );
}

function Flow({ projectId, q, navigate, params, setParams }) {
  const context = useRead(() => newDeckApi.context(projectId), [projectId]);
  const sources = useDeckSources(projectId);
  const versions = useRead(() => api.deckListVersions(projectId), [projectId]);
  const methods = useRead(() => api.deckMethods(), []);
  // D898 group E: the recommended template, once the builder's banner. A failed read marks nothing.
  const recommended = useRead(() => api.deckRecommend(projectId), [projectId]);
  const [proposal, setProposal] = useState(null);
  const [built, setBuilt] = useState(null);
  const items = useMemo(() => sources.data?.items || [], [sources.data]);
  const versionList = asList(versions.data, 'versions', 'decks');

  // Reopen a proposal (?proposal=<id>): its cards on the review, or its outline on the page.
  const wanted = params.get('proposal');
  // D9105: a build's run (?build=<deck_id>&batch=<uid>), from its own panel or the studio's return banner.
  const builtDeck = params.get('build');
  const builtRun = params.get('batch');
  useEffect(() => {
    const p = versions.data?.proposal;
    if (!wanted || !p || String(p.id) !== String(wanted) || proposal) return;
    setProposal(p);
  }, [wanted, versions.data, proposal]);

  // A build or a template fill lands on the review, and the address names it so a reload reopens it.
  const landed = useCallback((r) => {
    if (r?.deck) { navigate(`${EDIT_PATH}${q}`); return; }
    if (r?.batch_uid && r?.deck_id != null) {
      setParams((old) => { const next = new URLSearchParams(old); next.set('build', String(r.deck_id)); next.set('batch', String(r.batch_uid)); return next; }, { replace: true });
      return;
    }
    if (!r?.proposal) return;
    setProposal(r.proposal); setBuilt(r.progress || r.cost ? r : null);
    setParams((old) => { const next = new URLSearchParams(old); next.set('proposal', String(r.proposal.id)); return next; }, { replace: true });
  }, [navigate, q, setParams]);

  if (context.status === 'error') return <Failed text="New deck could not be read." onRetry={context.retry} />;
  if (context.status !== 'ok') return <div className="h-60 animate-pulse rounded-[12px] bg-axal-hairline dark:bg-gray-800" aria-hidden="true" />;
  const ctx = context.data;

  if (builtDeck && builtRun) {
    if (versions.status === 'error') return <Failed text="This proposal could not be read." onRetry={versions.retry} />;
    if (versions.status !== 'ok') return <div className="h-60 animate-pulse rounded-[12px] bg-axal-hairline dark:bg-gray-800" aria-hidden="true" data-testid="pitch-new-reading-proposal" />;
    return (
      <div className="flex flex-col gap-4" data-testid="pitch-new-review">
        <DeckSteps step={5} />
        <RunReview key={`${builtDeck}:${builtRun}`} q={q} deckId={builtDeck} batchUid={builtRun} versions={versionList} />
      </div>
    );
  }

  if (wanted && !proposal) {
    if (versions.status === 'error') return <Failed text="This proposal could not be read." onRetry={versions.retry} />;
    if (versions.status !== 'ok') return <div className="h-60 animate-pulse rounded-[12px] bg-axal-hairline dark:bg-gray-800" aria-hidden="true" data-testid="pitch-new-reading-proposal" />;
    return <Notice text="This proposal is no longer open: it was kept or discarded." q={q} testId="pitch-new-proposal-gone" />;
  }

  if (proposal && Array.isArray(proposal.slides) && proposal.slides.length) {
    const o = proposal.outline || {};
    return (
      <div className="flex flex-col gap-4" data-testid="pitch-new-review">
        <DeckSteps step={5} />
        <ProposalReview key={proposal.id} projectId={projectId} q={q} proposal={proposal} items={items} versions={versionList} built={built}
          audience={o.audience ? audienceLabel(o.audience, ctx) : null} />
      </div>
    );
  }

  // D9262: the narrative's "Build a deck from v[n]" hands off here (?from=narrative); a build it starts lands on RunReview.
  if (narrativeStart(params)) return <NarrativeStart projectId={projectId} q={q} onLanded={landed} />;

  return (
    <OnePage ctx={ctx} projectId={projectId} q={q} sources={sources} items={items} versions={versionList} methods={methods} recommended={recommended}
      outlineProposal={proposal} onLanded={landed} manual={params.get('start') === 'manual'} />
  );
}

const DECK_STEPS = ['Audience and round', 'Sources', 'Outline', 'Price', 'Generate', 'Review'];

function DeckSteps({ step, onStep = null, busy = false, lastStep = 3 }) {
  return <nav aria-label="New deck steps" data-testid="pitch-new-steps">
    <ol className="m-0 grid list-none grid-cols-3 gap-2 p-0 sm:grid-cols-6">
      {DECK_STEPS.map((name, i) => <li key={name}>
        <button type="button" aria-current={step === i ? 'step' : undefined} disabled={busy || !onStep || i > lastStep}
          onClick={() => onStep?.(i)} data-testid={`pitch-new-step-${i + 1}`}
          className={`min-h-[44px] w-full rounded-lg border px-2 py-2 text-left text-xs font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet ${step === i ? 'border-axal-violet bg-axal-lavender text-axal-violet dark:bg-violet-950 dark:text-violet-300' : 'border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-400'}`}>
          <span className="block font-mono">{i + 1}</span>{name}
        </button>
      </li>)}
    </ol>
  </nav>;
}

function OnePage({ ctx, projectId, q, sources, items, versions, methods, recommended, outlineProposal, onLanded, manual }) {
  // The brief the context read gives (#3877's inferred, else the fast path): the page starts from it.
  const initial = useMemo(() => fastBrief(ctx), [ctx]);
  const o = outlineProposal?.outline || null;
  const [audience, setAudience] = useState(o?.audience || initial?.audience || null);
  const [length, setLength] = useState(o?.length || initial?.length || ctx.lengths?.[0]?.id || null);
  const [step, setStep] = useState(0);
  const stepHeading = useRef(null);
  const runLock = useRef(false);
  const quoteReads = useRef({ outline: 0, build: 0 });
  useEffect(() => { stepHeading.current?.focus(); }, [step]);
  const [start, setStart] = useState({ kind: 'blank', id: 'blank' });
  const [chosen, setChosen] = useState(null);
  const [rows, setRows] = useState(() => (Array.isArray(o?.rows) && o.rows.length ? o.rows : standardRows(ctx, o?.length || initial?.length || ctx.lengths?.[0]?.id)));
  const [touched, setTouched] = useState(Boolean(o?.rows?.length));
  const [proposedBy, setProposedBy] = useState(o?.proposed_by || null);
  const [reason, setReason] = useState(null);
  // D897 §9 (#3659): the outline proposal as this page read it. D9105: the narrative build plans its own cards, so
  // Build no longer sends it back; the page still tracks it as the outline it drafted.
  const [, setOutlineId] = useState(outlineProposal?.id ?? null);
  const [, setOutlineHash] = useState(outlineProposal?.proposal_hash ?? null);
  // D4597 (#4597): each price is a state (loading, unavailable, free, metered, stale); a missing quote is never "free".
  const [quote, setQuote] = useState({ outline: { status: 'loading' }, build: { status: 'loading' } });
  const pOutline = priceState(quote.outline);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [drag, setDrag] = useState(null);
  const [running, setRunning] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  // D9105: the build's run ({ deckId, batchUid }) while it is followed, and its plan (the narrative outline) for the price.
  const [buildRun, setBuildRun] = useState(null);
  const [plan, setPlan] = useState({ status: 'loading' });
  const [buildEnded, setBuildEnded] = useState(null);
  const buildKey = useRef(null);
  const pBuild = narrativePrice(plan);
  const planned = plan.status === 'ok' && Array.isArray(plan.outline?.cards) ? plan.outline.cards : null;
  // D768: the rail names the option while its run is in flight.
  useRailOption(running === 'outline' ? 'deck:outline' : null, 'Regenerate outline');
  useRailOption(running === 'build' ? 'deck:build' : null, 'Build deck');
  useRailOption(running === 'template' ? 'form:deck-template' : null, 'Use this template');

  const label = audienceLabel(audience, ctx);
  const recordedKeys = useMemo(() => items.filter((it) => it.state === 'recorded' && !it.optional).map((it) => it.source_key), [items]);
  const exclude = useMemo(() => (chosen ? recordedKeys.filter((k) => !chosen.includes(k)) : []), [chosen, recordedKeys]);
  const excludedSet = useMemo(() => new Set(exclude), [exclude]);
  const onChosen = useCallback((keys) => setChosen(keys), []);
  const pickLength = (id) => { setLength(id); if (!touched) setRows(standardRows(ctx, id)); };
  const change = (next) => { setRows(next); setTouched(true); };

  const body = (extra = {}) => ({ project_id: projectId, audience, length, round_ref: ctx?.round?.uid ?? null, ...extra });

  // A quote is a read: it answers what the next run would hold, and runs nothing.
  // It prices exactly what the run will send (venture, step, audience, length, round, outline, exclusions), and the old
  // quote is dropped the moment any of them changes: a quote for other inputs is never offered for these.
  const roundRef = ctx?.round?.uid ?? null;
  const refreshQuote = useCallback(async (which, extra = {}) => {
    const read = ++quoteReads.current[which];
    if (!audience || !length) return;
    setQuote((old) => ({ ...old, [which]: { status: 'loading' } }));
    try {
      const qt = await newDeckApi.quote({ project_id: projectId, step: which, audience, length, round_ref: roundRef, ...extra });
      if (read === quoteReads.current[which]) setQuote((old) => ({ ...old, [which]: { status: 'ok', quote: qt } }));
    } catch (e) {
      if (read !== quoteReads.current[which]) return;
      setQuote((old) => ({ ...old, [which]: { status: 'failed', message: refusalOf(e)?.message || null } }));
      if (e?.code === 'figure_in_prompt') setRefusal(refusalOf(e));
    }
  }, [projectId, audience, length, roundRef]);

  useEffect(() => { refreshQuote('outline'); }, [refreshQuote]);
  // D9105: the build's price is the narrative outline's quote, the only one the narrative build holds.
  const planReads = useRef(0);
  const refreshPlan = useCallback(async () => {
    const read = ++planReads.current;
    if (!audience) return;
    setPlan({ status: 'loading' });
    const a = await narrativeOutline({ projectId, audience, outline: rows, length, roundRef, exclude });
    if (read !== planReads.current) return;
    if (a?.available === true) setPlan({ status: 'ok', outline: a.value });
    else { setPlan({ status: 'failed', message: a?.unreadable ? a.reason : null }); if (a?.unreadable) reportError('pitch-new:plan', a); }
  }, [projectId, audience, rows, length, roundRef, exclude]);
  // The plan is read only on the build path: from the outline step on (its estimate and the price step show it) and
  // never for a template start, so choosing or using a template sends no outline or build request (#5218).
  const onBuildPath = step >= 2 && start.kind !== 'template';
  useEffect(() => { if (onBuildPath) refreshPlan(); }, [refreshPlan, onBuildPath]);

  const run = async (fn, option = null) => {
    if (runLock.current) return;
    runLock.current = true;
    setBusy(true); setRefusal(null); setRunning(option); setStartedAt(option === 'build' ? Date.now() : null);
    try { await fn(); setDialog(null); } catch (e) {
      const why = refusalOf(e);
      setRefusal(why); setDialog(null); if (option === 'build') setStep(3); reportError('pitch-new:write', e);
      // A stale or missing quote: the price is read again and the dialog asks again; nothing is re-sent on its own.
      if (why?.code === 'quote_stale' || why?.code === 'quote_required') {
        setQuote((old) => ({ ...old, [option === 'outline' ? 'outline' : 'build']: { status: 'stale' } }));
        // Keep the expired state until the founder asks for a new price.
      }
    } finally { runLock.current = false; setBusy(false); setRunning(null); setStartedAt(null); }
  };

  const proposeOutline = () => run(async () => {
    if (!canConfirm(pOutline)) return;
    const r = await newDeckApi.outline(body({ start: start.kind === 'version' ? { kind: 'version', deck_id: start.id } : { kind: 'blank' }, ...(quoteUidOf(pOutline) ? { quote_uid: quoteUidOf(pOutline) } : {}) }), railPressHeaders(RAIL.outline));
    setOutlineId(r.proposal?.id ?? null); setOutlineHash(r.proposal_hash ?? null); setRows(r.outline.rows); setTouched(true); setProposedBy(r.outline.proposed_by); setReason(r.outline.reason || null);
  }, 'outline');

  const buildDeck = async () => {
    if (runLock.current || buildRun) return;
    if (!canConfirm(pBuild) || !rows.length || rowWarning(rows) || !audience || !length || ctx.grid_generate === false) return;
    runLock.current = true;
    setBusy(true); setRefusal(null); setRunning('build'); setStartedAt(Date.now()); setStep(4);
    // One key per press: a retried press is the same build and is never held twice.
    if (!buildKey.current) buildKey.current = `newdeck-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const a = await narrativeOutline({ projectId, audience, outline: rows, length, roundRef, exclude, run: true, quoteUid: quoteUidOf(pBuild), idempotencyKey: buildKey.current });
      if (a?.available === true && a.value?.batch_uid) {
        buildKey.current = null;
        setBuildRun({ deckId: a.value.deck_id, batchUid: a.value.batch_uid });
        return;
      }
      const why = { code: a?.code ?? null, message: a?.reason || 'The build could not start. Nothing was charged.' };
      if (why.code !== 'build_in_flight') buildKey.current = null;
      setRefusal(why); setStep(3); reportError('pitch-new:write', a);
      // A stale quote: the price is read again and the press asks again; nothing is re-sent on its own.
      if (why.code === 'quote_stale' || why.code === 'quote_required') setPlan({ status: 'stale' });
    } finally { runLock.current = false; setBusy(false); setRunning(null); setStartedAt(null); }
  };
  /** Review: the run is marked seen and its proposal opens. */
  const reviewBuild = async () => {
    if (!buildRun) return;
    const seen = await markSeen(buildRun.batchUid);
    if (seen?.available !== true) reportError('pitch-new:seen', seen);
    onLanded({ deck_id: buildRun.deckId, batch_uid: buildRun.batchUid });
  };
  const applyTemplate = () => run(async () => {
    if (options.find((op) => op.kind === 'template' && op.id === start.id)?.locked) return;
    const r = await api.deckApplyMethod(projectId, start.id, railPressHeaders(RAIL.template));
    onLanded(r);
  }, 'template');

  const options = markRecommended(startOptions(versions, methods.data?.methods || []), recommended.data);
  const standard = standardRows(ctx, length);
  // No outline, no build: the plan's price is not shown for rows that are not there.
  const estimate = rows.length ? estimateLine(pBuild, ctx.averages?.build) : null;
  const warning = rowWarning(rows);
  const stagePlan = availability('stagePlan');
  const inferredStage = ctx.inferred?.stage || null;
  const templateStart = start.kind === 'template';

  return (
    <div className="flex flex-col gap-4" data-testid="pitch-new-page">
      <DeckSteps step={step} lastStep={!audience || !length || templateStart ? 0 : !rows.length || warning ? 2 : 3} onStep={(next) => {
        if (next > 0 && (!audience || !length)) return;
        if (next === 3 && (!rows.length || warning || templateStart)) return;
        setStep(next); setDialog(null);
      }} busy={busy} />
      <h2 ref={stepHeading} tabIndex={-1} className={H2} data-testid="pitch-new-current-step">{step + 1} · {DECK_STEPS[step]}</h2>
      {!manual && step < 3 ? <div className={`${LAV} flex flex-wrap items-center justify-between gap-3 p-4`} data-testid="pitch-new-fast">
        <span className={MUTED}>Use your current audience, round and sources with a standard outline. Review the price before generating.</span>
        <button type="button" className={GHOST} disabled={!audience || !length || !standard.length} data-testid="pitch-new-fast-build"
          onClick={() => { setRows(standard); setTouched(false); setOutlineId(null); setOutlineHash(null); setStart({ kind: 'blank', id: 'blank' }); setStep(3); setDialog(null); }}>Generate from my data</button>
      </div> : null}
      <Refusal refusal={refusal} />

      <section style={step === 0 ? undefined : { display: 'none' }} aria-hidden={step !== 0} className={`${CARD} flex flex-col gap-3 p-4`} aria-labelledby="pitch-new-audience-title" data-testid="pitch-new-audience">
        <h2 id="pitch-new-audience-title" className={H2}>Audience and round</h2>
        {ctx.inferred?.why ? <span className={SMALL} data-testid="pitch-new-inferred">From your records: {ctx.inferred.why}</span> : null}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Stage" title={stagePlan?.reason} data-testid="pitch-new-stage">
          <span className="w-[70px] text-[12px] font-bold text-axal-muted dark:text-gray-400">Stage</span>
          {STAGES.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === inferredStage} aria-disabled="true" onClick={(e) => e.preventDefault()}
              className={`min-h-[30px] rounded-full border px-2.5 text-[11.5px] font-semibold ${s.id === inferredStage ? 'border-axal-violet text-axal-violet dark:border-violet-400 dark:text-violet-300' : 'border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-500'}`}>
              {s.label}
            </button>
          ))}
          {stagePlan && stagePlan.available !== true ? <span className="font-mono text-[10px] text-axal-muted dark:text-gray-500">{LATER}</span> : null}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Audience">
          {ctx.audiences.map((a) => (
            <button key={a.id} type="button" role="radio" aria-checked={a.id === audience} onClick={() => setAudience(a.id)}
              className={`flex flex-col items-start gap-0.5 rounded-[10px] border px-3 py-2.5 text-left ${a.id === audience ? 'border-axal-violet bg-axal-lavender dark:border-violet-400 dark:bg-violet-950/40' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}`}
              data-testid={`pitch-new-audience-${a.id}`}>
              <span className={`text-[13px] font-bold ${INK}`}>{a.label}</span>
              <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{a.line}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2" aria-label="Round" data-testid="pitch-new-round">
            <span className={`text-[13px] font-bold ${INK}`}>Round</span>
            {ctx.round ? (
              <>
                <span className={`font-mono text-[12.5px] ${INK}`}>{roundLine(ctx.round)}</span>
                {ctx.round.reviewed ? <span className={PILL_OK}>Reviewed · counsel approved</span> : <span className={PILL_MU}>Stated · not reviewed by counsel</span>}
              </>
            ) : (
              <>
                <span className={MUTED}>{NO_ROUND}</span>
                <Link to={ROUND_LINK.path} className={LINK}>{ROUND_LINK.text}</Link>
              </>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <span className={`text-[13px] font-bold ${INK}`}>Length</span>
            <div className="flex gap-1 rounded-[9px] bg-axal-ground p-1 dark:bg-gray-800" role="radiogroup" aria-label="Length">
              {ctx.lengths.map((l) => (
                <button key={l.id} type="button" role="radio" aria-checked={l.id === length} onClick={() => pickLength(l.id)}
                  className={`flex-1 rounded-[7px] px-2 py-1.5 text-[12px] font-bold ${l.id === length ? 'bg-white text-axal-violet shadow-sm dark:bg-gray-900 dark:text-violet-300' : 'text-axal-muted dark:text-gray-400'}`}
                  data-testid={`pitch-new-length-${l.id}`}>
                  {l.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2" aria-label="Start from">
          <span className={`text-[13px] font-bold ${INK}`}>Start from</span>
          <TemplateChooser options={options} start={start} onSelect={setStart}
            onUse={() => setDialog({ title: 'Use this template', action: 'Use template', sentence: templateSentence(start.id), go: applyTemplate })} />
        </div>
      </section>

      <section style={step === 1 ? undefined : { display: 'none' }} aria-hidden={step !== 1} className="flex flex-col gap-2.5" aria-labelledby="pitch-new-sources-title" data-testid="pitch-new-sources">
        <h2 id="pitch-new-sources-title" className={H2}>Sources</h2>
        <FreshnessLines ctx={ctx} testId="pitch-new-fresh" />
        <SourcesStep items={items} coverage={sources.data?.coverage} status={sources.status} onRetry={sources.retry} onChange={onChosen} />
      </section>

      {templateStart ? null : (
      <section style={step === 2 ? undefined : { display: 'none' }} aria-hidden={step !== 2} className={`${LAV} flex flex-col gap-3 p-4`} aria-labelledby="pitch-new-outline-title" data-testid="pitch-new-outline">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <h2 id="pitch-new-outline-title" className={H2}>Outline</h2>
            <span className={PILL_VIO}>{proposedBy === 'Eadwyn' ? PROPOSED_BY_EADWYN : 'Standard outline'}</span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <select className={`${INPUT} w-auto`} aria-label="Add slide" value="" onChange={(e) => change(addRow(rows, e.target.value, ctx.cards))}>
              <option value="">+ Add slide</option>
              {ctx.cards.map((c) => <option key={c.card} value={c.card}>{c.title}</option>)}
            </select>
            <button type="button" className={GHOST} disabled={!audience || !length} data-testid="pitch-new-regenerate"
              onClick={() => setDialog({ which: 'outline' })}>
              Regenerate outline{pOutline.kind === 'metered' ? ` · ${aiTokens(pOutline.hold)}` : ''}
            </button>
          </span>
        </div>
        {reason ? <span className={MUTED}>{reason}</span> : null}
        <StageOrder ctx={ctx} rows={rows} onRows={change} />
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
          {rows.map((r, i) => {
            const why = String(r.purpose || '').trim();
            return (
              <li key={`${r.card}-${i}`} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag != null) change(moveRow(rows, drag, i)); setDrag(null); }}
                className={`${CARD} grid grid-cols-[20px_28px_minmax(0,1fr)] items-start gap-2 p-2.5 sm:grid-cols-[20px_28px_minmax(0,1fr)_auto]`} data-testid={`pitch-new-row-${i}`}>
                <GripVertical size={16} className="mt-1.5 text-axal-muted dark:text-gray-500" aria-hidden="true" />
                <span className="mt-1.5 font-mono text-[12px] text-axal-muted dark:text-gray-400">{String(i + 1).padStart(2, '0')}</span>
                <div className="flex min-w-0 flex-col gap-1">
                  <input className={INPUT} aria-label={`Title of card ${i + 1}`} value={r.title} maxLength={80} onChange={(e) => change(editRow(rows, i, { title: e.target.value }))} />
                  {why ? <span className={SMALL} data-testid={`pitch-new-why-${i}`}>{why}</span> : null}
                  <input className={INPUT} aria-label={`${MESSAGE_LABEL} of card ${i + 1}`} title={MESSAGE_HINT} placeholder={`${MESSAGE_LABEL}: the one thing this card says`}
                    value={r.message || ''} maxLength={MESSAGE_MAX} onChange={(e) => change(editRow(rows, i, { message: e.target.value }))} data-testid={`pitch-new-message-${i}`} />
                  <span className="flex flex-wrap gap-1">
                    {chipsFor(r, ctx.cards, items, excludedSet).map((c) => (
                      <span key={c.key} className={c.recorded ? PILL_VIO : PILL_MU}>{c.label}{c.recorded ? '' : ` · ${NOT_ON_STUDIOOS}`}</span>
                    ))}
                  </span>
                </div>
                <span className="col-start-3 flex gap-1 sm:col-start-auto">
                  <button type="button" className={GHOST} aria-label={`Move card ${i + 1} up`} disabled={i === 0} onClick={() => change(moveRow(rows, i, i - 1))}><ArrowUp size={14} aria-hidden="true" /></button>
                  <button type="button" className={GHOST} aria-label={`Move card ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => change(moveRow(rows, i, i + 1))}><ArrowDown size={14} aria-hidden="true" /></button>
                  <button type="button" className={`${GHOST} text-axal-destructive dark:text-red-400`} onClick={() => change(removeRow(rows, i))}>Delete</button>
                </span>
              </li>
            );
          })}
        </ol>
        {!rows.length ? <span className={MUTED}>No card in the outline. Add a slide, or pick a length.</span> : null}
        {warning ? <span role="alert" className="text-[12px] font-semibold text-axal-violet dark:text-violet-300">{warning}</span> : null}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {estimate ? <span className={MUTED} data-testid="pitch-new-estimate">{estimate}</span> : null}
          <button type="button" className={PRIMARY} disabled={!rows.length || Boolean(warning) || !audience || !length || templateStart} data-testid="pitch-new-build"
            onClick={() => { setStep(3); setDialog(null); }}>
            Continue to price
          </button>
        </div>
      </section>

      )}

      {step < 4 ? <div className="flex flex-wrap justify-between gap-3" data-testid="pitch-new-navigation">
        <button type="button" className={GHOST} data-testid="pitch-new-back" disabled={step === 0} onClick={() => { setStep(step - 1); setDialog(null); }}>Back{step === 3 ? ' to outline' : ''}</button>
        {step < 2 ? <button type="button" className={PRIMARY} disabled={!audience || !length || templateStart} onClick={() => setStep(step + 1)}>Continue to {DECK_STEPS[step + 1].toLowerCase()}</button> : null}
      </div> : null}
      {step >= 3 ? <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
        <div role="status" aria-live="polite" className={`${LAV} flex min-w-0 flex-col gap-3 p-4`} data-testid="pitch-new-price" data-price-state={pBuild.kind}>
          <h2 className={H2}>{({ loading: 'Reading the price…', unavailable: 'Price unavailable', free: 'Confirmed · no charge', metered: 'Confirmed · metered', stale: 'Quote expired' })[pBuild.kind]}</h2>
          <p className={`m-0 ${MUTED}`}>{buildSentence(pBuild, planned ? planned.length : rows.length)}</p>
          <dl className="m-0 grid grid-cols-[80px_minmax(0,1fr)] gap-2 text-xs">
            <dt>Audience</dt><dd className="m-0">{label}</dd>
            <dt>Round</dt><dd className="m-0 break-words">{ctx.round ? roundLine(ctx.round) : NO_ROUND}</dd>
            <dt>Sources</dt><dd className="m-0">{sources.status === 'ok' ? `${recordedKeys.length - exclude.length} recorded sources selected` : sources.status === 'loading' ? 'Reading sources…' : 'Sources unavailable'}</dd>
            <dt>Plan</dt><dd className="m-0" data-testid="pitch-new-plan">{planned ? planLine(planned, plan.outline?.left_out) : plan.status === 'loading' ? 'Reading the plan…' : 'Plan unavailable'}</dd>
            <dt>Writes</dt><dd className="m-0">A version that is not current, and a proposal for each area. Nothing changes until you save it.</dd>
          </dl>
          {ctx.grid_generate === false ? <p role="alert" className={MUTED}>Generation is not switched on for this account.</p> : null}
        </div>
        <Confirm inline title="Confirm the price" action={pBuild.kind === 'metered' ? `Build deck · holds ${aiTokens(pBuild.hold)}` : 'Build deck'}
          sentence={priceNote(pBuild) || 'Review your selections and confirm to generate.'} hold={pBuild.kind === 'metered' ? HOLD(aiTokens(pBuild.hold)) : null}
          ready={canConfirm(pBuild) && rows.length > 0 && !warning && ctx.grid_generate !== false}
          onReprice={priceNote(pBuild) && pBuild.kind !== 'loading' ? refreshPlan : null}
          busy={busy || buildRun != null} onConfirm={buildDeck} announce={buildEnded ? buildEnded.state_line : buildingLine(planned ? planned.length : rows.length)}
          progress={<BuildProgress cards={planned ? planned.length : rows.length} titles={planned ? planned.map((c) => c.title) : rows.map((r) => r.title)} startedAt={startedAt}
            batchUid={buildRun?.batchUid ?? null} cardTitles={cardTitles(plan.outline)} inline onEnded={setBuildEnded} onReview={reviewBuild} />} />
      </div> : null}
      {dialog ? (() => {
        // The dialog reads the price as it is NOW, so a price that moved under it is never confirmed by an old sentence.
        const price = pOutline;
        const view = dialog.go ? dialog : { title: 'Regenerate outline', action: price.kind === 'metered' ? `Regenerate · ${aiTokens(price.hold)}` : 'Regenerate', sentence: outlineSentence(price, proposedBy === 'Eadwyn'), go: proposeOutline };
        return (
          <Confirm {...view} hold={!dialog.go && price.kind === 'metered' ? HOLD(aiTokens(price.hold)) : null} ready={Boolean(dialog.go) || canConfirm(price)}
            onReprice={!dialog.go && priceNote(price) && price.kind !== 'loading' ? () => refreshQuote('outline') : null}
            busy={busy} onConfirm={view.go} onClose={() => setDialog(null)} />
        );
      })() : null}
    </div>
  );
}
