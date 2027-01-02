/**
 * D10425: a label a workflow does not read starts nothing and cancels nothing.
 *
 * Parses codeql.yml, semgrep.yml, prompt-eval-gate.yml and changelog-gate.yml
 * and evaluates their own expressions (the concurrency group, the first job's
 * `if` and its name) against synthetic pull_request events. A small evaluator
 * below covers the subset of GitHub's expression syntax these lines use:
 * literals, `github.*` and `matrix.*` lookups, `!`, `==`, `!=`, `&&`, `||`,
 * parentheses, and `format()`.
 *
 *   node --test frontend/test/label_event_filter.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '../..');
const workflow = (name) => parse(readFileSync(join(ROOT, '.github/workflows', name), 'utf8'));

function tokens(src) {
  const out = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'") { let j = i + 1, v = ''; for (;;) { if (src[j] === "'" && src[j + 1] === "'") { v += "'"; j += 2; } else if (src[j] === "'") break; else v += src[j++]; } out.push({ t: 'str', v }); i = j + 1; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '&&', '||'].includes(two)) { out.push({ t: two }); i += 2; continue; }
    if ('!(),'.includes(c)) { out.push({ t: c }); i++; continue; }
    const m = /^[A-Za-z_][\w-]*(?:\.[\w-]+|\.\*)*/.exec(src.slice(i)) || /^\d+/.exec(src.slice(i));
    if (!m) throw new Error(`unreadable expression at: ${src.slice(i)}`);
    out.push({ t: 'id', v: m[0] }); i += m[0].length;
  }
  return out;
}
function evaluate(src, ctx) {
  const ts = tokens(src); let p = 0;
  const peek = () => ts[p]?.t, take = (t) => { if (ts[p]?.t !== t) throw new Error(`expected ${t} in ${src}`); return ts[p++]; };
  const lookup = (path) => {
    if (path === 'true') return true; if (path === 'false') return false; if (path === 'null') return null;
    if (/^\d+$/.test(path)) return Number(path);
    return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
  };
  const eq = (a, b) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : (a ?? null) === (b ?? null));
  function primary() {
    if (peek() === '!') { p++; return !primary(); }
    if (peek() === '(') { p++; const v = or(); take(')'); return v; }
    if (peek() === 'str') return ts[p++].v;
    const id = take('id').v;
    if (peek() === '(') {
      p++; const args = []; while (peek() !== ')') { args.push(or()); if (peek() === ',') p++; } take(')');
      if (id === 'format') return String(args[0]).replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n) + 1]));
      throw new Error(`unsupported function ${id}`);
    }
    return lookup(id);
  }
  function cmp() { let v = primary(); while (peek() === '==' || peek() === '!=') { const op = ts[p++].t; const r = primary(); v = op === '==' ? eq(v, r) : !eq(v, r); } return v; }
  function and() { let v = cmp(); while (peek() === '&&') { p++; const r = cmp(); v = v ? r : v; } return v; }
  function or() { let v = and(); while (peek() === '||') { p++; const r = and(); v = v ? v : r; } return v; }
  const v = or(); if (p !== ts.length) throw new Error(`trailing tokens in ${src}`); return v;
}
/** A YAML value as GitHub reads it: `${{ }}` pieces evaluated, the rest literal. */
const template = (value, ctx) => String(value).replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => { const v = evaluate(e, ctx); return v == null ? '' : String(v); });
const condition = (value, ctx) => {
  if (value === undefined) return true;
  const whole = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(String(value));
  return Boolean(evaluate(whole ? whole[1] : String(value), ctx));
};

const pr = (action, extra = {}) => ({
  event_name: 'pull_request', ref: 'refs/pull/42/merge', run_id: extra.run_id ?? 1000,
  event: { action, label: extra.label ? { name: extra.label } : undefined, pull_request: { number: 42, draft: extra.draft ?? false } },
});
/** What one workflow does for one event: its group, and its first job's verdict and name. */
function outcome(flow, jobId, event) {
  const ctx = { github: event, matrix: { language: 'javascript-typescript' } };
  const job = flow.jobs[jobId];
  return { group: template(flow.concurrency.group, ctx), cancels: condition(flow.concurrency['cancel-in-progress'], ctx),
    runs: condition(job.if, ctx), name: template(job.name, ctx) };
}

const SCANNERS = [['codeql.yml', 'scope'], ['semgrep.yml', 'scope']];
const GATES = [['prompt-eval-gate.yml', 'gate', 'prompt-eval-waiver'], ['changelog-gate.yml', 'gate', 'changelog']];
const OTHER = ['state:review', 'slot:S21', 'auto-merge', 'security-scan-later'];

for (const [file, job] of SCANNERS) {
  test(`${file}: opened, synchronize, reopened and the security-scan label run the scan in the one cancelling group`, () => {
    const flow = workflow(file);
    assert.deepEqual(flow.on.pull_request.types, ['opened', 'synchronize', 'reopened', 'labeled'], 'the trigger list stays (#5602)');
    const real = [pr('opened'), pr('synchronize', { run_id: 1001 }), pr('reopened', { run_id: 1002 }), pr('labeled', { label: 'security-scan', run_id: 1003 })].map((e) => outcome(flow, job, e));
    for (const r of real) assert.equal(r.runs, true);
    assert.equal(new Set(real.map((r) => r.group)).size, 1, 'real runs share one group, so a newer push still cancels an older scan');
    assert.ok(real.every((r) => r.cancels));
    assert.equal(new Set(real.map((r) => r.name)).size, 1);
  });

  test(`${file}: another label starts no scan, joins no real run's group and leaves no check under the real name`, () => {
    const flow = workflow(file);
    const real = outcome(flow, job, pr('synchronize'));
    for (const label of OTHER) {
      const a = outcome(flow, job, pr('labeled', { label, run_id: 2000 }));
      const b = outcome(flow, job, pr('labeled', { label, run_id: 2001 }));
      assert.equal(a.runs, false, `${label} started the scan`);
      assert.notEqual(a.group, real.group, `${label} would cancel the scan under way`);
      assert.notEqual(a.group, b.group, 'two ignored events do not cancel each other either');
      assert.notEqual(a.name, real.name, 'a skipped job under the real name would stand in for the scan');
    }
  });
}

for (const [file, job, own] of GATES) {
  test(`${file}: opened, synchronize, reopened, ready_for_review and its own label run the gate; a draft does not`, () => {
    const flow = workflow(file);
    for (const t of ['opened', 'synchronize', 'reopened', 'ready_for_review', 'labeled', 'unlabeled']) assert.ok(flow.on.pull_request.types.includes(t), t);
    const real = [pr('opened'), pr('synchronize'), pr('reopened'), pr('ready_for_review'), pr('labeled', { label: own }), pr('unlabeled', { label: own })].map((e) => outcome(flow, job, e));
    for (const r of real) assert.equal(r.runs, true);
    assert.equal(new Set(real.map((r) => r.group)).size, 1);
    assert.equal(new Set(real.map((r) => r.name)).size, 1);
    assert.equal(outcome(flow, job, pr('synchronize', { draft: true })).runs, false, 'a draft still skips the gate (#6461)');
  });

  test(`${file}: another label added or removed runs nothing and cancels nothing`, () => {
    const flow = workflow(file);
    const real = outcome(flow, job, pr('synchronize'));
    for (const action of ['labeled', 'unlabeled']) for (const label of OTHER) {
      const a = outcome(flow, job, pr(action, { label, run_id: 3000 }));
      assert.equal(a.runs, false, `${action} ${label} ran the gate`);
      assert.notEqual(a.group, real.group, `${action} ${label} would cancel the gate under way`);
      assert.notEqual(a.group, outcome(flow, job, pr(action, { label, run_id: 3001 })).group);
      assert.notEqual(a.name, real.name);
    }
  });
}

test('the evaluator reads GitHub expressions as GitHub does', () => {
  const ctx = { github: { event: { action: 'labeled', label: { name: 'X' } }, run_id: 7 } };
  assert.equal(evaluate("github.event.action == 'labeled' && github.event.label.name != 'x'", ctx), false, 'string comparison ignores case');
  assert.equal(evaluate("github.event.label.name == 'y' && 'a' || 'b'", ctx), 'b');
  assert.equal(evaluate("!(github.event.action == 'opened')", ctx), true);
  assert.equal(template("g-${{ true && format('-i-{0}', github.run_id) || '' }}", ctx), 'g--i-7');
  assert.equal(condition("${{ !github.event.pull_request.draft }}", ctx), true);
});
