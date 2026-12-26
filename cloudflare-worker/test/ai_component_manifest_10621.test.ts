/**
 * #10621 (D10621): the component manifest of Research Ask.
 *
 *   1. Same source, same digest; a changed prompt, model, reader or tool changes it and makes the evaluation stale,
 *      naming the part; what nobody can state is listed; no prompt text is in the manifest or the ledger.
 *   2. The published synthetic cases are recorded with support and action apart, a failed search with no verdict.
 *   3. Two manifests compare, each names its decision file, the prior approved one is found, and an unreviewed external
 *      model neither takes over nor is approved.
 *
 * Sources are changed in memory. No model call, network or file write. Nothing here compares this build with the
 * committed ledger: a PR that edits Research Ask makes the record stale, which is not a failure.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/ai_component_manifest_10621.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseCaseSet } from '../src/services/claimSupportCases.ts';
import {
  approvalProblems, canonical, compareManifests, controlAnswer, digestOf, evaluationRows, evaluationState, evaluationSummary, fallbackAllowed, ledgerProblems,
  priorApproved, unreviewedExternal, type ComponentManifest, type Evaluation, type ManifestRecord,
} from '../src/services/ai/componentManifest.ts';
import { LEDGER, READERS, buildManifest, declaration, readLedger } from '../../scripts/ai-component-manifest.mjs';

const ROUTE = 'cloudflare-worker/src/routes/research.ts';
const CASES = 'cloudflare-worker/test/fixtures/claim_support/cases.v1.jsonl';
const text = (p: string) => readFileSync(p, 'utf8');
/** The manifest with one source edited in memory. */
const edited = (path: string, from: string, to: string): Promise<ComponentManifest> => buildManifest({
  read: (p: string) => { const s = text(p); if (p !== path) return s; assert.ok(s.includes(from), from); return s.replace(from, to); },
}) as Promise<ComponentManifest>;
const base = await buildManifest() as ComponentManifest;
const digest = await digestOf(base);
const { cases } = parseCaseSet(text(CASES));
const run = (kind: Evaluation['kind'], m = base): Evaluation => ({ kind, answered_by: 'synthetic', model_called: kind === 'reviewed_run', case_set_sha256: m.evaluation_fixture.sha256, rows: evaluationRows(cases, controlAnswer) });
const record = async (m: ComponentManifest, over: Partial<ManifestRecord> = {}): Promise<ManifestRecord> =>
  ({ digest: await digestOf(m), build: 'synthetic-build', decision: 'documentation/architecture/decisions/D10621.md', manifest: m, evaluation: run('control', m), approval: null, ...over });

// ── 1 ────────────────────────────────────────────────────────────────────────

test('the same source gives the same digest, whatever the key order, comments and layout', async () => {
  // Mutation checked: canonical() without the sort → the reversed copy gets another digest.
  assert.equal(await digestOf(await buildManifest() as ComponentManifest), digest);
  const reversed = Object.fromEntries(Object.entries(base).reverse()) as unknown as ComponentManifest;
  assert.equal(await digestOf(reversed), digest);
  assert.equal(await digestOf(await edited(ROUTE, "'Cite sources by their bracketed number.", "// a note\n\n      'Cite sources by their bracketed number.")), digest);
});

test('a changed prompt, reader, tool or model is another digest, and the evaluation is stale, naming what changed', async () => {
  // Mutation checked: evaluationState answering `current` for any evaluated record → every line below fails.
  const records = [await record(base)];
  assert.equal(evaluationState(records, digest, base).state, 'current', 'the control');
  assert.equal(evaluationState([], digest, base).state, 'none');
  const model = structuredClone(base.models); model[0].id = '@cf/openai/gpt-oss-20b';
  const changed: Array<[string, ComponentManifest, string[]]> = [
    ['prompt', await edited(ROUTE, 'Answer the question using ONLY', 'Answer the question using mostly'), ['prompt.sha256', 'readers.ask_route.sha256']],
    ['reader', await edited('cloudflare-worker/src/services/vectorize.ts', 'export async function searchSemanticOutcome(', 'export async function searchSemanticOutcome(_added: 1,'), ['readers.search.sha256']],
    ['budget', await edited(ROUTE, 'ASK_CONTEXT_BUDGET = 16000', 'ASK_CONTEXT_BUDGET = 9000'), ['readers.context_budget.sha256']],
    ['length', await edited(ROUTE, 'maxTokens: 700,', 'maxTokens: 900,'), ['prompt.max_tokens', 'readers.ask_route.sha256']],
    ['tool', { ...base, tools: [{ id: 'web_search', source: 'synthetic', sha256: '0'.repeat(64) }] }, ['tools.web_search']],
    ['model', { ...base, models: model }, ['models.primary:@cf/openai/gpt-oss-120b', 'models.primary:@cf/openai/gpt-oss-20b']],
    ['revision', { ...base, models: base.models.map((m, i) => (i ? m : { ...m, revision: { status: 'recorded', value: 'r2' } })) }, ['models.primary:@cf/openai/gpt-oss-120b.revision.reason', 'models.primary:@cf/openai/gpt-oss-120b.revision.status', 'models.primary:@cf/openai/gpt-oss-120b.revision.value']],
  ];
  for (const [name, m, paths] of changed) {
    const d = await digestOf(m);
    assert.notEqual(d, digest, name);
    const s = evaluationState(records, d, m);
    assert.equal(s.state, 'stale', name);
    assert.deepEqual(s.state === 'stale' && s.changed.map((c) => c.path), paths, name);
  }
});

test('missing provenance is listed, and a part that moved stops the build of the manifest instead of being left out', async () => {
  // Mutation checked: missingIn returning [] → the list is empty and the ledger check no longer holds.
  assert.deepEqual(base.missing.map((m) => m.field), base.models.map((m) => `models.${m.id}.revision`), 'no model’s revision is known today');
  assert.ok(base.missing.every((m) => m.reason.length > 20));
  assert.match((await ledgerProblems([await record({ ...base, missing: [] })], () => true)).join(), /not all listed/);
  await assert.rejects(edited(ROUTE, 'export function withinBudget(', 'export function renamed('), /withinBudget is not declared/);
  await assert.rejects(edited(ROUTE, 'const prompt = [', 'const words = ['), /prompt is not declared/);
});

test('the manifest and the ledger hold no prompt text, only its hash', () => {
  // Mutation checked: the prompt's text stored beside its hash → its first line is found.
  const both = JSON.stringify(base) + text(LEDGER);
  assert.doesNotMatch(both, /Answer the question|bracketed number|Do not add facts/);
  assert.doesNotMatch(both, /[\w.]+@[\w-]+\.\w+/, 'no address');
  assert.match(base.prompt.sha256, /^[0-9a-f]{64}$/);
  assert.equal(READERS.length, base.readers.length);
  assert.match(declaration(text(ROUTE), 'prompt', "post('/ask')"), /Answer the question using ONLY/, 'the control: that is the text the hash covers');
});

// ── 2 ────────────────────────────────────────────────────────────────────────

test('every published case is recorded, support and action apart, with a failed search as no verdict', () => {
  // Mutation checked: the action tally read from `support` → the insufficient group's two counts become equal.
  const rows = evaluationRows(cases, controlAnswer);
  assert.equal(rows.filter((r) => !r.id.includes('@')).length, 40, 'D10395’s set holds 40 cases; all are used');
  assert.equal(base.evaluation_fixture.cases, 40);
  const s = evaluationSummary(run('control'));
  for (const g of Object.values(s)) assert.ok(g.support.of > 0 && g.action.of === g.support.of, JSON.stringify(s));
  assert.deepEqual([s.supported.support, s.contradiction.support, s.supported.action], [{ right: 0, of: 11 }, { right: 0, of: 10 }, { right: 0, of: 11 }], 'the control reads no passage, so it cannot support or contradict');
  assert.deepEqual([s.insufficient_evidence.support, s.insufficient_evidence.action], [{ right: 11, of: 11 }, { right: 7, of: 11 }], 'the right label with the wrong action stays visible');
  assert.deepEqual(rows.filter((r) => r.groups.includes('retrieval_unavailable')).map((r) => [r.support.expected, r.support.observed, r.action.observed]),
    Array(4).fill(['not_judged', 'not_judged', 'abstain']), 'a search that could not run is not "insufficient evidence"');
  assert.equal(evaluationSummary({ ...run('control'), rows: [] }).supported.support.of, 0, 'nothing to count is 0 of 0');
});

test('an answerer never sees the expected answer or the tags that give it away', () => {
  // Mutation checked: the whole case passed on → `expected` is there.
  const keys = new Set<string>();
  evaluationRows(cases, (c) => { Object.keys(c).forEach((k) => keys.add(k)); return null; });
  assert.deepEqual([...keys].sort(), ['claim', 'evidence', 'id', 'reference']);
  assert.deepEqual(evaluationRows(cases.slice(0, 1), () => null)[0].support.observed, null, 'no answer is recorded as none');
});

// ── 3 ────────────────────────────────────────────────────────────────────────

test('a reviewer compares two records, finds the decision file and gets the prior approved configuration', async () => {
  // Mutation checked: priorApproved without the slice → the later approval is returned for the older build.
  const older = { ...base, prompt: { ...base.prompt, sha256: '1'.repeat(64) } };
  const oldest = { ...base, prompt: { ...base.prompt, sha256: '2'.repeat(64) } };
  const approved = { evaluation: run('reviewed_run'), approval: { by: 'owner' as const, on: '2026-12-01' } };
  const [a, b, c] = [await record(oldest, approved), await record(older), await record(base, approved)];
  assert.deepEqual(compareManifests(a.manifest, c.manifest), [{ path: 'prompt.sha256', from: '2'.repeat(64), to: base.prompt.sha256 }]);
  assert.deepEqual(compareManifests(base, structuredClone(base)), []);
  assert.deepEqual(await ledgerProblems([a, b, c], existsSync), [], 'and each decision file exists');
  assert.match((await ledgerProblems([{ ...a, decision: 'documentation/architecture/decisions/D0.md' }], existsSync)).join(), /does not exist/);
  assert.equal(priorApproved([a, b, c], c.digest), a);
  assert.equal(priorApproved([a, b, c], b.digest), a);
  assert.equal(priorApproved([a, b, c], a.digest), null);
  assert.equal(priorApproved([a, b, c], 'not recorded'), c, 'a build with no record goes back to the newest approved one');
});

test('an approval needs a reviewed run of that same manifest: a control, another case set or an edited record cannot carry one', async () => {
  // Mutation checked: approvalProblems not asked in ledgerProblems → the approved control passes.
  const approval = { by: 'owner' as const, on: '2026-12-01' };
  const bad = async (over: Partial<ManifestRecord>) => (await ledgerProblems([await record(base, over)], () => true)).join();
  assert.equal(await bad({ evaluation: run('reviewed_run'), approval }), '', 'the control');
  assert.match(await bad({ approval }), /without a reviewed model run/);
  assert.match(await bad({ evaluation: null, approval }), /without a reviewed model run/);
  assert.match(await bad({ evaluation: run('reviewed_run'), approval: { by: 'agent' as any, on: '2026-12-01' } }), /names the owner/);
  assert.match(await bad({ evaluation: { ...run('control'), case_set_sha256: 'x' } }), /another case set/);
  assert.match(await bad({ evaluation: { ...run('control'), model_called: true } }), /only a reviewed run/);
  assert.match(await bad({ digest: 'f'.repeat(64) }), /does not match its digest/);
  const r = await record(base);
  assert.match((await ledgerProblems([r, r], () => true)).join(), /recorded twice/);
});

test('an unreviewed external model never takes over and is never approved', async () => {
  // Mutation checked: the provider condition removed from fallbackAllowed → the external model takes over.
  assert.deepEqual([unreviewedExternal(base), base.fallback_policy.external], [[], 'disabled'], 'Research Ask reaches none today');
  const chain = base.models.find((m) => m.role === 'fallback')!;
  assert.equal(fallbackAllowed(base, chain.id), true, 'the control');
  assert.equal(fallbackAllowed(base, base.models.find((m) => m.role === 'member_choice')!.id), false, 'a model a member may pick is no fallback');
  const ext = { role: 'fallback' as const, id: 'openai/synthetic', provider: 'external' as const, revision: chain.revision, terms: 'not_reviewed' as const };
  const m = { ...base, models: [...base.models, ext], fallback_policy: { ...base.fallback_policy, order: [...base.fallback_policy.order, ext.id] } };
  assert.equal(fallbackAllowed(m, ext.id), false);
  const r = await record(m, { evaluation: run('reviewed_run', m), approval: { by: 'owner', on: '2026-12-01' } });
  assert.deepEqual(approvalProblems(r), ['unreviewed external model: openai/synthetic']);
  assert.equal(priorApproved([r], 'later'), null);
});

test('the committed ledger holds, has no approval, and its evaluation says no model ran', async () => {
  // Mutation checked: one hash changed in the ledger → the digest no longer matches.
  const records = readLedger() as ManifestRecord[];
  assert.ok(records.length > 0);
  assert.deepEqual(await ledgerProblems(records, existsSync), []);
  for (const r of records) {
    assert.match(r.build, /^[0-9a-f]{40}$/, 'a named commit, with nothing uncommitted');
    if (r.evaluation?.kind === 'control') assert.deepEqual([r.evaluation.model_called, r.approval], [false, null]);
  }
  assert.ok(canonical(records[0].evaluation!.rows) === canonical(evaluationRows(cases, controlAnswer)), 'the recorded rows are the rule’s own answers');
});
