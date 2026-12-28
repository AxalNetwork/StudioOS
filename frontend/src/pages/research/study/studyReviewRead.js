/**
 * D7736 (#7736, canvas D7703-p4 RST-27) — what the reviewer's list and page say, read from `researchStudyReviews.js`
 * (D7728). Pure, so the pages and their test read the same words.
 *
 * The Worker answers one 404 for every reason a version cannot be opened, so this module has one `refused` state and
 * knows no reason. Any other failure is `unavailable`, never an empty list and never a refusal.
 */
import { takenDate, verdictWords } from './studyReportRead.js';

/** The Worker's limit (`REVIEW_NOTE_MAX`), counted as it counts: after the ends are trimmed. */
export const NOTE_MAX = 2000;
export const noteLength = (note) => String(note ?? '').trim().length;

/** "Named by [name] on [date]", with whichever of the two is not recorded said or left out. */
export const byLine = (verb, name, at) => [name ? `${verb} by ${name}` : verb, takenDate(at) ? `on ${takenDate(at)}` : '· date not recorded'].join(' ');

/** The versions shared with the reader, in the Worker's order (newest first). */
export function sharedView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok' || !Array.isArray(read.value?.reviews)) return { state: 'unavailable' };
  const rows = read.value.reviews.map((r) => ({
    share: r.share, title: r.study_title, version: r.version,
    taken: takenDate(r.taken_at) ? `taken on ${takenDate(r.taken_at)}` : 'date taken not recorded',
    named: byLine('Named', r.named_by, r.named_at),
    verdict: r.my_verdict?.verdict ?? null,
    verdictLine: r.my_verdict ? [`Your verdict: ${verdictWords(r.my_verdict.verdict)}`, takenDate(r.my_verdict.recorded_at) ? `on ${takenDate(r.my_verdict.recorded_at)}` : ''].filter(Boolean).join(' ') : 'No verdict yet',
  }));
  return { state: rows.length ? 'value' : 'none', rows };
}

export const isRefused = (error) => error?.status === 404 || error?.code === 'review_not_found';

/** One version as the reader may see it today: loading, the one refusal, unavailable, or the version and their verdicts. */
export function reviewView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') return { state: isRefused(read.error) ? 'refused' : 'unavailable' };
  const v = read.value;
  if (!v || !Number.isFinite(v.version) || !v.parts || typeof v.parts !== 'object' || !Array.isArray(v.verdicts)) return { state: 'unavailable' };
  return {
    state: 'value', title: v.study_title, version: v.version, later: v.later_version_exists === true, canRecord: v.can_record === true,
    taken: byLine('Taken', v.taken_by, v.taken_at), named: byLine('Named', v.named_by, v.named_at),
    // The later-version line is the page's own (RST-27B), so the shared renderer is not asked to say it again.
    report: { status: 'ok', value: { ...v, later_version_exists: false } },
    verdicts: v.verdicts.map((r, i) => ({ uid: r.uid, verdict: r.verdict, words: verdictWords(r.verdict), note: r.note ?? null,
      date: takenDate(r.recorded_at) ?? 'Date not recorded', earlier: i > 0 })),
  };
}

/** The verdict just sent, if a later read holds it: same word and note, under an id not seen before it was sent. */
export function sentVerdict(verdicts, before, verdict, note) {
  return (verdicts ?? []).find((r) => !before.has(r.uid) && r.verdict === verdict && (r.note ?? null) === (note ?? null)) ?? null;
}
