/**
 * D5506 part 2 (#5506): replays a saved merge-queue window. A snapshot holds the
 * slimmed runs, jobs and PR queue entries of one window; `replay` computes one
 * cohort's queue metrics from it, and `compare` sets two cohorts side by side,
 * says whether they are like for like, and reads D8961's four promotion gates.
 * No clock and no network: the same snapshot always gives the same answer.
 */
import { DEADLINE_SLACK_MIN, OUTCOMES, candidateRows, entriesPerMergedPr, outcomeCounts, percentile,
  queueToMergeFirst, repeatedQueueWork } from './ciScorecard.mjs';
import { REQUIRED } from './requiredChecks.mjs';

export const SCHEMA = 1;
/** What makes two cohorts like for like, and D8961's gate limits. */
export const MATCH = Object.freeze({ minLanded: 30, demandTolerance: 0.25 });
export const GATES = Object.freeze({ runnerWaitP95Min: 3, prWaitWorse: 0.10 });

const minute = 60_000;
const hour = 60 * minute;
const stamp = Date.parse;
const gap = (a, b) => {
  const value = (stamp(b) - stamp(a)) / minute;
  return Number.isFinite(value) && value >= 0 ? value : null;
};
const spread = xs => ({ p50: percentile(xs, 50), p90: percentile(xs, 90), p95: percentile(xs, 95) });
const ran = job => job.conclusion !== 'skipped' && Boolean(job.started_at);
const waitsOf = runs => runs.flatMap(r => (r.jobs || []).filter(ran).map(j => gap(j.created_at, j.started_at))).filter(v => v !== null);

/**
 * The job fields a replay reads. A job GitHub never gave a runner keeps no
 * start time: the API fills one in for a queued or cancelled job, and it would
 * count waiting as running.
 */
export const slimJob = j => ({ name: j.name, status: j.status, conclusion: j.conclusion ?? null, created_at: j.created_at ?? null,
  started_at: Number(j.runner_id) > 0 ? j.started_at ?? null : null, completed_at: j.completed_at ?? null,
  runner_id: Number(j.runner_id) > 0 ? Number(j.runner_id) : null });

/**
 * D5506 part 3: the scorecard times a job only when GitHub names its runner (D10252). A snapshot saved before
 * `slimJob` kept the id says the same thing with `started_at`, which it kept only for a job that had a runner.
 */
const withRunner = run => (Array.isArray(run.jobs)
  ? { ...run, jobs: run.jobs.map(j => ('runner_id' in j ? j : { ...j, runner_id: j.started_at ? 1 : null })) } : run);

/**
 * One run as snapshot rows. `jobs` is the `filter=all` listing: the newest
 * execution of each job name stays on the run, and every older execution goes
 * to a `priorAttempt` row. A job carried unchanged into a later attempt counts once.
 */
export function slimRun(run, jobs = null) {
  const row = { id: run.id, run_attempt: run.run_attempt ?? 1, event: run.event, path: run.path, head_sha: run.head_sha, head_branch: run.head_branch,
    status: run.status, conclusion: run.conclusion ?? null, created_at: run.created_at, updated_at: run.updated_at };
  if (!jobs) return [row];
  const latest = new Map(), older = [];
  for (const job of [...jobs].sort((a, b) => (b.run_attempt ?? 1) - (a.run_attempt ?? 1))) {
    const kept = latest.get(job.name);
    if (!kept) { latest.set(job.name, job); continue; }
    const same = [kept, ...older].some(j => j.name === job.name && j.started_at === job.started_at && j.completed_at === job.completed_at);
    if (!same) older.push(job);
  }
  const rows = [{ ...row, jobs: [...latest.values()].map(slimJob) }];
  if (older.length) rows.push({ ...row, priorAttempt: true, jobs: older.map(slimJob) });
  return rows;
}

function windowOf(snapshot, options) {
  if (snapshot?.schema !== SCHEMA) throw new Error(`Snapshot schema ${snapshot?.schema} is not ${SCHEMA}`);
  const saved = [stamp(snapshot.window?.start), stamp(snapshot.window?.end)];
  const start = options.start ? stamp(options.start) : saved[0];
  const end = options.end ? stamp(options.end) : saved[1];
  if (![...saved, start, end].every(Number.isFinite) || start >= end) throw new Error('The window needs a start before its end');
  if (start < saved[0] || end > saved[1]) throw new Error('The window reaches outside the snapshot');
  return { start, end };
}

/**
 * One cohort: the merge-group candidates first requested in [start, end), and
 * everything that later happened to them. `landed` candidates are PRs merged at
 * that exact SHA, whenever they merged, so the counts and the minutes describe
 * the same candidates.
 */
export function replay(snapshot, options = {}) {
  const { start, end } = windowOf(snapshot, options);
  const saved = snapshot.runs.map(withRunner);
  const deadline = options.deadline ?? snapshot.settings?.deadlineMinutes ?? null;
  const inside = at => stamp(at) >= start && stamp(at) < end;
  const allPrs = snapshot.prs.map(p => ({ ...p, entries: p.allEntries }));
  const rows = candidateRows({ runs: saved, prs: allPrs, deadline }).filter(r => inside(r.requestedAt));
  const shas = new Set(rows.map(r => r.headSha));
  const runs = saved.filter(r => shas.has(r.head_sha));
  const numbers = new Set(rows.map(r => r.pr));
  const prs = allPrs.filter(p => numbers.has(p.number));
  const jobsAt = sha => runs.filter(r => !r.priorAttempt && r.head_sha === sha).flatMap(r => r.jobs || []);
  const healthy = rows.filter(r => r.lastRequired && Object.keys(REQUIRED).every(name => jobsAt(r.headSha).some(j => j.name === name && j.conclusion === 'success')));
  const latency = r => gap(r.requestedAt, r.lastRequired.completedAt);
  const landed = rows.filter(r => r.outcome === 'merged');
  const landedPrs = prs.filter(p => landed.some(r => r.pr === p.number));
  const hours = (end - start) / hour;
  const runnerMinutes = runs.flatMap(r => (r.jobs || []).filter(ran).map(j => gap(j.started_at, j.completed_at) ?? 0)).reduce((a, b) => a + b, 0);
  const work = repeatedQueueWork({ runs, prs });
  // The last candidate of an entry GitHub removed at the deadline, when the evidence for `deadline-expired` is incomplete.
  const last = r => !rows.some(o => o.pr === r.pr && o.queueEnteredAt === r.queueEnteredAt && stamp(o.requestedAt) > stamp(r.requestedAt));
  const possible = rows.filter(r => {
    const elapsed = gap(r.requestedAt, r.queueRemovedAt);
    return deadline && r.outcome === 'missing-evidence' && r.removalEvent === 'removed_from_merge_queue' && last(r)
      && elapsed !== null && elapsed >= deadline && elapsed <= deadline + DEADLINE_SLACK_MIN;
  });
  const entered = prs.flatMap(p => p.allEntries).filter(e => inside(e.start)).length;
  const prRuns = (snapshot.prRuns || []).filter(r => inside(r.created_at));
  const cover = snapshot.coverage || {};
  const problems = [
    ...(cover.incompleteListings || ['every listing: the snapshot records no coverage']).map(f => `incomplete listing: ${f}`),
    cover.unreadJobs ? `${cover.unreadJobs} runs' jobs unread` : '',
    cover.unreadTimelines ? `${cover.unreadTimelines} PR timelines unread` : '',
  ].filter(Boolean);
  return {
    window: { start: new Date(start).toISOString(), end: new Date(end).toISOString(), hours }, observedAt: snapshot.observedAt,
    settings: { ...snapshot.settings, deadlineMinutes: deadline }, problems,
    candidates: rows.length, outcomes: outcomeCounts(rows).counts,
    unsettled: rows.filter(r => r.outcome !== 'merged' && (!r.queueEnteredAt || !r.queueRemovedAt)).length,
    entriesPerHour: entered / hours,
    landed: landed.length, landedPerHour: landed.length / hours,
    requiredLatency: spread(rows.filter(r => r.lastRequired).map(latency)),
    healthyLatency: spread(healthy.map(latency)),
    healthyLate: deadline ? healthy.filter(r => latency(r) > deadline).length : null,
    expired: deadline ? rows.filter(r => r.outcome === 'deadline-expired').length : null,
    possiblyExpired: deadline ? possible.length : null,
    startWait: spread(rows.map(r => gap(r.requestedAt, r.firstRunnerStartedAt)).filter(v => v !== null)),
    runnerWait: spread(waitsOf(runs)),
    lastRequiredWait: spread(rows.map(r => r.lastRequired?.waitMinutes)),
    lastRequiredRuntime: spread(rows.map(r => r.lastRequired?.runtimeMinutes)),
    queueToMerge: { ...queueToMergeFirst(landedPrs), p95: percentile(landedPrs.map(p => gap(p.allEntries[0]?.start, p.mergedAt)), 95) },
    entriesPerLanded: entriesPerMergedPr(landedPrs),
    runnerMinutes, minutesPerLanded: landed.length ? runnerMinutes / landed.length : null,
    landedPerRunnerHour: runnerMinutes ? landed.length * 60 / runnerMinutes : null,
    repeated: { minutes: work.repeated, share: work.value, afterRemoval: work.afterRemoval, rerun: work.rerun, pending: work.pending, unattributed: work.unattributed },
    prWait: spread(waitsOf(prRuns)), prRuns: prRuns.length,
    rows,
  };
}

const weekend = at => [0, 6].includes(new Date(at).getUTCDay());

/** Every way two cohorts can fail to be like for like. `ok: false` on any row means the difference is not evidence about the setting. */
export function matching(before, after) {
  const both = f => [before, after].every(f);
  const ratio = before.entriesPerHour ? after.entriesPerHour / before.entriesPerHour : null;
  return [
    ['Complete evidence', both(c => !c.problems.length), [...before.problems.map(p => `before: ${p}`), ...after.problems.map(p => `after: ${p}`)].join('; ') || 'every listing, job and timeline read'],
    ['Every candidate settled', both(c => c.unsettled === 0), `unsettled ${before.unsettled} and ${after.unsettled}`],
    [`At least ${MATCH.minLanded} landed each`, both(c => c.landed >= MATCH.minLanded), `${before.landed} and ${after.landed}`],
    ['Windows do not overlap', stamp(before.window.end) <= stamp(after.window.start) || stamp(after.window.end) <= stamp(before.window.start), `${before.window.start} and ${after.window.start}`],
    ['Same length and UTC start time', before.window.hours === after.window.hours && before.window.start.slice(11) === after.window.start.slice(11),
      `${before.window.hours} h from ${before.window.start.slice(11, 16)}Z and ${after.window.hours} h from ${after.window.start.slice(11, 16)}Z`],
    ['Both weekday or both weekend starts', weekend(before.window.start) === weekend(after.window.start), [before, after].map(c => (weekend(c.window.start) ? 'weekend' : 'weekday')).join(' and ')],
    [`Queue entries per hour within ${MATCH.demandTolerance * 100}%`, ratio !== null && Math.abs(ratio - 1) <= MATCH.demandTolerance, `${before.entriesPerHour.toFixed(2)} and ${after.entriesPerHour.toFixed(2)}`],
  ].map(([name, ok, detail]) => ({ name, ok, detail }));
}

/** D8961's four promotion gates over the `after` cohort. `held` is null when the evidence cannot answer. */
export function gates(before, after) {
  const known = (value, test) => (value === null || value === undefined ? null : test(value));
  const wait = after.runnerWait.p95.value;
  const [prBefore, prAfter] = [before.prWait.p95.value, after.prWait.p95.value];
  const timeouts = after.expired === null ? null : after.expired > 0 ? false : after.possiblyExpired > 0 ? null : true;
  return [
    ['Landed per hour rises', after.landedPerHour > before.landedPerHour, `${before.landedPerHour.toFixed(2)} to ${after.landedPerHour.toFixed(2)}`],
    ['No timeout removals', timeouts, after.expired === null ? 'deadline unknown' : `${after.expired} confirmed, ${after.possiblyExpired} possible`],
    [`p95 runner wait under ${GATES.runnerWaitP95Min} min`, known(wait, v => v < GATES.runnerWaitP95Min), wait === null ? 'no sample' : `${wait.toFixed(1)} min`],
    [`Pull-request CI wait (p95) at most ${GATES.prWaitWorse * 100}% worse`, prBefore === null || prAfter === null ? null : prAfter <= prBefore * (1 + GATES.prWaitWorse),
      prBefore === null || prAfter === null ? 'no sample' : `${prBefore.toFixed(1)} to ${prAfter.toFixed(1)} min`],
  ].map(([name, held, detail]) => ({ name, held, detail }));
}

export function compare(before, after) {
  const match = matching(before, after);
  const gate = gates(before, after);
  const verdict = match.some(m => !m.ok) ? 'not like for like'
    : gate.some(g => g.held === false) ? 'a gate failed' : gate.some(g => g.held === null) ? 'a gate could not be read' : 'all four gates held';
  return { match, gates: gate, verdict };
}

const num = (value, digits = 1) => (value === null || value === undefined ? 'n/a' : value.toFixed(digits));
const trio = s => `${num(s.p50.value)} / ${num(s.p90.value)} / ${num(s.p95.value)} (n=${s.p95.n})`;
const METRICS = [
  ['Queue settings (entries / deadline min)', c => `${c.settings.entries ?? 'unknown'} / ${c.settings.deadlineMinutes ?? 'unknown'} (${c.settings.source ?? 'source not recorded'})`],
  ['Candidates', c => `${c.candidates}; ${OUTCOMES.map(k => `${k} ${c.outcomes[k]}`).join(', ')}; unsettled ${c.unsettled}`],
  ['Queue entries per hour', c => num(c.entriesPerHour, 2)],
  ['Landed candidates; per hour', c => `${c.landed}; ${num(c.landedPerHour, 2)}`],
  ['Request to last required result (min)', c => trio(c.requiredLatency)],
  ['... all required checks passed (min)', c => `${trio(c.healthyLatency)}; past the deadline ${c.healthyLate ?? 'n/a'}`],
  ['Removed at the deadline', c => (c.expired === null ? 'n/a' : `${c.expired} confirmed, ${c.possiblyExpired} possible`)],
  ['Request to first runner (min)', c => trio(c.startWait)],
  ['Runner wait, every queue job (min)', c => trio(c.runnerWait)],
  ['Last required check: runner wait (min)', c => trio(c.lastRequiredWait)],
  ['Last required check: run time (min)', c => trio(c.lastRequiredRuntime)],
  ['First entry to merge, landed PRs (min)', c => trio(c.queueToMerge)],
  ['Entries per landed PR', c => `${num(c.entriesPerLanded.p50.value)} p50, ${num(c.entriesPerLanded.p90.value)} p90; landed on the first entry ${num(c.entriesPerLanded.firstEntry.value === null ? null : c.entriesPerLanded.firstEntry.value * 100)}%`],
  ['Queue runner minutes; per landed', c => `${num(c.runnerMinutes, 0)}; ${num(c.minutesPerLanded)}`],
  ['Landed per queue runner-hour', c => num(c.landedPerRunnerHour, 2)],
  ['Repeated queue minutes', c => `${num(c.repeated.minutes, 0)} (${num(c.repeated.share === null ? null : c.repeated.share * 100)}%); after removal ${num(c.repeated.afterRemoval, 0)}, re-runs ${num(c.repeated.rerun, 0)}, unattributed ${num(c.repeated.unattributed, 0)}`],
  ['Pull-request CI runner wait (min)', c => `${trio(c.prWait)}, ${c.prRuns} runs sampled`],
];

const heading = c => `${c.window.start} to ${c.window.end}`;
export function renderCohort(c) {
  return ['## Merge-queue replay', '', `Window: ${heading(c)}, observed ${c.observedAt}. Ranges are p50 / p90 / p95.`,
    c.problems.length ? `Coverage gaps: ${c.problems.join('; ')}.` : 'Coverage: every listing, job and timeline was read.', '',
    '| Measure | Value |', '| --- | --- |', ...METRICS.map(([name, f]) => `| ${name} | ${f(c)} |`)].join('\n');
}

export function renderComparison(before, after, result = compare(before, after)) {
  const word = v => (v === null ? 'not readable' : v ? 'yes' : 'no');
  return ['## Merge-queue replay: before and after', '', `**Result: ${result.verdict}.** This is evidence for the owner's decision, not a decision.`, '',
    `Before: ${heading(before)}. After: ${heading(after)}. Ranges are p50 / p90 / p95.`, '',
    '| Measure | Before | After |', '| --- | --- | --- |', ...METRICS.map(([name, f]) => `| ${name} | ${f(before)} | ${f(after)} |`), '',
    '| Like for like? | Holds | Detail |', '| --- | --- | --- |', ...result.match.map(m => `| ${m.name} | ${word(m.ok)} | ${m.detail} |`), '',
    '| D8961 promotion gate | Holds | Detail |', '| --- | --- | --- |', ...result.gates.map(g => `| ${g.name} | ${word(g.held)} | ${g.detail} |`)].join('\n');
}
