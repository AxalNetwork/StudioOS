/**
 * D9105 (#9105, PD-2 pd2b and pd2c) — the deck build as a run, pure.
 *
 * Both build presses (New deck's Build deck and the one-click) start the
 * build through `POST /api/decks/narrative/build` (D1516, #3768), which saves
 * the planned cards as a version that is not current and admits ONE
 * `deck_build` run whose `batch_uid` it answers. Its price is the outline's
 * quote (`POST /api/decks/narrative/outline`), never New deck's own quote: the
 * narrative build only holds a quote of its own plan.
 *
 * This file holds what the pages derive from the Worker's answers:
 *   · `narrativePrice`   the outline read as a price state (`newDeckModel.priceState`'s kinds)
 *   · `runGroups`        pd2b's rows: one group per card, one row per step, in run order
 *   · `chargedLine`      "Charged so far $X of $Y held", from the run's own figures
 *   · `followEvent`      one Server-Sent Event folded into the run the page holds
 *   · `returnBanner`     pd2c's line for the newest finished run nobody opened
 *   · `bannerDeckIds`    which versions the banner reads
 *   · `proposedCards`    the built version's cards with each finished area's proposal placed, for the review
 *
 * Nothing here guesses: a figure the run has not recorded is "—" (seconds
 * before a step ends) or not drawn at all, never 0.
 */
import { aiTokens } from './newDeckModel.js';

export const STOP_LABEL = 'Stop (Esc)';
export const STOP_NAME = 'Stop the build';
export const STOPPING = 'Stopping';
export const CHARGED_NOTE = 'Runs that started are charged. Runs not started are released.';
export const CLOSE_LINE = 'You can close this page. The build continues and your proposals will wait.';
export const NO_STEPS = 'This run has no steps to show yet.';
export const NOT_YOUR_RUN = 'Only the member who started this run can stop it.';
export const STREAM_LOST = 'Live progress is not available here, so the page reads the run every few seconds.';
export const RUN_UNREAD = 'The run could not be read just now. The page tries again.';
export const PROPOSED_BY = 'Proposed by Eadwyn.';
export const SAVE_AS_VERSION = 'Save as a version';
export const DISCARD_PROPOSAL = 'Discard this proposal';
export const REVIEW = 'Review';
export const REVIEW_PROPOSAL = 'Review the proposal';
/** D9438: a venture with no saved version saves the build as its first (`PUT /api/decks/:id` on the build's deck). */
export const FIRST_VERSION_SAVE = 'This venture has no saved version yet: saving makes this its first.';

/**
 * D9438: the price panel's plan line. The cards the outline gives, then each card it leaves out with the Worker's own
 * reason ("Team not evidenced"), so the founder sees why a row they kept is not built.
 */
export function planLine(cards, leftOut) {
  const n = Array.isArray(cards) ? cards.length : 0;
  const head = `${n} ${n === 1 ? 'card' : 'cards'} from your outline`;
  const out = (Array.isArray(leftOut) ? leftOut : []).map((l) => l?.line).filter(Boolean);
  return out.length ? `${head}. Left out: ${out.join('; ')}.` : head;
}

/** The states a run ends in (`deck_batches.ts` STATE_LINES): nothing more arrives once one is read. */
const ENDED = new Set(['done', 'cancelled', 'failed']);
export const runEnded = (run) => Boolean(run && ENDED.has(run.state));

/** A step's state as its pill says it. */
export const STEP_LABELS = Object.freeze({ done: 'Done', running: 'Running', waiting: 'Waiting', failed: 'Failed', stopped: 'Stopped' });
export const stepLabel = (state) => STEP_LABELS[state] ?? String(state || '');

/** An element id ("team_bios") as a row says it ("Team bios"). */
export function elementLabel(element) {
  const s = String(element || '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Area';
}

/**
 * The outline read (`{ status, outline }` or `{ status: 'failed', message }`)
 * as the price state the presses draw. A plan with nothing to run is
 * unavailable with the reason; a plan that holds nothing runs on records only.
 */
export function narrativePrice(slot) {
  if (!slot || slot.status === 'loading') return { kind: 'loading' };
  if (slot.status === 'stale') return { kind: 'stale' };
  const quote = slot.status === 'ok' ? slot.outline?.quote : null;
  if (!quote || typeof quote !== 'object') return { kind: 'unavailable', message: slot.message || null };
  if (Number(quote.runs) === 0) return { kind: 'unavailable', message: 'No card of this deck can be built from your records yet.' };
  const quoteUid = typeof quote.quote_uid === 'string' && quote.quote_uid ? quote.quote_uid : null;
  const hold = Number(quote.hold_microusd);
  if (!quoteUid || !Number.isFinite(hold)) return { kind: 'unavailable', message: null };
  return { kind: 'metered', hold, quoteUid };
}

/** The cards the outline plans, `{ uid → title }`, so a run's rows are named by their card. */
export function cardTitles(outline) {
  const out = {};
  for (const c of Array.isArray(outline?.cards) ? outline.cards : []) if (c && c.uid) out[c.uid] = String(c.title || '');
  return out;
}

/** A step's figures as a row draws them: seconds and cost only once recorded; a free step says so. */
export function stepRow(s) {
  const free = s.model_label === 'No model · free';
  const ran = s.state === 'done' || s.state === 'failed';
  return {
    key: `${s.card_uid}:${s.area_id ?? s.element}:${s.seq ?? ''}`,
    element: elementLabel(s.element),
    model: free ? null : (s.model_label || null),
    state: s.state,
    pill: stepLabel(s.state),
    seconds: s.seconds == null ? '—' : `${s.seconds} s`,
    cost: free && ran ? 'free' : ran && s.cost_microusd != null ? aiTokens(s.cost_microusd) : '—',
  };
}

/** pd2b's groups: one per card, in the order the run first meets it, each with its steps in run order. */
export function runGroups(run, titles = {}) {
  const steps = Array.isArray(run?.steps) ? [...run.steps].sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0)) : [];
  const groups = [];
  const at = new Map();
  for (const s of steps) {
    const uid = String(s.card_uid ?? '');
    if (!at.has(uid)) { at.set(uid, groups.length); groups.push({ card_uid: uid, title: titles[uid] || `Card ${groups.length + 1}`, rows: [] }); }
    groups[at.get(uid)].rows.push(stepRow(s));
  }
  return groups;
}

/** "Charged so far $X of $Y held", or null while the run has not said what it holds. */
export function chargedLine(run) {
  if (!run || run.held_microusd == null) return null;
  return `Charged so far ${aiTokens(run.charged_microusd ?? 0)} of ${aiTokens(run.held_microusd)} held`;
}

/**
 * One event of the run's stream folded into the run the page holds. The
 * snapshot replaces it; a step event updates its step (by card and area, or
 * element) and the running charge. `batch_done` is not trusted to carry the
 * final state: the page reads the run once more when it sees it.
 */
export function followEvent(run, { event, data } = {}) {
  if (!data || typeof data !== 'object') return run;
  if (event === 'snapshot') return data.steps ? data : run;
  if (!run) return run;
  const next = { ...run };
  if (data.charged_microusd != null) next.charged_microusd = data.charged_microusd;
  if (data.card_uid != null) {
    const same = (s) => String(s.card_uid) === String(data.card_uid) && (data.area_id != null ? String(s.area_id) === String(data.area_id) : String(s.element) === String(data.element));
    next.steps = (run.steps || []).map((s) => (same(s) ? {
      ...s,
      ...(data.state ? { state: data.state === 'area_failed' ? 'failed' : data.state } : {}),
      ...(data.model_label ? { model_label: data.model_label } : {}),
      ...(data.seconds !== undefined ? { seconds: data.seconds } : {}),
      ...(data.cost_microusd !== undefined ? { cost_microusd: data.cost_microusd } : {}),
    } : s));
  }
  return next;
}

/**
 * pd2c: the newest finished run nobody opened, from `unseenBatches` answers
 * (`[{ deckId, batches }]`, each newest first). Null when there is none.
 */
export function returnBanner(reads) {
  const all = [];
  for (const r of Array.isArray(reads) ? reads : []) {
    for (const b of Array.isArray(r?.batches) ? r.batches : []) if (b && b.batch_uid) all.push({ ...b, deck_id: r.deckId });
  }
  if (!all.length) return null;
  all.sort((a, b) => String(b.finished_at || '').localeCompare(String(a.finished_at || '')));
  const newest = all[0];
  const n = Number(newest.cards_waiting);
  const waiting = Number.isFinite(n) && n >= 0 ? ` ${n} ${n === 1 ? 'card is' : 'cards are'} waiting.` : '';
  const more = all.length - 1;
  return {
    batchUid: newest.batch_uid, deckId: newest.deck_id,
    line: `Your build finished while you were away.${waiting}`,
    more: more > 0 ? `${more} more finished ${more === 1 ? 'run waits' : 'runs wait'} too; Review opens the newest.` : null,
  };
}

/**
 * Which versions the banner reads: the current one, and the newest version
 * after it that is not current — where a deck build writes (D1516 saves its
 * cards as a new version that is not current). Two reads at most, never one
 * per version.
 */
export function bannerDeckIds(versions, current) {
  const ids = [];
  if (current?.id != null) ids.push(current.id);
  const curV = Number(current?.version ?? -Infinity);
  const built = (Array.isArray(versions) ? versions : [])
    .filter((v) => v && v.id != null && !(v.is_current || v.current) && Number(v.version) > curV && v.id !== current?.id)
    .sort((a, b) => Number(b.version) - Number(a.version))[0];
  if (built) ids.push(built.id);
  return ids;
}

/** The variant a proposal places: the one accepted, else the first ready one. */
export function chosenVariant(p) {
  const vs = Array.isArray(p?.variants) ? p.variants : [];
  if (p?.accepted_variant != null) return vs.find((v) => Number(v.n) === Number(p.accepted_variant)) || null;
  return vs.find((v) => v && v.state === 'ready') || null;
}

/** One proposal's payload as the block it becomes in its area, or null when it has nothing to place. */
export function proposalBlock(p, grid) {
  const payload = chosenVariant(p)?.payload;
  if (!payload || !grid) return null;
  const id = `b-${String(p.card_uid)}-${String(p.area_id)}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);
  const place = { id, grid: { c1: grid.c1, c2: grid.c2, r1: grid.r1, r2: grid.r2 } };
  if (payload.kind === 'text') {
    const text = String(payload.after ?? '').trim();
    if (!text) return null;
    const style = ['title', 'heading', 'headline'].includes(String(p.element)) ? 'heading' : 'paragraph';
    return { ...place, kind: 'text', style, text };
  }
  if (payload.kind === 'image' && payload.image?.uid && payload.image?.url) {
    return { ...place, kind: 'image', image_url: payload.image.url, image_id: payload.image.uid, alt: payload.image.alt || '', tag: 'illustration', fit: 'cover', crop: { x: 50, y: 50 } };
  }
  if (payload.kind === 'block' && payload.block) return { ...payload.block, ...place };
  if (payload.kind === 'blocks' && Array.isArray(payload.blocks) && payload.blocks[0]) return { ...payload.blocks[0], ...place };
  return null;
}

/**
 * The built version's cards with each finished area's proposal placed in its
 * area: what the review draws and what Save as a version writes. An area
 * whose proposal failed, was stopped or was discarded stays empty.
 */
export function proposedCards(slides, proposals) {
  const open = (Array.isArray(proposals) ? proposals : []).filter((p) => p && (p.state === 'ready' || p.state === 'accepted'));
  return (Array.isArray(slides) ? slides : []).map((card) => {
    const areas = Array.isArray(card?.areas) ? card.areas : [];
    const placed = [];
    for (const p of open.filter((x) => String(x.card_uid) === String(card?.uid))) {
      const area = areas.find((a) => String(a.id) === String(p.area_id));
      const block = proposalBlock(p, area);
      if (block) placed.push(block);
    }
    return { ...card, blocks: [...(Array.isArray(card?.blocks) ? card.blocks : []), ...placed] };
  });
}

/** How many areas of the run wait for a decision. */
export const waitingCount = (proposals) => (Array.isArray(proposals) ? proposals : []).filter((p) => p && p.state === 'ready').length;

/** Where one run's proposal is reviewed: New deck, opened on that build's version and run. */
export const runReviewHref = (newPath, q, deckId, batchUid) =>
  `${newPath}${q}${q ? '&' : '?'}build=${encodeURIComponent(deckId)}&batch=${encodeURIComponent(batchUid)}`;
