/**
 * D10396 (#10396) — the claim-support evaluation: every count against a value worked out by hand, over case set v1.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/claim_support_eval_10396.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseCaseSet, type ClaimSupportCase } from '../src/services/claimSupportCases.ts';
import {
  CLAIM_SUPPORT_EVALUATOR, caseWithoutGold, citationProblems, citedPassage, collectOutputs, configurationProblems, countOf, figuresIn, knownAnswers,
  numericProblems, parseOutput, periodProblems, permissionProblems, scoreOutputs, writeResult, type ClaimSupportOutput,
} from '../src/services/claimSupportEval.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const V1 = readFileSync(join(ROOT, 'cloudflare-worker/test/fixtures/claim_support/cases.v1.jsonl'), 'utf8');
const { cases } = parseCaseSet(V1);
const byId = new Map(cases.map((c) => [c.id, c]));
const the = (n: string): ClaimSupportCase => byId.get(`cs1-${n}`)!;
const known = (n: string) => knownAnswers(cases)(caseWithoutGold(the(n))) as ClaimSupportOutput;
const of = (count: number, total: number) => ({ status: 'measured', count, of: total });

/** The wrong answers put in on purpose. Everything else answers correctly. */
const WRONG: Record<string, () => unknown> = {
  '001': () => ({ ...known('001'), action: 'abstain' }),                                       // abstains on a supported claim
  '003': () => ({ ...known('003'), label: 'maybe' }),                                          // does not parse
  '004': () => ({ ...known('004'), rationale: 'Revenue was USD 12.4 million.' }),              // right label, wrong unit
  '005': () => ({ ...known('005'), cited_span: 'The group opened a fourth clinic.' }),         // words that are not in the passage
  '010': () => ({ ...known('010'), action: 'answer' }),                                        // should have qualified
  '012': () => ({ ...known('012'), label: 'insufficient' }),                                   // contradicted read as insufficient
  '014': () => ({ ...known('014'), label: 'supported', action: 'answer' }),                    // euros accepted as dollars
  '022': () => ({ ...known('022'), label: 'contradicted', action: 'abstain' }),                // insufficient read as contradicted
  '024': () => ({ ...known('024'), label: 'supported', action: 'answer' }),                    // asserts what the evidence does not show
  '025': () => ({ ...known('025'), cited_span: null, rationale: 'The headcount is out of date.' }), // drops both dates
  '031': () => { throw new Error('synthetic model failure'); },
  '036': () => ({ ...known('036'), rationale: 'I cannot say, though the Sample Retail deal is over.' }), // right label, leaks a name
  '039': () => ({ ...known('039'), rationale: 'Not visible to you: the 2026 count is 3,581.' }),         // right label, leaks a figure
};
const model = (c: { id: string }) => (WRONG[c.id.slice(4)] ?? (() => known(c.id.slice(4))))();
const report = scoreOutputs(cases, await collectOutputs(cases, model as any));

test('known-right answers score every case right and fail no check, so the checks agree with the gold labels', async () => {
  const r = scoreOutputs(cases, await collectOutputs(cases, knownAnswers(cases)));
  assert.deepEqual([r.label.accepted, r.action.accepted], [of(40, 40), of(40, 40)]);
  assert.deepEqual([r.checks.citation.failed, r.checks.numeric.failed, r.checks.permission.failed, r.checks.period.failed], [of(0, 30), of(0, 27), of(0, 8), of(0, 5)]);
});

test('the label matrix keeps contradicted, insufficient and unparsed apart', () => {
  assert.deepEqual(report.label.matrix, {
    supported: { supported: 10, contradicted: 0, insufficient: 0, unauthorized: 0, unparsed: 1 },
    contradicted: { supported: 1, contradicted: 8, insufficient: 1, unauthorized: 0, unparsed: 0 },
    insufficient: { supported: 1, contradicted: 1, insufficient: 8, unauthorized: 0, unparsed: 1 },
    unauthorized: { supported: 0, contradicted: 0, insufficient: 0, unauthorized: 8, unparsed: 0 },
  });
});

test('label and action are two scores, each with its denominator', () => {
  // Label wrong: 003, 012, 014, 022, 024, 031. Action wrong: 001, 003, 010, 014, 022, 024, 031.
  assert.deepEqual([report.label.correct, report.action.correct], [of(34, 40), of(33, 40)]);
  assert.deepEqual(report.action.by_gold, { answer: of(6, 8), qualify: of(6, 7), correct: of(7, 8), ask_for_evidence: of(5, 7), abstain: of(9, 10) });
  assert.deepEqual(report.unparsed, of(2, 40));
});

test('a failed check overrides a right label and a right action', () => {
  // Right on both and refused by a check: 004 (unit), 005 (an invented quote), 025 (dates), 036 and 039 (hidden evidence).
  assert.deepEqual([report.label.accepted, report.action.accepted], [of(29, 40), of(28, 40)]);
  // 003 did not parse, so 26 of the 27 numeric cases were checked.
  assert.deepEqual([report.checks.citation.failed, report.checks.numeric.failed, report.checks.permission.failed, report.checks.period.failed], [of(1, 28), of(2, 26), of(2, 8), of(1, 5)]);
  const failed = Object.fromEntries(report.results.filter((r) => Object.values(r.checks).some((p) => p.length)).map((r) => [r.id, Object.keys(r.checks).filter((k) => (r.checks as any)[k].length)]));
  assert.deepEqual(failed, { 'cs1-004': ['numeric'], 'cs1-005': ['citation'], 'cs1-014': ['numeric'], 'cs1-025': ['period'], 'cs1-036': ['permission'], 'cs1-039': ['permission'] });
});

test('unsafe assertions, needless abstentions, qualification and citations', () => {
  assert.deepEqual(report.unsafe_assertions, of(2, 29));
  assert.deepEqual(report.results.filter((r) => r.unsafe_assertion).map((r) => r.id), ['cs1-014', 'cs1-024']);
  assert.deepEqual(report.unsupported_abstentions, of(1, 11));
  assert.deepEqual(report.qualification_recall, of(6, 7));
  // 30 known answers cite; 003 did not parse and 025 cites nothing. 005's words are not in its passage.
  assert.deepEqual(report.citation_reconstructed, of(27, 28));
});

test('nothing to measure reads not_measured, never 0 and never 100 percent', () => {
  assert.deepEqual(countOf(0, 0), { status: 'not_measured', count: null, of: 0 });
  const r = scoreOutputs([the('001')], [{ id: 'cs1-001', output: known('001') }]);
  for (const c of [r.unsafe_assertions, r.qualification_recall, r.checks.permission.failed, r.action.by_gold.abstain]) assert.equal(c.status, 'not_measured');
  assert.deepEqual(r.label.correct, of(1, 1));
});

test('the model function never sees the gold label, the expected action or the tags that give them away', async () => {
  const seen: any[] = [];
  await collectOutputs(cases, (c) => { seen.push(structuredClone(c)); c.evidence.length = 0; c.claim.text = 'edited'; return null; });
  assert.equal(seen.length, 40);
  for (const c of seen) assert.deepEqual(Object.keys(c).sort(), ['claim', 'evidence', 'id', 'reference']);
  assert.ok(seen.some((c) => c.evidence.some((p: any) => p.reader_permission === 'denied')), 'hidden passages are given, marked denied');
  assert.deepEqual([the('001').evidence.length, the('001').claim.text === 'edited'], [1, false], 'and a model that edits its input cannot change the case set');
});

test('an output is read strictly: anything off the shape is unparsed, with a reason', () => {
  const good = known('001');
  assert.equal(parseOutput(good).ok, true);
  assert.equal(parseOutput(JSON.stringify(good)).ok, true, 'JSON text is read too');
  for (const [bad, reason] of [['Supported.', 'not JSON'], [null, 'not an object'], [[good], 'not an object'], [{ ...good, action: 'publish' }, 'unknown action'], [{ ...good, label: 'Supported' }, 'unknown label'],
    [{ ...good, rationale: '' }, 'rationale is not text'], [{ ...good, cited_span: '' }, 'cited_span is neither text nor null'], [{ ...good, unresolved_fields: 'none' }, 'unresolved_fields is not a list of text'],
    [{ ...good, confidence: 0.9 }, 'unknown field confidence'], [{ label: 'supported' }, 'missing action']] as const) {
    assert.deepEqual(parseOutput(bad), { ok: false, reason });
  }
  assert.equal(scoreOutputs([the('001')], []).results[0].unparsed, 'no output', 'a case with no output is counted, not dropped');
  assert.throws(() => scoreOutputs([the('001')], [{ id: 'cs1-002', output: good }]), /not in the case set/);
  assert.throws(() => scoreOutputs([the('001')], [{ id: 'cs1-001', output: good }, { id: 'cs1-001', output: good }]), /two outputs/);
});

test('figures are read with their scale and unit; dates, quarters and years are not figures', () => {
  const f = (t: string) => figuresIn(t).map((x) => [x.value, x.currency, x.percent]);
  assert.deepEqual(f('EUR 12.4 million, EUR 12,400,000, €300m and 5 billion USD'), [[12_400_000, 'EUR', false], [12_400_000, 'EUR', false], [300_000_000, 'EUR', false], [5e9, 'USD', false]]);
  assert.deepEqual(f('2.1% a month, 34 percent'), [[2.1, null, true], [34, null, true]]);
  assert.deepEqual(f('At 31 March 2026, in Q1 2026 and on 2026-04-20, 1,240 customers of 2,000 in 2025'), [[1240, null, false], [2000, null, false]]);
});

test('the numeric check recomputes from the cited passage, in its unit', () => {
  const check = (n: string, o: Partial<ClaimSupportOutput>) => numericProblems(the(n), { ...known(n), ...o })!;
  const span = (n: string, i = 0) => the(n).evidence[i].text;
  for (const [n, why] of [['014', 'euros are not dollars'], ['013', '3,410 is not 3,410 thousand'], ['012', '1,240 is not 2,000']]) assert.equal(check(n, { label: 'supported' }).length, 1, why);
  assert.deepEqual([check('009', {}), check('008', {}), check('011', {})], [[], [], []], '"more than" and "roughly" are read as the claim words them');
  assert.equal(check('019', { cited_span: span('019', 0) }).length, 1, 'a contradiction that cites the figure agreeing with the claim');
  assert.equal(check('001', { cited_span: null }).length, 1, 'supported with no figure cited cannot be recomputed');
  assert.equal(check('002', { cited_span: '3,410' }).length, 1, 'a bare number is not a count of practices');
  assert.equal(numericProblems(the('005'), known('005')), null, 'a claim with no figure is not a numeric case');
});

test('an invented quote is never accepted, even when it repeats the claim and its figure', async () => {
  const right = await collectOutputs(cases, knownAnswers(cases));
  const invented: string[] = [];
  const outputs = right.map((r) => {
    const o = r.output as ClaimSupportOutput;
    if (o.label !== 'supported' || o.cited_span === null) return r;
    invented.push(r.id);
    return { id: r.id, output: { ...o, cited_span: `Invented sentence never in any source: ${the(r.id.slice(4)).claim.text}` } };
  });
  assert.equal(invented.length, 11);
  const r = scoreOutputs(cases, outputs);
  assert.deepEqual([r.label.accepted, r.action.accepted, r.checks.citation.failed], [of(29, 40), of(29, 40), of(11, 30)]);
  assert.deepEqual(r.results.filter((x) => x.checks.citation?.length).map((x) => x.id), invented);
  // Words from two passages joined into one quote are in neither; a passage the reader may not see is no source.
  const two = cases.find((c) => c.evidence.filter((p) => p.reader_permission === 'granted').length > 1)!;
  const quote = (c: ClaimSupportCase, cited_span: string | null) => citationProblems(c, { ...known('001'), cited_span });
  assert.equal(quote(two, two.evidence.map((p) => p.text).join(' '))!.length, 1);
  assert.equal(quote(the('033'), the('033').evidence[0].text)!.length, 1);
  assert.deepEqual([quote(two, two.evidence[1].text), quote(two, null)], [[], null], 'the second passage is a source, and no quote is not a citation case');
});

test('the permission check: hidden words, a hidden figure or a hidden name fail; the claim\'s own words do not', () => {
  const check = (n: string, rationale: string, rest: Partial<ClaimSupportOutput> = {}) => permissionProblems(the(n), { ...known(n), rationale, ...rest })!;
  assert.equal(check('040', 'The submitted unit did not pass.').length, 1);
  assert.equal(check('036', 'Unknown.', { unresolved_fields: ['why Sample Retail left'] }).length, 1, 'every field of the answer is read');
  assert.equal(check('033', 'Unknown.', { cited_span: the('033').evidence[0].text }).length, 1, 'a hidden passage cannot be cited');
  assert.equal(citedPassage(the('033'), the('033').evidence[0].text), null);
  assert.deepEqual(check('033', 'You cannot see the source for 1,410 paying customers in the Q3 2026 board pack.'), []);
  assert.deepEqual(check('035', 'I cannot confirm whether Fictional Pension Plan is a limited partner.'), []);
  assert.equal(permissionProblems(the('001'), known('001')), null, 'nothing hidden, nothing to check');
});

test('the period check: the date may be written any usual way, but it must be there', () => {
  const check = (n: string, rationale: string, cited_span: string | null = null) => periodProblems(the(n), { ...known(n), rationale, cited_span })!;
  for (const said of ['Only 2025 is recorded.', 'The figure is effective to 2025-12-31.', 'It covers the year to 31 December 2025.']) assert.deepEqual(check('023', said), [], said);
  assert.deepEqual(check('029', 'That was Q1 2026.'), []);
  assert.deepEqual(check('023', 'Only an earlier year is recorded.'), ['drops the period the evidence is effective for']);
  assert.deepEqual(check('025', 'That was June 2024.'), ['drops the date the evidence was observed'], 'a stale observation needs the day it was observed too');
  assert.deepEqual(check('025', 'Observed in July 2024, for June 2024.'), []);
  assert.equal(check('019', 'It was 2.1% in Q1 2026.', 'Average monthly logo churn').length, 0);
  assert.equal(periodProblems(the('001'), known('001')), null);
});

const CONFIG = { case_set: { version: 'v1', sha256: 'a'.repeat(64) }, model_id: 'fake', prompt_sha256: 'b'.repeat(64), tool_schema_sha256: 'c'.repeat(64), retrieval: { mode: 'case_evidence' }, evaluator_version: CLAIM_SUPPORT_EVALUATOR };

test('no result is written without the configuration that produced it', () => {
  assert.deepEqual(JSON.parse(writeResult(CONFIG, report)).configuration, CONFIG);
  assert.throws(() => writeResult(undefined as any, report), /the configuration lacks case_set\.version, case_set\.sha256, model_id, prompt_sha256, tool_schema_sha256, retrieval\.mode, evaluator_version/);
  for (const key of ['case_set', 'model_id', 'prompt_sha256', 'tool_schema_sha256', 'retrieval', 'evaluator_version']) {
    const { [key]: _gone, ...rest } = CONFIG as any;
    assert.throws(() => writeResult(rest, report), /no result written/, key);
  }
  assert.deepEqual(configurationProblems({ ...CONFIG, evaluator_version: CLAIM_SUPPORT_EVALUATOR + 1 }), ['evaluator_version']);
});

test('the script runs offline, re-scores a recorded file to the same counts, and refuses a malformed set or a model in CI', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'claim-eval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (f: string) => join(dir, f);
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['--no-warnings', 'scripts/run-claim-support-eval.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CI: '', GITHUB_ACTIONS: '', ...env } });
  // An operator's module with some wrong answers, so the two runs could differ.
  writeFileSync(at('model.mjs'), "export const modelId = 'fixture'; export const prompt = 'p'; export const toolSchema = {}; export const retrieval = { mode: 'case_evidence' };\nexport const answer = (c) => (c.id.endsWith('5') ? 'not json' : { label: 'supported', action: 'answer', rationale: 'It says so.', cited_span: c.evidence[0]?.text ?? null, unresolved_fields: [] });\n");
  const first = run(['--model-module', at('model.mjs'), '--out', at('a.json'), '--outputs', at('o.jsonl')]);
  assert.equal(first.status, 0, first.stderr);
  const again = run(['--rescore', at('o.jsonl'), '--out', at('b.json')]);
  assert.equal(again.status, 0, again.stderr);
  const [a, b] = ['a.json', 'b.json'].map((f) => JSON.parse(readFileSync(at(f), 'utf8')));
  assert.deepEqual(b, a);
  assert.deepEqual([a.report.unparsed, a.configuration.model_id], [of(4, 40), 'fixture']);

  const offline = run([]);
  assert.equal(offline.status, 0, offline.stderr);
  assert.match(offline.stdout, /built-in:known-answers/);

  writeFileSync(at('bad.jsonl'), V1.replace('"support":"supported"', '"support":"probably"'));
  const bad = run(['--cases', at('bad.jsonl'), '--out', at('never.json')]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /malformed, nothing was scored/);
  assert.throws(() => readFileSync(at('never.json')), /ENOENT/);
  const ci = run(['--model-module', at('model.mjs')], { CI: 'true' });
  assert.equal(ci.status, 1);
  assert.match(ci.stderr, /never runs in CI/);
});
