// #9185: malformed create fields are refused before business SQL. Valid
// requests and CSV exports still use the real Worker and migrated SQLite.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import type { Env } from '../src/types.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const ADMIN = 801, FOUNDER = 802, PROJECT = 803;
const secret = randomBytes(32).toString('hex');
const sessions = new Map<number, string>();
const pending: Promise<unknown>[] = [];
let db: ReturnType<typeof migratedDatabase>;
let env: Env;
let originalFetch: typeof fetch;

before(async () => {
  db = migratedDatabase();
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (801, 'Synthetic founder', 'founder@example.test');
    INSERT INTO vc_funds (name, slug) VALUES ('Axal VC Spin-Out Fund I', 'spinout-fund-i');
    INSERT INTO users (id, name, email, role, founder_id, is_active) VALUES
      (${ADMIN}, 'Synthetic admin', 'admin@example.test', 'admin', NULL, 1),
      (${FOUNDER}, 'Synthetic founder', 'member@example.test', 'founder', 801, 1);
  `);
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, 801)')
    .run(PROJECT, 'A'.repeat(10000));
  env = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development', TOKENS: memKV(), APP_URL: 'https://unit.test' } as unknown as Env;
  for (const id of [ADMIN, FOUNDER]) {
    const jwt = await new SignJWT({ user_id: id }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(secret));
    sessions.set(id, jwt);
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 599 });
});
after(() => {
  globalThis.fetch = originalFetch;
  removeMigratedDatabases();
});

async function request(path: string, body?: unknown, who = ADMIN): Promise<Response> {
  const response = await worker.fetch(new Request(`https://unit.test/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${sessions.get(who)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { ...env, RATE_LIMITS: memKV() }, {
    waitUntil(p: Promise<unknown>) { pending.push(p); },
    passThroughOnException() {},
  } as ExecutionContext);
  await Promise.all(pending.splice(0));
  return response;
}

async function refused(path: string, payload: Record<string, unknown>, field: string) {
  const response = await request(path, payload);
  const raw = await response.text();
  assert.equal(response.status, 400, `${path}: ${raw}`);
  const reply = JSON.parse(raw);
  assert.equal(reply.error, 'invalid_field', path);
  assert.equal(reply.field, field, path);
  assert.equal(typeof reply.message, 'string', path);
}

function count(table: string, action?: string): number {
  // Refusal telemetry also writes activity_logs. Count only the task's action.
  if (action) return Number(db.prepare('SELECT COUNT(*) AS n FROM activity_logs WHERE action = ?').get(action)?.n);
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
}

const cases = [
  { path: '/deals', input: { project_id: PROJECT }, field: 'project_id', bad: { notes: 'x'.repeat(4001) }, badField: 'notes', table: 'deals', status: 201 },
  { path: '/deals/draft', input: { project_id: PROJECT, lead_partner_id: null }, field: 'project_id', bad: { lead_partner_id: 1.5 }, badField: 'lead_partner_id', table: 'deals', status: 201 },
  { path: '/capital/investors', input: { name: 'New LP', email: 'lp@example.test' }, field: 'name', bad: { email: [] }, badField: 'email', table: 'limited_partners', status: 201 },
  { path: '/legal/documents', input: { title: 'New memo', content: 'Memo body' }, field: 'title', bad: { title: 'x'.repeat(201) }, badField: 'title', table: 'documents', status: 201 },
  { path: '/advisory/ask', input: { question: 'How do we plan?', category: '__proto__' }, field: 'question', bad: { category: [] }, badField: 'category', table: 'activity_logs', action: 'ai_advisory_query', status: 200 },
  { path: '/advisory/financial-plan', input: { project_id: PROJECT, monthly_burn: 4000 }, field: 'monthly_burn', bad: { planned_hires: 'a lot' }, badField: 'planned_hires', table: 'activity_logs', action: 'financial_plan_generated', status: 200 },
  { path: '/advisory/diligence', input: { project_id: PROJECT }, field: 'project_id', bad: { project_id: 1.5 }, badField: 'project_id', table: 'activity_logs', action: 'diligence_check', status: 200 },
  { path: '/funds', input: { name: 'Synthetic fund', fund_size_cents: 1000 }, field: 'name', bad: { fund_size_cents: '1000' }, badField: 'fund_size_cents', table: 'vc_funds', status: 201 },
  { path: '/networkfx/syndicates', input: { name: 'Synthetic syndicate', target_cents: '5000' }, field: 'name', bad: { deal_id: '45x' }, badField: 'deal_id', table: 'syndicates', status: 201 },
  { path: '/pipeline/projects', input: { name: 'Synthetic pipeline project' }, field: 'name', bad: { description: {} }, badField: 'description', table: 'projects', status: 201 },
];

for (const { path, input, field, bad, badField, table, action, status } of cases) {
  test(`${path} refuses missing and malformed fields without writing and accepts a valid body`, async () => {
    const before = count(table, action);
    await refused(path, {}, field);
    await refused(path, { name: { a: 1 } }, field);
    await refused(path, { ...input, [field]: { a: 1 } }, field);
    await refused(path, { ...input, ...bad }, badField);
    assert.equal(count(table, action), before, path);
    const ok = await request(path, input);
    assert.equal(ok.status, status, await ok.text());
    assert.equal(count(table, action), before + 1, path);
  });
}

test('the retired admin create route stays removed and inserts no accounts', async () => {
  const before = count('users');
  const response = await request('/users', { name: 'New account', email: 'new@example.test' });
  assert.equal(response.status, 404);
  assert.equal(count('users'), before);
});

test('pipeline rejects a 1 MiB name without inserting a project', async () => {
  const before = count('projects');
  await refused('/pipeline/projects', { name: 'x'.repeat(1024 * 1024) }, 'name');
  assert.equal(count('projects'), before);
});

test('interview CSV export succeeds with an 80-character filename for a 10,000-character project name', async () => {
  const response = await request(`/founder/validate/interviews/${PROJECT}/export.csv`, undefined, FOUNDER);
  const content = await response.text();
  assert.equal(response.status, 200, content);
  const header = response.headers.get('content-disposition');
  const file = /^attachment; filename="([^"]+)"$/.exec(header ?? '')?.[1];
  assert.ok(file);
  assert.equal(file.length, 80);
  assert.match(file, /^A+-interviews-\d{4}-\d{2}-\d{2}\.csv$/);
});
