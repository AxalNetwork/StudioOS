// #4570 slice 13 (S1 of #4554) — the `/api/competitors`, `/api/journal` and `/api/captable` ledger routes, on the
// real Worker.
//
// From cloudflare-worker/test/README.md (moved by #6472): (#4570, D4570 part 13) asks the 19 unreviewed routes of
// three record families a person owns, mounted as the Worker mounts them (index.ts: `/api/competitors`,
// `/api/journal`, `/api/captable/access` before `/api/captable`), on the full schema. Its first test fails if a route
// of any of the three families is left `unreviewed`.
//
// Three groups, each refusal checked to change nothing (the competitor, journal and cap-table tables, the admin audit
// count, the route-written activity count, any outbound request) and to name nothing of the record:
//
//   * Competitor analyses (`/api/competitors/:id` and its candidates, sources, crawl and rerun): an analysis is its
//     creator's own. Every other account — a co-founder on the same venture, an admin and the Super Admin included —
//     gets the same 404 an unknown analysis gets, and nothing changes. A candidate of another analysis is that
//     analysis's own 404 even for the owner of this one. A rerun cannot move an analysis to another venture.
//   * The decision journal (`/api/journal/:uid`, its outcome, and the `/entries` aliases): a role gate first
//     (admin, investor or Operating Partner; a founder and an advisor get 403 before any row is read), then the
//     entry's owner, who alone writes it; an admin reads any entry but writes none (D4570-p13, the owner's answer). The `/entries` aliases reach no handler (D4570-p13) and change nothing for anyone.
//   * Cap-table scenarios from the record (`/api/captable/scenarios/by-project/:projectId/{today,simulate}`): the
//     venture's founder and its accepted co-founders and advisors read; a member in any other role, an investor (even one recorded as a member),
//     an admin, the Super Admin, an Operating Partner and another founder do not (D1130: a raw read never inherits a
//     studio role). Both routes compute and save nothing.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_founder_records_d4570.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import competitors from '../src/routes/competitors.ts';
import journal from '../src/routes/journal.ts';
import captable from '../src/routes/captable.ts';
import captableAccess from '../src/routes/captable_access.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'records', 'fixture', 'only', 'signing', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_founder_records_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 2;        // owns venture 20 and analysis ca-own
const COFOUNDER = 3;      // an accepted co-founder on venture 20
const INVESTOR = 4;       // writes journal entry je-own; also recorded (wrongly) as a member of venture 20
const PARTNER = 5;        // an Operating Partner: a journal user, not a member of venture 20
const OTHER_FOUNDER = 6;  // owns venture 30 and analysis ca-other
const ADVISOR = 7;        // an accepted advisor on venture 20
const ADMIN = 9;
const INVESTOR2 = 10;     // another investor
const SUPER = 11;
const OBSERVER = 12;      // an accepted member of venture 20 in a role that carries no cap-table read
const WHO: Record<string, string> = {
  null: 'no session', [FOUNDER]: 'the founder', [COFOUNDER]: 'a co-founder', [INVESTOR]: 'the investor',
  [PARTNER]: 'an Operating Partner', [OTHER_FOUNDER]: 'another founder', [ADVISOR]: 'the venture\'s advisor',
  [ADMIN]: 'an admin', [INVESTOR2]: 'another investor', [SUPER]: 'the Super Admin', [OBSERVER]: 'a member in another role',
};
const SIGNED_IN = [FOUNDER, COFOUNDER, INVESTOR, PARTNER, OTHER_FOUNDER, ADVISOR, ADMIN, INVESTOR2, SUPER, OBSERVER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat'];

const ROUTES: Record<string, string[]> = {
  competitors: [
    'DELETE /api/competitors/:id', 'DELETE /api/competitors/:id/candidates/:cid', 'GET /api/competitors/:id',
    'PATCH /api/competitors/:id', 'PATCH /api/competitors/:id/candidates/:cid', 'POST /api/competitors/:id/candidates',
    'POST /api/competitors/:id/candidates/:cid/crawl', 'POST /api/competitors/:id/candidates/:cid/sources',
    'POST /api/competitors/:id/rerun',
  ],
  journal: [
    'DELETE /api/journal/:uid', 'DELETE /api/journal/entries/:id', 'GET /api/journal/:uid', 'GET /api/journal/entries',
    'PATCH /api/journal/entries/:id', 'POST /api/journal/:uid/outcome', 'POST /api/journal/entries', 'PUT /api/journal/:uid',
  ],
  captable: [
    'GET /api/captable/scenarios/by-project/:projectId/today', 'POST /api/captable/scenarios/by-project/:projectId/simulate',
  ],
};

// The competitor routes with the path that names the owner's analysis, the path that names an unknown one, and a
// body that would change the analysis if the gate let it through.
const COMPETITOR_ROUTES = [
  { route: 'GET /api/competitors/:id', method: 'GET', path: '/api/competitors/ca-own', missing: '/api/competitors/ca-none' },
  { route: 'PATCH /api/competitors/:id', method: 'PATCH', path: '/api/competitors/ca-own', missing: '/api/competitors/ca-none', body: { title: 'Changed title' } },
  { route: 'POST /api/competitors/:id/candidates', method: 'POST', path: '/api/competitors/ca-own/candidates', missing: '/api/competitors/ca-none/candidates', body: { name: 'Added Co' } },
  { route: 'PATCH /api/competitors/:id/candidates/:cid', method: 'PATCH', path: '/api/competitors/ca-own/candidates/cc-1', missing: '/api/competitors/ca-none/candidates/cc-1', body: { summary: 'Changed summary' } },
  { route: 'POST /api/competitors/:id/candidates/:cid/sources', method: 'POST', path: '/api/competitors/ca-own/candidates/cc-1/sources', missing: '/api/competitors/ca-none/candidates/cc-1/sources', body: { url: 'https://source.example.test/page' } },
  { route: 'POST /api/competitors/:id/candidates/:cid/crawl', method: 'POST', path: '/api/competitors/ca-own/candidates/cc-1/crawl', missing: '/api/competitors/ca-none/candidates/cc-1/crawl' },
  { route: 'DELETE /api/competitors/:id/candidates/:cid', method: 'DELETE', path: '/api/competitors/ca-own/candidates/cc-1', missing: '/api/competitors/ca-none/candidates/cc-1' },
  { route: 'POST /api/competitors/:id/rerun', method: 'POST', path: '/api/competitors/ca-own/rerun', missing: '/api/competitors/ca-none/rerun', body: {} },
  { route: 'DELETE /api/competitors/:id', method: 'DELETE', path: '/api/competitors/ca-own', missing: '/api/competitors/ca-none' },
];

const JOURNAL_BY_UID = [
  { route: 'GET /api/journal/:uid', method: 'GET', path: '/api/journal/je-own', missing: '/api/journal/je-none' },
  { route: 'PUT /api/journal/:uid', method: 'PUT', path: '/api/journal/je-own', missing: '/api/journal/je-none', body: { thesis: 'A changed thesis of some length' } },
  { route: 'POST /api/journal/:uid/outcome', method: 'POST', path: '/api/journal/je-own/outcome', missing: '/api/journal/je-none/outcome', body: { outcome_status: 'hit' } },
  { route: 'DELETE /api/journal/:uid', method: 'DELETE', path: '/api/journal/je-own', missing: '/api/journal/je-none' },
];

const CAP_ROUTES = [
  { route: 'GET /api/captable/scenarios/by-project/:projectId/today', method: 'GET', path: '/api/captable/scenarios/by-project/20/today', missing: '/api/captable/scenarios/by-project/999/today' },
  { route: 'POST /api/captable/scenarios/by-project/:projectId/simulate', method: 'POST', path: '/api/captable/scenarios/by-project/20/simulate', missing: '/api/captable/scenarios/by-project/999/simulate', body: { rounds: [{ name: 'Seed', pre_money: 4_000_000, investment: 1_000_000 }] } },
];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts, in its order.
const app = new Hono<any>();
app.route('/api/competitors', competitors);
app.route('/api/captable/access', captableAccess);
app.route('/api/captable', captable);
app.route('/api/journal', journal);
// As app.onError: a mapped refusal answers its own status; anything else is a 500, never a pass.
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});
let realFetch: typeof fetch;
const outbound: string[] = [];
const sessions: Record<number, string> = {};
const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
// A fixed clock (D5614): every timestamp here is synthetic, set a few hours before this base.
const BASE_MS = Date.UTC(2026, 10, 20, 12, 0, 0);
const iso = (hours: number) => new Date(BASE_MS + hours * 3_600_000).toISOString();

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active, subscription_tier, subscription_status) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',102,NULL,1,'studio','active'),
    (${COFOUNDER},'u-cf','Cal Cofounder','cal@example.test','founder',104,NULL,1,'studio','active'),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1,'studio','active'),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1,'studio','active'),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',103,NULL,1,'studio','active'),
    (${ADVISOR},'u-adv','Ada Advisor','ada@example.test','advisor',NULL,NULL,1,'studio','active'),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1,'studio','active'),
    (${INVESTOR2},'u-inv2','Ira Investor','ira@example.test','investor',NULL,NULL,1,'studio','active'),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1,'studio','active'),
    (${OBSERVER},'u-obs','Oz Observer','oz@example.test','founder',105,NULL,1,'studio','active');
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20,'p-n','Numbat Robotics',102), (30,'p-else','Elsewhere venture',103);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES
    (20, ${COFOUNDER}, 'cofounder', 'accepted'), (20, ${ADVISOR}, 'advisor', 'accepted'), (20, ${INVESTOR}, 'cofounder', 'accepted'),
    (20, ${OBSERVER}, 'observer', 'accepted');
  INSERT INTO cap_table_holders (id, user_id, project_id, name) VALUES (101, ${FOUNDER}, 20, 'Numbat Founder Holding');
  INSERT INTO cap_table_scenarios (uid, owner_user_id, project_id, name, inputs_json, result_json, is_variant, created_at, updated_at) VALUES
    ('cs-model', ${FOUNDER}, 20, 'Numbat model', '{"founders":[{"name":"Numbat Founder","shares":9000}]}', '{}', 0, '${iso(-5)}', '${iso(-5)}');
  INSERT INTO decision_journal_entries (id, uid, owner_user_id, project_id, decision, conviction, thesis, outcome_status, decided_at, created_at, updated_at) VALUES
    (501, 'je-own', ${INVESTOR}, 20, 'invest', 4, 'Numbat thesis: a private pre-vote record', 'pending', '${iso(-5)}', '${iso(-5)}', '${iso(-5)}');`);
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, method: string, path: string, body?: unknown) {
    const read = method === 'GET';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}), ...(read ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : JSON.stringify(body ?? {}),
    // A fresh limiter per request: this suite is about gates, and the limiter would otherwise answer 429 first.
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  return { db, env, call };
}

/** The competitor rows seed once the router's own schema bootstrap has run (its first request builds the tables). */
async function competitorFixture() {
  const f = fixture();
  // Any signed-in request runs `ensureCompetitorSchema`; the list answers the caller's own (none yet).
  assert.equal((await f.call(OTHER_FOUNDER, 'GET', '/api/competitors')).status, 200);
  const at = iso(-5);
  f.db.exec(`INSERT INTO competitor_analyses (id, user_id, project_id, mode, title, status, inputs_json, edited, created_at, updated_at) VALUES
      ('ca-own', ${FOUNDER}, 20, 'startup', 'Numbat landscape', 'complete', '{"market":"Numbat robots","depth":"quick"}', 0, '${at}', '${at}'),
      ('ca-other', ${OTHER_FOUNDER}, 30, 'custom', 'Elsewhere landscape', 'complete', '{"market":"Elsewhere","depth":"quick"}', 0, '${at}', '${at}');
    INSERT INTO competitor_candidates (id, analysis_id, name, url, domain, category, summary, origin) VALUES
      ('cc-1', 'ca-own', 'Numbat Rival', 'https://rival.example.test', 'rival.example.test', 'direct', 'Numbat rival summary', 'manual'),
      ('cc-9', 'ca-other', 'Elsewhere Rival', 'https://else.example.test', 'else.example.test', 'direct', 'Elsewhere summary', 'manual');
    INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at, origin) VALUES
      ('cs-1', 'ca-own', 'cc-1', 'https://rival.example.test/about', 'about', 'Numbat Rival about', 200, '${at}', 'manual');`);
  return f;
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

function snapshotOf(db: any): () => string {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'competitor\\_%' ESCAPE '\\' OR name IN ('decision_journal_entries','cap_table_scenarios','cap_table_issuances','cap_table_holders','projects','project_members')) ORDER BY name").all() as any[]).map((r) => r.name);
  return () => JSON.stringify([
    ...tables.map((t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
    outbound.length,
  ]);
}

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return new Response('not a fixture path', { status: 404 });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

test('#4570 slice 13: the suite covers every /api/competitors, /api/journal and /api/captable route the ledger left unreviewed, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
    assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
      `no /api/${family} route is left unreviewed`);
  }
});

test('#4570 slice 13: a competitor analysis is its creator\'s own; everyone else, a co-founder and admins included, gets the unknown analysis\'s 404 and changes nothing', async () => {
  const f = await competitorFixture();
  const snapshot = snapshotOf(f.db);
  const before = snapshot();
  const sent = outbound.length;
  for (const r of COMPETITOR_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    const unknown = await f.call(OTHER_FOUNDER, r.method, r.missing, r.body);
    assert.equal(unknown.status, 404, `${r.route}: an unknown analysis`);
    for (const who of SIGNED_IN.filter((w) => w !== FOUNDER)) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${r.route}: ${WHO[who]} can tell the analysis exists (${res.text.slice(0, 120)})`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the analysis`);
    }
  }
  assert.equal(snapshot(), before, 'a refused competitor call changed a row');
  assert.equal(outbound.length, sent, 'a refused competitor call fetched a page');
});

test('#4570 slice 13: the owner of one analysis cannot reach another analysis\'s company, and a rerun stays on its own venture', async () => {
  const f = await competitorFixture();
  // cc-9 belongs to ca-other: through ca-own it is "not in that analysis", whatever the route.
  for (const [method, path, body] of [
    ['DELETE', '/api/competitors/ca-own/candidates/cc-9', undefined],
    ['PATCH', '/api/competitors/ca-own/candidates/cc-9', { summary: 'Rewritten' }],
    ['POST', '/api/competitors/ca-own/candidates/cc-9/sources', { url: 'https://source.example.test/x' }],
    ['POST', '/api/competitors/ca-own/candidates/cc-9/crawl', undefined],
  ] as const) {
    const res = await f.call(FOUNDER, method, path, body);
    if (method === 'DELETE') {
      // The delete is scoped to this analysis's own rows: it answers the analysis and touches no other.
      assert.equal(res.status, 200, res.text);
    } else {
      assert.equal(res.status, 404, `${method} ${path}: ${res.text.slice(0, 120)}`);
    }
    assert.ok(!res.text.includes('Elsewhere'), `${method} ${path} names another person's company`);
  }
  const other = JSON.stringify(f.db.prepare("SELECT * FROM competitor_candidates WHERE analysis_id = 'ca-other'").all());
  assert.match(other, /Elsewhere summary/, 'another analysis\'s company was changed');
  // A rerun takes no venture from its body: the stored inputs keep no project id, and the analysis stays on venture 20.
  await f.call(FOUNDER, 'POST', '/api/competitors/ca-own/rerun', { inputs: { project_id: 30, market: 'Moved' } });
  assert.equal((f.db.prepare("SELECT project_id FROM competitor_analyses WHERE id = 'ca-own'").get() as any).project_id, 20);
  const proposal = f.db.prepare("SELECT inputs_json FROM competitor_rerun_proposals WHERE analysis_id = 'ca-own'").get() as any;
  if (proposal) assert.ok(!/project_id/.test(proposal.inputs_json), 'a rerun carried a venture id from its body');
});

test('#4570 slice 13: the analysis\'s creator passes every competitor gate', async () => {
  const f = await competitorFixture();
  for (const r of COMPETITOR_ROUTES) {
    const res = await f.call(FOUNDER, r.method, r.path, r.body);
    // Past the gate: the routes that read the web answer what the (stubbed) web said, never the analysis's 404.
    assert.ok(![401, 403, 404].includes(res.status), `${r.route}: the owner got ${res.status} ${res.text.slice(0, 160)}`);
  }
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM competitor_analyses WHERE id = 'ca-own'").get().n, 0, 'the owner deleted their analysis last');
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM competitor_analyses WHERE id = 'ca-other'").get().n, 1);
});

test('#4570 slice 13: the journal answers its role gate before any row, then only the entry\'s owner (an admin reads)', async () => {
  const f = fixture();
  const snapshot = snapshotOf(f.db);
  const before = snapshot();
  for (const r of JOURNAL_BY_UID) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    // A founder, a co-founder and an advisor are refused by role, the same for a real entry and an unknown one.
    for (const who of [FOUNDER, COFOUNDER, OTHER_FOUNDER, ADVISOR]) {
      const real = await f.call(who, r.method, r.path, r.body);
      const none = await f.call(who, r.method, r.missing, r.body);
      assert.equal(real.status, 403, `${r.route}: ${WHO[who]}`);
      assert.deepEqual([real.status, real.text], [none.status, none.text], `${r.route}: ${WHO[who]} can tell the entry exists`);
      assert.deepEqual(named(real), []);
    }
    // Another journal user is refused the entry, and the refusal names nothing of it.
    for (const who of [INVESTOR2, PARTNER]) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.equal(res.status, 403, `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the entry`);
      assert.equal((await f.call(who, r.method, r.missing, r.body)).status, 404, `${r.route}: an unknown entry`);
    }
  }
  // The list is the caller's own; `owner=all` is an admin's only.
  for (const who of [INVESTOR2, PARTNER]) {
    const mine = await f.call(who, 'GET', '/api/journal');
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.json.items, [], `${WHO[who]} listed another person's entry`);
    assert.equal((await f.call(who, 'GET', '/api/journal?owner=all')).status, 403);
  }
  assert.equal(snapshot(), before, 'a refused journal call changed a row');
});

test('#4570 slice 13: the journal\'s /entries aliases reach no handler, for anyone, and change nothing', async () => {
  const f = fixture();
  const snapshot = snapshotOf(f.db);
  const before = snapshot();
  for (const who of [ANON, FOUNDER, INVESTOR, INVESTOR2, ADMIN]) {
    const list = await f.call(who, 'GET', '/api/journal/entries');
    const add = await f.call(who, 'POST', '/api/journal/entries', { thesis: 'An alias entry of some length', project_id: 20 });
    const edit = await f.call(who, 'PATCH', '/api/journal/entries/501', { thesis: 'An alias edit of some length' });
    const drop = await f.call(who, 'DELETE', '/api/journal/entries/501');
    for (const [name, res] of [['GET', list], ['POST', add], ['PATCH', edit], ['DELETE', drop]] as const) {
      assert.ok([401, 403, 404].includes(res.status), `${name} /entries for ${WHO[String(who)]}: ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${name} /entries names the entry`);
    }
  }
  assert.equal(snapshot(), before, 'an /entries alias changed a row');
});

test('#4570 slice 13: the journal entry\'s owner passes every gate', async () => {
  const f = fixture();
  assert.equal((await f.call(INVESTOR, 'GET', '/api/journal/je-own')).status, 200);
  const put = await f.call(INVESTOR, 'PUT', '/api/journal/je-own', { thesis: 'A thesis rewritten by its owner' });
  assert.equal(put.status, 200, put.text);
  const out = await f.call(INVESTOR, 'POST', '/api/journal/je-own/outcome', { outcome_status: 'hit' });
  assert.equal(out.status, 200, out.text);
  assert.equal((await f.call(INVESTOR, 'DELETE', '/api/journal/je-own')).status, 200);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM decision_journal_entries WHERE uid = 'je-own'").get().n, 0);
});

test('#4570 slice 13 (the owner\'s answer A): an admin reads another person\'s journal entry but never rewrites, scores or deletes it', async () => {
  for (const who of [ADMIN, SUPER]) {
    const f = fixture();
    const snapshot = snapshotOf(f.db);
    const read = await f.call(who, 'GET', '/api/journal/je-own');
    assert.equal(read.status, 200, `${WHO[who]} reads the entry for support`);
    const before = snapshot();
    for (const [method, path, body] of [
      ['PUT', '/api/journal/je-own', { thesis: 'A thesis rewritten by an admin' }],
      ['POST', '/api/journal/je-own/outcome', { outcome_status: 'hit' }],
      ['DELETE', '/api/journal/je-own', undefined],
    ] as const) {
      const res = await f.call(who, method, path, body as any);
      assert.equal(res.status, 403, `${WHO[who]} ${method} ${path}: ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${WHO[who]} ${method}: the refusal names the entry`);
    }
    assert.equal(snapshot(), before, `${WHO[who]}: a refused journal write changed a row`);
    // An unknown entry is still the 404 it is for everyone.
    assert.equal((await f.call(who, 'PUT', '/api/journal/je-none', { thesis: 'A thesis of some length' })).status, 404);
  }
});

test('#4570 slice 13: a cap-table scenario from the record is the venture\'s own; an investor, admins, a partner and another founder are refused and nothing is saved', async () => {
  const f = fixture();
  const snapshot = snapshotOf(f.db);
  const before = snapshot();
  for (const r of CAP_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    for (const who of [INVESTOR, INVESTOR2, PARTNER, OTHER_FOUNDER, ADMIN, SUPER, OBSERVER]) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.ok([403, 404].includes(res.status), `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the venture`);
    }
    // An unknown venture is a 404 for everyone.
    assert.equal((await f.call(FOUNDER, r.method, r.missing, r.body)).status, 404, `${r.route}: an unknown venture`);
  }
  assert.equal(snapshot(), before, 'a refused cap-table call changed a row');
  // The rightful readers: the founder, an accepted co-founder and an accepted advisor. Neither route saves anything.
  for (const who of [FOUNDER, COFOUNDER, ADVISOR]) {
    for (const r of CAP_ROUTES) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.ok(![401, 403, 404].includes(res.status), `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 160)}`);
    }
  }
  assert.equal(snapshot(), before, 'a cap-table read or simulation saved something');
});
