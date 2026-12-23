/**
 * D10497 (#10497): the delivery measures of a window, from its classified release records. Pure.
 *
 * It answers how often changes reached production traffic, how long they took, how often a release failed or was
 * taken back, and what is still waiting on `main`. Many green deploy runs with one publication are one deployment.
 *
 * A measure with an empty denominator, or whose inputs could not all be read, is the string `unavailable`, never 0
 * and never 100%. A count of 0 means every run was read and there was none. A candidate that was superseded, failed
 * admission or stopped before it published is in `candidates` only. Definitions:
 * `documentation/architecture/decisions/D10497.md`.
 */
import { DEPLOY_JOB, OUTCOMES, REQUIRED_FOLLOW_UPS, publishedAt, runPublished } from './releaseRecord.mjs';
import { markerName } from './releaseRollback.mjs';
import { INTERVALS, UNAVAILABLE, distribution, releaseTimings, scheduledSmokeAge, servesPublished } from './releaseTimings.mjs';

export const MIGRATE_STEP = 'Apply pending D1 migrations';

const time = (value) => (typeof value === 'string' && value ? Date.parse(value) : NaN);

/**
 * When the deploy job's log shows the first D1 write: ms, null when the runner said it had nothing to write, or
 * `unavailable`. The migration step's own start is not it: the runner reads the ledger for some seconds first.
 */
export function firstD1Write(log) {
  const text = String(log ?? '');
  const write = /^(\S+Z) \[migrate-d1\] {3}applying \S+ \.\.\.\s*$/m.exec(text);
  if (write) return Number.isFinite(time(write[1])) ? time(write[1]) : UNAVAILABLE;
  return /\[migrate-d1\] ✓ Nothing to do/.test(text) ? null : UNAVAILABLE;
}

/**
 * One run as the scorecard reads it. `record` is its `releaseRecord`; `jobs`, `artifacts` and `deployLog` (the log of
 * the job that published) are null when unread; `approvedAt`, `smokeRuns` and `now` are `releaseTimings`' inputs.
 */
export function releaseEntry({ run, record, jobs, artifacts = null, deployLog = null, approvedAt = null, smokeRuns = null, now }) {
  const base = { runId: run.id, sha: record.candidate, createdAt: time(run.created_at), record, timings: releaseTimings({ run, jobs, approvedAt, smokeRuns, now }) };
  if (!Array.isArray(jobs) || !record.candidate) return { ...base, unread: true, publications: [], rolledBack: null, failedWrites: [], writeToPublish: UNAVAILABLE };
  const publications = [...new Set(jobs.filter((job) => runPublished([job])).map((job) => time(publishedAt([job]))))].sort((a, b) => a - b);
  const failedWrites = jobs.filter((job) => job?.name === DEPLOY_JOB).flatMap((job) => (job.steps ?? [])
    .filter((step) => step?.name === MIGRATE_STEP && step.conclusion && !['success', 'skipped'].includes(step.conclusion))
    .map((step) => time(step.completed_at ?? job.completed_at)));
  const write = publications.length ? firstD1Write(deployLog) : null;
  return {
    ...base,
    unread: ![...publications, ...failedWrites, base.createdAt].every(Number.isFinite),
    publications,
    // The marker `automatic rollback decision` leaves on the run when it took the release off production.
    rolledBack: !publications.length ? false : Array.isArray(artifacts) ? artifacts.some((row) => row?.name === markerName(record.candidate)) : null,
    failedWrites: [...new Set(failedWrites)],
    writeToPublish: Number.isFinite(write) ? publications.at(-1) - write : write,
  };
}

/**
 * Every publication in time order with the commit production served before it (`from`, null when not known), and the
 * commit it serves after the last (`serving`). An automatic rollback puts the commit before it back.
 */
export function publicationHistory(releases) {
  const steps = releases.flatMap((release) => release.publications.map((at, i, all) => ({ at, sha: release.sha, release, last: i === all.length - 1 })))
    .sort((a, b) => a.at - b.at);
  let serving = null;
  for (const step of steps) {
    step.from = serving;
    step.takenBack = step.last && step.release.rolledBack === true;
    serving = step.takenBack ? step.from : step.sha;
  }
  return { steps, serving };
}

export const rangeKey = (from, to) => `${from}...${to}`;

/** The commit ranges `releaseScorecard` needs for this window: `[[from, to]]`, each once. */
export function rangesNeeded({ window, releases, tip }) {
  const { steps, serving } = publicationHistory(releases);
  const pairs = steps.filter((step) => step.at >= window.from && step.at <= window.to).map((step) => [step.from, step.sha]);
  if (tip) pairs.push([serving, tip]);
  return [...new Map(pairs.filter(([from, to]) => from && from !== to).map((pair) => [rangeKey(...pair), pair])).values()];
}

/** What one publication was: `deployment`, `repeat`, `rollback`, or null when the commit range does not say. */
function kindOf(step, earlier, ranges) {
  if (!step.from) return null;
  if (step.from === step.sha) return 'repeat';
  const status = ranges[rangeKey(step.from, step.sha)]?.status;
  if (status === 'behind') return 'rollback';
  if (status !== 'ahead') return null;
  return earlier.some((other) => other.sha === step.sha) ? 'repeat' : 'deployment';
}

/** The changes the window's deployments shipped, and how long each took from landing on `main` to verified serving. */
function deliveredChanges(steps, ranges) {
  const shipped = new Set();
  const leads = new Map();
  let awaiting = new Map();
  for (const step of steps) {
    const commits = step.kind === 'deployment' || step.kind === 'repeat' ? ranges[rangeKey(step.from, step.sha)]?.commits ?? [] : [];
    if (step.kind === 'deployment') for (const { sha } of commits) shipped.add(sha);
    // Taken back, by hand or automatically: what it carried is served again only by a later release.
    if (step.kind === 'rollback') awaiting = new Map();
    if (step.takenBack) continue;
    for (const { sha, landedAt } of commits) if (shipped.has(sha) && !leads.has(sha)) awaiting.set(sha, landedAt);
    const smoke = step.release.record.followUps.smoke;
    if (!step.last || !servesPublished(smoke)) continue;
    for (const [sha, landedAt] of awaiting) leads.set(sha, Number.isFinite(landedAt) ? time(smoke.completedAt) - landedAt : UNAVAILABLE);
    awaiting = new Map();
  }
  return { shipped: shipped.size, lead: distribution([...leads.values()], [50, 90]), notVerified: shipped.size - leads.size };
}

/** Of the window's deployments, those whose required check failed or that were rolled back. One no check judged is `undecided`. */
function changeFailures(steps) {
  const deployed = steps.filter((step) => step.kind === 'deployment');
  const verdicts = deployed.map(({ sha }) => {
    const own = steps.filter((step) => step.sha === sha);
    const failed = own.some((step) => step.takenBack || REQUIRED_FOLLOW_UPS.some((key) => step.release.record.followUps[key].status === 'failed'))
      || steps.some((step) => step.kind === 'rollback' && step.from === sha);
    return failed ? 'failed' : own.some((step) => servesPublished(step.release.record.followUps.smoke)) ? 'passed' : 'undecided';
  });
  const count = (verdict) => verdicts.filter((value) => value === verdict).length;
  const of = verdicts.length - count('undecided');
  return { rate: of ? { share: count('failed') / of, failed: count('failed'), of } : UNAVAILABLE, undecided: count('undecided') };
}

/** Commits on `main` that production does not serve, and how long ago the oldest landed. */
function unshippedChanges({ serving, tip, ranges, now }) {
  if (!serving || !tip) return UNAVAILABLE;
  if (serving === tip) return { count: 0, oldestAge: UNAVAILABLE };
  const range = ranges[rangeKey(serving, tip)];
  if (range?.status !== 'ahead') return UNAVAILABLE;
  const landed = range.commits[0]?.landedAt;
  return { count: range.commits.length, oldestAge: Number.isFinite(landed) ? now - landed : UNAVAILABLE };
}

/**
 * The scorecard of `window` (`{ from, to }` in ms; `to` is the time of the read).
 *
 * `releases` holds a `releaseEntry` for every run of the deploy workflow created in the window, and for the older ones
 * back to the last that published before it; null when the listing could not be read. `complete` is false when that
 * older publication was not reached. `ranges` maps `rangeKey` to `{ status, commits: [{ sha, landedAt }] }`, oldest
 * first, or null when unread. `tip` is the commit at the top of `main`; `smokeRuns` as in `releaseTimings`.
 */
export function releaseScorecard({ window, releases, complete = true, ranges = {}, tip = null, smokeRuns = null }) {
  const inWindow = (at) => at >= window.from && at <= window.to;
  const listed = Array.isArray(releases);
  const jobsRead = listed && complete && releases.every((release) => !release.unread);
  const historyRead = jobsRead && releases.every((release) => release.rolledBack !== null);
  const own = listed ? releases.filter((release) => inWindow(release.createdAt) || release.publications.some(inWindow)) : [];
  const shippedRuns = own.filter((release) => inWindow(release.publications.at(-1)));

  const history = historyRead ? publicationHistory(releases) : { steps: [], serving: null };
  const steps = history.steps.map((step, i) => ({ ...step, kind: kindOf(step, history.steps.slice(0, i), ranges) })).filter((step) => inWindow(step.at));
  const known = historyRead && steps.every((step) => step.kind !== null);
  const count = (test) => (known ? steps.filter(test).length : UNAVAILABLE);
  const changes = known ? deliveredChanges(steps, ranges) : { shipped: UNAVAILABLE, lead: UNAVAILABLE, notVerified: UNAVAILABLE };
  const failures = known ? changeFailures(steps) : { rate: UNAVAILABLE, undecided: UNAVAILABLE };
  const confirmed = shippedRuns.filter((release) => servesPublished(release.record.followUps.smoke)).length;
  const candidates = own.filter((release) => inWindow(release.createdAt));
  const timed = (key) => (jobsRead ? distribution(own.map((release) => release.timings[key])) : UNAVAILABLE);

  return {
    schema: 1,
    window: { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() },
    candidates: listed ? { total: candidates.length, ...Object.fromEntries([...OUTCOMES, null].map((outcome) => [outcome ?? 'not_classified', candidates.filter((release) => release.record.outcome === outcome).length])) } : UNAVAILABLE,
    deployments: count((step) => step.kind === 'deployment'),
    changesShipped: changes.shipped,
    leadTime: changes.lead,
    changesNotVerified: changes.notVerified,
    changeFailureRate: failures.rate,
    deploymentsUndecided: failures.undecided,
    rollbacks: known ? steps.filter((step) => step.kind === 'rollback').length + steps.filter((step) => step.takenBack).length : UNAVAILABLE,
    repeatDeployments: count((step) => step.kind === 'repeat'),
    failedD1Writes: jobsRead ? releases.flatMap((release) => release.failedWrites).filter(inWindow).length : UNAVAILABLE,
    firstWriteToPublish: jobsRead ? distribution(shippedRuns.map((release) => release.writeToPublish)) : UNAVAILABLE,
    hostsConfirmed: jobsRead && shippedRuns.length ? { share: confirmed / shippedRuns.length, confirmed, of: shippedRuns.length } : UNAVAILABLE,
    unshipped: unshippedChanges({ serving: history.serving, tip, ranges, now: window.to }),
    timings: { approvalWait: timed('approvalWait'), ...Object.fromEntries(INTERVALS.map((key) => [key, timed(key)])) },
    approvedWithoutRunner: jobsRead && own.every((release) => release.timings.publisher !== 'unknown')
      ? own.filter((release) => release.timings.publisher === 'approved_no_runner').length : UNAVAILABLE,
    scheduledSmokeAgeNow: scheduledSmokeAge(smokeRuns, window.to),
  };
}

const span = (ms) => (ms === UNAVAILABLE ? ms : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const shares = (row, key) => (row === UNAVAILABLE ? row : `${(row.share * 100).toFixed(0)}% (${row[key]} of ${row.of})`);
const spread = (row, points) => (row === UNAVAILABLE ? row : `${points.map((p) => `${p} ${span(row[p])}`).join(', ')} (n=${row.n})`);

/** The scorecard as Markdown. Every value is a number, a time, `unavailable` or one of the record's own words. */
export function scorecardMarkdown(card) {
  const outcomes = card.candidates === UNAVAILABLE ? UNAVAILABLE
    : `${card.candidates.total}: ${Object.entries(card.candidates).filter(([key, n]) => key !== 'total' && n).map(([key, n]) => `${key} ${n}`).join(', ') || 'none'}`;
  const rows = [
    ['Deployments', card.deployments],
    ['Changes that reached traffic', card.changesShipped],
    ['Lead time, landing on main to verified serving', spread(card.leadTime, ['p50', 'p90'])],
    ['Changes shipped, serving not verified', card.changesNotVerified],
    ['Change failure rate', shares(card.changeFailureRate, 'failed')],
    ['Deployments no check judged', card.deploymentsUndecided],
    ['Rollbacks', card.rollbacks],
    ['Repeat deployments of the same commit', card.repeatDeployments],
    ['Failed D1 writes (incidents)', card.failedD1Writes],
    ['First D1 write to publication', spread(card.firstWriteToPublish, ['p50', 'p95'])],
    ['Both hosts confirmed on the published commit', shares(card.hostsConfirmed, 'confirmed')],
    ['Changes on main not shipped', card.unshipped === UNAVAILABLE ? UNAVAILABLE : card.unshipped.count],
    ['Age of the oldest change not shipped', card.unshipped === UNAVAILABLE ? UNAVAILABLE : span(card.unshipped.oldestAge)],
    ['Approved, still without a runner', card.approvedWithoutRunner],
    ['Newest scheduled smoke, age now', span(card.scheduledSmokeAgeNow)],
    ['Deploy runs started', outcomes],
  ];
  const timings = [
    ['Wait for approval', 'approvalWait'], ['Approval to runner', 'approvalToRunner'], ['Publication to first check', 'publishToFirstCheck'],
    ['Publication to all required checks', 'publishToChecksComplete'], ['Scheduled smoke age at publication', 'scheduledSmokeAge'],
  ].map(([label, key]) => { const row = card.timings[key]; return row === UNAVAILABLE ? [label, row, row, row] : [label, span(row.p50), span(row.p95), row.n]; });
  const table = (head, body) => [head, head.map(() => '---'), ...body].map((cells) => `| ${cells.join(' | ')} |`);
  return ['### Release scorecard', '', `${card.window.from} to ${card.window.to}. \`unavailable\` is not zero (D10497).`, '',
    ...table(['Measure', 'Value'], rows), '', ...table(['Interval', 'p50', 'p95', 'n'], timings), ''].join('\n');
}
