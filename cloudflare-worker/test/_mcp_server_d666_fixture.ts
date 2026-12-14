/**
 * D666 (#1496) shared fixture, moved out of mcp_server_d666.test.ts by #10257 so
 * the files that reuse it (connector_api_d1361, mcp_api_keys_d842,
 * mcp_authorization_d669) no longer re-run d666's tests in their own process.
 * The whole OAuth flow runs for real against @cloudflare/workers-oauth-provider
 * over an in-memory KV and SQLite D1. Nothing here registers a test.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import worker from '../src/index.ts';
import { assistantGrants, mcpConsent } from '../src/routes/mcp_consent.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ROOT = resolve(process.cwd());
const BASELINE = readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const sqlOf = (f: string) => readFileSync(resolve(ROOT, `cloudflare-worker/sql/migrations/${f}`), 'utf8');
const ORIGIN = 'https://axal.vc';
const FOUNDER = 10, OTHER = 20, ADMIN = 30;
const P = 1, P2 = 2, P_OTHER = 3;
const INTERVIEWEE = 'Zelda Quintanilla-Marsh';

function fixture({ enabled = true, kv = true } = {}) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'projects', 'activity_logs', 'discovery_interviews', 'interview_pain_severities', 'pain_groups',
    'pain_group_aliases', 'hypotheses', 'hypothesis_pain_links', 'waitlist_signups', 'metric_targets',
    'competitor_analyses', 'competitor_candidates', 'competitor_sources', 'competitor_signals']) db.exec(tableFromBaseline(BASELINE, t));
  db.exec('ALTER TABLE projects ADD COLUMN icp_definition_meta TEXT');
  db.exec(sqlOf('255_hypothesis_verdict_history.sql'));
  db.exec(sqlOf('311_revenue_entries.sql').replace(/REFERENCES documents\(id\)/, ''));
  db.exec(sqlOf('440_validate_cycle_stores.sql'));
  db.exec(sqlOf('202611220319_6007_segment_primary_profile.sql')); // D6007: the primary ICP columns the segment readers select.
  // D690 (#1692): the Validate reads behind get_validate_context touch 460's stores.
  db.exec(sqlOf('460_validate_record_stores.sql'));
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(FOUNDER, 'founder', 'Fay Founder', 'fay@example.test', 1001);
  u.run(OTHER, 'founder', 'Bo Other', 'bo@example.test', 1002);
  u.run(ADMIN, 'admin', 'Ada Admin', 'ada@example.test', null);
  db.exec(`INSERT INTO projects (id, name, founder_id) VALUES (${P}, 'Acme', 1001), (${P2}, 'Second', 1001), (${P_OTHER}, 'Beta', 1002)`);
  // Validate data for Acme, with an interviewee whose name must never leave.
  db.exec(`INSERT INTO discovery_interviews (id, project_id, interviewee_name, interviewee_company, interview_date, created_at)
           VALUES (1, ${P}, '${INTERVIEWEE}', 'Zelda Corp', '2026-09-01', '2026-09-01')`);
  db.exec(`INSERT INTO hypotheses (id, project_id, code, claim, created_at) VALUES (1, ${P}, 'H1', 'Ops leads lose a day a week to manual reconciliation', '2026-09-01')`);
  const env: any = {
    JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db),
    RATE_LIMITS: memKV(), TOKENS: memKV(),
    ...(enabled ? { MCP_SERVER_ENABLED: 'true' } : {}),
    ...(kv ? { OAUTH_KV: memKV() } : {}),
  };
  return { db, env };
}

const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const quiet = async <T>(f: () => Promise<T>) => { const s = [console.warn, console.error]; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { [console.warn, console.error] = s; } };
const hit = (env: any, path: string, init: RequestInit = {}) => quiet(() => worker.fetch(new Request(`${ORIGIN}${path}`, init), env, ctx));

const spa = new Hono<any>();
spa.route('/api/mcp/consent', mcpConsent);
spa.route('/api/connectors/assistants', assistantGrants);
async function asUser(env: any, who: number, method: string, path: string, body?: unknown) {
  const token = await new SignJWT({ user_id: who, role: who === ADMIN ? 'admin' : 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await quiet(() => spa.request(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env));
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

const b64url = (buf: ArrayBuffer) => Buffer.from(buf).toString('base64url');
const VERIFIER = 'v'.repeat(64);
const challenge = async () => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(VERIFIER)));
const REDIRECT = 'https://client.example/callback';

async function register(env: any, name = 'Claude') {
  const r = await hit(env, '/api/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }) });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json() as any).client_id as string;
}

async function authorize(env: any, clientId: string, { pkce = true } = {}) {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'st8', resource: `${ORIGIN}/mcp`, scope: 'validate:read validate:write' });
  if (pkce) { q.set('code_challenge', await challenge()); q.set('code_challenge_method', 'S256'); }
  return hit(env, `/api/oauth/authorize?${q}`);
}

const requestIdOf = (r: Response) => new URL(r.headers.get('location')!).searchParams.get('request')!;

/** Register, authorize, approve for `companies`, exchange the code: an access token. */
async function connect(env: any, companies = [P]) {
  const clientId = await register(env);
  const id = requestIdOf(await authorize(env, clientId));
  const ok = await asUser(env, FOUNDER, 'POST', `/api/mcp/consent/${id}/approve`, { companies });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const code = new URL(ok.body.redirectTo).searchParams.get('code')!;
  const t = await hit(env, '/api/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: VERIFIER, resource: `${ORIGIN}/mcp` }) });
  assert.equal(t.status, 200, await t.clone().text());
  return { token: (await t.json() as any).access_token as string, clientId };
}

let rpcId = 0;
async function mcp(env: any, token: string | null, method: string, params: unknown = {}) {
  const r = await hit(env, '/mcp', { method: 'POST', headers: {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) as any };
}
const callTool = (env: any, token: string, name: string, args: Record<string, unknown> = {}) => mcp(env, token, 'tools/call', { name, arguments: args });
const toolJson = (r: any) => JSON.parse(r.body.result.content[0].text);

export {
  JWT_SECRET, ROOT, BASELINE, sqlOf, ORIGIN, FOUNDER, OTHER, ADMIN, P, P2, P_OTHER, INTERVIEWEE, fixture, ctx, quiet, hit, spa, asUser, b64url, VERIFIER, challenge, REDIRECT, register, authorize, requestIdOf, connect, mcp, callTool, toolJson,
};
