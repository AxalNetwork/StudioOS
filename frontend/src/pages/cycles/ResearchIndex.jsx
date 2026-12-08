/**
 * D6000 (#6000, V3): the Customer research index's labelled counts and its
 * filter chips, above the interview table. Every count names who it counts
 * and over which days; a value the read did not send is Not recorded, and a
 * table the Worker could not read is Unreadable with Retry, never zero.
 * Needs review, Booked and Failed set the table's own filter, so the whole
 * venture's review queue is one press from the page.
 */
import { Unreadable, Unrecorded } from '../../ui/Honesty';
import { cellView } from './cycleModel';

const TILE = 'rounded-lg border border-axal-hairline bg-white px-3 py-2.5 dark:border-gray-800 dark:bg-gray-950';
const CHIP = 'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold lg:min-h-0 lg:py-1';
const ON = 'border-axal-lavender-edge bg-axal-lavender text-axal-violet-deep dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300';
const OFF = 'border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';

const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-05` as "5 Dec 2026"; anything else is null. */
export function dayLabel(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}

/** A window as "1 Dec 2026 – 5 Dec 2026", or null when either end is missing. */
export function windowLabel(w) {
  const from = dayLabel(w?.from), to = dayLabel(w?.to);
  return from && to ? `${from} – ${to}` : null;
}

/**
 * The four tiles, from the read's `parts.stats`. Each is `{ label, value, note }`;
 * `value` is null when the read did not send it (Not recorded).
 */
export function researchTiles(stats = {}) {
  const undated = isCount(stats.held_undated) && stats.held_undated > 0
    ? ` · ${stats.held_undated} held with no date ${stats.held_undated === 1 ? 'is' : 'are'} in neither window` : '';
  const month = stats.held_this_month, last30 = stats.held_last_30d, seg = stats.segment;
  return [
    { key: 'month', label: 'Interviews held this month', value: isCount(month?.value) ? month.value : null,
      note: windowLabel(month) ? `Held interviews, ${windowLabel(month)}${undated}` : null },
    { key: 'last30', label: 'Held in the previous 30 days', value: isCount(last30?.value) ? last30.value : null,
      note: windowLabel(last30) ? `Held interviews, ${windowLabel(last30)}` : null },
    { key: 'review', label: 'Awaiting your review', value: isCount(stats.awaiting_review) ? stats.awaiting_review : null,
      note: 'Interviews whose latest session has a transcript ready, all time' },
    { key: 'segment', label: 'Assigned to a segment', value: isCount(seg?.assigned) && isCount(seg?.held) ? `${seg.assigned} of ${seg.held}` : null,
      note: 'Held interviews, all time' },
  ];
}

/** The chips: All, then the three queues the read counts. A count the read did not send is left off its chip. */
export function researchChips(stats = {}, filter = {}) {
  const on = (key, value) => filter?.[key] === value;
  const queue = !filter?.review && !filter?.stage;
  return [
    { key: 'all', label: 'All', count: null, active: queue, patch: { review: '', stage: '' } },
    { key: 'needs_review', label: 'Needs review', count: isCount(stats.awaiting_review) ? stats.awaiting_review : null, active: on('review', 'needs_review'), patch: { review: 'needs_review', stage: '' } },
    { key: 'booked', label: 'Booked', count: isCount(stats.booked) ? stats.booked : null, active: on('stage', 'booked') && !filter?.review, patch: { review: '', stage: 'booked' } },
    { key: 'failed', label: 'Failed', count: isCount(stats.failed) ? stats.failed : null, active: on('review', 'failed'), patch: { review: 'failed', stage: '' } },
  ];
}

const PILL_TONE = { ok: 'ok', warn: 'warn', bad: 'danger', grey: 'neutral' };

/**
 * VA03m: an interview on a phone. The person, then the company and the date,
 * and one pill: Needs review when it waits for the founder, else the session's
 * state. A failed row's Retry takes the tap (`PhoneModulePage`, `primary`).
 */
export function researchPhoneRow(_cols, row) {
  const c = row?.cells || {};
  const person = cellView(c.interviewee);
  const review = cellView(c.review);
  const state = cellView(c.state);
  const pill = review.text === 'Needs review' ? { label: review.text, tone: 'warn' }
    : state.nr ? undefined : { label: state.text, tone: row?.state === 'failed' ? 'danger' : PILL_TONE[review.tone] || 'neutral' };
  return {
    title: person.text,
    description: [c.company ? cellView(c.company).text : null, c.date ? cellView(c.date).text : null].filter(Boolean).join(' · ') || undefined,
    pill,
  };
}

export default function ResearchIndex({ module, query = {}, onQuery, reload }) {
  const records = module?.records;
  if (records?.state === 'unreadable') {
    return (
      <section className="flex flex-col gap-2" data-testid="research-index" data-state="unreadable">
        <Unreadable what="The interview counts" claim="This is not a claim that there are none." onRetry={reload} />
      </section>
    );
  }
  const stats = module?.parts?.stats || {};
  const tiles = researchTiles(stats);
  const chips = researchChips(stats, query.filter || {});
  const set = (patch) => onQuery?.({ ...query, page: 1, filter: { ...(query.filter || {}), ...patch } });
  return (
    <section className="flex flex-col gap-3" data-testid="research-index">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.key} className={TILE} data-testid="research-index-count" data-key={t.key}>
            <div className="text-[11px] font-semibold text-axal-muted dark:text-gray-400">{t.label}</div>
            {t.value == null
              ? <div className="mt-1.5"><Unrecorded /></div>
              : <div className={`mt-1 text-[20px] font-extrabold tabular-nums tracking-tight ${t.key === 'review' && t.value > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-axal-ink dark:text-gray-100'}`}>{t.value}</div>}
            {t.note && <div className="mt-1 text-[10.5px] leading-snug text-axal-faint dark:text-gray-500">{t.note}</div>}
          </div>
        ))}
      </div>
      {typeof onQuery === 'function' && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show interviews">
          {chips.map((c) => (
            <button key={c.key} type="button" aria-pressed={c.active} onClick={() => set(c.patch)} className={`${CHIP} ${c.active ? ON : OFF}`} data-testid="research-index-chip" data-key={c.key}>
              {c.label}{c.count != null && <span className="tabular-nums text-axal-muted dark:text-gray-400">{c.count}</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
