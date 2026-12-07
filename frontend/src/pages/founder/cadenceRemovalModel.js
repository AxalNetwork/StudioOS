/**
 * D4846-p3 (#9088): what retiring or deleting a ritual, or deleting one review, takes away and how the figures move.
 *
 * Every number here comes from the cadence read the page already holds (`GET /founder/cadence/:projectId`): the
 * stats are the Worker's aggregates over every review, and the per-ritual counts are read from the returned archive.
 * The archive is the newest 500 reviews (`founder_cadence.ts`, `LIMIT 500`), so when the Worker counts more reviews
 * than it returned, a ritual's count is a floor and says so ("at least n"); the figures after a delete are then left
 * Not recorded rather than guessed.
 *
 * Eadwyn's proposals are rules over those same counts, with no model run (owner's rail decision of 29 Nov): a ritual
 * with reviews is proposed for retirement instead of deletion, and a Missed review for marking Done instead.
 */

const active = (r) => Number(r?.active ?? 1) === 1;
export const isActive = active;

/** Adherence as the Worker computes it: done over done + missed, rounded; null when nothing is decided. */
export function adherence(done, missed) {
  const d = Number(done) || 0;
  const m = Number(missed) || 0;
  return d + m > 0 ? Math.round((d / (d + m)) * 100) : null;
}

/** True when the returned archive is a page of a longer one, so counts read from it are floors. */
export function archiveTruncated(stats, runs) {
  const total = Number(stats?.runs_recorded);
  return Number.isFinite(total) && total > (Array.isArray(runs) ? runs.length : 0);
}

/** One ritual's reviews in the returned archive, split by state. */
export function ritualReviews(runs, ritualId) {
  const mine = (Array.isArray(runs) ? runs : []).filter((r) => Number(r?.ritual_id) === Number(ritualId));
  return {
    count: mine.length,
    done: mine.filter((r) => r.state === 'done').length,
    missed: mine.filter((r) => r.state === 'missed').length,
  };
}

/** "6 reviews", or "at least 6 reviews" when the archive the page holds is not the whole of it. */
export function reviewCountWords(count, truncated) {
  const n = `${count} ${count === 1 ? 'review' : 'reviews'}`;
  return truncated ? `at least ${n}` : n;
}

/**
 * The before → after of the two figures a removal moves, or null for "after" when it cannot be known exactly.
 * `removed` is `{ count, done, missed }`.
 */
export function figuresAfter(stats, removed, truncated) {
  const before = {
    reviews: Number.isFinite(Number(stats?.runs_recorded)) ? Number(stats.runs_recorded) : null,
    adherence: stats?.adherence_pct ?? null,
  };
  if (truncated || before.reviews == null) return { before, after: { reviews: null, adherence: null } };
  const done = (Number(stats?.done) || 0) - removed.done;
  const missed = (Number(stats?.missed) || 0) - removed.missed;
  return { before, after: { reviews: before.reviews - removed.count, adherence: adherence(done, missed) } };
}

/** "20 → 6", "80% → 83%", with Not recorded where a side is unknown. */
export function moveWords(from, to, unit = '') {
  const side = (v) => (v == null ? 'Not recorded' : `${v}${unit}`);
  return `${side(from)} → ${side(to)}`;
}

/** Eadwyn's proposal for a ritual's delete confirm: retire instead, when it has reviews to keep. */
export function ritualProposal(ritual, reviews) {
  if (!ritual || !reviews?.count || !active(ritual)) return null;
  return {
    uid: `retire-${ritual.id}`,
    kind: 'retire',
    status: 'proposed',
    eyebrow: 'Eadwyn proposes',
    source: 'From the counts on this page · no model run',
    text: `Retire instead. ${ritual.name || 'This ritual'} stops taking reviews, and its ${reviews.count === 1 ? 'review stays' : `${reviews.count} reviews stay`} in the archive and the figures.`,
  };
}

/** Eadwyn's proposal for a Missed review's delete confirm: mark it Done instead. */
export function runProposal(run) {
  if (!run || run.state !== 'missed') return null;
  return {
    uid: `done-${run.id}`,
    kind: 'mark_done',
    status: 'proposed',
    eyebrow: 'Eadwyn proposes',
    source: 'From the counts on this page · no model run',
    text: 'Mark it Done instead. If the review did happen, keeping it as Done keeps the archive true; deleting it removes it from the figures.',
  };
}

/** The words for a failed write: the Worker's refusals by status, never a bare "Error". */
export function removalError(cause, what) {
  const s = Number(cause?.status);
  if (s === 401) return 'You are signed out. Sign in again, then try once more.';
  if (s === 403) return `You can’t ${what}: only the venture’s founder or an Admin can.`;
  if (s === 404) return 'It was already removed. The page has been read again.';
  if (s === 400) return 'That record could not be addressed. Read the page again and retry.';
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} failed. Nothing was removed; you can try again.`;
}
