/**
 * D10486 (#10486): the pure half of the publisher's own check, run before the deploy job gives up the release lock.
 * Do both production hosts answer, and do they serve the commit that was just published?
 *
 * No network, no clock, no filesystem: `runProbe` is handed the request, the clock and the wait, so the tests drive
 * it. `scripts/release-critical-probe.mjs` supplies the real ones. Its own small question only: the asset graph is
 * `spa-smoke`'s, and acting on a failure is the rollback job's (#7152).
 */
import { VERSION_PATH, versionVerdict } from './deployProvenance.mjs';

export const PROBE_HOSTS = Object.freeze(['https://axal.vc', 'https://app.axal.vc']);
/** D10405, objective 1a: the check starts within 5 minutes of publication. */
export const START_OBJECTIVE_MS = 5 * 60_000;
/** D10405, objective 1b: it completes within 10 more. Also the retry budget: a longer wait could not meet it. */
export const PROBE_BUDGET_MS = 10 * 60_000;
export const PROBE_INTERVAL_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 10_000;
export const EXIT_CODES = Object.freeze({ verified: 0, failed: 1, unavailable: 2 });

/**
 * One host's answer in one round.
 *   verified     it serves the expected commit
 *   failed       it answered, and serves another commit or none
 *   unavailable  it gave no readable identity: no response, not HTTP 200, or not JSON
 */
export function readAnswer(answer, expectedSha) {
  if (!answer || answer.error) return { outcome: 'unavailable', sha: null, versionId: null, reason: answer?.error || 'no answer' };
  const verdict = versionVerdict(answer.status, answer.body, expectedSha);
  let body = null;
  try { body = typeof answer.body === 'string' ? JSON.parse(answer.body) : answer.body; } catch { /* not JSON */ }
  if (answer.status !== 200 || !body || typeof body !== 'object') return { outcome: 'unavailable', sha: null, versionId: null, reason: verdict.reason };
  const versionId = typeof body.version_id === 'string' ? body.version_id.toLowerCase() : null;
  return { outcome: verdict.ok ? 'verified' : 'failed', sha: verdict.sha, versionId, reason: verdict.reason };
}

/**
 * A host's outcome once the budget is spent. The last identity it gave decides: a wrong commit followed by silence
 * is still `failed`. A host that went quiet after the right commit, or never answered, is `unavailable`.
 */
function settleHost(rounds) {
  const last = rounds.at(-1);
  if (last.outcome !== 'unavailable') return last;
  const lastIdentity = rounds.findLast((r) => r.outcome !== 'unavailable');
  return lastIdentity?.outcome === 'failed' ? lastIdentity : last;
}

/** Any wrong commit is `failed`, so hosts that disagree are `failed`; else any silence is `unavailable`. */
export function overallOutcome(outcomes) {
  if (outcomes.includes('failed')) return 'failed';
  return outcomes.length && outcomes.every((o) => o === 'verified') ? 'verified' : 'unavailable';
}

/** D10405, question 4: a missing or different version id warns and never changes the outcome. */
function versionWarnings(hosts, expectedVersionId) {
  return hosts.filter((h) => h.outcome === 'verified').flatMap((h) => {
    if (!h.versionId) return [`${h.host}: no Worker version id in the answer`];
    if (expectedVersionId && h.versionId !== expectedVersionId) return [`${h.host}: Worker version ${h.versionId}, published ${expectedVersionId}`];
    return [];
  });
}

/**
 * Ask every host in rounds until all serve `expectedSha` in the same round, or the budget is spent.
 *
 * @param {object} o
 * @param {(host: string) => Promise<{ status?: number, body?: unknown, error?: string }>} o.request
 * @param {() => number} o.now  epoch ms
 * @param {(ms: number) => Promise<void>} o.sleep
 * @param {number|null} [o.publishedAt]  epoch ms the publish step finished; null when not known, never guessed
 */
export async function runProbe({ expectedSha, expectedVersionId = null, hosts = PROBE_HOSTS, request, now, sleep,
  publishedAt = null, budgetMs = PROBE_BUDGET_MS, intervalMs = PROBE_INTERVAL_MS }) {
  if (!/^[0-9a-f]{40}$/.test(String(expectedSha))) throw new Error('the expected commit is not a 40-character sha');
  const started = now();
  const seen = new Map(hosts.map((host) => [host, []]));
  let rounds = 0;
  let settled = false;
  for (;;) {
    rounds += 1;
    const answers = await Promise.all(hosts.map(async (host) => {
      try { return await request(host); } catch (e) { return { error: e?.message || 'request failed' }; }
    }));
    hosts.forEach((host, i) => seen.get(host).push(readAnswer(answers[i], expectedSha)));
    settled = hosts.every((host) => seen.get(host).at(-1).outcome === 'verified');
    // Stop once another round, with its slowest request, no longer fits in the budget.
    if (settled || now() - started + intervalMs + REQUEST_TIMEOUT_MS > budgetMs) break;
    await sleep(intervalMs);
  }
  const finished = now();
  const results = hosts.map((host) => ({ host, ...(settled ? seen.get(host).at(-1) : settleHost(seen.get(host))) }));
  const since = (at) => (publishedAt === null ? null : at - publishedAt);
  return {
    outcome: overallOutcome(results.map((r) => r.outcome)),
    expected_sha: expectedSha,
    expected_version_id: expectedVersionId,
    hosts: results.map(({ host, outcome, sha, versionId, reason }) => ({ host, outcome, sha, version_id: versionId, reason })),
    rounds,
    published_at: publishedAt === null ? null : new Date(publishedAt).toISOString(),
    started_at: new Date(started).toISOString(),
    finished_at: new Date(finished).toISOString(),
    started_after_publish_ms: since(started),
    finished_after_publish_ms: since(finished),
    objectives: {
      // Null when the publish time is not known: an interval nobody measured is not a pass.
      started_in_time: publishedAt === null ? null : since(started) <= START_OBJECTIVE_MS,
      finished_in_time: finished - started <= PROBE_BUDGET_MS,
    },
    warnings: versionWarnings(results, expectedVersionId),
  };
}

const seconds = (ms) => (ms === null ? 'not recorded' : `${Math.round(ms / 1000)} s`);
/** The step summary: the outcome, one row per host, and the times from publication. */
export function probeSummary(r) {
  return [
    `### Critical release probe: ${r.outcome}`, '',
    `Expected commit \`${r.expected_sha.slice(0, 12)}\`. Rounds: ${r.rounds}.`,
    `Started ${seconds(r.started_after_publish_ms)} after publication and finished at ${seconds(r.finished_after_publish_ms)}.`, '',
    '| Host | Outcome | Serves | Worker version | Reason |', '| --- | --- | --- | --- | --- |',
    ...r.hosts.map((h) => `| ${h.host} | ${h.outcome} | ${h.sha ? `\`${h.sha.slice(0, 12)}\`` : 'not read'} | ${h.version_id ? `\`${h.version_id}\`` : 'not read'} | ${String(h.reason ?? '').replace(/\s*[|\r\n]+\s*/g, ' ')} |`),
    ...(r.warnings.length ? ['', ...r.warnings.map((w) => `- Warning: ${w}`)] : []), '',
  ].join('\n');
}
export { VERSION_PATH };
