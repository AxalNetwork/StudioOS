/**
 * D5986 (#5986): the section draft-fix workflow. An eligible incident, a rejected one, a duplicate delivery and the
 * stop control, through scripts/lib/sectionDraftFix.mjs with stub GitHub clients, a real git repository for the
 * patch, the model runner's own patch, manifest and record fixtures (#6473, #8506), and the workflow as text.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/section_draft_fix_workflow_5986.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ATTEMPT_PREFIX, BRANCH_PREFIX, SWITCH, applyStage, attemptArtifact, branchFor, eventOf, incidentProblem, planStage, prBody, readInputs,
  regressionArgv, reproduceStage, taskFor,
} from '../../scripts/lib/sectionDraftFix.mjs';
import { cases, issueDraft } from '../../scripts/lib/sectionIncidentIssue.mjs';
import { gitIn } from '../../scripts/landing-bot/keeper-merge.mjs';
import { manifestFor, patchFor } from '../../scripts/landing-bot/model/patch.mjs';
import { recordFor } from '../../scripts/landing-bot/model/record.mjs';
import { parseTask } from '../../scripts/landing-bot/model/task.mjs';
import { assertWorkflow, parseJobs } from '../../scripts/landing-bot/workflowGuard.mjs';

delete process.env.GITHUB_OUTPUT;
delete process.env.GITHUB_STEP_SUMMARY;

const ROOT = new URL('../../', import.meta.url);
const WORKFLOW_PATH = '.github/workflows/section-draft-fix.yml';
const WORKFLOW = readFileSync(new URL(WORKFLOW_PATH, ROOT), 'utf8');
const README = readFileSync(new URL('.github/workflows/README.md', ROOT), 'utf8');
const REPO = 'AxalNetwork/StudioOS';
const ISSUE = 4321;
const CASE = 'learning-discovery';
const SPEC = cases.get(CASE);
const BASE = 'b'.repeat(40);
const CONTROLLER = 'c'.repeat(40);

/** A person's dispatch of an operator-reproduced, ordinary, triaged, owned, unclaimed defect: the eligible case. */
const DISPATCH = Object.freeze({
  [SWITCH]: 'true', GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_TRIGGERING_ACTOR: 'operator-person', SDF_ISSUE: String(ISSUE), SDF_CASE: CASE, SDF_BASE_COMMIT: BASE,
  SDF_CLASSIFICATION: 'ordinary-ui-regression', SDF_TOUCHES: '', SDF_EVIDENCE_SOURCE: 'operator-reproduced', SDF_REPRODUCED: 'true',
  SDF_CRITERIA_MET: 'true', SDF_DUPLICATE: 'false', SDF_OWNER_VERIFIED: 'true',
});

const notFound = () => Object.assign(new Error('GitHub GET failed (HTTP 404)'), { status: 404 });
/** The public bug the template files for this case, held by one person. */
const FILED = Object.freeze({ number: ISSUE, state: 'open', labels: [], assignees: [{ login: 'fixture-owner' }],
  body: issueDraft({ repo: REPO, caseId: CASE, key: 'a'.repeat(64), count: 2, revision: BASE }).body });
/** GitHub as the plan and apply jobs read it, for one issue. `reads` lists every GET. */
function github({ issue = FILED, claim = false, openPrs = [], branch = false, prs = [], attempts = [] } = {}) {
  const reads = [];
  const gh = {
    get: async (p) => {
      reads.push(p);
      if (p === `issues/${ISSUE}`) return issue;
      if (p === `git/ref/heads/claim/${ISSUE}`) { if (!claim) throw notFound(); return { object: { sha: 'd'.repeat(40) } }; }
      if (p === `git/commits/${'d'.repeat(40)}`) return { message: `claim #${ISSUE}` };
      if (p.startsWith('pulls?state=open')) return /page=1$/.test(p) ? openPrs : [];
      if (p === `git/ref/heads/${branchFor(ISSUE)}`) { if (!branch) throw notFound(); return { object: { sha: 'e'.repeat(40) } }; }
      if (p.startsWith('pulls?state=all&head=')) return prs;
      if (p.startsWith('actions/artifacts?name=')) return { artifacts: attempts };
      throw new Error(`unexpected GET ${p}`);
    },
  };
  return { gh, reads };
}

async function plan(env = {}, state = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'sdf-plan-'));
  const g = github(state);
  const out = await planStage({ ...DISPATCH, RUNNER_TEMP: tmp, ...env }, { gh: g.gh });
  return { out, reads: g.reads, dir: join(tmp, 'section-draft-fix') };
}

/** A repository whose main holds the case's source file, as the model runner's `head`. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sdf-repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (files) => { for (const [p, t] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), t); } };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write({ [SPEC.file]: 'export const shown = (items) => items.slice(1);\n', [SPEC.test]: "test('lists every item', () => {});\n" });
  git('add', '-A'); git('commit', '-qm', 'base');
  return { dir, head: git('rev-parse', 'HEAD') };
}
const cloneFrom = (f) => (url, sha, root) => {
  const dir = mkdtempSync(join(root, 'clone-'));
  execFileSync('git', ['clone', '-q', f.dir, dir]);
  execFileSync('git', ['checkout', '-q', '--detach', sha], { cwd: dir });
  return { dir, git: gitIn(dir), main: sha };
};

/** The apply job's inputs: the plan the plan job wrote, and the model runner's patch for `files` on `head`. */
function applyInputs(planOut, planDirPath, head, files, { outcome = 'passed', env = {} } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'sdf-apply-'));
  const patchDir = join(tmp, 'patch');
  mkdirSync(patchDir);
  if (files) {
    const changes = files.map(([path, before, after]) => ({ path, before, after }));
    const patchText = JSON.stringify(patchFor({ baseSha: head, changes }));
    writeFileSync(join(patchDir, 'patch.json'), patchText);
    writeFileSync(join(patchDir, 'record.json'), JSON.stringify(recordFor({
      identity: { repository: REPO, run_id: '4242', run_attempt: '1' }, task: parseTask(planOut.task).task, controller: CONTROLLER, head, round: 1, patchText,
    })));
    writeFileSync(join(patchDir, 'manifest.json'), JSON.stringify(manifestFor({ baseSha: head, round: 1, result: { provider: 'claude', model: 'claude-opus-5-5', turns: 2, attempts: [] }, changes })));
  }
  return {
    ...DISPATCH, GITHUB_SHA: CONTROLLER, CONTROLLER_SHA: CONTROLLER, MODEL_HEAD_SHA: head, RUNNER_TEMP: tmp, PLAN_DIR: planDirPath, PATCH_DIR: patchDir,
    REPRODUCED: 'true', MODEL_OUTCOME: outcome, SECTION_DRAFT_FIX_APP_TOKEN: 't', ...env,
  };
}
function appFake() {
  const writes = [];
  const app = { post: async (p, b) => { writes.push(['post', p, b]); return { number: 9999 }; }, patch: async (p, b) => { writes.push(['patch', p, b]); return {}; } };
  return { app, writes };
}
const BROKEN = 'export const shown = (items) => items.slice(1);\n';
const FIXED = 'export const shown = (items) => items.slice(0);\n';

test('#5986: an eligible incident: the gate says yes, the attempt is reserved, the task is fixed text over the allowlisted file', async () => {
  const { out } = await plan();
  assert.equal(out.decision, 'draft');
  assert.deepEqual(out.job, { issue: ISSUE, caseKey: CASE, sourcePath: SPEC.file, testPath: SPEC.test, baseCommit: BASE });
  assert.deepEqual(out.task.allowed_files, [SPEC.file], 'the source file only; never the test');
  assert.deepEqual(out.task.verify.at(-1), regressionArgv(SPEC.test), 'verified by the case\'s regression test');
  assert.deepEqual(out.task.data, {}, 'no data file: no incident, report or comment text reaches the model');
  assert.ok(parseTask(out.task).task, 'the model runner accepts the task');
  assert.doesNotMatch(out.task.instructions, /operator-person|4321/, 'neither the actor nor the issue reaches the model');
  for (const [k, s] of cases) assert.ok(parseTask(taskFor({ issue: 1, caseKey: k, sourcePath: s.file, testPath: s.test, baseCommit: BASE })).task, k);
  assert.equal(attemptArtifact(ISSUE), `${ATTEMPT_PREFIX}${ISSUE}`);
});

test('D5681-p2: a ticked box is not a receipt: the issue must be this case\'s own bug, held by one person', async () => {
  const other = issueDraft({ repo: REPO, caseId: 'help-guide-placement', key: 'a'.repeat(64), count: 2, revision: BASE }).body;
  const unmarked = FILED.body.replace(/<!-- axal-section-incident.*$/, '');
  for (const [issue, reason] of [
    [{ ...FILED, body: other }, 'issue-not-this-incident'],
    [{ ...FILED, body: unmarked }, 'issue-not-this-incident'],
    [{ ...FILED, body: `${FILED.body}\n<!-- axal-section-incident:v1:${'b'.repeat(64)} -->` }, 'issue-not-this-incident'],
    [{ ...FILED, body: null }, 'issue-not-this-incident'],
    [{ ...FILED, assignees: [] }, 'owner-not-assigned'],
    [{ ...FILED, assignees: [{ login: 'a' }, { login: 'b' }] }, 'owner-not-assigned'],
  ]) {
    const { out } = await plan({}, { issue });
    assert.deepEqual([out.decision, out.reason], ['skip', reason]);
  }
  assert.equal(incidentProblem({ ...FILED, body: `S1: Reproduce and repair.\n\n${FILED.body}` }, CASE), null, 'S01\'s work order sits above the template');
});

test('#5986: the regression test must fail on the base commit; a pass, or a missing test, stops the run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdf-target-'));
  mkdirSync(join(dir, SPEC.test, '..'), { recursive: true });
  writeFileSync(join(dir, SPEC.test), '');
  const calls = [];
  const fails = (cmd, args, o) => { calls.push([cmd, args, o.env]); if (args.includes('--test')) throw new Error('exit 1'); };
  assert.equal(reproduceStage({ CASE_KEY: CASE, TARGET_DIR: dir, PATH: '/usr/bin', HOME: '/h', GH_TOKEN: 'secret' }, { run: fails }).reproduced, true);
  assert.deepEqual(calls.at(-1).slice(0, 2), ['node', regressionArgv(SPEC.test).slice(1)], 'the allowlist\'s test path, never the dispatch\'s');
  assert.ok(calls.every(([, , e]) => !('GH_TOKEN' in e) && Object.keys(e).sort().join() === 'CI,HOME,NODE_ENV,PATH'), 'no token or key in the test\'s env');
  assert.equal(reproduceStage({ CASE_KEY: CASE, TARGET_DIR: dir }, { run: () => {} }).reproduced, false, 'a passing test did not reproduce');
  assert.equal(reproduceStage({ CASE_KEY: 'not-a-case', TARGET_DIR: dir }, { run: fails }).reproduced, false);
  assert.equal(reproduceStage({ CASE_KEY: CASE, TARGET_DIR: join(dir, 'missing') }, { run: fails }).reproduced, false);
  assert.equal(reproduceStage({ CASE_KEY: CASE, TARGET_DIR: dir }, { run: (c, a) => { throw new Error(a.includes('--test') ? 'x' : 'prepare failed'); } }).reproduced, false, 'a base commit that cannot be prepared is not a reproduction');
});

test('#5986: an eligible incident ends in exactly one draft PR on its own branch, carrying only the source fix', async () => {
  const { out, dir } = await plan();
  const f = fixture();
  const env = applyInputs(out, dir, f.head, [[SPEC.file, BROKEN, FIXED]]);
  const { app, writes } = appFake();
  const pushes = [];
  const res = await applyStage(env, { gh: github().gh, app, clone: cloneFrom(f), pushImpl: (d, repo, token, ref) => {
    pushes.push(ref);
    assert.equal(readFileSync(join(d, SPEC.file), 'utf8'), FIXED);
    assert.deepEqual(execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], { cwd: d, encoding: 'utf8' }).trim().split('\n'), [SPEC.file]);
    return true;
  } });
  assert.deepEqual([res.outcome, res.pr, res.branch], ['opened', 9999, `${BRANCH_PREFIX}${ISSUE}`]);
  assert.deepEqual(pushes, [`${BRANCH_PREFIX}${ISSUE}`], 'one branch');
  assert.equal(writes.length, 1, 'one write: the PR');
  const [, path, body] = writes[0];
  assert.equal(path, 'pulls');
  assert.equal(body.draft, true, 'a draft');
  assert.deepEqual([body.base, body.head], ['main', `${BRANCH_PREFIX}${ISSUE}`]);
  assert.match(body.body, new RegExp(`^Refs #${ISSUE}$`, 'm'));
  assert.doesNotMatch(body.body, /\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #\d/i, 'never closes the incident: recovery is #5987\'s');
  assert.ok(body.body.includes(SPEC.test), 'names the regression test it carries');
  assert.equal(body.body, prBody(out.job, { provider: 'claude' }));
});

test('#5986: rejected incidents: the gate\'s refusal ends the run with no attempt, no task and no write', async () => {
  for (const [name, env, reason] of [
    ['security finding', { SDF_CLASSIFICATION: 'security' }, 'excluded-security-finding'],
    ['touches a migration', { SDF_TOUCHES: 'data-migration' }, 'excluded-data-migration'],
    ['offline fixture', { SDF_EVIDENCE_SOURCE: 'offline-fixture' }, 'evidence-untrusted'],
    ['not reproduced', { SDF_REPRODUCED: 'false' }, 'not-reproduced'],
    ['triage duplicate', { SDF_DUPLICATE: 'true' }, 'duplicate-incident'],
    ['no eligible owner', { SDF_OWNER_VERIFIED: 'false' }, 'no-eligible-owner'],
    ['a bot dispatched it', { GITHUB_TRIGGERING_ACTOR: 'landing-bot[bot]' }, 'self-generated-event'],
    ['not a dispatch', { GITHUB_EVENT_NAME: 'push' }, 'self-generated-event'],
    ['case not allowlisted', { SDF_CASE: 'anything-else' }, 'case-not-allowlisted'],
    ['base commit not a sha', { SDF_BASE_COMMIT: 'main' }, 'invalid-input'],
    ['a boolean that is not one', { SDF_CRITERIA_MET: 'yes' }, 'invalid-input'],
    ['text in an input', { SDF_TOUCHES: 'see the Slack thread' }, 'invalid-input'],
  ]) {
    const { out, dir } = await plan(env);
    assert.deepEqual([out.decision, out.reason], ['skip', reason], name);
    assert.equal(out.task, undefined, name);
    assert.ok(existsSync(join(dir, 'plan.json')), name);
  }
  const closed = await plan({}, { issue: { number: ISSUE, state: 'closed', labels: [] } });
  assert.deepEqual([closed.out.decision, closed.out.reason], ['skip', 'issue-not-open']);
  const claimed = await plan({}, { claim: true });
  assert.deepEqual([claimed.out.decision, claimed.out.reason], ['skip', 'existing-claim'], 'a session\'s claim');
  const working = await plan({}, { issue: { number: ISSUE, state: 'open', labels: [{ name: 'state:in-progress' }] } });
  assert.deepEqual([working.out.decision, working.out.reason], ['skip', 'in-flight-work']);
  // And an apply handed a plan that said no opens nothing.
  const { out, dir } = await plan({ SDF_CLASSIFICATION: 'security' });
  const { app, writes } = appFake();
  const res = await applyStage(applyInputs(out, dir, 'a'.repeat(40), null), { gh: github().gh, app, clone: () => assert.fail('no clone'), pushImpl: () => assert.fail('no push') });
  assert.equal(res.outcome, 'none');
  assert.equal(writes.length, 0);
});

test('#5986: duplicate delivery: a second dispatch for the same issue updates nothing and exits', async () => {
  const branchPr = { number: 9999, body: `Refs #${ISSUE}`, head: { ref: branchFor(ISSUE) } };
  for (const [name, state, reason] of [
    ['the draft is open', { openPrs: [branchPr], branch: true, prs: [branchPr] }, 'open-pr'],
    ['the draft is open with its body edited', { openPrs: [{ ...branchPr, body: '' }] }, 'open-pr'],
    ['a session PR names the issue', { openPrs: [{ number: 5, body: `Fixes #${ISSUE}`, head: { ref: 'agent/claude/x' } }] }, 'open-pr'],
    ['the branch is left from an earlier run', { branch: true }, 'branch-exists'],
    ['the draft was closed', { prs: [{ ...branchPr, state: 'closed' }] }, 'pr-exists'],
    ['two earlier attempts', { attempts: [{ id: 1, workflow_run: { id: 11 } }, { id: 2, workflow_run: { id: 12 } }] }, 'attempt-budget-exhausted'],
    ['another issue\'s draft is open', { openPrs: [{ number: 6, body: 'Refs #1', head: { ref: `${BRANCH_PREFIX}1` } }] }, 'concurrency-budget-exhausted'],
  ]) {
    const { out } = await plan({}, state);
    assert.deepEqual([out.decision, out.reason], ['skip', reason], name);
  }
  // One earlier attempt leaves one more; this run's own reservation never counts against itself.
  assert.equal((await plan({}, { attempts: [{ id: 1, workflow_run: { id: 11 } }] })).out.decision, 'draft');
  assert.equal((await plan({}, { attempts: [{ id: 3, workflow_run: { id: 4242 } }] })).out.decision, 'draft');
  // A re-run of the same run acts again on nothing.
  assert.deepEqual((await plan({ GITHUB_RUN_ATTEMPT: '2' })).out.reason, 'rerun');
  // Two deliveries planned together: the first opens its draft; the second's apply asks the gate again and stops.
  const first = await plan();
  const second = await plan({ GITHUB_RUN_ID: '4243' });
  assert.equal(second.out.decision, 'draft');
  const f = fixture();
  const { app, writes } = appFake();
  let pushes = 0;
  const env = applyInputs(second.out, second.dir, f.head, [[SPEC.file, BROKEN, FIXED]], { env: { GITHUB_RUN_ID: '4243' } });
  const res = await applyStage(env, { gh: github({ openPrs: [branchPr], branch: true, prs: [branchPr] }).gh, app, clone: () => assert.fail('no clone'), pushImpl: () => { pushes += 1; return true; } });
  assert.deepEqual([res.outcome, res.why, pushes, writes.length], ['none', 'open-pr', 0, 0]);
  assert.equal(first.out.decision, 'draft');
});

test('#5986: the stop control: with the switch off the gate answers stopped, GitHub is not read and nothing is written', async () => {
  for (const value of [undefined, '', 'false', 'TRUE', 'dispatch']) {
    const { out, reads } = await plan({ [SWITCH]: value });
    assert.deepEqual([out.decision, out.reason], ['skip', 'stopped'], String(value));
    assert.deepEqual(reads, [], 'reads nothing');
  }
  // Turned off after the plan: the apply job stops before any clone, push or PR.
  const { out, dir } = await plan();
  const f = fixture();
  const { app, writes } = appFake();
  const res = await applyStage(applyInputs(out, dir, f.head, [[SPEC.file, BROKEN, FIXED]], { env: { [SWITCH]: 'false' } }), {
    gh: github().gh, app, clone: () => assert.fail('no clone'), pushImpl: () => assert.fail('no push'),
  });
  assert.deepEqual([res.outcome, res.why, writes.length], ['none', 'stopped', 0]);
  // In the workflow: the first job runs only with the variable `true`, and every other job needs it.
  const { jobs } = parseJobs(WORKFLOW);
  const planJob = jobs.find((j) => j.id === 'plan').lines.join('\n');
  assert.match(planJob, /vars\.SECTION_DRAFT_FIX_ENABLED == 'true'/);
  for (const id of ['reproduce', 'draft', 'apply']) assert.match(jobs.find((j) => j.id === id).lines.join('\n'), /needs: (plan|\[plan)/, id);
  assert.match(README, /`section-draft-fix\.yml`[^\n]*\*\*Stop:\*\* set `SECTION_DRAFT_FIX_ENABLED`[^\n]*\*\*Roll back:\*\* close each open PR whose head is `section-draft\/\*`/);
});

test('#5986: failed tests leave no PR; a patch outside the source file is refused', async () => {
  const { out, dir } = await plan();
  const f = fixture();
  for (const [name, files, opts, why] of [
    ['no patch passed', null, { outcome: 'no_patch' }, /no patch passed/],
    ['not reproduced', [[SPEC.file, BROKEN, FIXED]], { env: { REPRODUCED: 'false' } }, /did not fail on the base commit/],
  ]) {
    const { app, writes } = appFake();
    const res = await applyStage(applyInputs(out, dir, f.head, files, opts), { gh: github().gh, app, clone: () => assert.fail('no clone'), pushImpl: () => assert.fail('no push') });
    assert.equal(res.outcome, 'none', name);
    assert.match(res.why, why, name);
    assert.equal(writes.length, 0, name);
  }
  for (const [name, files] of [
    ['edits the regression test', [[SPEC.test, "test('lists every item', () => {});\n", '']]],
    ['adds another file', [[SPEC.file, BROKEN, FIXED], ['frontend/src/pages/learning/other.js', null, 'export {};\n']]],
  ]) {
    const { app, writes } = appFake();
    const res = await applyStage(applyInputs(out, dir, f.head, files), { gh: github().gh, app, clone: cloneFrom(f), pushImpl: () => assert.fail('no push') });
    assert.equal(res.outcome, 'none', name);
    assert.match(res.why, /the patch was refused/, name);
    assert.equal(writes.length, 0, name);
  }
});

test('#5986: the step summary escapes what it repeats: a refused patch\'s path cannot add Markdown or a line', async () => {
  const { out, dir } = await plan();
  const f = fixture();
  const sink = join(mkdtempSync(join(tmpdir(), 'sdf-summary-')), 'summary.md');
  const hostile = 'frontend/src/pages/learning/[x](https://example.invalid)<b>.js';
  const { app, writes } = appFake();
  process.env.GITHUB_STEP_SUMMARY = sink;
  try {
    const res = await applyStage(applyInputs(out, dir, f.head, [[SPEC.file, BROKEN, FIXED], [hostile, null, 'export {};\n']]), {
      gh: github().gh, app, clone: cloneFrom(f), pushImpl: () => assert.fail('no push'),
    });
    assert.equal(res.outcome, 'none');
    assert.ok(res.why.includes(hostile), 'the refusal names the path');
  } finally {
    delete process.env.GITHUB_STEP_SUMMARY;
  }
  const text = readFileSync(sink, 'utf8');
  assert.equal(writes.length, 0);
  assert.match(text, /^- Nothing opened: the patch was refused/m);
  assert.ok(!text.includes('[x](https://example.invalid)') && !text.includes('<b>'), 'no live link or tag');
  assert.ok(text.includes('\\[x\\]\\(https://example.invalid\\)\\<b\\>'), 'escaped, still readable');
});

test('#5986: inputs arrive as env vars and are checked; only a person\'s dispatch is an operator event', () => {
  assert.equal(readInputs({ SDF_ISSUE: '0' }).issue, null);
  assert.equal(readInputs({ SDF_ISSUE: '12 ' }).issue, null, 'nothing is trimmed');
  assert.equal(readInputs({ SDF_BASE_COMMIT: 'B'.repeat(40) }).baseCommit, null);
  assert.deepEqual(readInputs({ SDF_TOUCHES: 'deploy,security' }).touches, ['deploy', 'security']);
  assert.equal(readInputs({ SDF_TOUCHES: 'a,'.repeat(9) + 'a' }).touches, null);
  assert.deepEqual(eventOf({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_TRIGGERING_ACTOR: 'someone' }).origin, 'operator');
  assert.deepEqual(eventOf({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_TRIGGERING_ACTOR: 'x[bot]' }).origin, 'automation');
  assert.deepEqual(eventOf({ GITHUB_EVENT_NAME: 'workflow_dispatch' }).origin, 'automation', 'no actor is not a person');
});

test('#5986: the workflow: dispatch only, inputs as env vars, minimum permissions, no secret beyond the landing bot\'s', () => {
  const top = WORKFLOW.split('\njobs:')[0];
  const on = /\non:\n([\s\S]*?)\n\S/.exec(top)[1];
  assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['workflow_dispatch'], 'its own pushes and PRs cannot start it');
  assert.deepEqual(/case:\n[\s\S]*?options:\n((?: {10}- .+\n)+)/.exec(on)[1].trim().split('\n').map((l) => l.trim().slice(2)), [...cases.keys()], 'the case choice is the allowlist');
  assert.match(top, /\npermissions: \{\}\n/);
  // No expression inside any `run:` block.
  const lines = WORKFLOW.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run: ?(.*)$/.exec(lines[i]);
    if (!m) continue;
    const block = [m[2]];
    for (let k = i + 1; k < lines.length && (lines[k].trim() === '' || lines[k].length - lines[k].trimStart().length > m[1].length); k++) block.push(lines[k]);
    assert.doesNotMatch(block.join('\n'), /\$\{\{/, `line ${i + 1}`);
  }
  for (const input of ['issue', 'case', 'base_commit', 'classification', 'touches', 'evidence_source', 'reproduced', 'criteria_met', 'duplicate', 'owner_verified']) {
    assert.match(WORKFLOW, new RegExp(`SDF_[A-Z_]+: \\$\\{\\{ inputs\\.${input} \\}\\}`), input);
  }
  const { jobs } = parseJobs(WORKFLOW);
  const perms = (id) => /permissions:\n((?: {6}[a-z-]+: \w+\n)+)/.exec(jobs.find((j) => j.id === id).lines.join('\n') + '\n')[1].trim().split('\n').map((l) => l.trim());
  assert.deepEqual(perms('plan'), ['contents: read', 'pull-requests: read', 'issues: read', 'actions: read']);
  assert.deepEqual(perms('reproduce'), ['contents: read']);
  assert.deepEqual(perms('draft'), ['contents: read', 'id-token: write']);
  assert.deepEqual(perms('apply'), ['contents: read', 'pull-requests: read', 'issues: read', 'actions: read']);
  assert.deepEqual(jobs.map((j) => j.environment), [null, null, null, 'landing-bot']);
  const reproduce = jobs.find((j) => j.id === 'reproduce').lines.join('\n');
  assert.doesNotMatch(reproduce, /secrets\.|environment:|token/i, 'the base commit\'s code runs with no secret');
  assert.deepEqual([...new Set([...WORKFLOW.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))], ['LANDING_BOT_APP_ID', 'LANDING_BOT_APP_PRIVATE_KEY']);
  assert.match(WORKFLOW, /permission-contents: write\n\s+permission-pull-requests: write\n/);
  const code = WORKFLOW.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /permission-(issues|workflows|actions|administration|deployments)|deployments: write|wrangler|slack/i, 'no deploy, migration or Slack capability');
  assert.match(jobs.find((j) => j.id === 'draft').lines.join('\n'), /uses: \.\/\.github\/workflows\/landing-bot-model\.yml/, 'the existing model runner');
  for (const j of jobs.filter((x) => x.id !== 'draft')) assert.match(j.lines.join('\n'), /timeout-minutes: \d+/, j.id);
  assertWorkflow(new URL(WORKFLOW_PATH, ROOT).pathname);
});

test('D5681-p2: an owner removed after the plan stops the apply job: no clone, no branch, no PR', async () => {
  const { out, dir } = await plan();
  assert.equal(out.decision, 'draft');
  const { app, writes } = appFake();
  const res = await applyStage(applyInputs(out, dir, 'a'.repeat(40), [[SPEC.file, BROKEN, FIXED]]), {
    gh: github({ issue: { ...FILED, assignees: [] } }).gh, app, clone: () => assert.fail('no clone'), pushImpl: () => assert.fail('no push') });
  assert.deepEqual([res.outcome, res.why], ['none', 'owner-not-assigned']);
  assert.deepEqual(writes, []);
});
