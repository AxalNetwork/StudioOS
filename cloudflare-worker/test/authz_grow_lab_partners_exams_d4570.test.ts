// #4570 slice 21 (S1 of #4554) — the `/api/cycles` Grow Google routes, the public Spin-Out Lab reads, the partner
// record and referral routes, and the learning exam read and submit, on the Worker's own routers over real SQL.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_grow_lab_partners_exams_d4570.test.ts
//
// Four groups. Every refusal is checked to change nothing it guards and to name nothing:
//   * Grow from Google (`/api/cycles/grow/google/sync`, `/proposals/:id/accept`, `/proposals/:id/dismiss`): the ledger
//     found no gate in the handler, because it is one helper down (`googleMember` → `workspaceMember` +
//     `workspaceContext`, D1094). No support session; then a member who may write the venture (never an admin, an
//     investor, an Operating Partner or an advisor); then the member's own Workspace connection, enabled for the
//     venture's company. A proposal is the member's own: another member's, or another venture's, is the unknown
//     proposal's 404. Nothing is read from Google before every gate passes.
//   * The Spin-Out Lab's `/brief`, `/cohort`, `/graduates` and `/stats`: public by design (they render on the
//     logged-out programme pages). They answer the same body with and without a session, and carry company-level
//     facts only: no founder's name, email or id.
//   * Partners (`/api/partners/:id`, `/referral/:code`, `/referral/:code/use`): a session is required. The record a
//     signed-in member reads is the directory row the list already gives them. A referral use counts one, and an
//     unknown code changes nothing.
//   * Learning exams (`/api/learning/exams/:uid`, `/exams/:uid/attempts/:attempt/submit`): an exam a member cannot see
//     (a draft, or a program exam they are not enrolled in) is the unknown exam's 404; an attempt is its taker's own,
//     and another member's is the unknown attempt's 404, unscored.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import cycleGrow from '../src/routes/cycle_grow.ts';
import spinoutLab from '../src/routes/spinout_lab.ts';
import partners from '../src/routes/partners.ts';
import learningAssessment from '../src/routes/learning_assessment.ts';
import adminAssessment from '../src/routes/admin_learning_assessment.ts';
import { DRIVE_FILE_SCOPE } from '../src/services/google/workspace.ts';
import { growDb, PID, FOUNDER, COFOUNDER, ADMIN, PARTNER, ADVISOR, INVESTOR } from './_mercury_grow_fixture.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { graduate, insertRow } from './_lab_evidence.ts';
import { loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const here = dirname(fileURLToPath(import.meta.url));
const M = resolve(here, '../sql/migrations');
const migration = (p: string) => readFileSync(resolve(M, readdirSync(M).find((f) => f.startsWith(`${p}_`))!), 'utf8');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const THIS_TEST = 'cloudflare-worker/test/authz_grow_lab_partners_exams_d4570.test.ts';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

after(() => removeMigratedDatabases());

/** A router mounted as `index.ts` mounts it, with its `app.onError`: a mapped refusal answers its own status, anything else 500. */
function mounted(prefix: string, router: any) {
  const app = new Hono<any>();
  app.route(prefix, router);
  app.onError((err: any, c) => {
    if (err instanceof Response) return err;
    const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
    return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error' }, 500);
  });
  return app;
}

const ROUTES: Record<string, { routes: string[]; whole: boolean }> = {
  cycles: {
    routes: ['POST /api/cycles/grow/google/proposals/:id/accept', 'POST /api/cycles/grow/google/proposals/:id/dismiss', 'POST /api/cycles/grow/google/sync'],
    whole: true,
  },
  'spinout-lab': {
    routes: ['GET /api/spinout-lab/brief', 'GET /api/spinout-lab/cohort', 'GET /api/spinout-lab/graduates', 'GET /api/spinout-lab/stats'],
    whole: false,
  },
  partners: {
    routes: ['GET /api/partners/:id', 'GET /api/partners/referral/:code', 'POST /api/partners/referral/:code/use'],
    whole: true,
  },
  learning: {
    routes: ['GET /api/learning/exams/:uid', 'POST /api/learning/exams/:uid/attempts/:attempt/submit'],
    whole: false,
  },
};

const ledgerOf = (family: string) =>
  JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));

test('#4570 slice 21: the suite covers the routes it names, each verified or public by design with a note', () => {
  for (const [family, { routes, whole }] of Object.entries(ROUTES)) {
    const ledger = ledgerOf(family);
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) {
      const want = family === 'spinout-lab' ? 'public_by_design' : 'verified';
      assert.equal(ledger[key].state, want, key);
      assert.ok(String(ledger[key].note || '').length > 40, `${key} says why`);
    }
    if (whole) {
      assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
        `no /api/${family} route is left unreviewed`);
    }
  }
});

// ─────────────────────────────────────────────────────────── Grow from Google

const WORKSPACE = 77;
const OTHER = 20;            // a founder with a venture, a Workspace connection and a proposal of their own
const OTHER_PID = 8;
const OTHER_WORKSPACE = 78;
const GROW_ROLE: Record<number, string> = {
  [FOUNDER]: 'founder', [COFOUNDER]: 'founder', [ADMIN]: 'admin', [PARTNER]: 'partner', [ADVISOR]: 'founder', [INVESTOR]: 'investor', [OTHER]: 'founder',
};
const GROW_WHO: Record<number, string> = {
  [FOUNDER]: 'the venture\'s founder', [COFOUNDER]: 'its co-founder', [ADMIN]: 'an admin', [PARTNER]: 'an Operating Partner',
  [ADVISOR]: 'its advisor', [INVESTOR]: 'its investor', [OTHER]: 'another venture\'s founder',
};

async function growWorld() {
  const { db, env } = await growDb();
  db.exec(migration('588'));
  db.exec('CREATE TABLE IF NOT EXISTS integration_companies(integration_id INTEGER, company_id INTEGER, enabled INTEGER, PRIMARY KEY(integration_id, company_id))');
  db.exec('CREATE TABLE google_oauth_tokens(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE, refresh_token TEXT, scope TEXT, google_sub TEXT, google_email TEXT, updated_at TEXT)');
  Object.assign(env, { GOOGLE_CAL_CLIENT_ID: 'public-client', GOOGLE_CAL_CLIENT_SECRET: 'synthetic-secret', PUBLIC_BASE_URL: 'https://axal.vc' });
  db.prepare('INSERT INTO users (id, role, founder_id, name, email) VALUES (?, ?, ?, ?, ?)').run(OTHER, 'founder', 20, 'Oli', 'oli@else.example');
  db.prepare(`INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (?, 'p8', 'Elsewhere', 20, 80)`).run(OTHER_PID);
  for (const [user, ws, company, sub] of [[FOUNDER, WORKSPACE, 70, 'g-founder'], [OTHER, OTHER_WORKSPACE, 80, 'g-other']] as const) {
    db.prepare('INSERT INTO google_oauth_tokens(user_id, refresh_token, scope, google_sub) VALUES (?, ?, ?, ?)')
      .run(user, 'server-refresh-only', `${DRIVE_FILE_SCOPE} ${CALENDAR_SCOPE}`, sub);
    db.prepare("INSERT INTO integrations (id, uid, user_id, provider_key, display_name, status, auth_type) VALUES (?, ?, ?, 'google_workspace', 'Google Workspace', 'active', 'oauth2')")
      .run(ws, `gw-${ws}`, user);
    db.prepare('INSERT INTO integration_companies VALUES (?, ?, 1)').run(ws, company);
    db.prepare('INSERT INTO user_company_links (company_id, user_id) VALUES (?, ?)').run(company, user);
  }
  // An Operating Partner recorded as a member of the venture: the membership alone would let them write it, so only
  // the founder-licence test refuses them (D1094: a Workspace source is a founder's, or a co-founder's).
  db.prepare(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'investor', 'accepted')`).run(PID, PARTNER);
  const proposal = db.prepare(`INSERT INTO google_workspace_proposals (id, integration_id, project_id, module, kind, source_key, fingerprint, title, payload_json)
    VALUES (?, ?, ?, 'durable_company_building', ?, ?, ?, ?, ?)`);
  proposal.run(1, WORKSPACE, PID, 'board_meeting', 'calendar:ev1', 'f1', 'Numbat board review', JSON.stringify({ date: '2026-11-03', event_id: 'ev1' }));
  proposal.run(2, WORKSPACE, PID, 'filing_deadline', 'calendar:ev2', 'f2', 'Numbat franchise filing', JSON.stringify({ date: '2027-03-01', event_id: 'ev2' }));
  proposal.run(3, OTHER_WORKSPACE, OTHER_PID, 'board_meeting', 'calendar:ev3', 'f3', 'Numbat elsewhere board', JSON.stringify({ date: '2026-11-04', event_id: 'ev3' }));

  const app = mounted('/api/cycles/grow', cycleGrow);
  const google: string[] = [];
  const call = async (who: number | null, method: string, path: string, body?: unknown, opts: { support?: boolean } = {}) => {
    const token = who === null ? null : await new SignJWT({ user_id: who, role: GROW_ROLE[who], ...(opts.support ? { impersonated_by: ADMIN } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(env.JWT_SECRET));
    const old = globalThis.fetch;
    globalThis.fetch = (async (input: any, init: any = {}) => {
      const url = new URL(String(input)); const m = init.method || 'GET';
      google.push(`${m} ${url.hostname}${url.pathname}`);
      if (url.href === 'https://oauth2.googleapis.com/token' && m === 'POST') return Response.json({ access_token: 'synthetic-access', token_type: 'Bearer' });
      if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events') return Response.json({ items: [] });
      if (url.hostname === 'sheets.googleapis.com') return Response.json({ values: [] });
      throw new Error('unexpected_provider_read');
    }) as any;
    try {
      const res = await app.fetch(new Request(`http://t${path}`, {
        method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), env, { waitUntil() {}, passThroughOnException() {} } as any);
      const text = await res.text();
      let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, json, text };
    } finally { globalThis.fetch = old; }
  };
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT id, status, decided_by FROM google_workspace_proposals ORDER BY id').all(),
    db.prepare('SELECT * FROM compliance_events ORDER BY id').all(),
    db.prepare('SELECT * FROM connector_fed_items ORDER BY id').all(),
  ]);
  return { db, env, call, google, snapshot };
}

const GROW_WRITES = [
  { route: 'POST /api/cycles/grow/google/proposals/:id/accept', path: '/api/cycles/grow/google/proposals/1/accept' },
  { route: 'POST /api/cycles/grow/google/proposals/:id/dismiss', path: '/api/cycles/grow/google/proposals/1/dismiss' },
  { route: 'POST /api/cycles/grow/google/sync', path: '/api/cycles/grow/google/sync' },
];

test('#4570 slice 21: Grow from Google refuses a support session, a non-writer and an admin before any row or Google read', async () => {
  const w = await growWorld();
  const before = w.snapshot();
  for (const r of GROW_WRITES) {
    // A support session acting as the venture's own founder is refused first.
    const support = await w.call(FOUNDER, 'POST', r.path, { project: PID }, { support: true });
    assert.deepEqual([support.status, support.json?.error], [403, 'support_session_refused'], `${r.route}: a support session`);
    // Members who may not write the venture, and an admin, are refused as the venture being unavailable to them.
    for (const who of [ADMIN, PARTNER, ADVISOR, INVESTOR]) {
      const res = await w.call(who, 'POST', r.path, { project: PID });
      assert.deepEqual([res.status, res.json?.error], [403, 'project_not_available'], `${r.route}: ${GROW_WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.doesNotMatch(res.text, /Numbat/, `${r.route}: ${GROW_WHO[who]}'s refusal names a proposal`);
    }
    // Another venture's founder is refused this venture, and the founder is refused a venture that is not theirs.
    const other = await w.call(OTHER, 'POST', r.path, { project: PID });
    assert.deepEqual([other.status, other.json?.error], [403, 'project_not_available'], `${r.route}: another venture's founder`);
    const notMine = await w.call(FOUNDER, 'POST', r.path.replace('/1/', '/3/'), { project: OTHER_PID });
    assert.deepEqual([notMine.status, notMine.json?.error], [403, 'project_not_available'], `${r.route}: the founder on another venture`);
    // A co-founder may write the venture but has no Workspace connection of their own.
    const cof = await w.call(COFOUNDER, 'POST', r.path, { project: PID });
    assert.deepEqual([cof.status, cof.json?.error], [409, 'company_not_enabled'], `${r.route}: the co-founder`);
    // No session at all.
    assert.equal((await w.call(null, 'POST', r.path, { project: PID })).status, 401, `${r.route}: no session`);
  }
  // The founder's own connection, with the venture's company switched off on it.
  w.db.exec(`UPDATE integration_companies SET enabled = 0 WHERE integration_id = ${WORKSPACE}`);
  for (const r of GROW_WRITES) {
    const off = await w.call(FOUNDER, 'POST', r.path, { project: PID });
    assert.deepEqual([off.status, off.json?.error], [409, 'company_not_enabled'], `${r.route}: a company not enabled on the connection`);
  }
  assert.equal(w.snapshot(), before, 'a refused Grow Google call changed a proposal, an obligation or a fed item');
  assert.deepEqual(w.google, [], 'Google was read before every gate passed');
});

test('#4570 slice 21: a proposal is its member\'s own on its venture; another\'s is the unknown proposal\'s 404', async () => {
  const w = await growWorld();
  const before = w.snapshot();
  for (const action of ['accept', 'dismiss']) {
    // Another member's proposal on another venture, named on the founder's own venture.
    const theirs = await w.call(FOUNDER, 'POST', `/api/cycles/grow/google/proposals/3/${action}`, { project: PID });
    const missing = await w.call(FOUNDER, 'POST', `/api/cycles/grow/google/proposals/999/${action}`, { project: PID });
    assert.equal(theirs.status, 404, `${action}: ${theirs.text.slice(0, 120)}`);
    assert.deepEqual([theirs.status, theirs.text], [missing.status, missing.text], `${action}: another member's proposal is told apart from a missing one`);
    // The other founder, on their own venture, cannot reach the founder's proposal either.
    const reverse = await w.call(OTHER, 'POST', `/api/cycles/grow/google/proposals/1/${action}`, { project: OTHER_PID });
    assert.equal(reverse.status, 404, `${action} reversed: ${reverse.text.slice(0, 120)}`);
    assert.doesNotMatch(reverse.text, /Numbat/);
  }
  assert.equal(w.snapshot(), before, 'a refused decision changed a proposal or wrote an obligation');
});

test('#4570 slice 21: the founder with their own connection syncs, accepts and dismisses their own proposals', async () => {
  const w = await growWorld();
  const accepted = await w.call(FOUNDER, 'POST', '/api/cycles/grow/google/proposals/1/accept', { project: PID });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(w.db.prepare('SELECT status FROM google_workspace_proposals WHERE id = 1').get().status, 'accepted');
  assert.equal(w.db.prepare('SELECT project_id FROM compliance_events WHERE id = ?').get(accepted.json.obligation_id).project_id, PID);
  const dismissed = await w.call(FOUNDER, 'POST', '/api/cycles/grow/google/proposals/2/dismiss', { project: PID });
  assert.equal(dismissed.status, 200, dismissed.text);
  assert.equal(w.db.prepare('SELECT status FROM google_workspace_proposals WHERE id = 2').get().status, 'dismissed');
  // The sync runs last: a whole Calendar read with no tagged event withdraws the proposals still pending.
  const sync = await w.call(FOUNDER, 'POST', '/api/cycles/grow/google/sync', { project: PID, part: 'calendar' });
  assert.equal(sync.status, 200, sync.text);
  assert.ok(w.google.some((g) => g.startsWith('GET www.googleapis.com/calendar')), 'the founder\'s sync reads their Calendar');
  // The other venture's proposal is untouched by all of it.
  assert.equal(w.db.prepare('SELECT status FROM google_workspace_proposals WHERE id = 3').get().status, 'pending');
});

// ─────────────────────────────────────────────────────────── the public Lab reads

const LAB_GRAD = 501, LAB_ACTIVE = 503;

function labWorld(): DatabaseSync {
  const db = migratedDatabase();
  for (const [id, f] of [[LAB_GRAD, 5010], [LAB_ACTIVE, 5030]]) {
    db.prepare(`INSERT INTO users (id, role, name, email, is_active, founder_id, spinout_lab_active, spinout_lab_week)
                VALUES (?, 'founder', 'Numbat Person', ?, 1, ?, ?, 1)`).run(id, `numbat${id}@example.test`, f, id === LAB_ACTIVE ? 1 : 0);
    db.prepare(`INSERT INTO spinout_lab_enrollments (user_id, kind) VALUES (?, 'legacy')`).run(id);
  }
  insertRow(db, 'projects', { id: 51, founder_id: 5010, name: 'Graduate Co' });
  insertRow(db, 'projects', { id: 53, founder_id: 5030, name: 'Active Co' });
  db.prepare(`UPDATE spinout_lab_enrollments SET project_id = 51 WHERE user_id = ?`).run(LAB_GRAD);
  db.prepare(`UPDATE spinout_lab_enrollments SET project_id = 53 WHERE user_id = ?`).run(LAB_ACTIVE);
  const { at } = db.prepare("SELECT datetime('now', '-1 day') AS at").get() as { at: string };
  graduate(db, LAB_GRAD, at);
  return db;
}

async function labGet(db: DatabaseSync, path: string, who?: number) {
  const headers: Record<string, string> = {};
  if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await spinoutLab.request(path, { headers }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  return { status: res.status, text: await res.text() };
}

test('#4570 slice 21: the Lab\'s brief, cohort, graduates and stats answer without a session, the same as with one, naming no founder', async () => {
  const db = labWorld();
  for (const path of ['/cohort', '/graduates', '/stats']) {
    const anon = await labGet(db, path);
    const member = await labGet(db, path, LAB_ACTIVE);
    assert.equal(anon.status, 200, `${path}: ${anon.text.slice(0, 120)}`);
    assert.equal(anon.text, member.text, `${path}: a session changes what the public read answers`);
    assert.doesNotMatch(anon.text, /Numbat Person|numbat\d+@example\.test|"(user_id|founder_id|email)"/, `${path} names a founder`);
  }
  // The brief reads only the clock and the cohort-size setting; its values move with the day, so the shape is pinned.
  const brief = await labGet(db, '/brief');
  assert.equal(brief.status, 200, brief.text);
  assert.deepEqual(Object.keys(JSON.parse(brief.text)).sort(), ['applications_open', 'brief', 'cohort', 'places_unreadable', 'zone']);
  assert.doesNotMatch(brief.text, /Numbat|@example\.test/);
  // The companies are named by their ventures: the public facts the programme pages print.
  assert.match((await labGet(db, '/graduates')).text, /Graduate Co/);
  assert.match((await labGet(db, '/cohort')).text, /Active Co/);
});

// ─────────────────────────────────────────────────────────── partners

const P_FOUNDER = 31, P_PARTNER = 32, P_ADMIN = 33, P_INVESTOR = 34;
const P_ROLE: Record<number, string> = { [P_FOUNDER]: 'founder', [P_PARTNER]: 'partner', [P_ADMIN]: 'admin', [P_INVESTOR]: 'investor' };

function partnerWorld() {
  const db = migratedDatabase();
  for (const [id, role] of Object.entries(P_ROLE)) {
    db.prepare(`INSERT INTO users (id, uid, email, name, role, is_active) VALUES (?, ?, ?, 'Synthetic', ?, 1)`).run(Number(id), `u-${id}`, `p${id}@example.test`, role);
  }
  db.prepare(`INSERT INTO partners (id, name, company, email, specialization, referral_code, referrals_count) VALUES
    (601, 'Numbat Partner', 'Numbat Advisory', 'numbat@partner.example', 'legal', 'AXAL-NUMBAT01', 2)`).run();
  const env = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
  const app = mounted('/api/partners', partners);
  const call = async (who: number | null, method: string, path: string) => {
    const headers: Record<string, string> = {};
    if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: P_ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
    const res = await app.request(`/api/partners${path === '/' ? '' : path}`, { method, headers }, env).catch((e: unknown) => (e instanceof Response ? e : Promise.reject(e)));
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  const count = () => Number((db.prepare('SELECT referrals_count AS n FROM partners WHERE id = 601').get() as any).n);
  return { db, call, count };
}

test('#4570 slice 21: a partner record and a referral code need a session; the record read is the directory row the list gives', async () => {
  const p = partnerWorld();
  for (const [method, path] of [['GET', '/601'], ['GET', '/referral/AXAL-NUMBAT01'], ['POST', '/referral/AXAL-NUMBAT01/use']] as const) {
    assert.equal((await p.call(null, method, path)).status, 401, `${method} ${path}: no session`);
  }
  assert.equal(p.count(), 2, 'an anonymous use counted');
  for (const who of [P_FOUNDER, P_PARTNER, P_INVESTOR, P_ADMIN]) {
    const one = await p.call(who, 'GET', '/601');
    assert.equal(one.status, 200, one.text);
    const listed = (await p.call(who, 'GET', '/')).json.find((r: any) => r.id === 601);
    for (const [k, v] of Object.entries(one.json)) assert.deepEqual(listed[k], v, `${who}: /:id answers ${k} the directory list does not`);
    assert.equal((await p.call(who, 'GET', '/602')).status, 404);
    assert.equal((await p.call(who, 'GET', '/referral/AXAL-NUMBAT01')).json.id, 601);
    assert.equal((await p.call(who, 'GET', '/referral/AXAL-UNKNOWN')).status, 404);
  }
});

test('#4570 slice 21: a referral use counts one; an unknown code is 404 and changes nothing', async () => {
  const p = partnerWorld();
  const used = await p.call(P_FOUNDER, 'POST', '/referral/AXAL-NUMBAT01/use');
  assert.equal(used.status, 200, used.text);
  assert.equal(p.count(), 3);
  const unknown = await p.call(P_FOUNDER, 'POST', '/referral/AXAL-UNKNOWN/use');
  assert.equal(unknown.status, 404);
  assert.doesNotMatch(unknown.text, /Numbat/);
  assert.equal(p.count(), 3, 'an unknown code moved a count');
});

// ─────────────────────────────────────────────────────────── learning exams

const SUPER = 41, MEMBER = 42, OTHER_MEMBER = 43;
const L_ROLE: Record<number, string> = { [SUPER]: 'admin', [MEMBER]: 'founder', [OTHER_MEMBER]: 'investor' };

const BUILT = (() => {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  loadSchema(db, { below: 388 });
  for (const p of ['388', '389', '390', '202611062214', '202611071012', '202611071049']) db.exec(migration(p));
  return db;
})();

function learningWorld() {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  const ddl = (BUILT.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
                               ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END`).all() as any[]).map((r) => r.sql);
  for (const s of ddl) { try { db.exec(s); } catch { /* views and triggers naming absent objects */ } }
  db.exec(`INSERT INTO users (id, uid, email, name, role, is_active) VALUES
      (${SUPER}, 'u-super', 'super@example.test', 'Super Holder', 'admin', 1),
      (${MEMBER}, 'u-mia', 'mia@example.test', 'Mia Member', 'founder', 1),
      (${OTHER_MEMBER}, 'u-otto', 'otto@example.test', 'Otto Other', 'investor', 1);
    INSERT INTO super_admins (user_id) VALUES (${SUPER});`);
  const env = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
  const call = async (app: any, who: number | null, path: string, init: { method?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: L_ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
    const res: Response = await app.request(path, { method: init.method || 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }, env)
      .catch((e: unknown) => (e instanceof Response ? e : Promise.reject(e)));
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  const admin = (path: string, init?: { method?: string; body?: unknown }) => call(adminAssessment, SUPER, path, init);
  const member = (who: number | null, path: string, init?: { method?: string; body?: unknown }) => call(learningAssessment, who, path, init);
  const exam = async (title: string, publish: boolean) => {
    const e = (await admin('/exams', { method: 'POST', body: { title, pass_mark_percent: 50 } })).json.exam;
    const q = (await admin(`/exams/${e.uid}/questions`, { method: 'POST', body: { prompt: 'Who leads?', kind: 'single', options: ['Founder', 'Lead'], correct: [1] } })).json.exam.questions[0];
    if (publish) await admin(`/exams/${e.uid}/publish`, { method: 'POST' });
    return { uid: e.uid as string, q: q.uid as string };
  };
  return { db, member, exam };
}

test('#4570 slice 21: an exam a member cannot see is the unknown exam\'s 404, read or submitted; a session is required', async () => {
  const l = learningWorld();
  const open = await l.exam('Numbat open exam', true);
  const draft = await l.exam('Numbat draft exam', false);
  const program = await l.exam('Numbat program exam', true);
  l.db.prepare("UPDATE learning_exams SET visibility = 'program' WHERE uid = ?").run(program.uid);

  assert.equal((await l.member(null, `/exams/${open.uid}`)).status, 401, 'no session');
  assert.equal((await l.member(MEMBER, `/exams/${open.uid}`)).status, 200);
  const unknown = await l.member(MEMBER, '/exams/no-such-exam');
  for (const hidden of [draft, program]) {
    const res = await l.member(MEMBER, `/exams/${hidden.uid}`);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${hidden.uid}: an unseen exam is told apart from a missing one`);
    const sub = await l.member(MEMBER, `/exams/${hidden.uid}/attempts/any/submit`, { method: 'POST', body: { answers: {} } });
    assert.equal(sub.status, 404, `${hidden.uid}: submit`);
    assert.doesNotMatch(res.text + sub.text, /Numbat/);
  }
  assert.equal(l.db.prepare('SELECT COUNT(*) AS n FROM learning_exam_attempts').get().n, 0, 'a refused read or submit opened an attempt');
});

test('#4570 slice 21: an attempt is its taker\'s own; another member\'s is the unknown attempt\'s 404 and stays unscored', async () => {
  const l = learningWorld();
  const open = await l.exam('Numbat open exam', true);
  const start = await l.member(MEMBER, `/exams/${open.uid}/attempts`, { method: 'POST' });
  assert.equal(start.status, 201, start.text);
  const attempt = start.json.attempt.uid as string;
  const answers = { answers: { [open.q]: [1] } };
  for (const who of [OTHER_MEMBER, SUPER]) {
    const theirs = await l.member(who, `/exams/${open.uid}/attempts/${attempt}/submit`, { method: 'POST', body: answers });
    const missing = await l.member(who, `/exams/${open.uid}/attempts/no-such-attempt/submit`, { method: 'POST', body: answers });
    assert.deepEqual([theirs.status, theirs.text], [missing.status, missing.text], `${L_ROLE[who]}: another's attempt is told apart from a missing one`);
    assert.equal(theirs.status, 404);
  }
  const row = l.db.prepare('SELECT submitted_at, score_percent FROM learning_exam_attempts WHERE uid = ?').get(attempt) as any;
  assert.deepEqual([row.submitted_at, row.score_percent], [null, null], 'another member scored the attempt');
  const mine = await l.member(MEMBER, `/exams/${open.uid}/attempts/${attempt}/submit`, { method: 'POST', body: answers });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.json.attempt.score_percent, 100);
});
