/**
 * D9262 (#9262, RAN-24 part 2; canvas "Raise v2 Investor Narrative" RAN24b, RAN27f) — New deck's narrative start,
 * as pure rules: whether the address asks for it, the one build key a press keeps, what the build's answer and
 * each refusal say, and where the founder goes next. The outline read itself is part 1's (`outlineState`,
 * `outlineLine`, `priceLine` in `raise/narrative/buildDeckModel.js`), so the studio shows what the narrative showed.
 */
import { NOT_RECORDED } from '../../../lib/absence.js';
import { REVIEW_PATH, STUDIO_PATH } from './pitchStudioModel.js';

/** `?from=narrative`, and nothing that already opens a proposal or a build's review. */
export const narrativeStart = (params) => params?.get?.('from') === 'narrative' && !params.get('build') && !params.get('batch') && !params.get('proposal');

export const NOTHING_CHARGED = 'Nothing was charged.';
export const REPLAYED = 'This is the same build you confirmed before. It was not started or charged a second time.';
export const READ_AGAIN = 'Read the price again';

/** "Built from narrative v5": the outline's version before the build, the build's own `narrative_version` after. */
export const builtFrom = (version) => (Number.isInteger(version) ? `Built from narrative v${version}` : `Built from narrative ${NOT_RECORDED.toLowerCase()}`);

/**
 * One key for one confirmed build: made on the first press and kept, so a press retried after a failure that never
 * answered is the same build. `reset` drops it when the price must be read again (a new quote is a new build).
 */
export function buildKeyStore(make = () => `narrative-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`) {
  let key = null;
  return {
    get: () => key,
    take: () => { if (!key) key = make(); return key; },
    reset: () => { key = null; },
  };
}

/** Each area's reason, from `nothing_to_run`'s `refused` and `left_out`. */
function reasons(data) {
  const rows = [...(Array.isArray(data?.refused) ? data.refused : []), ...(Array.isArray(data?.left_out) ? data.left_out : [])];
  return rows.map((r) => {
    const what = [r?.title, r?.card, r?.area].find((x) => typeof x === 'string' && x.trim()) || NOT_RECORDED;
    const why = [r?.line, r?.reason, r?.why].find((x) => typeof x === 'string' && x.trim()) || NOT_RECORDED;
    return `${what}: ${why}`;
  });
}

/**
 * RAN27f — a refused build, read from the adapter's result (`.code`, `.data`, `.status`), never from an exception.
 * Every refusal says nothing was charged. `keepKey` is true only where the same build may still be answered
 * (it is running, or the press never got an answer).
 */
export function buildRefusal(a) {
  const code = a?.code ?? null;
  if (code === 'quote_stale' || code === 'quote_required') {
    return { code, title: 'The price changed, check it again.', lines: [NOTHING_CHARGED], refresh: true, keepKey: false };
  }
  if (code === 'nothing_to_run') {
    return { code, title: 'Nothing to run.', lines: [...reasons(a?.data), NOTHING_CHARGED], refresh: true, keepKey: false };
  }
  if (code === 'build_in_flight') {
    return { code, title: 'This build is already running.', lines: ['Its proposals appear as each area finishes. The studio’s banner follows it.', NOTHING_CHARGED], studio: true, keepKey: true };
  }
  if (a?.available === false && !a?.unreadable) {
    return { code: 'refused', title: 'Only the venture’s founders build a deck from the narrative.', lines: ['Nothing was read, run or charged.'], keepKey: false };
  }
  if (a?.status === 403) {
    return { code: code || 'forbidden', title: 'Only the venture’s founders build a deck from the narrative.', lines: ['Nothing was read, run or charged.'], keepKey: false };
  }
  // No answer at all (a network failure): the same key is sent again, so a retry cannot start a second build.
  if (!a?.status) return { code: null, title: 'The build did not start: the request got no answer.', lines: ['Confirm again to send the same build.', NOTHING_CHARGED], retry: true, keepKey: true };
  return { code, title: 'The build could not start.', lines: [typeof a?.reason === 'string' && a.reason ? a.reason : NOTHING_CHARGED, ...(a?.reason ? [NOTHING_CHARGED] : [])], refresh: true, keepKey: false };
}

/** The build's answer: the run to follow, the version it saved (not current), and what it read. */
export function builtRun(value) {
  if (!value || !value.batch_uid || value.deck_id == null) return null;
  return {
    deckId: value.deck_id, batchUid: value.batch_uid,
    version: Number.isInteger(value.version) ? value.version : null,
    narrativeVersion: Number.isInteger(value.narrative_version) ? value.narrative_version : null,
    replayed: value.replayed === true,
  };
}

const enc = encodeURIComponent;
/** Review one exact version (the studio's review tab with `?deck=`). */
export const reviewHref = (projectId, deckId) => `${REVIEW_PATH}?project_id=${enc(String(projectId))}&deck=${enc(String(deckId))}`;
/** The studio's Decks tab, where the existing Make current control is (`deckRestore`). */
export const decksHref = (projectId) => `${STUDIO_PATH}/decks?project_id=${enc(String(projectId))}`;
export const reviewLabel = (version) => (Number.isInteger(version) ? `Review v${version}` : 'Review the new version');
export const NOT_CURRENT = 'Your current deck is unchanged until you make the new version current.';
