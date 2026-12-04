// #4570 slice 16 (S1 of #4554) — the `/api/deals` routes the auth ledger left unreviewed, on the full migrated
// schema, mounted as `index.ts` mounts them (`deal_insights.ts` before `deals.ts`). Every person, venture, deal and
// note is synthetic, and every stored timestamp is a fixed instant (D5614).
//
// Three groups, each refusal checked to change nothing (the deal, checklist, item and event tables, the admin
// audit and the route-written activity), to make no outbound request, and to name nothing of the deal:
//   * The deal sections (`GET /:id/team`, `/:id/market`, `/:id/traction`): a session is required (401 without one).
//     Then the canonical deal read (`userMayReadDeal`): staff by licence (an admin or an Operating Partner), the
//     venture's own founder, or an investor invited to or committed on this deal. Anyone else gets the same 404 an
//     unknown deal gets. Past that gate, the sections need an active pairwise NDA with the venture's founder, unless
//     the reader is an admin or that founder (`ndaExempt`); without one the answer is masked to the deal's headline.
//   * The retired data-room export (`GET /:id/data-room`): 410 to every signed-in account, reading nothing.
//   * The closing checklist writes (`POST /:id/closing-checklist/apply`, `POST /:id/closing-checklist/items`,
//     `PATCH /:id/closing-checklist/items/:itemUid`): the partner role (an admin passes), then `canMoveRound`: the
//     round's lead partner or an admin. Every other account gets 403, and nothing is written.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import dealInsights from '../src/routes/deal_insights.ts';
import deals from '../src/routes/deals.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'deals', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_deals_d4570.test.ts';

const ANON = null;
const FOUNDER = 1;         // founds venture 20, whose deal is 40
const OTHER_FOUNDER = 2;   // founds venture 30, whose deal is 41
const INVESTOR = 3;        // invited to deal 40, with an active NDA with the venture's founder
const UNSIGNED = 4;        // an investor invited to deal 40, with no NDA
const STRANGER = 5;        // an investor with no tie to deal 40
const LEAD = 6;            // an Operating Partner who leads deal 40's round
const PARTNER = 7;         // an Operating Partner who does not lead it
const ADMIN = 8;
const SUPER = 9;           // the Super Admin
const WHO: Record<number, string> = {
  [FOUNDER]: 'the venture\'s founder', [OTHER_FOUNDER]: 'another founder', [INVESTOR]: 'an invited investor with an NDA',
  [UNSIGNED]: 'an invited investor without an NDA', [STRANGER]: 'an investor with no tie', [LEAD]: 'the round\'s lead partner',
  [PARTNER]: 'a partner who does not lead', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, OTHER_FOUNDER, INVESTOR, UNSIGNED, STRANGER, LEAD, PARTNER, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES = [
  'GET /api/deals/:id/data-room', 'GET /api/deals/:id/market', 'GET /api/deals/:id/team', 'GET /api/deals/:id/traction',
  'PATCH /api/deals/:id/closing-checklist/items/:itemUid', 'POST /api/deals/:id/closing-checklist/apply',
  'POST /api/deals/:id/closing-checklist/items',
];
const SECTIONS = ['team', 'market', 'traction'] as const;
const WRITES = [
  { route: 'POST /api/deals/:id/closing-checklist/apply', method: 'POST', path: '/api/deals/40/closing-checklist/apply', missing: '/api/deals/999/closing-checklist/apply', body: { template_slug: 'safe' } },
  { route: 'POST /api/deals/:id/closing-checklist/items', method: 'POST', path: '/api/deals/40/closing-checklist/items', missing: '/api/deals/999/closing-checklist/items', body: { label: 'Board consent signed' } },
  { route: 'PATCH /api/deals/:id/closing-checklist/items/:itemUid', method: 'PATCH', path: '/api/deals/40/closing-checklist/items/ci-1', missing: '/api/deals/999/closing-checklist/items/ci-1', body: { state: 'done' } },
];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const app = new Hono<any>();
app.route('/api/deals', dealInsights);
app.route('/api/deals', deals);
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
const AT = '2026-11-20T12:00:00.000Z';

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',102,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${UNSIGNED},'u-uns','Una Unsigned','una@example.test','investor',NULL,NULL,1),
    (${STRANGER},'u-str','Sam Stranger','sam@example.test','investor',NULL,NULL,1),
    (${LEAD},'u-lead','Lea Lead','lea@example.test','partner',NULL,111,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO founders (id, uid, name, email) VALUES (101,'f-n','Fay Founder','fay@example.test'), (102,'f-o','Olu Other','olu@example.test');
  INSERT INTO projects (id, uid, name, founder_id, sector, stage, tagline, problem_statement, created_at, updated_at) VALUES
    (20,'p-n','Numbat Robotics',101,'robotics','seed','Numbat headline','Numbat private problem','${AT}','${AT}'),
    (30,'p-o','Elsewhere Inc',102,'fintech','seed','Elsewhere headline',NULL,'${AT}','${AT}');
  INSERT INTO deals (id, uid, project_id, status, notes, lead_partner_id, created_at, updated_at) VALUES
    (40,'d-n',20,'active','Numbat private deal note',${LEAD},'${AT}','${AT}'),
    (41,'d-o',30,'active',NULL,NULL,'${AT}','${AT}');
  INSERT INTO deal_invitations (uid, deal_id, investor_user_id, invited_by_user_id, status, created_at) VALUES
    ('inv-1',40,${INVESTOR},${LEAD},'invited','${AT}'), ('inv-2',40,${UNSIGNED},${LEAD},'invited','${AT}');
  INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status, valid_until, created_at, updated_at) VALUES
    (${FOUNDER},${INVESTOR},'active',NULL,'${AT}','${AT}');
  INSERT INTO legal_templates (slug, title, is_active, created_at, updated_at) VALUES ('safe','SAFE',1,'${AT}','${AT}');
  INSERT INTO deal_closing_checklists (id, uid, deal_id, template_slug, applied_by, applied_at) VALUES (60,'cl-1',40,'safe',${LEAD},'${AT}');
  INSERT INTO deal_closing_checklist_items (id, uid, checklist_id, label, state, note, sort, created_at) VALUES
    (70,'ci-1',60,'Numbat board consent','pending','Numbat private item note',1,'${AT}');`);
  // No connector is configured, so no route reaches anything outside the Worker.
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
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM deals ORDER BY rowid').all(),
    db.prepare('SELECT * FROM deal_closing_checklists ORDER BY rowid').all(),
    db.prepare('SELECT * FROM deal_closing_checklist_items ORDER BY rowid').all(),
    db.prepare('SELECT * FROM deal_closing_checklist_events ORDER BY rowid').all(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, call, snapshot };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

test('#4570 slice 16: the suite covers every /api/deals route the ledger left unreviewed, and each is verified by it', () => {
  const ledger = JSON.parse(readFileSync(new URL('../../scripts/baselines/auth-inventory/%252Fapi%252Fdeals.json', import.meta.url), 'utf8'));
  const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
  assert.deepEqual(mine, [...ROUTES].sort());
  for (const key of ROUTES) assert.equal(ledger[key].state, 'verified', key);
  assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
    'no /api/deals route is left unreviewed');
});

test('#4570 slice 16: a deal section requires a session, then the deal read; anyone else gets the unknown deal\'s 404 and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const s of SECTIONS) {
    const path = `/api/deals/40/${s}`;
    assert.equal((await f.call(ANON, 'GET', path)).status, 401, `${s}: no session`);
    const unknown = await f.call(STRANGER, 'GET', `/api/deals/999/${s}`);
    assert.equal(unknown.status, 404, `${s}: an unknown deal`);
    // Another venture's founder and an investor with no tie read nothing, and cannot tell the deal exists.
    for (const who of [OTHER_FOUNDER, STRANGER]) {
      const res = await f.call(who, 'GET', path);
      assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${s}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${s}: ${WHO[who]}'s refusal names the deal`);
    }
    // A deal id that is not a positive whole number is refused before any read.
    assert.equal((await f.call(FOUNDER, 'GET', `/api/deals/0/${s}`)).status, 400, `${s}: a malformed id`);
    // Another venture's deal is not this founder's to read either.
    assert.equal((await f.call(FOUNDER, 'GET', `/api/deals/41/${s}`)).status, 404, `${s}: the founder reading another venture's deal`);
  }
  assert.equal(f.snapshot(), before, 'a refused section read changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 16: past the deal read, a section requires an NDA with the founder unless the reader is an admin or that founder', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const s of SECTIONS) {
    const path = `/api/deals/40/${s}`;
    // Readers of the deal without an NDA see the masked headline only, never the section.
    for (const who of [UNSIGNED, LEAD, PARTNER]) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 200, `${s}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.equal(res.json.masked, true, `${s}: ${WHO[who]} read the section without an NDA`);
      assert.equal(res.json.reason, 'no_pairwise_nda');
      assert.deepEqual(Object.keys(res.json).sort(), ['masked', 'project', 'reason'], `${s}: ${WHO[who]}: the mask carries more than the headline`);
      assert.doesNotMatch(res.text, /private/, `${s}: ${WHO[who]}: the mask carries a private field`);
    }
    // The NDA holder, the venture's founder, an admin and the Super Admin read the section itself.
    for (const who of [INVESTOR, FOUNDER, ADMIN, SUPER]) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 200, `${s}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 160)}`);
      assert.equal(res.json.masked, false, `${s}: ${WHO[who]} was masked`);
    }
  }
  // An NDA that is not active, or has lapsed, opens nothing.
  f.db.exec(`UPDATE pairwise_ndas SET status = 'voided' WHERE party_b_user_id = ${INVESTOR}`);
  assert.equal((await f.call(INVESTOR, 'GET', '/api/deals/40/team')).json.masked, true, 'a voided NDA opened the section');
  f.db.exec(`UPDATE pairwise_ndas SET status = 'active', valid_until = '2000-01-01T00:00:00Z' WHERE party_b_user_id = ${INVESTOR}`);
  assert.equal((await f.call(INVESTOR, 'GET', '/api/deals/40/team')).json.masked, true, 'a lapsed NDA opened the section');
  // An NDA with someone other than this venture's founder opens nothing.
  f.db.exec(`UPDATE pairwise_ndas SET valid_until = NULL, party_a_user_id = ${OTHER_FOUNDER} WHERE party_b_user_id = ${INVESTOR}`);
  assert.equal((await f.call(INVESTOR, 'GET', '/api/deals/40/team')).json.masked, true, 'another founder\'s NDA opened the section');
  assert.equal(f.snapshot(), before, 'a section read changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 16: the retired data-room export answers 410 to every signed-in account and reads nothing', async () => {
  const f = fixture();
  const before = f.snapshot();
  assert.equal((await f.call(ANON, 'GET', '/api/deals/40/data-room')).status, 401);
  for (const who of SIGNED_IN) {
    for (const path of ['/api/deals/40/data-room', '/api/deals/999/data-room']) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 410, `${path}: ${WHO[who]} got ${res.status}`);
      assert.deepEqual(named(res), []);
    }
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 16: a closing checklist is changed only by the round\'s lead partner or an admin; everyone else is refused and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of WRITES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    // Founders (the venture's own included) and investors are refused by role, the same for a real deal and an unknown one.
    for (const who of [FOUNDER, OTHER_FOUNDER, INVESTOR, STRANGER]) {
      const real = await f.call(who, r.method, r.path, r.body);
      const none = await f.call(who, r.method, r.missing, r.body);
      assert.equal(real.status, 403, `${r.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.deepEqual([real.status, real.text], [none.status, none.text], `${r.route}: ${WHO[who]} can tell the deal exists`);
      assert.deepEqual(named(real), []);
    }
    // A partner who does not lead this round is refused, and the refusal names nothing of it.
    const notMine = await f.call(PARTNER, r.method, r.path, r.body);
    assert.equal(notMine.status, 403, `${r.route}: ${WHO[PARTNER]} got ${notMine.status} ${notMine.text.slice(0, 120)}`);
    assert.equal(notMine.json?.code, 'not_your_round', r.route);
    assert.deepEqual(named(notMine), []);
    // An unknown deal is a 404 for whoever may move rounds.
    assert.equal((await f.call(LEAD, r.method, r.missing, r.body)).status, 404, `${r.route}: an unknown deal`);
  }
  // An item is reached only through its own deal: deal 41 cannot change deal 40's item, even for an admin.
  const crossed = await f.call(ADMIN, 'PATCH', '/api/deals/41/closing-checklist/items/ci-1', { state: 'done' });
  assert.equal(crossed.status, 404, `another deal's item: ${crossed.text.slice(0, 120)}`);
  assert.deepEqual(named(crossed), []);
  assert.equal(f.snapshot(), before, 'a refused checklist write changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 16: the round\'s lead partner, an admin and the Super Admin pass every checklist gate', async () => {
  for (const who of [LEAD, ADMIN, SUPER]) {
    const f = fixture();
    // A checklist already exists, so applying a second is refused past the gate (409), and nothing is added.
    const again = await f.call(who, 'POST', '/api/deals/40/closing-checklist/apply', { template_slug: 'safe' });
    assert.equal(again.status, 409, `${WHO[who]} apply: ${again.text.slice(0, 160)}`);
    const added = await f.call(who, 'POST', '/api/deals/40/closing-checklist/items', { label: `Item from ${who}` });
    assert.equal(added.status, 201, `${WHO[who]} add: ${added.text.slice(0, 160)}`);
    const done = await f.call(who, 'PATCH', '/api/deals/40/closing-checklist/items/ci-1', { state: 'done' });
    assert.equal(done.status, 200, `${WHO[who]} patch: ${done.text.slice(0, 160)}`);
    assert.equal((f.db.prepare("SELECT state FROM deal_closing_checklist_items WHERE uid = 'ci-1'").get() as any).state, 'done');
    // On a deal with no checklist yet, the template applies.
    f.db.exec(`UPDATE deals SET lead_partner_id = ${LEAD} WHERE id = 41`);
    const applied = await f.call(who, 'POST', '/api/deals/41/closing-checklist/apply', { template_slug: 'safe' });
    assert.equal(applied.status, 201, `${WHO[who]} apply on 41: ${applied.text.slice(0, 160)}`);
  }
  assert.deepEqual(outbound.splice(0), []);
});
