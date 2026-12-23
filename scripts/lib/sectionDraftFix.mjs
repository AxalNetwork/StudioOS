// D5986 (#5986): the section draft-fix workflow's controller (.github/workflows/section-draft-fix.yml). `plan` reads
// the dispatch's fixed fields and GitHub's state and asks the gate (sectionDraftGate.mjs, D5985); `reproduce` runs
// the case's regression test on the base commit and must see it fail; `apply` asks the gate again, re-checks the
// model runner's patch with main's code and opens ONE draft PR on `section-draft/<issue>`. Tested in
// frontend/test/section_draft_fix_workflow_5986.test.mjs.
//
// It never merges, deploys, queues or marks recovery, and posts nothing to Slack. Every value it is handed arrives
// as an env var and is checked here; no issue body, comment, Slack text or report text is read or passed on: the
// model's instructions are fixed sentences around the case's allowlisted paths.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eligible, JOB_FIELDS } from './sectionDraftGate.mjs';
import { cases } from './sectionIncidentIssue.mjs';
import { parseClaim } from './claims.mjs';
import { client, pages, push } from '../landing-bot/keeper.mjs';
import { cloneFor, output } from '../landing-bot/resolve.mjs';
import { checkRepairPatch, mentionsIssue, policyProblems, reservations } from '../landing-bot/mainRepair.mjs';
import { HARD, parseTask } from '../landing-bot/model/task.mjs';
import { publishRecordProblems, readPatchRecord } from '../landing-bot/model/record.mjs';
import { summaryText } from '../landing-bot/redPr.mjs';

/** The repository variable that turns the workflow on; anything but `true` stops every job (the stop control). */
export const SWITCH = 'SECTION_DRAFT_FIX_ENABLED';
export const BRANCH_PREFIX = 'section-draft/';
export const ATTEMPT_PREFIX = 'section-draft-fix-attempt-';
/** The one marker line `issueMarker` writes (D5984). */
const MARKER = /^<!-- axal-section-incident:v1:[0-9a-f]{64} -->$/;
export const branchFor = (issue) => `${BRANCH_PREFIX}${issue}`;
/** One artifact per attempt, uploaded before the regression test or the model runs, kept 90 days. */
export const attemptArtifact = (issue) => `${ATTEMPT_PREFIX}${issue}`;

const SHA = /^[0-9a-f]{40}$/;
const CODE = /^[a-z][a-z0-9-]{0,63}$/;
const enabled = (env) => env[SWITCH] === 'true';
// The step summary is Markdown, and a line can carry GitHub's answers or a refused patch's paths: every line goes
// through the landing bot's escaping (one line each, no control characters, Markdown escaped).
const summary = (s) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryText(s)}\n`); };
const bool = (v) => (v === 'true' ? true : v === 'false' ? false : null);

/**
 * The dispatch's fixed fields, from env vars only. A value that is not exactly its shape becomes null, which the gate
 * refuses as invalid-input; nothing is trimmed, guessed or read from anywhere else.
 */
export function readInputs(env) {
  const issue = /^[1-9][0-9]{0,8}$/.test(env.SDF_ISSUE ?? '') ? Number(env.SDF_ISSUE) : null;
  const touchesRaw = env.SDF_TOUCHES ?? '';
  const touches = touchesRaw === '' ? [] : touchesRaw.split(',');
  return {
    issue,
    case: CODE.test(env.SDF_CASE ?? '') ? env.SDF_CASE : null,
    baseCommit: SHA.test(env.SDF_BASE_COMMIT ?? '') ? env.SDF_BASE_COMMIT : null,
    classification: CODE.test(env.SDF_CLASSIFICATION ?? '') ? env.SDF_CLASSIFICATION : null,
    touches: touches.length <= 8 && touches.every((t) => CODE.test(t)) ? touches : null,
    evidence: { source: CODE.test(env.SDF_EVIDENCE_SOURCE ?? '') ? env.SDF_EVIDENCE_SOURCE : null, reproduced: bool(env.SDF_REPRODUCED) },
    triage: { criteriaMet: bool(env.SDF_CRITERIA_MET), duplicate: bool(env.SDF_DUPLICATE), ownerVerified: bool(env.SDF_OWNER_VERIFIED) },
  };
}

/**
 * Who started the run, as the gate reads it. Only a person's dispatch is an operator's reproduction; a bot (this
 * workflow's App included) or any other event is automation, which the gate refuses as self-generated.
 */
export function eventOf(env) {
  const actor = String(env.GITHUB_TRIGGERING_ACTOR || env.GITHUB_ACTOR || '');
  const person = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && actor !== '' && !/\[bot\]$/i.test(actor);
  return { kind: 'operator-reproduced', actor, origin: person ? 'operator' : 'automation' };
}

/**
 * The work and budget the gate counts, from GitHub's state for this issue. `null` for any part that could not be
 * read: the caller stops rather than guess.
 * @param s { issue, claim: {sha, claim}|null|'unreadable', openPrs, branchExists, prsForBranch, attemptRuns }
 */
export function workAndBudget(s) {
  if (s.claim === 'unreadable' || !Array.isArray(s.openPrs) || typeof s.branchExists !== 'boolean'
    || !Array.isArray(s.prsForBranch) || !Array.isArray(s.attemptRuns) || !s.issue) return null;
  const branch = branchFor(s.issue.number);
  const labels = (s.issue.labels || []).map((l) => (typeof l === 'string' ? l : l?.name));
  return {
    work: {
      claim: s.claim != null,
      openPr: s.openPrs.some((p) => p?.head?.ref === branch || mentionsIssue(p?.body, s.issue.number)),
      inFlight: labels.includes('state:in-progress'),
    },
    budget: {
      attempts: s.attemptRuns.length,
      branches: s.branchExists ? 1 : 0,
      prs: s.prsForBranch.length,
      concurrentDrafts: s.openPrs.filter((p) => String(p?.head?.ref ?? '').startsWith(BRANCH_PREFIX)).length,
    },
  };
}

/**
 * D5681-p2: the ticked boxes are the dispatcher's word; these two come from the issue itself. It must be the public bug
 * filed for this case (the template's sentence and marker, D5984), and one person must hold it. Null when both hold.
 */
export function incidentProblem(issue, caseId) {
  const lines = String(issue?.body ?? '').split('\n');
  const spec = cases.get(caseId);
  if (!spec || !lines.includes(`${spec.name} failed in a controlled reproduction.`)
    || lines.filter((l) => MARKER.test(l)).length !== 1) return 'issue-not-this-incident';
  return Array.isArray(issue.assignees) && issue.assignees.length === 1 ? null : 'owner-not-assigned';
}

/** The gate's input: the stop switch, the fixed fields, the event, and the state read from GitHub. */
export function observationFor({ env, inputs, state }) {
  return {
    stop: !enabled(env),
    issue: inputs.issue, case: inputs.case, baseCommit: inputs.baseCommit,
    event: eventOf(env), evidence: inputs.evidence, classification: inputs.classification, touches: inputs.touches,
    triage: inputs.triage, work: state.work, budget: state.budget,
  };
}

/** Fixed sentences around the allowlisted paths: no incident, report or comment text reaches the model. */
export function instructionsFor(job) {
  const spec = cases.get(job.caseKey);
  return [
    `A section of the product has a reproduced regression: ${spec.name}.`,
    `Its regression test, ${job.testPath}, fails. Fix the code so that test passes.`,
    'You may edit only this file:',
    `  1. ${job.sourcePath}`,
    '',
    'Rules:',
    '- Fix the cause in the code. Never edit, skip, weaken or delete a test: tests are refused.',
    '- Make the smallest change that makes the regression test pass. Change nothing unrelated.',
    '- If the fix needs any other file, make no edit at all: no draft is opened and a person takes the issue.',
  ].join('\n');
}

const install = (prefix) => ['npm', 'ci', ...(prefix ? ['--prefix', prefix] : []), '--ignore-scripts', '--no-audit', '--no-fund'];
/** The regression test as the model runner's verify runs it, and as the reproduce job runs it on the base commit. */
export const regressionArgv = (testPath) => ['node', '--import', './frontend/test/_deck-loader.mjs', '--test', testPath];

/** The model runner's task (#6473's format) for one gate job. */
export function taskFor(job) {
  return {
    version: 1,
    instructions: instructionsFor(job),
    allowed_files: [job.sourcePath],
    verify: [install('frontend'), install(null), ['node', 'scripts/build-generated.mjs'], regressionArgv(job.testPath)],
    data: {},
    max_rounds: HARD.rounds,
  };
}

/** The draft PR's body: fixed text, the issue it is for (never Closes: recovery is #5987's to decide), the test. */
export function prBody(job, { provider }) {
  const spec = cases.get(job.caseKey);
  return [
    `Refs #${job.issue}`,
    '',
    `A draft fix for a reproduced regression in ${spec.name}, prepared by the section draft-fix workflow (D5986) and made by ${provider}.`,
    '',
    `- Regression test: \`${job.testPath}\`. It failed on the reported base commit \`${job.baseCommit}\` and passes with this change.`,
    `- Changed: \`${job.sourcePath}\` only.`,
    '',
    '**A person reviews and lands this PR.** The workflow never marks it ready, queues, merges or deploys it, and it does not mark the incident recovered.',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------- effects below

async function readClaim(gh, number) {
  try {
    const ref = await gh.get(`git/ref/heads/claim/${number}`);
    const commit = await gh.get(`git/commits/${ref.object.sha}`);
    return { sha: ref.object.sha, claim: parseClaim(commit.message) };
  } catch (e) { return e?.status === 404 ? null : 'unreadable'; }
}

/** GitHub's state for the gate. Any part it cannot read is null (see workAndBudget). */
export async function readState(gh, env, issueNumber) {
  const [owner] = String(env.GITHUB_REPOSITORY).split('/');
  const branch = branchFor(issueNumber);
  let issue = null;
  try { issue = await gh.get(`issues/${issueNumber}`); } catch { /* null */ }
  if (!issue || issue.pull_request || issue.state !== 'open') return { refusal: 'issue-not-open' };
  const claim = await readClaim(gh, issueNumber);
  let openPrs = null;
  try { openPrs = await pages(gh, 'pulls?state=open', 5); } catch { /* null */ }
  let branchExists = null;
  try { await gh.get(`git/ref/heads/${branch}`); branchExists = true; } catch (e) { if (e?.status === 404) branchExists = false; }
  let prsForBranch = null;
  try { prsForBranch = await gh.get(`pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=100`); } catch { /* null */ }
  let artifacts = null;
  try { artifacts = (await gh.get(`actions/artifacts?name=${encodeURIComponent(attemptArtifact(issueNumber))}&per_page=100`)).artifacts ?? null; } catch { /* null */ }
  const attemptRuns = reservations(artifacts, { exceptRunId: Number(env.GITHUB_RUN_ID) });
  const state = workAndBudget({ issue, claim, openPrs, branchExists, prsForBranch, attemptRuns });
  return state ? { state, issue } : { refusal: 'state-unreadable' };
}

const planDir = (env) => join(env.RUNNER_TEMP, 'section-draft-fix');

/** `plan`: the stop switch, the fixed fields, GitHub's state, then the gate. Writes plan.json and the job outputs. */
export async function planStage(env, { gh = client({ repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }) } = {}) {
  mkdirSync(planDir(env), { recursive: true });
  const finish = (plan) => {
    writeFileSync(join(planDir(env), 'plan.json'), JSON.stringify(plan));
    output('decision', plan.decision);
    output('reason', plan.reason ?? '');
    output('issue', plan.job?.issue ?? '');
    output('case_key', plan.job?.caseKey ?? '');
    output('base_commit', plan.job?.baseCommit ?? '');
    output('task', plan.decision === 'draft' ? JSON.stringify(plan.task) : '');
    output('attempt_artifact', plan.decision === 'draft' ? attemptArtifact(plan.job.issue) : '');
    summary(`### Section draft fix\n\n${plan.decision === 'draft' ? `Eligible: #${plan.job.issue}, case ${plan.job.caseKey}` : `Nothing to do: ${plan.reason}`}`);
    return plan;
  };
  const inputs = readInputs(env);
  // The stop control first: the gate itself refuses `stop`, so an off switch reads nothing from GitHub.
  if (!enabled(env)) return finish({ decision: 'skip', reason: eligible(observationFor({ env, inputs, state: {} })).reason });
  // A re-run asks again for nothing: its first attempt already reserved its budget and ran.
  if (Number(env.GITHUB_RUN_ATTEMPT) !== 1) return finish({ decision: 'skip', reason: 'rerun' });
  if (inputs.issue == null) return finish({ decision: 'skip', reason: 'invalid-input' });
  const read = await readState(gh, env, inputs.issue);
  if (read.refusal) return finish({ decision: 'skip', reason: read.refusal });
  const verdict = eligible(observationFor({ env, inputs, state: read.state }));
  if (!verdict.eligible) return finish({ decision: 'skip', reason: verdict.reason });
  const unbound = incidentProblem(read.issue, verdict.job.caseKey);
  if (unbound) return finish({ decision: 'skip', reason: unbound });
  const task = taskFor(verdict.job);
  const parsed = parseTask(task);
  if (!parsed.task) return finish({ decision: 'skip', reason: `task-refused: ${parsed.errors.slice(0, 3).join('; ')}` });
  return finish({ decision: 'draft', job: verdict.job, task, inputs });
}

/**
 * `reproduce`: the case's regression test on the base commit, checked out in TARGET_DIR. It must fail; a pass stops
 * the run. The path is the allowlist's, never the dispatch's, and the test runs with no token or key in its env.
 */
export function reproduceStage(env, { run = execFileSync } = {}) {
  const spec = cases.get(env.CASE_KEY);
  const dir = env.TARGET_DIR;
  const say = (v, why) => { output('reproduced', v ? 'true' : 'false'); summary(`- Regression test on the base commit: ${why}`); return { reproduced: v, why }; };
  if (!spec || !dir || !existsSync(join(dir, spec.test))) return say(false, 'the case or its test is not on the base commit');
  const clean = { PATH: env.PATH, HOME: env.HOME, CI: 'true', NODE_ENV: 'test' };
  try { run('node', ['scripts/build-generated.mjs'], { cwd: dir, env: clean, stdio: 'inherit', timeout: 300_000 }); }
  catch { return say(false, 'the base commit could not be prepared, so the failure is not attributed to the case'); }
  const [cmd, ...args] = regressionArgv(spec.test);
  try { run(cmd, args, { cwd: dir, env: clean, stdio: 'inherit', timeout: 900_000 }); }
  catch { return say(true, `\`${spec.test}\` fails, as reported`); }
  return say(false, `\`${spec.test}\` passes, so the defect did not reproduce and nothing is drafted`);
}

/**
 * `apply`: the gate again on fresh state, the patch re-checked with main's code, then ONE branch and ONE draft PR.
 * Any refusal opens nothing; the attempt the plan reserved still counts against the budget.
 */
export async function applyStage(env, {
  gh = client({ repo: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
  app = client({ repo: env.GITHUB_REPOSITORY, token: env.SECTION_DRAFT_FIX_APP_TOKEN }),
  clone = cloneFor, pushImpl = push,
} = {}) {
  const plan = JSON.parse(readFileSync(join(env.PLAN_DIR, 'plan.json'), 'utf8'));
  const none = (why) => { summary(`- Nothing opened: ${why}`); return { outcome: 'none', why }; };
  if (plan.decision !== 'draft') return none(plan.reason ?? 'not eligible');
  if (!enabled(env)) return none('stopped');
  if (env.REPRODUCED !== 'true') return none('the regression test did not fail on the base commit');
  if (env.MODEL_OUTCOME !== 'passed') return none('no patch passed the regression test; the attempt counts against the budget');

  // The gate again: another dispatch, a session's claim or a PR may have appeared since the plan.
  const read = await readState(gh, env, plan.job.issue);
  if (read.refusal) return none(read.refusal);
  const verdict = eligible(observationFor({ env, inputs: plan.inputs, state: read.state }));
  if (!verdict.eligible) return none(verdict.reason);
  const unbound = incidentProblem(read.issue, verdict.job.caseKey);
  if (unbound) return none(unbound);
  for (const k of JOB_FIELDS) if (verdict.job[k] !== plan.job[k]) return none('the gate answered a different job');

  const job = plan.job;
  const head = env.MODEL_HEAD_SHA;
  if (!SHA.test(String(head))) return none('the model runner named no commit');
  const c = clone(`https://github.com/${env.GITHUB_REPOSITORY}.git`, head, env.RUNNER_TEMP);
  try {
    const { patchText, record } = readPatchRecord(env.PATCH_DIR, (p) => readFileSync(p, 'utf8'));
    const patch = JSON.parse(patchText);
    const manifest = JSON.parse(readFileSync(join(env.PATCH_DIR, 'manifest.json'), 'utf8'));
    const readBefore = (p) => (existsSync(join(c.dir, p)) ? readFileSync(join(c.dir, p), 'utf8') : null);
    let problems = [
      ...publishRecordProblems({ env, task: parseTask(plan.task).task, head, patchText, record }),
      ...checkRepairPatch({ patch, manifest, allowed: [job.sourcePath], readBefore, failingTests: [job.testPath] }),
    ];
    if (!problems.length) {
      for (const f of patch.files) writeFileSync(join(c.dir, f.path), f.content);
      c.git(['add', '--', ...patch.files.map((f) => f.path)]);
      c.git(['commit', '--quiet', '--no-verify', '-m', 'wip']);
      problems = policyProblems(patch.files.map((f) => ({
        path: f.path, status: 'M',
        patch: c.git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', head, 'HEAD', '--', f.path]).out,
      })));
    }
    if (problems.length) return none(`the patch was refused: ${problems.slice(0, 5).join('; ')}`);
    const provider = String(manifest.provider ?? 'unknown').replace(/[^\w.-]/g, '').slice(0, 40) || 'unknown';
    const spec = cases.get(job.caseKey);
    c.git(['commit', '--quiet', '--amend', '--no-verify', '-m', [
      `Fix ${spec.name.toLowerCase()} (section draft fix)`,
      '',
      `Makes ${job.testPath} pass. Refs #${job.issue}.`,
      '',
      'Section-Draft-Fix: D5986',
      `Section-Draft-Fix-Provider: ${provider}`,
    ].join('\n')]);
    const branch = branchFor(job.issue);
    if (!pushImpl(c.dir, env.GITHUB_REPOSITORY, env.SECTION_DRAFT_FIX_APP_TOKEN, branch)) return none('GitHub refused the push of the draft branch');
    const pr = await app.post('pulls', {
      title: `Draft fix: ${spec.name} (#${job.issue})`, head: branch, base: 'main', draft: true, body: prBody(job, { provider }),
    });
    // The summary names only the branch, which this script built; GitHub's answer (the PR number) goes to the log.
    console.log(`Opened draft PR #${pr.number} on ${branch}`);
    summary(`- Opened the draft PR on \`${branch}\``);
    return { outcome: 'opened', pr: pr.number, branch, provider };
  } finally {
    rmSync(c.dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stage = process.argv[2];
  const run = { plan: planStage, reproduce: reproduceStage, apply: applyStage }[stage];
  if (!run) { console.error('usage: sectionDraftFix.mjs plan|reproduce|apply'); process.exitCode = 2; }
  else Promise.resolve().then(() => run(process.env)).catch((e) => { console.error(`section draft fix: ${stage} failed (${String(e?.message || e).slice(0, 200)})`); process.exitCode = 1; });
}
