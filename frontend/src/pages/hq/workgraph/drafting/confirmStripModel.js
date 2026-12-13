// D5582 part 7 (#5582): the rules of the Super Admin Confirm publication strip (WG-15A to WG-15C, D5580-p6), kept pure
// so the tests read them without rendering. The strip sits on three domain screens: the deck after Keep, a template's
// publication result and a partner's saved quote version. Only a Super Admin on the HQ preview deployment sees it.
import { BASE_PATH, kindOf, refusalOf } from './draftingModel';
import { isSuperAdminUser } from '../../../../lib/shellRole.js';

/** The three domain screens, in the canvas's order, with the words each one uses for the version it saved. */
export const STRIP_KINDS = Object.freeze({
  pitch_deck: { board: 'WG-15A', saved: 'Saved version', where: 'the deck editor after Keep' },
  legal_template: { board: 'WG-15B', saved: 'Published version', where: 'the template publication result' },
  offer: { board: 'WG-15C', saved: 'Saved version', where: 'the partner’s saved quote version' },
});

/** Whether the strip may read at all: a Super Admin, a kind it serves and a whole-number record id. Nobody else asks. */
export function stripWanted(user, kind, sourceId) {
  return isSuperAdminUser(user) && Object.hasOwn(STRIP_KINDS, kind) && /^[1-9][0-9]{0,14}$/.test(String(sourceId ?? ''));
}

/**
 * What the strip draws from the lookup's answer or refusal. `hidden` is the production and switched-off answer
 * (`drafting_unavailable`): a Super Admin there sees nothing new, as a founder or partner never does.
 */
export function stripState(read, error) {
  if (error) {
    const r = refusalOf(error);
    if (r.code === 'drafting_unavailable') return { kind: 'hidden' };
    return { kind: 'refused', refusal: r };
  }
  if (!read) return { kind: 'loading' };
  if (!read.asset) return { kind: 'unregistered' };
  if (!read.saved) return { kind: 'unreadable', asset: read.asset };
  if (read.savedIsHead) return { kind: 'head', asset: read.asset, saved: read.saved };
  return { kind: 'confirm', asset: read.asset, saved: read.saved };
}

/** The strip's one sentence, as the canvas words it. */
export function stripTitle(state, kind) {
  const k = STRIP_KINDS[kind] || STRIP_KINDS.pitch_deck;
  const id = state.saved?.publishedId;
  switch (state.kind) {
    case 'confirm': return `${k.saved} ${id} is not yet the WorkGraph head.`;
    case 'head': return `${k.saved} ${id} is the WorkGraph head.`;
    case 'unregistered': return 'This record is not registered in WorkGraph.';
    case 'unreadable': return kind === 'legal_template'
      ? 'The published version cannot be read for confirmation.'
      : 'The saved version cannot be read for confirmation.';
    case 'refused': return 'WorkGraph refused this read.';
    default: return 'Reading WorkGraph…';
  }
}

/** Why a saved version reads as unreadable, said once under the title. */
export function unreadableWhy(kind) {
  return kind === 'legal_template'
    ? 'A template is confirmed only at the published catalogue’s version with the same text. Publish the saved version, then read again.'
    : 'The record no longer reads as its current saved version. Read again; if it stays, open it on the drafting page.';
}

/** The confirm request, built only from what the strip showed: the head it read and the saved version's own digest. */
export function confirmBody(state, idempotencyKey) {
  if (state?.kind !== 'confirm') return null;
  return {
    headRevisionUid: state.asset.headRevisionUid,
    approvedDigest: state.saved.digest,
    publishedId: String(state.saved.publishedId),
    fences: {},
    idempotencyKey,
  };
}

/** The drafting page's list, filtered to this kind (its short word): where an unregistered record is registered. */
export const draftingListFor = (kind) => (kindOf(kind) ? `${BASE_PATH}?kind=${kindOf(kind).filter}` : BASE_PATH);
