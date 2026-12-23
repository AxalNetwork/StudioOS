#!/usr/bin/env node
/**
 * D4130 (not a check): cuts `npm run test:drift` into the parts CI runs in
 * parallel, derived from `package.json` — the frontend and worker suites as
 * `--test-shard` shards (`SHARDS`), everything else as `rest`. `--list` prints
 * the parts; `<part>` runs one. `frontend/test/ci_suite_parts_4130.test.mjs`
 * holds the union to the suite and ci.yml's matrix to the parts. Locally, run
 * the whole suite with `npm run test:drift`.
 *
 * D5609 (#5609): test:drift parts derived from package scripts. SHARDS is the
 * only count source. --plan <timings.json> writes suite-plan.json and emits
 * a compact JSON array of names; --without-rest omits rest from that array.
 * <part> --plan-file <path> validates exact-once coverage before executing
 * the current package command with explicit files. No node count sharding.
 * --list prints names only; local npm run test:drift remains unchanged.
 * --plan --equal-weights reads no timings file (D7108 part 2: merge_group).
 * D8693: every plan ci.yml writes, on every event, is `--plan --equal-weights`.
 *
 * D6464 (#6464): under merge_group only, a node:test command also writes its
 * failed tests (lib/failedTestsReporter.mjs). When it fails and every failed
 * test is on scripts/flaky-tests.json, in a file the queue entry did not
 * change, those files run once more; a pass is written to the job summary as
 * "flaky, retried". Nothing else is ever retried, and never on PRs or pushes.
 *
 * D7125 (#7125): under merge_group only, a failure that stands is printed as
 * `::error title=ci-failure-id::<file> › <test>` (at most 5 per command), or
 * `guard › <command>` for a command that is not node:test, so the queue-stall
 * alert can read which failure a candidate had without its 44,000-line log.
 */
import { readFileSync, writeFileSync, globSync, appendFileSync, existsSync, rmSync, mkdirSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { planParts, assertExactOnce, newestMainArtifact, runEvidence } from './lib/shardPlan.mjs';
import { buildGenerated } from './build-generated.mjs';
import { failureReport, guardReports } from './lib/ciFailures.mjs';
import { completionProblem, retryDecision } from './lib/flakyTests.mjs';

/** How many shards each long test script is cut into. */
export const SHARDS = Object.freeze({
  'test:frontend': 2,
  'test:worker': 6,
});

/** The name of the part that runs every step of test:drift not in SHARDS. */
export const REST = 'rest';

/**
 * D7108 part 2: `--plan --equal-weights` plans with no timings at all. The
 * merge-queue shards use it, so their plan is a pure function of the commit.
 */
export const EQUAL_WEIGHTS = '--equal-weights';

const SHARD_NAME = (script, i, n) => `${script.replace(/^test:/, '')}-${i}-of-${n}`;

/** Separate the node invocation from its test patterns; refuse compound commands. */
export function testCommand(cmd) {
  if (/&&|\|\||;/.test(cmd)) throw new Error(`cannot shard a compound command: ${cmd}`);
  if (/--test-shard/.test(cmd)) throw new Error(`already sharded: ${cmd}`);
  const marks = cmd.split(' ').filter((w) => w === '--test').length;
  if (marks !== 1) throw new Error(`expected exactly one --test in: ${cmd}`);
  const at = cmd.indexOf(' --test ');
  if (at < 0) throw new Error(`expected test files in: ${cmd}`);
  const patterns = cmd.slice(at + 8).match(/'[^']*'|"[^"]*"|\S+/g) || [];
  if (!patterns.length) throw new Error('no test files');
  return { prefix: cmd.slice(0, at + 8), patterns: patterns.map((s) => s.replace(/^['"]|['"]$/g, '')) };
}

export function suiteFiles(cmd, root = process.cwd()) {
  return [...new Set(testCommand(cmd).patterns.flatMap((p) => [...globSync(p, { cwd: root })]))].sort();
}

const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

export function plannedCommand(cmd, files) {
  if (!files.length) throw new Error('empty planned part');
  for (const file of files) if (!/^[\w./-]+\.test\.(?:mjs|ts)$/.test(file) || file.split('/').includes('..')) throw new Error(`unsafe test path: ${file}`);
  return testCommand(cmd).prefix + files.map(quote).join(' ');
}

/** Whether a part command is one node:test run this file can re-run by file. */
export function isNodeTest(cmd) {
  try { testCommand(cmd); return true; } catch { return false; }
}

/** D6464: the same command, with TAP kept on stdout and failed tests written to `out`. */
export function withFailureReporter(cmd, out, reporter) {
  return withFailureReporters(cmd, [{ reporter, out }]);
}

/** D5502: construct each reporter/destination pair together, once, from the parsed command. */
export function withFailureReporters(cmd, reporters) {
  const { prefix } = testCommand(cmd);
  const at = prefix.length - ' --test '.length;
  const pairs = reporters.map(({ reporter, out }) => ` --test-reporter=${quote(reporter)} --test-reporter-destination=${quote(out)}`).join('');
  return `${cmd.slice(0, at)} --test-reporter=tap --test-reporter-destination=stdout${pairs}${cmd.slice(at)}`;
}

/** D10253: recover the reported failures and an independently validated end marker. */
export function readFailureRun(path) {
  try {
    const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    const failures = rows.filter(f => typeof f?.file === 'string' && typeof f?.test === 'string');
    const end = rows.at(-1);
    const complete = end?.end === true && Array.isArray(end.files) && end.files.every(f => typeof f === 'string')
      && rows.length === failures.length + 1;
    return { failures, end: complete ? end : null };
  } catch { return { failures: [], end: null }; }
}

export function readFailures(path) {
  return readFailureRun(path).failures;
}

/** D6464: the tracked list; a missing or malformed file is an empty list, so nothing retries. */
export function readFlakyList(root) {
  try {
    const data = JSON.parse(readFileSync(resolve(root, 'scripts/flaky-tests.json'), 'utf8'));
    return Array.isArray(data?.tests) ? data.tests : [];
  } catch { return []; }
}

/** D6464: files the merge-queue entry changed against its base, or null when they cannot be read. */
export function queueChangedFiles(root, env = process.env, run = spawnSync) {
  let base; let head;
  try { ({ base_sha: base, head_sha: head } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).merge_group || {}); }
  catch { return null; }
  if (!/^[0-9a-f]{40}$/.test(base || '') || !/^[0-9a-f]{40}$/.test(head || '')) return null;
  const diff = () => run('git', ['diff', '--name-only', base, head], { cwd: root, encoding: 'utf8' });
  let r = diff();
  if (r.status !== 0) {
    run('git', ['fetch', '--no-tags', '--depth=1', 'origin', base], { cwd: root, encoding: 'utf8' });
    r = diff();
  }
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

/**
 * D6464: after `cmd` failed under merge_group, re-run its failed files once
 * when retryDecision allows it. Returns { status, lines }: status 0 only when
 * the retry ran and passed; `lines` go to the log and the job summary.
 */
export function retryFailed({ cmd, failures, list, changedFiles, event, execution, report, plannedFiles, exec }) {
  const decision = retryDecision({ event, failures, list, changedFiles, execution, report, plannedFiles });
  if (!decision.retry) return { status: 1, lines: [`No retry: ${decision.reason}.`] };
  const again = plannedCommand(cmd, decision.files);
  const status = exec(again, decision.files);
  const named = failures.map((f) => `- \`${f.file}\` › ${f.test}`);
  return status === 0
    ? { status: 0, lines: ['### Flaky, retried', `These listed flaky tests failed, and their files passed on one retry (\`scripts/flaky-tests.json\`):`, ...named] }
    : { status: status || 1, lines: ['### Flaky retry failed', 'These listed flaky tests failed, and failed again on their one retry:', ...named] };
}

/**
 * The parts, in order: [{ name, commands }]. `scripts` is package.json's
 * `scripts` object.
 */
export function partsOf(scripts, shards = SHARDS) {
  const drift = scripts['test:drift'];
  if (typeof drift !== 'string' || !drift.trim()) throw new Error('package.json has no test:drift script');
  const steps = drift.split(' && ').map((s) => s.trim());
  const parts = [];
  const rest = [];
  const seen = new Set();
  for (const step of steps) {
    const m = /^npm run (\S+)$/.exec(step);
    const n = m && shards[m[1]];
    if (!n) { rest.push(step); continue; }
    if (seen.has(m[1])) throw new Error(`test:drift runs ${m[1]} twice`);
    seen.add(m[1]);
    const cmd = scripts[m[1]];
    if (typeof cmd !== 'string') throw new Error(`test:drift names ${m[1]}, which package.json does not define`);
    testCommand(cmd);
    for (let i = 1; i <= n; i++) parts.push({ name: SHARD_NAME(m[1], i, n), script: m[1], commands: [cmd] });
  }
  for (const name of Object.keys(shards)) {
    if (!seen.has(name)) throw new Error(`SHARDS names ${name}, which test:drift does not run`);
  }
  if (rest.length) parts.push({ name: REST, commands: rest });
  return parts;
}

export function buildPlan(scripts, timings = {}, root = process.cwd(), shards = SHARDS) {
  const parts = partsOf(scripts, shards);
  for (const [script, count] of Object.entries(shards)) {
    const files = suiteFiles(scripts[script], root);
    if (files.length < count) throw new Error(`${script}: fewer files than parts`);
    const packed = planParts({ files, timings, parts: count });
    parts.filter((p) => p.script === script).forEach((p, i) => Object.assign(p, packed[i], { commands: [plannedCommand(scripts[script], packed[i].files)] }));
  }
  return { version: 1, parts };
}

export function validatePlan(plan, scripts, root = process.cwd()) {
  const expected = partsOf(scripts);
  const identity = (p) => ({ name: p.name, script: p.script });
  if (plan.version !== 1 || JSON.stringify(plan.parts.map(identity)) !== JSON.stringify(expected.map(identity))) throw new Error('plan part names/scripts do not match SHARDS');
  for (const script of Object.keys(SHARDS)) assertExactOnce(plan.parts.filter((p) => p.script === script), suiteFiles(scripts[script], root));
  // Execute commands derived from current package scripts, never artifact command text.
  return expected.map((p) => p.script ? { ...p, commands: [plannedCommand(scripts[p.script], plan.parts.find((q) => q.name === p.name).files)] } : p);
}

/** #5608's artifact keeps metadata outside the per-test timing map. */
export function timingsOf(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid timings artifact');
  if (!Object.hasOwn(input, 'tests')) return input;
  if (!input.tests || typeof input.tests !== 'object' || Array.isArray(input.tests)) throw new Error('invalid timing tests');
  // D10230: an incomplete trace's timings are not weights. Equal weights, as for a missing artifact.
  if (input.complete !== true) return {};
  return Object.fromEntries(Object.entries(input.tests).map(([file, row]) => [file, row.wallMs]));
}

/**
 * D8626: whether this part was routed to the capacity coordinator, so this job only reports it. Only a planned
 * Worker part, only in a merge-queue run, and only with the exact pair ci.yml derives from the trusted planner's
 * `accepted` output: anything else, including a part of another script, runs here as it always has.
 */
export function routedToCoordinator(env, part) {
  return env.CAPACITY_ROUTED === 'true' && env.GITHUB_EVENT_NAME === 'merge_group' && part?.script === 'test:worker'
    && /^worker-\d+-of-\d+$/.test(part.name ?? '')
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(env.CAPACITY_REQUEST_ID ?? '');
}

function main(argv) {
  if (argv[0] === '--main-artifact') {
    const artifacts = JSON.parse(readFileSync(argv[1], 'utf8')).artifacts;
    const commits = JSON.parse(readFileSync(argv[2], 'utf8'));
    if (!Array.isArray(artifacts) || !Array.isArray(commits) ||
        !artifacts.every(row => row && typeof row.name === 'string' && typeof row.created_at === 'string' &&
          typeof row.expired === 'boolean' && Number.isSafeInteger(row.id) && row.id > 0) ||
        !commits.every(row => row && typeof row.sha === 'string' && row.sha.length > 0)) {
      throw new Error('invalid timing artifact or main commit inventory');
    }
    const artifact = newestMainArtifact(artifacts, commits);
    if (artifact) {
      console.log(artifact.id);
      // D10230: stdout stays the bare id the shell reads; stderr says how much the pick's run is known to prove.
      console.error(`timing artifact ${artifact.id}: run ${runEvidence(artifact) === 'verified-success' ? 'concluded success' : "conclusion unavailable from the artifact listing; only the file's own complete flag makes its weights usable"}`);
    }
    return 0;
  }
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const parts = partsOf(scripts);
  const arg = argv[0];
  if (arg === '--plan') {
    // A missing timings artifact means equal weights; malformed data is a failed plan.
    // D7108 part 2: --equal-weights pins the input to {} and reads no file, so
    // every merge-queue shard computes the same plan from its checkout alone.
    let timings = {};
    if (argv[1] !== EQUAL_WEIGHTS) try {
      const input = JSON.parse(readFileSync(resolve(root, argv[1]), 'utf8'));
      // #5608 emits commit metadata plus per-test wallMs/exitCode.
      timings = timingsOf(input);
    }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const plan = buildPlan(scripts, timings, root);
    writeFileSync(resolve(root, 'suite-plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
    console.log(JSON.stringify(plan.parts.filter((p) => !argv.includes('--without-rest') || p.name !== REST).map((p) => p.name)));
    return 0;
  }
  if (arg === '--list') {
    for (const p of parts) console.log(p.name);
    return 0;
  }
  const index = argv.indexOf('--plan-file');
  if (index < 0 || !argv[index + 1]) throw new Error('a part requires --plan-file <path>');
  const planned = validatePlan(JSON.parse(readFileSync(resolve(root, argv[index + 1]), 'utf8')), scripts, root);
  const part = planned.find((p) => p.name === arg);
  if (!part) {
    console.error(`test-drift-parts: unknown part "${arg}". Parts: ${parts.map((p) => p.name).join(', ')}`);
    return 2;
  }
  // D8626: a merge-queue Worker part the capacity coordinator accepted runs there, and its result is the
  // App-owned ci-capacity/full-suite check on this commit; running it here too would test it twice.
  if (routedToCoordinator(process.env, part)) {
    console.log(`${part.name} runs through the capacity coordinator, request ${process.env.CAPACITY_REQUEST_ID}; its result is ci-capacity/full-suite on this commit.`);
    return 0;
  }
  // Direct test commands have no npm pretest hook (D5612). Read-only
  // planner modes keep stdout reserved for their machine-readable result.
  const generated = buildGenerated();
  const env = { ...process.env };
  if (env.TEST_TRACE_DIR) {
    const tracer = pathToFileURL(resolve(root, 'scripts/ci/test-tracer.mjs')).href;
    env.NODE_OPTIONS = [env.NODE_OPTIONS, `--import=${tracer}`].filter(Boolean).join(' ');
    env.TEST_TRACE_ROOT = root;
  }
  const sh = (command) => spawnSync('sh', ['-c', command], { cwd: root, stdio: 'inherit', env });
  const early = queuePreflight({ env: { ...env, CI_FAILURE_PART: part.name }, root, sh });
  if (early !== 0) return early;
  if (generated !== 0) {
    if (part.name === REST) runPart({ commands: ['npm run test:guards'], env: { ...env, CI_FAILURE_PART: part.name }, root, sh });
    return generated;
  }
  return runPart({ commands: part.commands, env: { ...env, CI_FAILURE_PART: part.name }, root, sh, continueIndependent: part.name === REST });
}

/**
 * D8416: what every part of a merge-queue run checks before its own commands. A candidate can hold a workflow
 * that does not parse when neither main nor the PR does (two PRs add the same job key and merge without a
 * conflict), and the queue's matrix is fail-fast, so the first part to get here stops the others. Each command
 * is also one of test:guards', so the full-suite verdict still includes it.
 */
export const QUEUE_PREFLIGHT = Object.freeze(['node scripts/check-production-credentials.mjs']);

/** D8416: run QUEUE_PREFLIGHT for a queue candidate only; a failure is recorded and annotated as any command's is. */
export function queuePreflight({ env = process.env, ...options }) {
  if (env.GITHUB_EVENT_NAME !== 'merge_group') return 0;
  return runPart({ ...options, env, commands: QUEUE_PREFLIGHT, continueIndependent: false });
}

/** D5505: Actions PR runs identify the head while GITHUB_SHA identifies the tested merge. */
export function reportHeadSha(env = process.env) {
  let head = env.GITHUB_SHA;
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    try { head = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request?.head?.sha; }
    catch { return null; }
  }
  return /^[a-f0-9]{40}$/.test(head || '') ? head : null;
}

/**
 * Run one part's commands in order; the first that fails ends the part with its exit status. Under merge_group a
 * failed node:test command may retry its listed flaky tests once (D6464), and a failure that stands publishes its
 * identity as `ci-failure-id` annotations (D7125). A complete passing retry may pass the part. Both
 * executions keep their own result in the same Actions attempt's evidence.
 */
export function runPart(options) {
  // The reporters' files sit in a folder only this process can read, under a name no one else can guess or create first.
  const scratch = mkdtempSync(join(tmpdir(), 'test-drift-part-'));
  try { return runPartIn(scratch, options); } finally { rmSync(scratch, { recursive: true, force: true }); }
}
function runPartIn(scratch, { commands, env = process.env, root = process.cwd(), sh, log = console.log, error = console.error,
  flakyList = () => readFlakyList(root), changedFiles = () => queueChangedFiles(root, env), continueIndependent = false }) {
  const event = env.GITHUB_EVENT_NAME;
  const headSha = reportHeadSha(env);
  const reports = [];
  let firstStatus = 0;
  const record = (path, status, { execution, signal, knownFailures = [], incomplete = false } = {}) => {
    if (!env.CI_FAILURE_DIR) return;
    let failures = knownFailures, files = [], uncertainFiles = [], complete = false;
    try {
      const rows = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      const end = rows.at(-1);
      failures = status === 0 ? [] : rows.filter(r => r.file);
      files = end?.files || [];
      uncertainFiles = Array.isArray(end?.uncertainFiles) ? end.uncertainFiles : [];
      complete = end?.end === true && end.complete === true && Array.isArray(end.uncertainFiles) && [0, 1].includes(status)
        && !signal && !incomplete;
    } catch { /* Keep the process result and any named failures from the retry reporter. */ }
    reports.push({ ...failureReport({ failures, files, uncertainFiles, complete, status, testedSha: env.GITHUB_SHA,
      headSha, baseSha: env.CI_FAILURE_BASE, runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, part: env.CI_FAILURE_PART }),
      ...(execution ? { execution, signal: signal ?? null } : {}) });
    publish();
  };
  const publish = () => {
    if (!env.CI_FAILURE_DIR) return;
    try {
      mkdirSync(env.CI_FAILURE_DIR, { recursive: true });
      const limit = 1024 * 1024;
      let encoded = JSON.stringify(reports);
      if (Buffer.byteLength(encoded) > limit) {
        const partial = reports.map(r => ({ ...r, complete: false, files: [], coverageIds: [] }));
        encoded = JSON.stringify(partial);
        error('CI diagnostic evidence exceeded the size limit. File coverage was omitted.');
        if (Buffer.byteLength(encoded) > limit) {
          encoded = JSON.stringify(partial.map(r => ({ ...r, omittedFailures: r.failures.length, failures: [] })));
          error('CI diagnostic evidence exceeded the size limit after dropping coverage. Failure details were omitted.');
        }
      }
      writeFileSync(resolve(env.CI_FAILURE_DIR, 'failures.json'), encoded);
    } catch { error('CI diagnostic evidence could not be written; original test status is unchanged.'); }
  };
  for (const [i, cmd] of commands.entries()) {
    const guards = cmd === 'npm run test:guards';
    const guardOutput = resolve(root, 'guard-results.json');
    if (guards && existsSync(guardOutput)) rmSync(guardOutput);
    const watch = event === 'merge_group' && isNodeTest(cmd);
    const out = join(scratch, `failed-tests-${i}.jsonl`);
    const evidence = join(scratch, `ci-evidence-${i}.jsonl`);
    const reporters = watch ? [{ reporter: resolve(root, 'scripts/lib/failedTestsReporter.mjs'), out }] : [];
    if (env.CI_FAILURE_DIR && isNodeTest(cmd)) {
      reporters.push({ reporter: resolve(root, 'scripts/lib/ciFailureReporter.mjs'), out: evidence });
    }
    const run = reporters.length ? withFailureReporters(cmd, reporters) : cmd;
    log(`\n> ${run}\n`);
    const r = sh(run);
    let guardRows = [];
    if (guards) {
      try {
        guardRows = guardReports(JSON.parse(readFileSync(guardOutput, 'utf8')), {
          testedSha: env.GITHUB_SHA, headSha, baseSha: env.CI_FAILURE_BASE, runId: env.GITHUB_RUN_ID,
          attempt: env.GITHUB_RUN_ATTEMPT, part: env.CI_FAILURE_PART,
        }, r.status, JSON.parse(readFileSync(resolve(root, 'scripts/guard-commands.json'), 'utf8')).filter(g => g.full !== false));
        reports.push(...guardRows); publish();
      } catch { record(null, r.status || 1); }
    }
    if (r.status === 0) { if (isNodeTest(cmd)) record(evidence, 0); continue; }
    error(`test-drift-parts: "${cmd}" exited ${r.status ?? r.signal}`);
    if (!watch) {
      if (!guards) record(isNodeTest(cmd) ? evidence : null, r.status || 1);
      if (event === 'merge_group') {
        const failed = guardRows.flatMap(row => row.failures);
        if (failed.length) for (const f of failed.slice(0, FAILURE_ANNOTATIONS_MAX)) log(failureAnnotation(`guard › ${f.test}`));
        else log(failureAnnotation(`guard › ${cmd.slice(0, 120)}`));
      }
      if (!continueIndependent) return r.status || 1;
      firstStatus ||= r.status || 1;
      continue;
    }
    const first = readFailureRun(out);
    const { failures } = first;
    let plannedFiles = null;
    try { plannedFiles = suiteFiles(cmd, root); } catch { /* Unknown plan cannot authorize retry. */ }
    record(evidence, r.status, { execution: 'initial', signal: r.signal, knownFailures: failures,
      incomplete: Boolean(completionProblem(first.end, plannedFiles)) });
    const retried = retryFailed({ cmd, failures, list: flakyList(),
      changedFiles: changedFiles(), event, execution: r, report: first.end, plannedFiles, exec: (command, files) => {
        const retryReporters = reporters.map(({ reporter, out }) => ({ reporter, out: `${out}.retry` }));
        for (const { out } of retryReporters) rmSync(out, { force: true });
        const retry = withFailureReporters(command, retryReporters);
        log(`\n> ${retry}\n`);
        const outcome = sh(retry);
        const done = readFailureRun(`${out}.retry`);
        const problem = completionProblem(done.end, files);
        record(`${evidence}.retry`, outcome.status, { execution: 'flaky_retry', signal: outcome.signal,
          knownFailures: done.failures, incomplete: Boolean(problem) });
        if (problem) log(`test-drift-parts: Incomplete retry: ${problem}.`);
        return outcome.signal || problem ? 1 : outcome.status;
      } });
    for (const line of retried.lines) log(`test-drift-parts: ${line}`);
    if (env.GITHUB_STEP_SUMMARY && retried.lines[0].startsWith('###')) appendFileSync(env.GITHUB_STEP_SUMMARY, `${retried.lines.join('\n')}\n\n`);
    if (retried.status !== 0) {
      for (const f of failures.slice(0, FAILURE_ANNOTATIONS_MAX)) log(failureAnnotation(`${f.file} › ${f.test}`));
      if (!continueIndependent) return r.status || 1;
      firstStatus ||= r.status || 1;
      continue;
    }
  }
  return firstStatus;
}

/** D7125: how many failed tests of one command are published as `ci-failure-id` annotations. */
export const FAILURE_ANNOTATIONS_MAX = 5;

/** D7125: a workflow command's data, escaped as GitHub requires (`%`, CR, LF). */
const escapeData = (v) => String(v).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
/** D7125: a workflow command's property value: the data escapes plus `:` and `,`. */
const escapeProperty = (v) => escapeData(v).replaceAll(':', '%3A').replaceAll(',', '%2C');

/**
 * D7125: the annotation that carries one failure's identity off the runner, read back by
 * `scripts/github-alerts.mjs queue-stalled` through the check run's annotations.
 */
export function failureAnnotation(identity) {
  return `::error title=${escapeProperty('ci-failure-id')}::${escapeData(identity)}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
