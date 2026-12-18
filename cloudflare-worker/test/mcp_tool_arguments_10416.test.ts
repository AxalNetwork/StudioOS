/**
 * #10416 (D10416): a custom MCP read's arguments are checked against the tool's approved input schema, the one the
 * server listed in this session whose fingerprint matched the member's pin, before `tools/call` is sent. A wrong
 * type, a missing required value, an unknown key on a closed schema, an oversized payload or a schema the check
 * cannot read is refused with a named code and no tool call. The validator reads the schema as data.
 *
 * Real `connectors_custom.ts` connect and approve, real `callCustomTool` and `readTools`, over the in-process fake
 * MCP server (`_mcp_fake.mjs`); nothing leaves the process.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/mcp_tool_arguments_10416.test.ts
 */
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import custom, { CSRF_COOKIE, customDepsFor } from '../src/routes/connectors_custom.ts';
import { callCustomTool, customRowFor, CustomMcpError } from '../src/integrations/customMcp.ts';
import { checkMcpArguments, MCP_ARGS_MAX_BYTES } from '../src/integrations/mcpArgs.ts';
import { cleanReads, readTools } from '../src/services/agents/agentTools.ts';
import { meteredCall } from '../src/services/metering.ts';
import { personalFixture } from './_mercury_personal_d713.ts';
import { NOTES_MCP, notesFake } from './_mcp_fake.mjs';

const app = new Hono<any>();
app.route('/api/connectors/custom', custom);
app.onError((e: any, c) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e.message] || 500));
const PUBLIC = '93.184.216.34';
const ro = { readOnlyHint: true };

/** The tools this server lists: a closed lookup, an open search, and one whose schema uses a keyword the check skips. */
const TOOLS = () => [
  { name: 'lookup', annotations: ro, inputSchema: {
    type: 'object', additionalProperties: false, required: ['id'],
    properties: { id: { type: 'string', maxLength: 64 }, kind: { type: 'string', enum: ['note', 'page'] }, limit: { type: 'integer', minimum: 1, maximum: 50 },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 5 } },
  } },
  { name: 'search', annotations: ro, inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'fancy', annotations: ro, inputSchema: { type: 'object', properties: { q: { oneOf: [{ type: 'string' }, { type: 'number' }] } } } },
];

function memoryKv() {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
}

async function req(env: any, path: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
  const jwt = await new SignJWT({ user_id: 10, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const headers: Record<string, string> = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await app.request(path, { method: opts.method ?? 'GET', headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) }, env);
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* a redirect */ }
  return { status: res.status, body, text, setCookie: res.headers.get('Set-Cookie') };
}

/** A member (10) with the fake server connected and all three tools approved at their listed schemas. */
async function connected() {
  const { db, env } = await personalFixture();
  db.exec('CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_by TEXT)');
  env.RATE_LIMITS = memoryKv();
  env.CUSTOM_MCP_ENABLED = 'true';
  const fake = notesFake({ tools: TOOLS() });
  const resolve = async (host: string) => { if (!['mcp.notes.example', 'auth.notes.example'].includes(host)) throw new Error('nxdomain'); return [PUBLIC]; };
  customDepsFor.current = () => ({ resolve, fetcher: fake.fetch, log: () => {} });
  const start = await req(env, '/api/connectors/custom/start', { method: 'POST', body: { url: NOTES_MCP } });
  assert.equal(start.status, 200, start.text);
  const p = Object.fromEntries(new URL(start.body.authorize_url).searchParams);
  const cookie = /__Host-axal_custom_mcp=([^;]+)/.exec(start.setCookie || '')![1];
  const { code } = fake.authorize({ client_id: p.client_id, redirect_uri: p.redirect_uri, code_challenge: p.code_challenge });
  await req(env, `/api/connectors/custom/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(p.state)}`, { cookie: `${CSRF_COOKIE}=${cookie}` });
  const uid = start.body.uid as string;
  for (const t of ['lookup', 'search', 'fancy']) {
    const a = await req(env, `/api/connectors/custom/${uid}/tools/${t}/approve`, { method: 'POST' });
    assert.equal(a.status, 200, `${t}: ${a.text}`);
  }
  const deps = customDepsFor.current({} as any)!;
  const row = async () => (await customRowFor(env, 10, uid))!;
  return { db, env, fake, uid, deps, row };
}

/** What `callCustomTool` does with these arguments: the code it refuses with, or `sent`; and the tool calls it made. */
async function attempt(w: Awaited<ReturnType<typeof connected>>, tool: string, args: Record<string, unknown>) {
  const before = w.fake.toolCalls().length;
  let outcome: string;
  try {
    await callCustomTool(w.env, await w.row(), tool, args, w.deps);
    outcome = 'sent';
  } catch (e) {
    assert.ok(e instanceof CustomMcpError, String(e));
    outcome = e.detail ? `${e.code}:${e.detail}` : e.code;
  }
  return { outcome, calls: w.fake.toolCalls().length - before };
}

test('a read that fits the approved schema is sent; one that does not is refused with its code and never sent', async () => {
  // Mutations checked: the check moved after `session.callTool` → each refused case shows one tool call; the check
  // skipped (no `checkMcpArguments` call) → every refused case reads `sent`.
  const w = await connected();
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['lookup', { id: 'n1' }, 'sent'],
    ['lookup', { id: 'n1', kind: 'page', limit: 50, tags: ['a', 'b'] }, 'sent'],
    ['search', { query: 'q', anything: 'an open schema keeps extra keys' }, 'sent'],
    ['lookup', { id: 5 }, 'tool_arguments_invalid:arguments_wrong_type'],
    ['lookup', { id: 'n1', limit: 2.5 }, 'tool_arguments_invalid:arguments_wrong_type'],
    ['lookup', { id: 'n1', tags: ['a', 7] }, 'tool_arguments_invalid:arguments_wrong_type'],
    ['lookup', {}, 'tool_arguments_invalid:arguments_missing_required'],
    ['lookup', { id: 'n1', extra: true }, 'tool_arguments_invalid:arguments_unknown_key'],
    ['lookup', { id: 'n1', kind: 'file' }, 'tool_arguments_invalid:arguments_not_in_enum'],
    ['lookup', { id: 'n1', limit: 51 }, 'tool_arguments_invalid:arguments_out_of_range'],
    ['lookup', { id: 'é'.repeat(65) }, 'tool_arguments_invalid:arguments_out_of_range'],
    ['lookup', { id: 'x'.repeat(MCP_ARGS_MAX_BYTES) }, 'tool_arguments_invalid:arguments_too_large'],
    ['fancy', { q: 'anything' }, 'tool_schema_unsupported'],
  ];
  for (const [tool, args, want] of cases) {
    const r = await attempt(w, tool, args);
    assert.equal(r.outcome, want, `${tool} ${JSON.stringify(args).slice(0, 60)}`);
    assert.equal(r.calls, want === 'sent' ? 1 : 0, `${tool}: tool calls`);
  }
  // A 64-character id of two-byte letters is within maxLength: characters are counted, not bytes or UTF-16 units.
  assert.equal((await attempt(w, 'lookup', { id: '😀'.repeat(64) })).outcome, 'sent');
});

test('the schema checked is the approved one: a server that loosens a tool is refused as changed, not checked against its new schema', async () => {
  // Mutation checked: `callCustomTool` checking against a listed schema without comparing its fingerprint to the pin
  // (with the drift filter also dropped) → `{ id: 5 }` passes the loosened schema and is sent.
  const w = await connected();
  w.fake.state.tools = w.fake.state.tools.map((t: any) => t.name === 'lookup' ? { ...t, inputSchema: { type: 'object' } } : t);
  const r = await attempt(w, 'lookup', { id: 5 });
  assert.deepEqual(r, { outcome: 'tool_not_approved:changed', calls: 0 });
});

test('through an agent read: refused 400 with its code, before the tool is called and with no metered hold', async () => {
  const w = await connected();
  const migration = readFileSync(new URL('../sql/migrations/712_team_agents.sql', import.meta.url), 'utf8');
  w.db.exec(migration.slice(migration.indexOf('CREATE TABLE IF NOT EXISTS team_agents'), migration.indexOf('-- A scope')));
  w.env.TEAM_AGENTS_ENABLED = 'true';
  const grants = ['lookup', 'fancy'].map((tool) => ({ integration_uid: w.uid, tool }));
  w.db.prepare(`INSERT INTO team_agents (uid, scope_kind, project_id, role_key, model_id, tool_grants_json, sponsor_user_id, monthly_cap_microusd, created_by)
    VALUES (?, 'project', 1, 'cfo', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', ?, 10, 1000000, 10)`).run('a'.repeat(32), JSON.stringify(grants));
  const agent = { uid: 'a'.repeat(32), sponsor_user_id: 10 };
  const quotes: number[] = [];
  const metered: typeof meteredCall = (async (e: any, input: any, run: any) => { quotes.push(input.quoteMicrousd); return meteredCall(e, input, run); }) as any;
  const deps = { metered, custom: w.deps };

  const read = async (tool: string, args: Record<string, unknown>) => {
    const shaped = cleanReads([{ integration_uid: w.uid, tool, arguments: args }], grants);
    if (!shaped.ok) return shaped;
    return readTools(w.env, agent, shaped.reads, `exec-${tool}-${quotes.length}`, deps);
  };
  const calls = () => w.fake.toolCalls().length;

  const n = calls();
  const bad: any = await read('lookup', { id: 'n1', zz_unlisted_key: 'zz-value-7' });
  assert.deepEqual([bad.ok, bad.status, bad.code, bad.extra], [false, 400, 'tool_arguments_invalid', { reason: 'arguments_unknown_key' }]);
  assert.ok(!/zz_unlisted_key|zz-value-7/.test(JSON.stringify(bad)), 'the refusal never echoes a key or a value it was given');
  const odd: any = await read('fancy', { q: 'x' });
  assert.deepEqual([odd.ok, odd.status, odd.code], [false, 400, 'tool_schema_unsupported']);
  // An oversized payload is refused while the reads are shaped: no server is opened and nothing is metered.
  const metered0 = quotes.length;
  const big: any = await read('lookup', { id: 'x'.repeat(MCP_ARGS_MAX_BYTES) });
  assert.deepEqual([big.ok, big.status, big.code, big.extra], [false, 400, 'tool_arguments_invalid', { reason: 'arguments_too_large' }]);
  assert.equal(quotes.length, metered0, 'an oversized read reached the meter');
  assert.equal(calls(), n, 'a refused read was sent to the tool');
  // A read is free (D844): `meteredCall` holds nothing for a zero quote, so a refused read holds nothing either.
  assert.ok(quotes.every((q) => q === 0), `a read was quoted: ${quotes}`);
  const good: any = await read('lookup', { id: 'n1' });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(calls(), n + 1);
});

test('the validator: an absent or unreadable schema is unsupported, never "anything goes"', () => {
  for (const schema of [undefined, null, {}, { type: 'string' }, { type: 'object', properties: { a: { $ref: '#/x' } } },
    { type: 'object', additionalProperties: { type: 'string' } }, { type: 'object', patternProperties: {} }, { type: 'object', properties: { a: { pattern: '^a+$' } } },
    { type: ['object', 'whatever'] }, 'object', []]) {
    assert.deepEqual(checkMcpArguments(schema, {}), { ok: false, code: 'schema_unsupported', path: '$' }, JSON.stringify(schema));
  }
  assert.deepEqual(checkMcpArguments({ type: 'object', title: 't', description: 'd', 'x-vendor': 1 }, { any: 1 }), { ok: true });
  // A value nested past the depth limit is refused, not walked.
  let deep: any = 'x';
  let s: any = { type: 'string' };
  for (let i = 0; i < 20; i++) { deep = { a: deep }; s = { type: 'object', properties: { a: s } }; }
  assert.equal(checkMcpArguments({ type: 'object', properties: { a: { type: 'object' } } }, { a: deep }).ok, true, 'an unchecked subtree is not walked');
  assert.equal(checkMcpArguments(s, deep).ok, false);
});

test('the validator reads the schema as data: no eval, no Function constructor, no string-argument timer', () => {
  const src = readFileSync(new URL('../src/integrations/mcpArgs.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\beval\s*\(/);
  assert.doesNotMatch(src, /new\s+Function\s*\(/);
  assert.doesNotMatch(src, /\b(setTimeout|setInterval)\s*\(\s*['"`]/);
});
