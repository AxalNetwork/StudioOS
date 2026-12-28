/** D10614 part 3: the words for an Ask answer's conclusions, whose states the Worker works out (`citedConclusions.ts`). */

export const CONCLUSION_LABELS = {
  affected: { label: 'Affected', tone: 'warn', glyph: '▲' },
  independent: { label: 'Intact · independent', tone: 'ok', glyph: '✓' },
  intact: { label: 'Intact', tone: 'ok', glyph: '✓' },
  unchecked: { label: 'Not checked', tone: 'neutral', glyph: '?' },
};

const cites = (refs) => `citation${refs.length === 1 ? '' : 's'} ${refs.map((r) => r.n).join(', ')}`;
const did = {
  changed: (n) => (n === 1 ? 'whose file changed after the answer' : 'whose files changed after the answer'),
  lost: () => 'which can no longer be read here',
  unknown: () => 'which could not be compared with what the answer read',
  same: () => 'which did not change',
};

/** Why one conclusion has its state: each cited source by what happened to it, the ones that moved first. */
export function conclusionReason(c) {
  const refs = Array.isArray(c?.refs) ? c.refs : [];
  const parts = Object.keys(did).flatMap((state) => {
    const of = refs.filter((r) => r.state === state);
    return of.length ? [`${cites(of)}, ${did[state](of.length)}`] : [];
  });
  return parts.length ? `Relies on ${parts.join('; and on ')}.` : '';
}

/** The notice above the list, or null when every cited source still holds what the answer read. */
export function conclusionsNotice(answer) {
  const list = Array.isArray(answer?.conclusions) ? answer.conclusions : [];
  const has = (state) => list.some((c) => (c.refs || []).some((r) => r.state === state));
  const changed = has('changed'), lost = has('lost');
  if (!changed && !lost && !has('unknown')) return null;
  const affected = list.filter((c) => c.state === 'affected').length;
  const what = changed && lost ? 'Sources this answer cites have changed or can no longer be read.'
    : changed ? 'A source this answer cites has changed.'
      : lost ? 'A source this answer cites can no longer be read.'
        : 'A source this answer cites could not be compared with what the answer read.';
  const relied = !changed && !lost ? ''
    : affected === 0 ? ' No conclusion relied on it alone.'
      : ` ${affected} of ${list.length} conclusion${list.length === 1 ? '' : 's'} relied on ${changed && lost ? 'them' : 'it'}.`;
  return { changed, text: `${what}${relied} The answer is kept as given.` };
}
