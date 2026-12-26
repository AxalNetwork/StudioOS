/**
 * D10612 (#10612): the Cloudflare boundary matrix's rules. Reads what the Worker declares (`wrangler.toml`'s
 * production tables) and what its source does (KV writers, vector writers, Durable Object names, queue jobs, Workflow
 * steps, external AI hosts) and lists every place `documentation/architecture/CLOUDFLARE_BOUNDARIES.json` disagrees:
 * an unowned copy, a missing scope, an undeclared external model path, a journey route that is gone or lost its gate.
 *
 * Pure apart from `readSource`, which reads the tree it is given. It reaches no network and no Cloudflare account, so
 * it can never move a claim past "exercised locally". Tested in `cloudflareBoundaries.test.mjs`.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from './authInventory.mjs';
import { parseToml } from './branchConfig.mjs';

export const MATRIX = 'documentation/architecture/CLOUDFLARE_BOUNDARIES.json';
const SRC = 'cloudflare-worker/src';

/** How far a statement was checked. The first two are what this repository can show; the last two need a named build. */
export const EVIDENCE = ['declared', 'exercised_locally', 'verified_in_preview', 'verified_in_production'];
/** What a copy must say about itself. `region_review` may say "not reviewed"; it may not be left out. */
export const COPY_FIELDS = ['id', 'store', 'keys', 'holds', 'data_class', 'purpose', 'scope', 'retention', 'region_review', 'removal_owner'];
export const JOURNEYS = ['shortlist', 'competitor_comparison', 'fundraising_readiness', 'market_sizing', 'runway', 'interviews', 'technology_review', 'sales', 'board_pack', 'diligence'];
const JOURNEY_FIELDS = ['authoritative_record', 'access_decision', 'cost_owner', 'recovery'];

const bare = (v) => String(v ?? '').replace(/^"|"$/g, '');
const uniq = (a) => [...new Set(a)].sort();

/** Every binding, host, queue and cron `[env.production]` declares, by logical name. Ids are read only to refuse them. */
export function declared(tomlText) {
  const { sections } = parseToml(tomlText);
  const rows = (name) => sections.filter((s) => s.name === `env.production.${name}`).map((s) => Object.fromEntries([...s.kv].map(([k, v]) => [k, bare(v)])));
  const of = (kind, table, key = 'binding') => rows(table).map((r) => ({ kind, name: r[key] }));
  return {
    hosts: rows('routes').map((r) => r.pattern).sort(),
    bindings: [
      ...of('d1', 'd1_databases'), ...of('kv', 'kv_namespaces'), ...of('r2', 'r2_buckets'), ...of('vectorize', 'vectorize'),
      ...of('queue', 'queues.producers'), ...of('durable_object', 'durable_objects.bindings', 'name'), ...of('workflow', 'workflows'),
      ...of('ai', 'ai'), ...of('analytics', 'analytics_engine_datasets'), ...of('browser', 'browser'), ...of('images', 'images'),
      ...of('stream', 'stream'), ...of('assets', 'assets'), ...of('version', 'version_metadata'),
    ],
    queues: uniq(rows('queues.consumers').map((r) => r.queue)),
    ids: uniq(sections.flatMap((s) => [...s.kv]).filter(([k]) => /(^|_)id$/.test(k)).map(([, v]) => bare(v)).filter((v) => /^[0-9a-f-]{32,36}$/.test(v))),
  };
}

// A KV write by the binding's own name, by a local alias, or through kv.ts.
const KV_WRITE = /\b(?:TOKENS|RATE_LIMITS|OAUTH_KV)[!?]*\.put\(|\b(?:kv|store)[!?]*\.put\(|\bkvPut\w*\(/;
const KV_NAME = /\b(?:TOKENS|RATE_LIMITS|OAUTH_KV|KVNamespace)\b/;
const AI_HOST = /https:\/\/(?:api\.anthropic\.com|api\.openai\.com|gateway\.ai\.cloudflare\.com|generativelanguage\.googleapis\.com|openrouter\.ai|api\.mistral\.ai|api\.groq\.com)/;

/** The Worker source, comments stripped, as `{ 'services/x.ts': text }`. */
export function readSource(root) {
  const dir = join(root, SRC);
  return Object.fromEntries(readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
    .map((f) => [f.replaceAll('\\', '/'), stripComments(readFileSync(join(dir, f), 'utf8'))]));
}

/** What the source does with those bindings. */
export function observed(files) {
  const where = (test) => Object.entries(files).filter(([f, s]) => test(s, f)).map(([f]) => f).sort();
  const all = (re, only) => uniq(Object.entries(files).filter(([f]) => !only || f === only).flatMap(([, s]) => [...s.matchAll(re)].map((m) => m[1])));
  return {
    kv_writers: where((s, f) => f !== 'kv.ts' && KV_WRITE.test(s) && KV_NAME.test(s)),
    vector_writers: where((s) => /\b(?:VECTORIZE|deps\.index)[!?]*\.(?:upsert|insert)\(/.test(s)),
    do_callers: where((s) => /\.(?:idFromName|getByName)\(/.test(s)),
    jobs: all(/^\s*case '([a-z_]+)':/gm, 'services/queueWorker.ts'),
    workflow_steps: all(/\bstep\.(?:do|waitForEvent)(?:<[^>]*>)?\('([a-z-]+)'/g, 'agents/loop.ts'),
    ai_hosts: where((s) => AI_HOST.test(s)),
  };
}

const diff = (out, label, want, have) => {
  for (const x of have) if (!want.includes(x)) out.push(`${label}: "${x}" is in the code and has no row in the matrix`);
  for (const x of want) if (!have.includes(x)) out.push(`${label}: "${x}" has a row in the matrix and is not in the code`);
};
const blank = (v) => v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

/** The model chain a task may run through: a model that is not on Workers AI needs a declared path. */
export function modelProblems(routes, paths) {
  const out = [];
  const named = paths.flatMap((p) => p.models ?? []);
  for (const [task, r] of Object.entries(routes)) {
    if (r.provider !== 'workers-ai' && !paths.some((p) => p.provider === r.provider)) out.push(`ai: task "${task}" runs on ${r.provider}, which no external path declares`);
    for (const m of [r.model, ...(r.fallbackChain ?? [])]) {
      if (!/^@(?:cf|hf)\//.test(m) && !named.includes(m)) out.push(`ai: task "${task}" can fall back to "${m}", an external model no path declares`);
    }
  }
  return out;
}

/**
 * Every disagreement, as sentences. `routes` is the authorization inventory
 * (`scripts/lib/authInventory.mjs`), `exists` says whether a repository path is there.
 */
export function boundaryProblems(m, { decl, seen, files, routes = null, exists = () => true, r2 = null }) {
  const out = [];
  diff(out, 'host', m.hosts.map((h) => h.host), decl.hosts);
  const key = (b) => `${b.kind} ${b.name}`;
  diff(out, 'binding', m.bindings.map(key), decl.bindings.map(key));
  for (const b of m.bindings) {
    if (blank(b.role)) out.push(`binding: ${b.name} says no role`);
    if (blank(b.scope)) out.push(`binding: ${b.name} has no scope`);
    if (typeof b.used !== 'boolean') out.push(`binding: ${b.name} does not say whether it is used`);
    const reads = Object.values(files).some((s) => new RegExp(`\\.${b.name}\\b|\\b${b.name}\\?`).test(s));
    if (b.used === true && !reads) out.push(`binding: ${b.name} is marked used and no source reads it`);
    if (b.used === false && reads) out.push(`binding: ${b.name} is marked unused and source reads it`);
  }

  // Read by the source and bound nowhere: a feature that is off, said rather than left out.
  const unbound = m.not_bound.map((b) => b.name);
  for (const b of m.not_bound) {
    if (decl.bindings.some((d) => d.name === b.name)) out.push(`not bound: ${b.name} is bound now; give it a row under bindings`);
    if (!(files[b.file] ?? '').includes(b.name)) out.push(`not bound: ${b.name} is not read in ${b.file}`);
  }

  // Copies: everything held outside the authoritative D1 row.
  const ids = new Set();
  for (const c of m.copies) {
    for (const f of COPY_FIELDS) if (blank(c[f])) out.push(`copy: "${c.id ?? '(no id)'}" has no ${f}`);
    if (ids.has(c.id)) out.push(`copy: "${c.id}" is listed twice`);
    ids.add(c.id);
    if (!m.bindings.some((b) => b.name === c.store) && !unbound.includes(c.store)) out.push(`copy: "${c.id}" names a store "${c.store}" that is not a binding`);
    if (typeof c.grants_access !== 'boolean') out.push(`copy: "${c.id}" does not say whether it grants access`);
    if (c.grants_access && blank(c.rechecked_against)) out.push(`copy: "${c.id}" grants access and names no current check`);
  }
  const kindOf = (n) => [...m.bindings, ...m.not_bound].find((b) => b.name === n)?.kind;
  const writers = (kind) => uniq(m.copies.filter((c) => kindOf(c.store) === kind).flatMap((c) => c.writers ?? []));
  diff(out, 'unowned copy (KV writer)', writers('kv'), seen.kv_writers);
  diff(out, 'unowned copy (vector writer)', writers('vectorize'), seen.vector_writers);
  for (const b of m.bindings.filter((x) => ['kv', 'vectorize', 'r2'].includes(x.kind))) {
    if (!m.copies.some((c) => c.store === b.name)) out.push(`copy: nothing says what ${b.name} holds`);
  }
  if (r2) for (const b of m.bindings.filter((x) => x.kind === 'r2')) if (!r2.includes(b.resource)) out.push(`copy: ${b.name}'s bucket has no class in R2_INVENTORY.json`);

  // Coordination and deferred work.
  for (const o of m.durable_objects) {
    if (blank(o.object_name)) out.push(`durable object: ${o.binding} has no scope (object_name)`);
    for (const f of ['one_per', 'holds', 'authority', 'recovery']) if (blank(o[f])) out.push(`durable object: ${o.binding} has no ${f}`);
  }
  diff(out, 'durable object', m.durable_objects.map((o) => o.binding), decl.bindings.filter((b) => b.kind === 'durable_object').map((b) => b.name));
  // An object nothing binds yet has its caller under `not_bound` (#5566); once bound, that row fails above.
  const waiting = m.not_bound.filter((b) => b.kind === 'durable_object').map((b) => b.file);
  diff(out, 'durable object caller', uniq([...m.durable_objects.flatMap((o) => o.callers), ...waiting]), seen.do_callers);
  diff(out, 'queue', m.queues.map((q) => q.queue), decl.queues);
  diff(out, 'job', m.queue_messages.filter((j) => j.handler === 'services/queueWorker.ts').map((j) => j.job), seen.jobs);
  for (const j of m.queue_messages) for (const f of ['carries', 'authority_at_run', 'repeat_safety']) if (blank(j[f])) out.push(`job: "${j.job}" has no ${f}`);
  diff(out, 'workflow step', m.workflow.steps.map((s) => s.name), seen.workflow_steps);
  for (const s of m.workflow.steps) if (blank(s.on_retry)) out.push(`workflow step: "${s.name}" does not say what a retry does`);

  // AI: the default provider is declared, and every way out of it is a named path behind a switch.
  diff(out, 'external model path', uniq(m.ai.external_paths.map((p) => p.file)), seen.ai_hosts);
  for (const p of m.ai.external_paths) {
    if (blank(p.switch)) { out.push(`external model path: ${p.file} has no switch`); continue; }
    if (!(files[p.switch_file ?? p.file] ?? '').includes(p.switch)) out.push(`external model path: ${p.file}'s switch ${p.switch} is not read in ${p.switch_file ?? p.file}`);
  }

  // The ten journeys.
  diff(out, 'journey', m.journeys.map((j) => j.id), JOURNEYS);
  const copyIds = m.copies.map((c) => c.id);
  for (const j of m.journeys) {
    if (blank(j.steps)) out.push(`journey: "${j.id}" has no steps`);
    for (const s of j.steps ?? []) {
      const at = `journey: ${j.id} › ${s.name}`;
      for (const f of JOURNEY_FIELDS) if (blank(s[f])) out.push(`${at} has no ${f}`);
      if (!EVIDENCE.includes(s.evidence)) out.push(`${at} has an unknown evidence state "${s.evidence}"`);
      if (s.evidence !== 'declared' && blank(s.proof)) out.push(`${at} says ${s.evidence} and names no proof`);
      if (/^verified_/.test(s.evidence ?? '') && blank(s.build)) out.push(`${at} says ${s.evidence} and names no build`);
      if (s.proof && !exists(s.proof)) out.push(`${at}'s proof ${s.proof} is not a file`);
      for (const c of s.copies ?? []) if (!copyIds.includes(c)) out.push(`${at} names a copy "${c}" the matrix does not list`);
      if (routes && s.route) {
        const [method, path] = s.route.split(' ');
        const r = routes.find((x) => x.method === method && x.path === path);
        if (!r) out.push(`${at}: ${s.route} is not a mounted route`);
        else if (r.gate !== s.gate) out.push(`${at}: ${s.route} is ${r.gate} in the authorization inventory, not ${s.gate}`);
      }
    }
  }
  return out;
}

/** Logical names only: an account id, a resource id, an address or a token never belongs in the matrix. */
export function privateProblems(text, ids) {
  const out = ids.filter((id) => text.includes(id)).map(() => 'private: a Cloudflare resource id is in the matrix');
  if (/\b[0-9a-f]{32}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text)) out.push('private: something shaped like a resource or account id is in the matrix');
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) out.push('private: an email address is in the matrix');
  return out;
}

/** Everything the checker needs, read from a checkout. */
export function readTree(root) {
  const text = readFileSync(join(root, MATRIX), 'utf8');
  const files = readSource(root);
  const inventory = JSON.parse(readFileSync(join(root, 'documentation/operations/R2_INVENTORY.json'), 'utf8'));
  return {
    text, matrix: JSON.parse(text), files, seen: observed(files),
    decl: declared(readFileSync(join(root, 'wrangler.toml'), 'utf8')),
    r2: uniq(inventory.classes.map((c) => c.bucket)),
    exists: (p) => existsSync(join(root, p)),
  };
}

export const PAGE = 'documentation/architecture/CLOUDFLARE_BOUNDARIES.md';
const WORDS = { declared: 'Declared', exercised_locally: 'Exercised locally', verified_in_preview: 'Verified in preview', verified_in_production: 'Verified in production' };

/** The page's journey table, from the matrix, so the two cannot disagree. */
export function journeyTable(m) {
  const cell = (s) => String(s).replaceAll('|', '\\|');
  const lines = ['| Journey | Step | Authoritative record | Access decision | Cost owner | Recovery | Evidence |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const j of m.journeys) for (const [i, s] of j.steps.entries()) {
    const test = s.proof ? `, \`${s.proof.split('/').pop()}\`` : '';
    lines.push(`| ${[i ? '' : `**${j.title}**${j.gap ? `. ${j.gap}` : ''}`, `${s.name}<br>\`${s.route}\``, s.authoritative_record, s.access_decision, s.cost_owner, s.recovery, WORDS[s.evidence] + test].map(cell).join(' | ')} |`);
  }
  return lines.join('\n');
}

/** `page` with its table between the markers replaced. */
export function withTable(page, m) {
  const [open, close] = ['<!-- journeys:begin -->', '<!-- journeys:end -->'];
  const [a, b] = [page.indexOf(open), page.indexOf(close)];
  if (a < 0 || b < a) throw new Error(`${PAGE} has lost its journey markers`);
  return `${page.slice(0, a + open.length)}\n${journeyTable(m)}\n${page.slice(b)}`;
}
