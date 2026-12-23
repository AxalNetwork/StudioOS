/** D10614 part 5: the words for a withdrawal and what is still to be removed (`libraryRemovals.ts` in the Worker). */
import { dayOf, personLine } from './reviewRequestWords.js';

export const EVIDENCE_MIN = 10;
export const EVIDENCE_LIMIT = 1000;

/** `LOST_REASONS` in cloudflare-worker/src/services/roomLibrary.ts. */
const REASONS = {
  revoked: 'the grant was revoked', expired: 'the grant ended', nda_lapsed: 'the NDA lapsed', removed: 'the file was removed from the room',
  moved: 'the file was moved out of reach of the grant', library_off: 'the founder turned Library copies off',
};
export const withdrawnLine = (item) => `Withdrawn ${dayOf(item.withdrawn_at)}, because ${REASONS[item.reason] || 'the data room no longer gives the file'}.`;

export const TARGET_LABELS = { index: 'Stored text and search snippets', link: 'File link', outside: 'Copies outside StudioOS' };

/** One target: its mark, its state and what is known about it. Confirmed only when the Worker says so. */
export function targetState(target) {
  if (target.confirmed_at) {
    const by = target.key === 'outside' ? ` by ${personLine(target.confirmed_by)}` : '';
    return { glyph: '✓', tone: 'ok', label: 'Confirmed', note: `${dayOf(target.confirmed_at)}${by}` };
  }
  if (target.key === 'outside') return { glyph: '?', tone: 'neutral', label: 'Unconfirmed', note: 'No evidence of removal yet' };
  const tries = target.attempts === 1 ? 'tried once' : `tried ${target.attempts ?? 0} times`;
  return { glyph: '◷', tone: 'warn', label: 'Pending', note: `Not yet gone from the index, ${tries}` };
}

export const progressLine = (item) => (item.complete
  ? `Complete: ${item.confirmed} of ${item.targets.length} removals confirmed.`
  : `Incomplete: ${item.confirmed} of ${item.targets.length} removals confirmed.`);
