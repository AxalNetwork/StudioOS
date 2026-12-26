// D10636 part 4 (#10636, BWR-01): which work is this week's, and what it reads as. Plain functions for Build › This week.

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const round = (n) => Math.round(n * 1000) / 1000;

/** The week holding `now`, Monday to Sunday in UTC: the Worker's own week for workload and commitments. */
export function weekOf(now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  return { start: iso(start), end: iso(start + 6 * DAY) };
}

/** The day an item is planned for: its time block, else its due date, as the workload reads it. Null when neither is set. */
export const plannedDay = (c) => (c?.scheduled?.start || c?.due || '').slice(0, 10) || null;

export const STATUS = {
  done: { word: 'Done', glyph: '✓' }, in_review: { word: 'In review', glyph: '◑' }, blocked: { word: 'Blocked', glyph: '⊣' },
  in_progress: { word: 'Unfinished · in progress', glyph: '↦' }, not_started: { word: 'Unfinished · not started', glyph: '↦' },
  stopped: { word: 'Stopped', glyph: '⊘' }, duplicate: { word: 'Closed as a duplicate', glyph: '⊘' },
};
export function statusOf(c) {
  if (c.state === 'closed') return c.close_reason === 'completed' ? 'done' : c.close_reason === 'duplicate' ? 'duplicate' : 'stopped';
  if (c.blocked) return 'blocked';
  return c.column === 'in_review' || c.column === 'in_progress' ? c.column : 'not_started';
}
export const isUnfinished = (status) => status === 'in_progress' || status === 'not_started';

/** This week's items, and the open ones whose day has passed: those are named, never counted as planned this week. */
export function planOf(items, week) {
  const rows = (items || []).map((card) => ({ card, day: plannedDay(card), status: statusOf(card) })).filter((r) => r.day);
  const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
  return {
    planned: rows.filter((r) => r.day >= week.start && r.day <= week.end).sort(byDay),
    earlier: rows.filter((r) => r.day < week.start && r.card.state !== 'closed').sort(byDay),
  };
}

/** "Planned 7 · done 1 · …": the parts always add up to the first number. */
export function countWords(planned) {
  const n = (...keys) => planned.filter((r) => keys.includes(r.status)).length;
  const duplicates = n('duplicate');
  return [`Planned ${planned.length}`, `done ${n('done')}`, `in review ${n('in_review')}`, `blocked ${n('blocked')}`, `unfinished ${n('in_progress', 'not_started')}`, `stopped ${n('stopped')}`,
    ...(duplicates ? [`duplicate ${duplicates}`] : [])].join(' · ');
}

const names = (list) => list.map((b) => `“${b.title}”`).join(', ');
/** Only blockers that are not finished: the board leaves a completed one out. */
export function blockerWords(c) {
  if (c.state === 'closed') return null;
  if (c.blockers?.length) return `Waits on ${names(c.blockers)}`;
  return c.blocked ? 'Blocked. Open it to see why.' : null;
}

/** The delivery an item has on record. A build is not linked to an item, so only a review can be shown. */
export function deliveryWords(c) {
  if (c.review_state === 'approved') return 'Approved in review';
  if (c.review_state === 'changes_requested') return 'Changes requested in review';
  return null;
}

/** The AI agents on an item: the one it is assigned to, and the one that drafted it. */
export function agentWords(c) {
  const out = [];
  if (c.assignee?.kind === 'agent') out.push(c.assignee.name || 'An AI agent');
  if (c.drafted_by && c.drafted_by.uid !== c.assignee?.uid) out.push(`${c.drafted_by.name || 'An AI agent'} (drafted it)`);
  return out.join(', ') || null;
}

const points = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;
export const estimateWords = (c) => (c.estimate_points == null ? null : points(c.estimate_points));

/**
 * People's open work this week against the weekly capacity each has recorded, in points. The total has a capacity only
 * when everyone on it has one: a part of the capacity beside all of the work would read as over-allocated.
 */
export function capacityOf(workload) {
  const people = (workload?.people || []).map((p) => {
    const w = p.weeks?.[0] || {};
    return { uid: p.person?.uid, name: p.person?.name || 'Someone', planned: w.estimate_points ?? 0, unestimated: w.unestimated || 0,
      capacity: p.capacity?.available ? p.capacity.value : null, over: w.over_capacity === true };
  });
  const known = people.filter((p) => p.capacity != null);
  return { people, over: people.filter((p) => p.over), recorded: known.length,
    planned: round(people.reduce((n, p) => n + p.planned, 0)), unestimated: people.reduce((n, p) => n + p.unestimated, 0),
    capacity: people.length && known.length === people.length ? round(known.reduce((n, p) => n + p.capacity, 0)) : null };
}
export function personCapacityWords(p) {
  const left = p.unestimated ? `, ${p.unestimated} not estimated` : '';
  return `${p.name}: ${p.planned} planned${p.capacity == null ? ', capacity not recorded' : ` of ${p.capacity}`}${left}`;
}
export const overWords = (over) => over.map((p) => `${p.name} has ${points(p.planned)} planned against ${p.capacity}`).join('; ');

/** The open milestone chosen, else the open one due first (the Worker's order). */
export function milestoneShown(milestones, chosen) {
  const open = (milestones || []).filter((m) => m.state === 'open');
  return { open, shown: open.find((m) => m.uid === chosen) || open[0] || null };
}

/** This week's releases, the last one before it, and how many carry no publish date. The Worker sends the newest first. */
export function releasesOf(source, week) {
  const dated = (source?.items || []).map((x) => ({ ...x, day: (x.detail?.published_at || '').slice(0, 10) })), all = dated.filter((x) => x.day);
  const inWeek = all.filter((x) => x.day >= week.start && x.day <= week.end), before = all.filter((x) => x.day < week.start);
  // The read is cut at its newest records. When all of them are from this week or later, more of this week's may be behind the cut.
  const cut = source?.more && !before.length && dated.length === all.length;
  return { week: inWeek, last: before[0] || null, undated: dated.length - all.length, count: `${cut ? 'At least ' : ''}${inWeek.length} ${inWeek.length === 1 ? 'release' : 'releases'}` };
}
