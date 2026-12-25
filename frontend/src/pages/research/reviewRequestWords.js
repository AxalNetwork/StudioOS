/** D10614 part 4: the words for a review request, whose subjects the Worker works out (`researchReviewRequests.ts`). */

export const NOTE_LIMIT = 1000;

const day = (at) => (typeof at === 'string' && at ? at.slice(0, 10) : 'date not recorded');

/** What one request is about, as the member picks it. */
export function subjectLine({ subject, n }) {
  if (subject === 'correction') return `The change to citation ${n}`;
  if (subject === 'withdrawal') return `The withdrawal of citation ${n}`;
  return `Citation ${n}, which has no version recorded`;
}

/** The state of one request, under the answer it is about. */
export function requestLine(item) {
  const asked = `Review of citation ${item.n} requested ${day(item.requested_at)}.`;
  return item.reviewed_at ? `${asked} Reviewed ${day(item.reviewed_at)}.` : `${asked} Waiting for a reviewer.`;
}

export const SUBJECT_LABELS = {
  correction: { label: 'Changed', tone: 'warn', glyph: '▲' },
  withdrawal: { label: 'Withdrawn', tone: 'neutral', glyph: '⊘' },
  no_version: { label: 'No version recorded', tone: 'neutral', glyph: '—' },
};

/** What a reviewer reads about the source: versions for a change, and what relies on it. */
export function sourceLine(item) {
  const versions = item.subject !== 'correction' ? null
    : `Read v${item.cited_version ?? ' not recorded'}, now v${item.current_version ?? ' not recorded'}`;
  const s = (k) => `${k} conclusion${k === 1 ? '' : 's'}`;
  const relied = item.dependent == null ? 'Conclusions that rely on it could not be counted'
    : `${s(item.dependent)} relied on it alone${item.independent ? `, ${s(item.independent)} also cite${item.independent === 1 ? 's' : ''} another source` : ''}`;
  return [versions, relied].filter(Boolean).join(' · ');
}

export const personLine = (who) => who?.name || (who?.id != null ? `User ${who.id}` : 'Not recorded');
export const dayOf = day;
