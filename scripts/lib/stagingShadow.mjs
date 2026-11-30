/**
 * #7148 (D7148): the staging shadow release, its guard, its gate, the record it hands the #7149 probes, and the release baseline.
 *
 * Five parts, all pure (no network, no credential), so the test can run each
 * one on fixtures:
 *
 *   workflowProblems(src, toml)   THE GUARD. The staging workflow may name
 *                                 only the `staging` environment, the
 *                                 `studioos-staging-release` lock, the two
 *                                 staging secrets and `--env preview`. It may
 *                                 not name wrangler.toml's production
 *                                 environment, any production resource
 *                                 identity read from `[env.production]`, the
 *                                 production lock or any other secret, and it
 *                                 has no trigger but `workflow_call`.
 *   productionCallProblems(src)   The production deploy workflow may call the
 *                                 staging workflow only as a side branch: no
 *                                 production job may `needs` it (shadow).
 *   gateDecision(...)             Whether a called run may do anything. False
 *                                 until ACTIVATION cites #7147's verified
 *                                 resources and `[env.preview]` holds real ids.
 *   buildRecord / validateRecord  `staging-release.json`, the contract #7149
 *                                 reads (D7148 §4).
 *   releaseFromRun / summarize    The 30-release baseline (D7148 §2) and, on
 *                                 the same definitions, the 20-release report.
 */
import { createRequire } from 'node:module';
import { preflight, productionIdentities, provisioningState } from './previewIsolation.mjs';

const requireWorker = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));

/** The YAML parser the workflow inventory uses (the Worker's locked copy). */
export function parseYaml(src) {
  return requireWorker('yaml').parse(src);
}

/** Where the workflow lives while disabled (GitHub loads nothing here), and where activation moves it. */
export const STAGED_PATH = '.github/staged-workflows/staging-shadow-release.yml';
export const ACTIVE_PATH = '.github/workflows/staging-shadow-release.yml';
export const PRODUCTION_WORKFLOW = '.github/workflows/cloudflare-worker-deploy.yml';

export const STAGING_LOCK = 'studioos-staging-release';
export const PRODUCTION_LOCK = 'studioos-production-release';
export const STAGING_ENVIRONMENT = 'staging';
export const STAGING_WORKER = 'studioos-preview';
/** The only secrets the job reads, and only from the `staging` environment (STAGING.md § Credentials). */
export const STAGING_SECRETS = Object.freeze(['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']);

/**
 * The activation record. While `active` is false the gate answers `run=false`
 * whatever else is true. The activation PR sets it, with `evidence` the
 * #7147 comment that posts the observed `isolated` preflight (STAGING.md
 * step 11), in the same PR that moves the workflow to ACTIVE_PATH and adds the
 * call from the production workflow (D7148 §6).
 */
export const ACTIVATION = Object.freeze({ active: false, evidence: null });
export const EVIDENCE_RE = /^https:\/\/github\.com\/AxalNetwork\/StudioOS\/issues\/7147#issuecomment-\d+$/;

/** What a green staging run cannot show (#7148 body; STAGING.md § What it proves). Every record and summary carries it. */
export const CANNOT_PROVE = Object.freeze([
  "that a migration works on production's data: staging holds synthetic rows",
  'anything that needs production-only configuration, secrets, provider callbacks or real traffic',
  "that Cloudflare's validator accepts the same upload again: it varies between attempts (#5532)",
]);

export const RECORD_SCHEMA = 'studioos.staging-release.v1';
export const RECORD_FILE = 'staging-release.json';
/** The artifact the probes download: `staging-release-<sha>-<run attempt>`. */
export const artifactName = (sha, attempt) => `staging-release-${sha}-${attempt}`;
/** The phases, in run order. A record's `failed_step` is the first that did not succeed. */
export const PHASES = Object.freeze(['isolation', 'plan', 'migrations', 'publish']);
/** The staging D1 the release migrates (`[env.preview]`, STAGING.md step 1); the probes are told it by name. */
export const STAGING_D1 = 'studioos-db-preview';
/** A fixture run id as `agent-validation-fixtures.mjs` takes it (STAGING.md step 10). */
export const FIXTURE_RUN_RE = /^[a-z0-9]{6,20}$/;
/** The #7149 step that runs after a published record (D7149): it reads RECORD_FILE and writes this beside it. */
export const QUALIFICATION_FILE = 'staging-qualification.json';

const SHA_RE = /^[0-9a-f]{40}$/;
const PINNED_RE = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const OUTCOMES = new Set(['success', 'failure', 'cancelled', 'skipped', '']);

/** Lines that are code, not comments: a `#` line names production freely when it explains why it must not. */
function codeLines(src) {
  return String(src).split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#\s.*$/, ''));
}

const token = (value) => new RegExp(`(?<![\\w.-])${String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);

/** Every `run:` script and every scalar in the workflow, as one string per step line. */
function stepRuns(wf) {
  const out = [];
  for (const [id, job] of Object.entries(wf?.jobs ?? {})) {
    for (const step of job?.steps ?? []) if (typeof step?.run === 'string') out.push({ job: id, run: step.run, step });
  }
  return out;
}

const envName = (environment) => (environment && typeof environment === 'object' ? environment.name : environment) ?? null;

/**
 * THE GUARD (D7148 §3). Returns one string per problem; empty is clean.
 * `toml` is wrangler.toml, read for `[env.production]`'s identities so a
 * production id added later is covered without editing this file.
 */
export function workflowProblems(src, toml) {
  const problems = [];
  let wf;
  try { wf = parseYaml(src); } catch (e) { return [`the workflow does not parse: ${e.message}`]; }
  if (!wf || typeof wf !== 'object') return ['the workflow is empty'];
  const code = codeLines(src).join('\n');

  // Disabled: nothing starts it but a caller.
  const on = wf.on ?? wf[true];
  const triggers = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {});
  if (triggers.length !== 1 || triggers[0] !== 'workflow_call') problems.push(`its only trigger must be workflow_call (found: ${triggers.join(', ') || 'none'})`);

  // Least privilege.
  if (!wf.permissions || typeof wf.permissions !== 'object' || Object.keys(wf.permissions).length) problems.push('top-level permissions must be {}');
  if (wf.concurrency !== undefined) problems.push('no workflow-level concurrency: the lock belongs to the release job');

  const jobs = wf.jobs ?? {};
  let releases = 0;
  for (const [id, job] of Object.entries(jobs)) {
    if (job?.uses) problems.push(`${id}: calls another workflow (${job.uses})`);
    if (job?.secrets !== undefined) problems.push(`${id}: passes secrets`);
    for (const [scope, level] of Object.entries(job?.permissions ?? {})) {
      if (level !== 'read') problems.push(`${id}: permission ${scope}: ${level} (read only)`);
    }
    if (!job?.permissions) problems.push(`${id}: declares no permissions`);
    const environment = envName(job?.environment);
    if (environment !== null && environment !== STAGING_ENVIRONMENT) problems.push(`${id}: environment ${environment} (only ${STAGING_ENVIRONMENT})`);
    const group = job?.concurrency && typeof job.concurrency === 'object' ? job.concurrency.group : job?.concurrency;
    if (group !== undefined && group !== STAGING_LOCK) problems.push(`${id}: concurrency group ${group} (only ${STAGING_LOCK})`);
    if (job?.concurrency?.['cancel-in-progress'] === true) problems.push(`${id}: cancel-in-progress would abandon a migration midway`);
    const usesSecrets = /\bsecrets\./.test(JSON.stringify(job ?? {}));
    if (usesSecrets && environment !== STAGING_ENVIRONMENT) problems.push(`${id}: reads secrets outside the ${STAGING_ENVIRONMENT} environment`);
    if (environment === STAGING_ENVIRONMENT) {
      releases++;
      if (group !== STAGING_LOCK) problems.push(`${id}: the staging job must hold ${STAGING_LOCK}`);
      if (job['continue-on-error'] !== true) problems.push(`${id}: must be continue-on-error (shadow: its failure is a finding, not a red release)`);
      const needs = [].concat(job.needs ?? []);
      if (!needs.includes('gate') || !/needs\.gate\.outputs\.run\s*==\s*'true'/.test(String(job.if ?? ''))) problems.push(`${id}: must run only when the gate job says run == 'true'`);
    }
    for (const step of job?.steps ?? []) {
      if (step?.uses && !PINNED_RE.test(step.uses)) problems.push(`${id}: ${step.uses} is not pinned to a commit`);
    }
  }
  if (releases !== 1) problems.push(`exactly one job may name the ${STAGING_ENVIRONMENT} environment (found ${releases})`);
  if (!jobs.gate) problems.push('no gate job');

  // Secrets: the two staging ones, never inherited, never a file of them.
  for (const m of code.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (!STAGING_SECRETS.includes(m[1])) problems.push(`reads secret ${m[1]} (only ${STAGING_SECRETS.join(', ')})`);
  }
  if (/\bsecrets:\s*inherit\b/.test(code)) problems.push('secrets: inherit');
  if (/--secrets-file\b/.test(code)) problems.push('uploads a secrets file');
  if (/\bwrangler(?:@[\d.]+)?\s+secret\b/.test(code)) problems.push('writes Worker secrets (only the owner sets them, STAGING.md step 8)');

  // Production's names.
  if (code.includes(PRODUCTION_LOCK)) problems.push(`names the production lock ${PRODUCTION_LOCK}`);
  for (const re of [/--env[ =]+production\b/, /(?:^|\s)-e[ =]+production\b/, /\benv\.production\b/, /\benvironment:\s*['"]?production\b/, /\bname:\s*['"]?production['"]?\s*$/m]) {
    if (re.test(code)) problems.push(`names the production environment (${re.source})`);
  }
  const prod = productionIdentities(toml);
  for (const [key, values] of prod.ids) {
    for (const value of values) {
      if (value && token(value).test(code)) problems.push(`names production ${key} ${value}`);
    }
  }

  // Every publish is preview's, with the stub and the version; every migration is preview's.
  const runs = stepRuns(wf);
  const deploys = runs.flatMap((r) => codeLines(r.run).filter((l) => /\bwrangler(?:@[\d.]+)?\s+deploy\b/.test(l)));
  if (!deploys.length) problems.push('no wrangler deploy');
  for (const line of deploys) {
    if (!/--env[ =]+preview\b/.test(line)) problems.push('a wrangler deploy without --env preview');
    if (!/AGENT_INFERENCE_STUB:deterministic/.test(line)) problems.push('a wrangler deploy without the inference stub (STAGING.md rule 5)');
    if (!/WORKER_DEPLOY_VERSION:/.test(line)) problems.push('a wrangler deploy without WORKER_DEPLOY_VERSION');
    if (/--dry-run\b/.test(line)) problems.push('a dry-run deploy proves nothing about publication');
  }
  const migrations = runs.flatMap((r) => codeLines(r.run).filter((l) => /migrate-d1\.mjs/.test(l)));
  if (!migrations.some((l) => !/--dry-run\b/.test(l))) problems.push('no migrate-d1.mjs run that applies');
  for (const line of migrations) {
    if (!/--preview\b/.test(line)) problems.push('a migrate-d1.mjs run without --preview');
    const other = /--(remote|branch|rehearsal|local|baseline|bootstrap|adopt-legacy-ledger)\b/.exec(line);
    if (other) problems.push(`a migrate-d1.mjs run with --${other[1]}`);
  }
  if (/\bwrangler(?:@[\d.]+)?\s+d1\s+(?:execute|migrations)\b/.test(code)) problems.push('touches D1 other than through migrate-d1.mjs');
  // The #7149 probes (D7149): after the record says published, in shadow.
  const probes = runs.filter((r) => /staging-qualification\.mjs/.test(r.run));
  if (probes.length !== 1) problems.push(`exactly one staging-qualification.mjs step (found ${probes.length})`);
  for (const { job, step } of probes) {
    if (step['continue-on-error'] !== true) problems.push(`${job}: the probe step must be continue-on-error`);
    if (!/steps\.record\.outputs\.outcome\s*==\s*'published'/.test(String(step.if ?? ''))) problems.push(`${job}: the probe step must run only on a published record`);
    if (!/--release\s+\S*staging-release\.json/.test(step.run) || !/--out\s+\S*staging-qualification\.json/.test(step.run)) problems.push(`${job}: the probe step must read staging-release.json and write staging-qualification.json`);
  }
  return [...new Set(problems)];
}

/** Job ids that `needs` any of `targets`, directly or through another job. */
function dependents(jobs, targets) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, job] of Object.entries(jobs)) {
      if (out.has(id) || targets.has(id)) continue;
      if ([].concat(job?.needs ?? []).some((n) => targets.has(n) || out.has(n))) { out.add(id); grew = true; }
    }
  }
  return out;
}

/**
 * Shadow (D7148 §5): if the production workflow calls the staging workflow,
 * the calling job runs after admission, passes no secrets, and no other job
 * waits on it. Today it calls nothing, which is clean.
 */
export function productionCallProblems(src) {
  const wf = parseYaml(src);
  const jobs = wf?.jobs ?? {};
  const callers = new Set(Object.entries(jobs).filter(([, j]) => typeof j?.uses === 'string' && /staging-shadow-release\.ya?ml/.test(j.uses)).map(([id]) => id));
  const problems = [];
  for (const id of callers) {
    const job = jobs[id];
    if (job.secrets !== undefined) problems.push(`${id}: passes secrets to the staging workflow (it reads the staging environment's own)`);
    if (![].concat(job.needs ?? []).includes('admission')) problems.push(`${id}: must start after admission`);
    if (!/needs\.admission\.outputs\.decision\s*==\s*'verified'/.test(String(job.if ?? ''))) problems.push(`${id}: must run only for a verified candidate`);
    if (job.with?.candidate_sha === undefined) problems.push(`${id}: must pass candidate_sha`);
  }
  for (const id of dependents(jobs, callers)) problems.push(`${id}: waits on the staging shadow (production must not need it)`);
  if (/staging-release/.test(codeLines(src).join('\n')) && !callers.size) problems.push('names the staging release without calling it');
  return problems;
}

/** Whether the activation record may say active (D7148 §6). */
export function activationProblems(activation = ACTIVATION) {
  const problems = [];
  if (typeof activation?.active !== 'boolean') problems.push('active must be true or false');
  if (activation?.active && !EVIDENCE_RE.test(String(activation.evidence ?? ''))) problems.push('active without a #7147 comment as evidence');
  return problems;
}

/**
 * The gate the workflow's first job asks. `run` is true only when every
 * condition holds; `reasons` names each one that does not.
 */
export function gateDecision({ activation = ACTIVATION, toml, sha, fixtureRun }) {
  const reasons = [];
  if (!SHA_RE.test(String(sha ?? ''))) reasons.push('no exact candidate commit');
  if (!FIXTURE_RUN_RE.test(String(fixtureRun ?? ''))) reasons.push('no fixture_run: the RUN recorded on #7147 at STAGING.md step 10');
  if (!activation?.active) reasons.push('the activation record says disabled (D7148 §6: #7147 must verify the staging resources first)');
  reasons.push(...activationProblems(activation));
  const state = provisioningState(toml, 'preview');
  if (state.state !== 'provisioned') reasons.push(`[env.preview] ids are ${state.state}${state.placeholders.length ? ` (placeholders: ${state.placeholders.join(', ')})` : ''}`);
  const iso = preflight(toml, { env: 'preview', static: true });
  if (iso.unsafe.length) reasons.push(`check-preview-isolation --static is unsafe (${iso.unsafe.map((u) => u.binding).join(', ')})`);
  return { run: reasons.length === 0, reasons: [...new Set(reasons)] };
}

const iso = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString().replace(/\.\d{3}Z$/, 'Z') : null);

/**
 * `staging-release.json` (D7148 §4). Inputs are the step outcomes the
 * workflow passes and the logs it wrote. A publish that printed a host other
 * than workers.dev is a failure whatever wrangler returned: staging must
 * never take a production host (STAGING.md step 7).
 */
export function buildRecord({ sha, runId = null, runAttempt = null, startedAt, finishedAt, phases = {}, deployLog = '', fixtureRun = null }) {
  const outcomes = Object.fromEntries(PHASES.map((p) => [p, OUTCOMES.has(phases[p] ?? '') ? (phases[p] || 'skipped') : 'skipped']));
  const log = String(deployLog);
  const hosts = [...new Set([
    ...[...log.matchAll(/\b((?:[a-z0-9-]+\.)+workers\.dev|(?:[a-z0-9-]+\.)*axal\.vc)\b/gi)].map((m) => m[1]),
    // Wrangler lists a custom domain or a zone route as `  <pattern> (custom domain)` / `(zone name: …)`.
    ...[...log.matchAll(/^\s*(?:https?:\/\/)?([^\s/(]+)\S*\s+\((?:custom domain|zone name|zone id)/gim)].map((m) => m[1]),
  ].map((h) => h.toLowerCase()))];
  const foreign = hosts.filter((h) => !h.endsWith('.workers.dev'));
  let failed = PHASES.find((p) => outcomes[p] !== 'success') ?? null;
  if (!failed && foreign.length) failed = 'routes';
  const started = iso(startedAt);
  const finished = iso(finishedAt);
  const version = /Current Version ID:\s*([0-9a-f-]{36})/i.exec(String(deployLog))?.[1] ?? null;
  const url = hosts.find((h) => h.startsWith(`${STAGING_WORKER}.`) && h.endsWith('.workers.dev'));
  return {
    schema: RECORD_SCHEMA,
    sha,
    run_id: runId,
    run_attempt: runAttempt,
    environment: STAGING_ENVIRONMENT,
    worker: STAGING_WORKER,
    lock: STAGING_LOCK,
    outcome: failed ? 'failed' : 'published',
    failed_step: failed,
    phases: outcomes,
    worker_version_id: version,
    worker_deploy_version: sha,
    base_url: url ? `https://${url}` : null,
    d1_name: STAGING_D1,
    fixture_run: fixtureRun || null,
    foreign_hosts: foreign,
    started_at: started,
    finished_at: finished,
    duration_seconds: started && finished ? Math.round((Date.parse(finished) - Date.parse(started)) / 1000) : null,
    cannot_prove: [...CANNOT_PROVE],
  };
}

/**
 * What the #7149 probes check before they read a record. A probe runs only
 * when this is empty, `outcome` is `published` and `sha` is its
 * own commit.
 */
export function validateRecord(r) {
  const p = [];
  if (r?.schema !== RECORD_SCHEMA) p.push(`schema is not ${RECORD_SCHEMA}`);
  if (!SHA_RE.test(String(r?.sha ?? ''))) p.push('sha is not a commit');
  if (r?.worker_deploy_version !== r?.sha) p.push('worker_deploy_version is not the candidate');
  if (r?.environment !== STAGING_ENVIRONMENT || r?.worker !== STAGING_WORKER || r?.lock !== STAGING_LOCK) p.push('not a staging record');
  if (!['published', 'failed'].includes(r?.outcome)) p.push('outcome is neither published nor failed');
  if (r?.outcome === 'published' && (r.failed_step !== null || PHASES.some((x) => r.phases?.[x] !== 'success') || r.foreign_hosts?.length)) p.push('published with a failed phase or a foreign host');
  if (r?.outcome === 'failed' && !r.failed_step) p.push('failed without a failed_step');
  if (r?.base_url != null && !/^https:\/\/studioos-preview\.[a-z0-9-]+\.workers\.dev$/.test(r.base_url)) p.push('base_url is not the bare staging workers.dev origin');
  if (r?.d1_name !== STAGING_D1) p.push(`d1_name is not ${STAGING_D1}`);
  if (r?.fixture_run != null && !FIXTURE_RUN_RE.test(r.fixture_run)) p.push('fixture_run is not a fixture run id');
  // What #7149's readRelease requires of a release it probes (D7149).
  if (r?.outcome === 'published' && (!r.worker_version_id || !r.base_url || !r.fixture_run)) p.push('published without worker_version_id, base_url or fixture_run (the probes need all three)');
  if (JSON.stringify(r?.cannot_prove) !== JSON.stringify(CANNOT_PROVE)) p.push('cannot_prove is not the committed list');
  return p;
}

/** The job summary: outcome, phases, minutes, and what it cannot prove. */
export function renderSummary(r) {
  const lines = [
    `### Staging shadow release (D7148): ${r.outcome}`,
    '',
    `Candidate \`${r.sha}\` on \`${r.worker}\`; ${r.duration_seconds == null ? 'duration unknown' : `${(r.duration_seconds / 60).toFixed(1)} min`}. Shadow: production does not wait on this.`,
    '',
    '| Phase | Outcome |',
    '| --- | --- |',
    ...PHASES.map((p) => `| ${p} | ${r.phases[p]} |`),
    '',
  ];
  if (r.failed_step) lines.push(`Failed at **${r.failed_step}**.`, '');
  if (r.foreign_hosts?.length) lines.push(`The publish named ${r.foreign_hosts.join(', ')}: staging must name only workers.dev (STAGING.md step 7).`, '');
  lines.push('A green staging run cannot show:', '', ...r.cannot_prove.map((c) => `- ${c}`), '');
  return lines.join('\n');
}

// ── The baseline (D7148 §2) ──────────────────────────────────────────────

export const DEPLOY_JOB = 'build and deploy studioos Worker';
export const ADMISSION_JOB = 'Verify the exact main candidate';
export const PUBLISH_STEP = 'Deploy to Cloudflare Worker';
export const MIGRATE_STEP = 'Apply pending D1 migrations';

const minutes = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 600) / 100 : null);

/**
 * One production run (the runs API row plus its latest jobs) as a release,
 * or null when it is not one. A release is a run whose deploy job reached a
 * runner (ran a step). An admitted candidate cancelled while it waited, or a
 * run whose admission did not verify, is not a release.
 */
export function releaseFromRun(run) {
  const job = (name) => (run.jobs ?? []).find((j) => j.name === name);
  const deploy = job(DEPLOY_JOB);
  const steps = deploy?.steps ?? [];
  const firstStep = steps.find((s) => s.started_at);
  if (!deploy || !firstStep) return null;
  const publish = steps.find((s) => s.name === PUBLISH_STEP);
  const migrate = steps.find((s) => s.name === MIGRATE_STEP);
  const failedStep = steps.find((s) => s.conclusion === 'failure')?.name ?? (deploy.conclusion === 'success' ? null : deploy.conclusion);
  const ok = deploy.conclusion === 'success' && publish?.conclusion === 'success';
  return {
    run_id: run.id,
    sha: run.head_sha,
    event: run.event,
    merged_at: iso(run.created_at),
    admitted_at: iso(job(ADMISSION_JOB)?.completed_at),
    deploy_started_at: iso(firstStep.started_at),
    live_at: ok ? iso(publish.completed_at) : null,
    deploy_completed_at: iso(deploy.completed_at),
    outcome: ok ? 'success' : 'failure',
    failed_step: ok ? null : failedStep,
    d1_written: migrate?.conclusion === 'success' || (migrate?.conclusion === 'failure'),
    smoke: job('live current and previous lazy chunks')?.conclusion ?? null,
  };
}

const quantile = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return Math.round((s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo)) * 100) / 100;
};

/** ISO week, e.g. 2026-W47, of a timestamp (UTC). */
export function isoWeek(ts) {
  const d = new Date(Date.parse(ts));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/**
 * The three numbers #7148 asks for, from releases (newest first or not):
 * minutes from merge to live, failed releases per ISO week, and minutes from
 * a failed release to the next live release. `asOf` closes a failure no
 * release has recovered yet (reported as open, with its minutes so far).
 */
export function summarize(releases, { asOf } = {}) {
  const rs = [...releases].sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at));
  const live = rs.filter((r) => r.outcome === 'success');
  const toLive = live.map((r) => minutes(r.merged_at, r.live_at));
  const waits = rs.map((r) => minutes(r.admitted_at, r.deploy_started_at)).filter((x) => x != null);
  const admission = rs.map((r) => minutes(r.merged_at, r.admitted_at)).filter((x) => x != null);
  const perWeek = {};
  for (const r of rs) {
    const w = isoWeek(r.merged_at);
    perWeek[w] ??= { releases: 0, failed: 0 };
    perWeek[w].releases++;
    if (r.outcome === 'failure') perWeek[w].failed++;
  }
  const recoveries = rs.filter((r) => r.outcome === 'failure').map((r) => {
    const next = live.find((l) => Date.parse(l.live_at) > Date.parse(r.deploy_completed_at));
    return next
      ? { run_id: r.run_id, failed_step: r.failed_step, minutes: minutes(r.deploy_completed_at, next.live_at), recovered_by: next.run_id, open: false }
      : { run_id: r.run_id, failed_step: r.failed_step, minutes: asOf ? minutes(r.deploy_completed_at, asOf) : null, recovered_by: null, open: true };
  });
  const closed = recoveries.filter((x) => !x.open).map((x) => x.minutes);
  const steps = {};
  for (const r of rs) if (r.failed_step) steps[r.failed_step] = (steps[r.failed_step] ?? 0) + 1;
  return {
    releases: rs.length,
    succeeded: live.length,
    failed: rs.length - live.length,
    first_merged_at: rs[0]?.merged_at ?? null,
    last_merged_at: rs.at(-1)?.merged_at ?? null,
    merge_to_live_minutes: { median: quantile(toLive, 0.5), p90: quantile(toLive, 0.9), min: toLive.length ? Math.min(...toLive) : null, max: toLive.length ? Math.max(...toLive) : null },
    merge_to_admitted_minutes: { median: quantile(admission, 0.5), p90: quantile(admission, 0.9) },
    admitted_to_runner_minutes: { median: quantile(waits, 0.5), p90: quantile(waits, 0.9) },
    failed_per_week: perWeek,
    failed_steps: steps,
    failed_after_d1_write: rs.filter((r) => r.outcome === 'failure' && r.d1_written).length,
    recovery_minutes: { median: quantile(closed, 0.5), max: closed.length ? Math.max(...closed) : null, open: recoveries.filter((x) => x.open).length },
    recoveries,
  };
}
