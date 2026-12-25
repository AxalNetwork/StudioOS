// D10487 (#10487): after a failed, ambiguous or interrupted publish, what production is serving decides the next step: `published`, `not_published`, `migrations_applied_only` or `unknown`. Pure; reads only.
//
// The publish step used to retry on one transient provider code and otherwise
// exit 1 without reading what was live, so an upload the provider accepted but
// whose answer was lost looked like a failure, and every check of the Worker
// that shipped was skipped. This module answers from three reads:
//
//   - the deployments the job recorded before publishing (previous-deployments.json),
//   - the provider's deployments now (`wrangler deployments list --json`),
//   - the version route on each host (`GET /api/public/version`: sha, version_id),
//   - the migration ledger now, against the plan the job recorded.
//
// Rules:
//   - an unreadable provider list, recorded list or ledger is `unknown`;
//   - `unknown` is never retried and never written over: a person reads it;
//   - a retry is offered only for `not_published` with the known transient
//     provider code (10013), the one the publish step already retries;
//   - this module never applies, retries or names a migration step.

import { planFromLog, previousVersion } from './rollbackClass.mjs';

export const VERDICTS = Object.freeze(['published', 'not_published', 'migrations_applied_only', 'unknown']);
/** The one provider code the publish step retries (cloudflare-worker-deploy.yml). */
export const TRANSIENT_CODE = '10013';

const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * What the publish step's log says went wrong: `transient` (the retried code),
 * `refused` (authentication or authorization), `other`, or `none` when there is
 * no log at all (the job ended without an outcome).
 */
export function classifyPublishLog(log) {
  if (log == null) return 'none';
  const text = String(log);
  if (!text.trim()) return 'none';
  if (new RegExp(`\\[code: ${TRANSIENT_CODE}\\]`).test(text)) return 'transient';
  if (/\[code: (10000|10001|9106|9109)\]|Authentication error|not authorized|HTTP 40[13]\b/i.test(text)) return 'refused';
  return 'other';
}

/**
 * The hosts' answers, reduced: each `{ host, ok, sha, version_id }`.
 * `sha` is lower-case 40-hex or null.
 */
function hostReads(hosts) {
  if (!Array.isArray(hosts)) return [];
  return hosts.map((h) => ({
    host: String(h?.host ?? ''),
    ok: h?.ok === true,
    sha: SHA_RE.test(String(h?.sha ?? '').toLowerCase()) ? String(h.sha).toLowerCase() : null,
    versionId: typeof h?.version_id === 'string' && h.version_id ? h.version_id.toLowerCase() : null,
  }));
}

const lower = (p) => ({ ...p, id: p.id ? String(p.id).toLowerCase() : null });

const verdict = (v, why, extra = {}) => ({
  verdict: v, versionId: null, retry: false, why, ...extra,
});

/**
 * @param intendedSha the commit this run publishes
 * @param recorded    previous-deployments.json as parsed (the deployments before publishing), or null
 * @param current     `wrangler deployments list --json` now, parsed, or null when unreadable
 * @param hosts       [{ host, ok, sha, version_id }] from /api/public/version, or [] when not read
 * @param plan        the migration-plan.log text the job recorded before migrating, or null
 * @param ledger      the filenames in `schema_migrations` now, or null when unreadable
 * @param publishLog  the publish step's log (deploy.log), or null when the job left none
 * @returns { verdict, versionId, retry, why, publishError, previousVersionId, liveVersionId, pendingApplied }
 */
export function reconcilePublish({ intendedSha, recorded, current, hosts = [], plan = null, ledger = null, publishLog = null }) {
  const sha = String(intendedSha ?? '').toLowerCase();
  const publishError = classifyPublishLog(publishLog);
  const base = { publishError, previousVersionId: null, liveVersionId: null, pendingApplied: null };
  if (!SHA_RE.test(sha)) return verdict('unknown', 'the intended commit is not a commit sha', base);
  if (!Array.isArray(current)) return verdict('unknown', "the provider's deployment list could not be read", base);
  if (!Array.isArray(recorded)) return verdict('unknown', 'the deployments recorded before publishing could not be read', base);

  const prev = lower(previousVersion(recorded));
  const live = lower(previousVersion(current));
  const reads = hostReads(hosts);
  const answered = reads.filter((h) => h.ok);
  const ctx = { ...base, previousVersionId: prev.id, liveVersionId: live.id };
  if (!live.id) return verdict('unknown', live.split ? 'traffic is split between versions' : 'no single live version could be read', ctx);
  if (!prev.id && recorded.length) return verdict('unknown', 'the recorded deployment had no single live version', ctx);

  // A host serving another commit, or naming another version than the provider's live one: something else changed production.
  const otherSha = answered.find((h) => h.sha && h.sha !== sha);
  const otherVersion = answered.find((h) => h.versionId && h.versionId !== live.id);

  if (live.id !== prev.id) {
    if (otherSha) return verdict('unknown', `a new version is live but ${otherSha.host} serves another commit`, ctx);
    if (otherVersion) return verdict('unknown', `a new version is live but ${otherVersion.host} names another version id`, ctx);
    const confirmed = answered.length > 0 && answered.every((h) => h.sha === sha);
    return verdict('published', confirmed
      ? 'a new version is live and every host that answered serves this commit'
      : 'a new version is live since the recorded one (no host confirmed the commit)', { ...ctx, versionId: live.id, hostsConfirmed: confirmed });
  }

  // The live version is the one recorded before publishing.
  if (answered.length && answered.every((h) => h.sha === sha)) {
    // The recorded version already served this commit (a re-run of a published commit): nothing to write.
    return verdict('published', 'the version recorded before publishing already serves this commit', { ...ctx, versionId: live.id, hostsConfirmed: true });
  }
  if (!Array.isArray(ledger)) return verdict('unknown', 'the migration ledger could not be read', ctx);
  // The plan is the marked JSON record since D10467; `planFromLog` reads it, and the older prose.
  const { pending } = planFromLog(plan);
  if (pending === null) return verdict('unknown', 'the recorded migration plan could not be read', ctx);
  const inLedger = new Set(ledger.map(String));
  const applied = pending.filter((f) => inLedger.has(f));
  if (applied.length) {
    return verdict('migrations_applied_only', `the Worker did not change; ${applied.length} of this run's ${pending.length} pending migration(s) are in the ledger`, { ...ctx, pendingApplied: applied.length });
  }
  const retry = publishError === 'transient';
  return verdict('not_published', retry
    ? `the Worker did not change and the provider answered the transient code ${TRANSIENT_CODE}`
    : `the Worker did not change (${publishError === 'refused' ? 'the provider refused the credential' : publishError === 'none' ? 'the job left no publish log' : 'a non-transient publish error'})`,
  { ...ctx, retry, pendingApplied: 0 });
}

/** One line for the run summary and the step output. */
export function reconcileSummary(r) {
  const next = {
    published: 'The Worker shipped: run the checks of the shipped Worker; do not publish again.',
    not_published: r.retry ? 'Nothing shipped and the error is transient: the publish may be run again.' : 'Nothing shipped: fix the cause before publishing again.',
    migrations_applied_only: 'The Worker did not ship but this run\'s migrations are recorded: re-run the release; nothing is applied twice.',
    unknown: 'What production serves could not be established: do not publish or roll back on a guess; read the provider and the hosts by hand.',
  }[r.verdict];
  return `Publish reconcile (D10487): ${r.verdict}${r.versionId ? ` (version ${r.versionId})` : ''}. ${r.why}. ${next}`;
}
