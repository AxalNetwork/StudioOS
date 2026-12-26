#!/usr/bin/env node
/**
 * D10621 (#10621): the component manifest of Research Ask (`research_ask`), built from this checkout's source.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs scripts/ai-component-manifest.mjs [command]
 *
 *   (none)        this build's manifest, its digest and its evaluation's state
 *   compare A B   what differs, and the decision file of each side
 *   approved      the newest approved configuration before this one
 *   record        add this build to the ledger, with the rule-based control
 *
 * A and B are `current` or the start of a recorded digest. The ledger is `scripts/baselines/ai-components/`. It calls
 * no model and no network, prints no prompt, and is not a release gate: a stale evaluation is reported, not failed.
 * `record` never writes an approval; the owner adds that by hand. The contract is
 * `cloudflare-worker/src/services/ai/componentManifest.ts`; the tests are `ai_component_manifest_10621.test.ts`.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'acorn';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const LEDGER = 'scripts/baselines/ai-components/research_ask.json';
const DECISION = 'documentation/architecture/decisions/D10621.md';
const SRC = 'cloudflare-worker/src/';
const CASES = 'cloudflare-worker/test/fixtures/claim_support/cases.v1.jsonl';
const NO_REVISION = 'The model catalogue holds an id and no revision, and a run reports only the id.';
const ROUTE = `${SRC}routes/research.ts`;

/** What the task runs between the question and the answer, each by the declaration that holds it. */
export const READERS = [
  ['ask_route', ROUTE, "post('/ask')"], ['score_floor', ROUTE, 'SCORE_FLOOR'], ['rank_context', ROUTE, 'RANK_CONTEXT_CHARS'], ['context_budget', ROUTE, 'ASK_CONTEXT_BUDGET'],
  ['eligible_passages', ROUTE, 'eligiblePassages'], ['within_budget', ROUTE, 'withinBudget'], ['citation', ROUTE, 'citationOf'],
  ['search', `${SRC}services/vectorize.ts`, 'searchSemanticOutcome'], ['rerank', `${SRC}services/ai/decide.ts`, 'rank'],
  ['reference_check', `${SRC}services/researchCitations.ts`, 'referenceCheck'],
];

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/**
 * A declaration's own tokens: comments, layout and types do not count. `post('/ask')` is a route's handler; `within`
 * looks inside one.
 */
export function declaration(text, name, within = null) {
  const code = stripTypeScriptTypes(text);
  const tokens = [];
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', onToken: tokens });
  const matches = (want) => {
    const route = want.match(/^(\w+)\('(.+)'\)$/);
    return (n) => (route
      ? n.type === 'CallExpression' && n.callee.property?.name === route[1] && n.arguments[0]?.value === route[2]
      : (n.type === 'FunctionDeclaration' || n.type === 'VariableDeclarator') && n.id?.name === want);
  };
  const find = (node, ok) => {
    if (!node || typeof node !== 'object') return null;
    if (node.type && ok(node)) return node;
    for (const v of Object.values(node)) { const hit = v && typeof v === 'object' ? find(v, ok) : null; if (hit) return hit; }
    return null;
  };
  const from = within ? find(tree, matches(within)) : tree;
  const node = from && find(from, matches(name));
  if (!node) throw new Error(`${name} is not declared where the manifest reads it: update READERS or the prompt's place`);
  return tokens.filter((t) => t.start >= node.start && t.end <= node.end).map((t) => code.slice(t.start, t.end)).join(' ');
}

/** The Worker's own modules, through the TypeScript loader named above. */
const worker = (path) => import(pathToFileURL(resolve(ROOT, SRC, path)).href);

/**
 * The manifest of Research Ask. `read` gives a file's text, so a test can change a source in memory; `models` replaces
 * the model list the same way.
 */
export async function buildManifest({ read = (p) => readFileSync(resolve(ROOT, p), 'utf8'), models = null } = {}) {
  const M = await worker('services/ai/componentManifest.ts');
  const { parseCaseSet } = await worker('services/claimSupportCases.ts');
  const component = (id, source, name) => ({ id, source: `${source}#${name}`, sha256: sha256(declaration(read(source), name)) });
  const max = declaration(read(ROUTE), "post('/ask')").match(/maxTokens : (\d+)/);
  const prompt = declaration(read(ROUTE), 'prompt', "post('/ask')");
  if (!max) throw new Error('the Ask handler names no maxTokens');
  const text = read(CASES);
  const { header, errors } = parseCaseSet(text);
  if (errors.length) throw new Error(`the case set is malformed: ${errors[0]}`);
  const m = {
    kind: 'ai_component_manifest', schema: M.MANIFEST_SCHEMA, task: 'research_ask',
    models: models ?? await routeModels(Number(max[1])),
    prompt: { id: 'ask_prompt', source: `${ROUTE}#post('/ask').prompt`, sha256: sha256(prompt), max_tokens: Number(max[1]) },
    readers: READERS.map((r) => component(...r)),
    tools: [],
    dataset: { permitted: "the asking member's own research library", evaluation: 'synthetic' },
    evaluation_fixture: { set: CASES, version: header.version, cases: header.cases, sha256: sha256(text) },
    approval_policy: { by: 'owner', needs: 'reviewed_run_on_this_digest' },
    fallback_policy: { order: [], external: 'disabled' },
    missing: [],
  };
  m.fallback_policy.order = m.models.filter((x) => x.role === 'fallback').map((x) => x.id);
  m.missing = M.missingIn(m);
  return m;
}

/** The models a Research Ask press can reach: its rail option's job, the reranker, the embedding and the safety check. */
async function routeModels(outputTokens) {
  const { railOptionTextJob, textChoice, textJob } = await worker('services/ai/textJobs.ts');
  const { RERANKER } = await worker('services/ai/decide.ts');
  const { SEARCH_INDEX_MODEL } = await worker('services/ai/shapes.ts');
  const { REQUIRED_MODELS } = await worker('services/ai/modelPolicy.ts');
  const { termsOf } = await worker('services/ai/modelTerms.ts');
  const { ASK_PAGE, ASK_OPTION } = await worker('routes/research.ts');
  const jobId = railOptionTextJob(ASK_PAGE, ASK_OPTION);
  const job = jobId && textJob(jobId);
  // The choice the router makes for a member with no pick of their own, on the highest plan, for a short question.
  const c = job && textChoice(jobId, { switches: {}, tier: 'studio', caller: null, pick: null, inputTokens: 1000, outputTokens });
  if (!c?.ok) throw new Error('Research Ask maps to no text job the router can choose from');
  const listed = [job.default, job.alternative, job.deeper, ...(job.more ?? []), job.fallback].filter(Boolean);
  const roles = [['primary', c.model], ...c.chain.map((id) => ['fallback', id]),
    ...[...new Set(listed)].filter((id) => id !== c.model && !c.chain.includes(id)).map((id) => ['member_choice', id]),
    ['embedding', SEARCH_INDEX_MODEL], ['rerank', RERANKER], ...[...REQUIRED_MODELS].map((id) => ['safety', id])];
  return roles.map(([role, id]) => {
    const t = termsOf(id);
    return { role, id, provider: id.startsWith('@cf/') ? 'workers-ai' : 'external', revision: { status: 'unavailable', reason: NO_REVISION },
      terms: t.reviewed_on && t.reviewed_by ? 'reviewed' : t.grandfathered ? 'grandfathered' : 'not_reviewed' };
  });
}

export const readLedger = () => JSON.parse(readFileSync(resolve(ROOT, LEDGER), 'utf8')).records;

/** The commit the sources come from, and whether any of them differs from it. */
function buildName() {
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
  const changed = git('status', '--porcelain', '--', CASES, ...new Set(READERS.map((r) => r[1])), `${SRC}services/ai/railMatrix.json`, `${SRC}services/ai/textJobs.ts`);
  return `${git('rev-parse', 'HEAD')}${changed ? ' with uncommitted changes' : ''}`;
}

async function main([command = 'show', ...args]) {
  const M = await worker('services/ai/componentManifest.ts');
  const { parseCaseSet } = await worker('services/claimSupportCases.ts');
  const manifest = await buildManifest();
  const digest = await M.digestOf(manifest);
  const records = existsSync(resolve(ROOT, LEDGER)) ? readLedger() : [];
  const problems = await M.ledgerProblems(records, (p) => existsSync(resolve(ROOT, p)));
  if (problems.length) throw new Error(`the ledger does not hold:\n  ${problems.join('\n  ')}`);
  const ext = M.unreviewedExternal(manifest);
  if (ext.length) throw new Error(`unreviewed external model: ${ext.join(', ')}. It stays disabled.`);
  const scores = (e) => Object.entries(M.evaluationSummary(e)).map(([g, s]) => `  ${g.padEnd(22)} support ${s.support.right} of ${s.support.of} · action ${s.action.right} of ${s.action.of}`);
  const about = (r) => `${r.digest.slice(0, 12)} · build ${r.build.slice(0, 12)} · ${r.decision} · ${r.approval ? `approved ${r.approval.on}` : 'not approved'}`;

  if (command === 'show') {
    console.log(JSON.stringify({ build: buildName(), digest, manifest }, null, 2));
    const s = M.evaluationState(records, digest, manifest);
    console.log(`\nEvaluation: ${s.state}${s.state === 'none' ? '' : ` (${about(s.record)})`}`);
    if (s.state === 'stale') for (const c of s.changed) console.log(`  changed: ${c.path}`);
    if (s.state === 'current') console.log([`Answered by: ${s.record.evaluation.answered_by}. This is not production accuracy.`, ...scores(s.record.evaluation)].join('\n'));
  } else if (command === 'compare') {
    const side = (a) => {
      if (a === 'current') return { digest, build: buildName(), decision: records.find((r) => r.digest === digest)?.decision ?? 'no decision recorded for this build', manifest, approval: null };
      const hit = records.filter((r) => a?.length >= 6 && r.digest.startsWith(a));
      if (hit.length !== 1) throw new Error(`${a ?? 'nothing'} names no single recorded manifest`);
      return hit[0];
    };
    const [a, b] = [side(args[0]), side(args[1])];
    console.log(`From ${about(a)}\nTo   ${about(b)}`);
    const changes = M.compareManifests(a.manifest, b.manifest);
    for (const c of changes) console.log(`  ${c.path}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`);
    if (!changes.length) console.log('  no difference');
  } else if (command === 'approved') {
    const r = M.priorApproved(records, digest);
    console.log(r ? `${about(r)}\n${JSON.stringify(r.manifest, null, 2)}` : 'None: no configuration of this task has been approved yet.');
  } else if (command === 'record') {
    if (records.some((r) => r.digest === digest)) { console.log(`${digest.slice(0, 12)} is already recorded.`); return; }
    const { cases } = parseCaseSet(readFileSync(resolve(ROOT, CASES), 'utf8'));
    records.push({ digest, build: buildName(), decision: DECISION, manifest,
      evaluation: { kind: 'control', answered_by: 'a fixed rule that reads permissions and no passage; no model ran', model_called: false, case_set_sha256: manifest.evaluation_fixture.sha256, rows: M.evaluationRows(cases, M.controlAnswer) },
      approval: null });
    const body = JSON.stringify({ task: 'research_ask', records }, null, 1).replace(/\{\n\s+"id": "cs1[\s\S]*?\n {5}\}/g, (s) => s.replace(/\s*\n\s*/g, ' '));
    writeFileSync(resolve(ROOT, LEDGER), `${body}\n`);
    console.log(`Recorded ${digest.slice(0, 12)}.`);
  } else throw new Error(`unknown command ${command}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); } catch (e) { console.error(`[ai-component-manifest] ${e.message}`); process.exitCode = 1; }
}
