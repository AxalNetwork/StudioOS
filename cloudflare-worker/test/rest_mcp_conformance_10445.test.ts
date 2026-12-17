/**
 * #10445 (D10445) — the connector REST API and the MCP server give the same meaning for the same operation in
 * the same condition.
 *
 * Each row calls one allow-listed operation through `/api/connector/v1` and through `/mcp` (JSON-RPC `tools/call`),
 * with the SAME member API key, so the principal is identical: the same member, scopes and approved companies.
 * `/mcp` accepts a member API key (D842), so no row falls back to calling `callTool` directly. A row asserts the
 * pair is equivalent: on a refusal, the same code in the REST body and in the MCP error result, the REST status
 * the one `CONNECTOR_STATUS` gives that code, and neither side a success; on success, the same data on both.
 *
 * Conditions: the company does not exist; it exists but is not on the key; the key lacks the scope; the key's own
 * rate and the member's rate are reached; the tool times out; the tool throws; the source is not connected; a
 * value that is not known (null on both sides, never 0 or an empty list); a revoked key. The completeness case
 * collects every refusal code `callTool` can answer, from `cloudflare-worker/src/mcp/` and the metering ledger, and
 * fails on one that is neither in `CONNECTOR_STATUS` nor named below as answered on purpose another way.
 *
 * Runs on D666's fixture (in-memory KV, SQLite D1) as `connector_api_d1361.test.ts` does. Every row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/rest_mcp_conformance_10445.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import worker from '../src/index.ts';
import { createKey, revokeKey } from '../src/services/apiKeys.ts';
import { registeredTools } from '../src/mcp/server.ts';
import { CONNECTOR_STATUS } from '../src/routes/connector_api.ts';
import { REFUSAL_WORDS } from '../src/services/metering.ts';
import { BASELINE, FOUNDER, P, P2, P_OTHER, callTool, ctx, fixture as d666Fixture, quiet } from './_mcp_server_d666_fixture.ts';
import { tableFromBaseline } from './_baseline.mjs';

const ROOT = resolve(process.cwd());
const sql = (f: string) => readFileSync(resolve(ROOT, `cloudflare-worker/sql/migrations/${f}`), 'utf8');
const COMPANY = 50;

function fixture() {
  const f = d666Fixture();
  f.db.exec(sql('523_member_api_keys.sql'));
  f.db.exec(tableFromBaseline(BASELINE, 'user_sessions'));
  f.db.exec(tableFromBaseline(sql('241_advisor_money_model.sql'), 'platform_settings'));
  // What Build progress reads, and the GitHub connection it needs (seeded only by `connect`).
  for (const t of ['integrations', 'user_company_links', 'roadmap_okrs', 'mvp_features']) f.db.exec(tableFromBaseline(BASELINE, t));
  f.db.exec(sql('435_connector_companies.sql'));
  f.db.exec(tableFromBaseline(sql('499_github_roadmap.sql'), 'roadmap_releases'));
  f.db.exec(tableFromBaseline(sql('445_connector_fed_items.sql'), 'connector_fed_items'));
  // The columns Build progress reads that the baseline predates, from their own migrations.
  for (const file of ['441_build_cycle_stores.sql', '499_github_roadmap.sql', '501_github_mvp.sql']) {
    for (const [stmt, table, column] of sql(file).matchAll(/^ALTER TABLE (roadmap_okrs|mvp_features) ADD COLUMN (\w+)[^;]*;/gm)) {
      const has = (f.db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((c) => c.name === column);
      if (!has) f.db.exec(stmt);
    }
  }
  f.env.API_KEYS_ENABLED = 'true';
  return f;
}
/** Switch Build progress's GitHub connection on for company P. */
function connect(db: any) {
  db.prepare('UPDATE projects SET company_id = ? WHERE id = ?').run(COMPANY, P);
  db.prepare(`INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type, last_synced_at) VALUES (1, 'int-1', ?, 'github', 'active', 'oauth2', NULL)`).run(FOUNDER);
  db.prepare('INSERT INTO integration_companies (integration_id, company_id, enabled) VALUES (1, ?, 1)').run(COMPANY);
  db.prepare("INSERT INTO user_company_links (uid, user_id, company_id) VALUES ('ucl-1', ?, ?)").run(FOUNDER, COMPANY);
}
const key = (env: any, spec: Partial<{ scopes: string[]; companies: number[] }> = {}) =>
  createKey(env, FOUNDER, { name: 'Conformance', scopes: ['validate:read', 'build:read'], companies: [P], expiresInDays: null, limit: null, ...spec });

type Op = { tool: string; path: (id: number) => string; company: boolean };
const OPS: Op[] = [
  { tool: 'list_companies', path: () => '/companies', company: false },
  { tool: 'get_validate_context', path: (id) => `/companies/${id}/validate-context`, company: true },
  { tool: 'get_interview_guide', path: (id) => `/companies/${id}/interview-guide`, company: true },
  { tool: 'get_build_progress', path: (id) => `/companies/${id}/build-progress`, company: true },
];

let ip = 0;
type Side = { status: number; ok: boolean; code: string | null; data: any };
/** The same operation on both surfaces. An HTTP-level answer from /mcp (before a tool runs) is read as REST is. */
async function both(env: any, secret: string, op: Op, id = P): Promise<{ rest: Side; mcp: Side }> {
  const r = await quiet(() => worker.fetch(new Request(`https://axal.vc/api/connector/v1${op.path(id)}`, {
    headers: { Authorization: `Bearer ${secret}`, 'CF-Connecting-IP': `203.0.113.${(++ip % 250) + 1}` },
  }), env, ctx));
  const rb = await r.json().catch(() => null) as any;
  const rest: Side = { status: r.status, ok: r.status === 200, code: r.status === 200 ? null : rb?.error ?? null, data: rb };
  const m = await quiet(() => callTool(env, secret, op.tool, op.company ? { company: id } : {}));
  if (!m.body?.result) return { rest, mcp: { status: m.status, ok: false, code: m.body?.error ?? null, data: m.body } };
  const data = JSON.parse(m.body.result.content?.[0]?.text ?? 'null');
  const isError = m.body.result.isError === true;
  return { rest, mcp: { status: m.status, ok: !isError, code: isError ? data?.code ?? null : null, data } };
}

/** A refusal answered alike: the same code, neither a success, REST at the status the mapping gives that code. */
function refusedAlike(pair: { rest: Side; mcp: Side }, code: string, label: string, status = CONNECTOR_STATUS[code]) {
  assert.equal(pair.rest.ok, false, `${label}: REST answered a success: ${JSON.stringify(pair.rest.data)}`);
  assert.equal(pair.mcp.ok, false, `${label}: MCP answered a success: ${JSON.stringify(pair.mcp.data)}`);
  assert.deepEqual([pair.rest.code, pair.mcp.code], [code, code], `${label}: the same code on both surfaces`);
  assert.equal(pair.rest.status, status, `${label}: REST status for ${code}`);
}

/**
 * THE ONE KNOWN DIFFERENCE (D10445, filed as #10539). A tool the principal may not use (its scope is missing, or
 * its source is not connected) is not listed on `/mcp`, and `/mcp`'s `tools/call` gate (`gateCalls`, `mcp/server.ts`)
 * answers it with a sentence and no code, before `callTool` runs. REST runs `callTool`, which answers the coded
 * refusal. Both refuse; only REST gives a code to branch on. The fix is in `server.ts`, outside this issue's files.
 * When it lands, the MCP side carries the code and this check fails: turn the row into `refusedAlike`.
 */
const UNLISTED = 'That tool is not available on this connection.';
function refusedUnlisted(pair: { rest: Side; mcp: Side }, code: string, label: string) {
  assert.equal(pair.rest.ok || pair.mcp.ok, false, `${label}: neither side is a success`);
  assert.deepEqual([pair.rest.code, pair.rest.status], [code, CONNECTOR_STATUS[code]], `${label}: REST`);
  assert.deepEqual([pair.mcp.code, pair.mcp.data?.error], [null, UNLISTED],
    `${label}: MCP now answers ${JSON.stringify(pair.mcp.data)}; if it carries ${code}, the gap is closed: use refusedAlike`);
}

/** Answer every minute's counter under `prefix` as already at `n`, so no minute boundary and no clock read matter. */
async function exhaust(env: any, prefix: string, n: number) {
  const get = env.RATE_LIMITS.get.bind(env.RATE_LIMITS);
  env.RATE_LIMITS.get = async (k: string, ...rest: unknown[]) => (k.startsWith(`${prefix}:`) ? String(n) : get(k, ...rest));
}
/** Swap a registered tool's run for one call, as both surfaces share the one registry. */
async function withTool<T>(name: string, patch: { run?: (...a: any[]) => Promise<unknown>; timeoutMs?: number }, f: () => Promise<T>): Promise<T> {
  const tool = registeredTools().find((t) => t.name === name)! as any;
  const saved = { run: tool.run, timeoutMs: tool.timeoutMs };
  Object.assign(tool, patch);
  try { return await f(); } finally { Object.assign(tool, saved); }
}

// ── Success and a value that is not known ───────────────────────────────────

test('success: every operation answers the same data on both surfaces; an unknown value is null on both, never 0', async () => {
  const { env, db } = fixture();
  connect(db);
  const { secret } = await key(env);
  for (const op of OPS) {
    const pair = await both(env, secret, op);
    assert.deepEqual([pair.rest.status, pair.rest.ok, pair.mcp.ok], [200, true, true], `${op.tool}: ${JSON.stringify(pair.rest.data)}`);
    assert.deepEqual(pair.rest.data, pair.mcp.data, `${op.tool}: the same data`);
  }
  const ctxPair = await both(env, secret, OPS[1]);
  for (const side of [ctxPair.rest, ctxPair.mcp]) assert.equal(side.data.hypotheses[0].strength, null, 'an unrated hypothesis has no strength, not 0');
  const build = await both(env, secret, OPS[3]);
  for (const side of [build.rest, build.mcp]) {
    assert.deepEqual([side.data.product_roadmap.shipped, side.data.prototype_mvp.built, side.data.from_github.last_synced_at], [null, null, null],
      'with no roadmap items, no must-haves and no sync, each is unknown, not 0');
  }
});

// ── Refusals ────────────────────────────────────────────────────────────────

test('a company that does not exist, and one not on the key: refused alike for every company operation', async () => {
  // Mutation checked: a `refused` answered as 200 {} on REST only, and as an empty success on MCP only → each fails here.
  const { env, db } = fixture();
  connect(db);
  const { secret } = await key(env);
  for (const op of OPS.filter((o) => o.company)) {
    refusedAlike(await both(env, secret, op, 999), 'refused', `${op.tool} missing`);
    refusedAlike(await both(env, secret, op, P2), 'refused', `${op.tool} not on the key`);
    refusedAlike(await both(env, secret, op, P_OTHER), 'refused', `${op.tool} another founder's`);
  }
});

test('a key without the scope: refused on both, insufficient_scope on REST; MCP\'s gate answers without a code (the known difference)', async () => {
  const { env, db } = fixture();
  connect(db);
  const { secret } = await key(env, { scopes: ['connectors:read'] });
  for (const op of OPS) refusedUnlisted(await both(env, secret, op), 'insufficient_scope', op.tool);
});

test('rate limits: the key\'s own rate and the member\'s rate are rate_limited alike', async () => {
  for (const op of OPS) {
    const a = fixture();
    connect(a.db);
    const { row, secret } = await key(a.env);
    await exhaust(a.env, `mcp_rl:key:${row.uid}`, 10_000);
    refusedAlike(await both(a.env, secret, op), 'rate_limited', `${op.tool} key rate`);
    const b = fixture();
    connect(b.db);
    const k2 = await key(b.env);
    await exhaust(b.env, `mcp_rl:user:${FOUNDER}`, 10_000);
    refusedAlike(await both(b.env, k2.secret, op), 'rate_limited', `${op.tool} member rate`);
  }
});

test('a tool that times out is timeout alike; one that throws is unavailable alike', async () => {
  // Mutation checked: removing `timeout` from CONNECTOR_STATUS → REST falls back to 403 and the timeout row fails.
  const { env, db } = fixture();
  connect(db);
  const { secret } = await key(env);
  for (const op of OPS) {
    const slow = { timeoutMs: 5, run: ({ signal }: any) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) };
    refusedAlike(await withTool(op.tool, slow, () => both(env, secret, op)), 'timeout', `${op.tool} timeout`);
    refusedAlike(await withTool(op.tool, { run: async () => { throw new Error('synthetic failure'); } }, () => both(env, secret, op)), 'unavailable', `${op.tool} throws`);
  }
});

test('a source that is not connected is refused alike, never invented data; a revoked key is refused alike', async () => {
  const { env } = fixture();
  const { row, secret } = await key(env);
  refusedUnlisted(await both(env, secret, OPS[3]), 'refused', 'build progress without GitHub');
  assert.equal((await both(env, secret, OPS[3])).rest.data?.product_roadmap, undefined, 'no invented figures');
  await revokeKey(env, FOUNDER, row.uid);
  for (const op of OPS) {
    const pair = await both(env, secret, op);
    assert.deepEqual([pair.rest.status, pair.mcp.status, pair.rest.ok, pair.mcp.ok], [401, 401, false, false], op.tool);
    assert.equal(pair.rest.code, pair.mcp.code, `${op.tool}: the same refusal code`);
  }
});

// ── Completeness ────────────────────────────────────────────────────────────

/**
 * Codes `callTool` can answer that are not in `CONNECTOR_STATUS`, each answered on purpose another way.
 * A `ToolError` carries its own HTTP status, which the REST route uses when the code is not mapped.
 */
const ANSWERED_ANOTHER_WAY: Record<string, string> = {
  tool_not_allowed: '403: an outside assistant\'s or an agent\'s tool is refused like any other refusal',
  outside_assistant_required: '403: a tool only an outside assistant may call',
  not_found: 'the status in its body (ToolError 404)',
  session_not_found: 'the status in its body (ToolError 404)',
  meeting_not_found: 'the status in its body (ToolError 404)',
  invalid_transcript_cursor: 'the status in its body (ToolError 400)',
  no_transcript: 'the status in its body (ToolError 409)',
  no_final_transcript: 'the status in its body (ToolError 409)',
  digest_running: 'the status in its body (ToolError 409)',
  consent_not_recorded: 'the status in its body (ToolError 409)',
  no_citation: 'the status in its body (ToolError 422)',
  execution_closed: '403: a replay of a call that already finished; nothing to retry',
};

/** Every string literal code the MCP server and its tools can answer, from the source. */
function producibleCodes(): Set<string> {
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(resolve(ROOT, 'cloudflare-worker/src/mcp'));
  const codes = new Set<string>(['refused']); // ToolRefused's default
  const arg = String.raw`(?:[^()]|\([^()]*\))*?`;
  for (const f of files) {
    const s = readFileSync(f, 'utf8');
    for (const re of [new RegExp(String.raw`new ToolRefused\(${arg},\s*'([a-z_]+)'`, 'g'), new RegExp(String.raw`errorResult\(${arg},\s*'([a-z_]+)'`, 'g'),
      /new ToolError\(\s*\d+,\s*'([a-z_]+)'/g]) {
      for (const m of s.matchAll(re)) codes.add(m[1]);
    }
  }
  // What `mcpCode` turns a budget code into.
  const server = readFileSync(resolve(ROOT, 'cloudflare-worker/src/mcp/server.ts'), 'utf8');
  const body = server.slice(server.indexOf('export function mcpCode('), server.indexOf('\n}\n', server.indexOf('export function mcpCode(')));
  for (const m of body.matchAll(/return '([a-z_]+)'/g)) codes.add(m[1]);
  const metering = readFileSync(resolve(ROOT, 'cloudflare-worker/src/services/metering.ts'), 'utf8');
  for (const m of metering.matchAll(/new MeteringRefused\('([a-z_]+)'/g)) codes.add(m[1]);
  for (const w of Object.values(REFUSAL_WORDS)) codes.add(w.code);
  return codes;
}

test('completeness: every refusal code callTool can answer is mapped or named here as answered another way', () => {
  // Mutation checked: a tool given `new ToolError(409, 'stale_draft', …)` → stale_draft is collected, unlisted, and fails.
  const codes = producibleCodes();
  for (const known of ['refused', 'insufficient_scope', 'rate_limited', 'timeout', 'unavailable', 'monthly_limit', 'key_limit_reached', 'insufficient_tokens']) {
    assert.ok(codes.has(known), `the collector finds ${known}: it reads the source it claims to`);
  }
  const unlisted = [...codes].filter((c) => !(c in CONNECTOR_STATUS) && !(c in ANSWERED_ANOTHER_WAY)).sort();
  assert.deepEqual(unlisted, [], 'a new refusal code needs a status in CONNECTOR_STATUS or a line in ANSWERED_ANOTHER_WAY');
  const stale = Object.keys(ANSWERED_ANOTHER_WAY).filter((c) => !codes.has(c) || c in CONNECTOR_STATUS);
  assert.deepEqual(stale, [], 'a line here for a code no tool answers, or one now mapped, is removed');
  assert.deepEqual([CONNECTOR_STATUS.monthly_limit, CONNECTOR_STATUS.key_limit_reached], [402, 402], 'a spend limit is 402, as spend_limit is');
});
