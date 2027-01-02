// #4570 slice 19 (S1 of #4554) — eight single-record routes the ledger left unreviewed, across five families, on the
// Worker's own routers and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_programme_records_d4570.test.ts
//
// Each refusal is checked to change nothing (the job posting, service, testing, certificate and import tables, the
// admin audit and the route-written activity), to make no outbound request, and to name nothing:
//   * Job postings (`POST /api/jobs/:id/submit-review`, `/close`): the posting's host or an admin (canManagePosting).
//   * Service offerings (`POST /api/services/offerings/:id/engage`): any signed-in account but the offering's owner,
//     and only while it is active; the engagement is recorded for the caller and the offering's owner, never another.
//   * Testing programmes (`/api/testing`): a programme's logo is read by the Super Admin, the owning partner firm, or
//     any member once the programme is open, testing or closed; applying requires an active tester whose role the
//     programme takes; an application is withdrawn by its applicant only.
//   * Lab certificates (`POST /api/spinout-lab/certificates/:id/revoke`): an admin only, refused before the row is read.
//   * Contact imports (`GET /api/linkedin/imports/:uid`): the importer only; everyone else, an admin included, gets the
//     unknown import's 404.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import jobsRoutes from '../src/routes/jobs.ts';
import servicesRoutes from '../src/routes/services.ts';
import { testing } from '../src/routes/testing.ts';
import spinoutCertificateRoutes from '../src/routes/spinout_certificates.ts';
import linkedinRoutes from '../src/routes/linkedin.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'programme', 'records', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_programme_records_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 1;         // hosts job 300; owns import ij-own and application ta-own; an active tester; holds certificate 500
const PEER = 2;            // a founder; owns offering 400; an active tester
const THIRD_FOUNDER = 3;   // a founder tied to nothing here; an applied (not active) tester
const INVESTOR = 4;        // an investor; an active tester (the programmes take founders only)
const PARTNER = 5;         // an Operating Partner of firm 112, which owns programme tp-draft
const OTHER_PARTNER = 6;   // an Operating Partner of firm 113
const ADMIN = 7;
const SUPER = 8;           // the Super Admin
const WHO: Record<number, string> = {
  [FOUNDER]: 'the owner', [PEER]: 'the offering owner', [THIRD_FOUNDER]: 'another founder', [INVESTOR]: 'an investor',
  [PARTNER]: 'the owning partner', [OTHER_PARTNER]: 'another partner', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, PEER, THIRD_FOUNDER, INVESTOR, PARTNER, OTHER_PARTNER, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];
const LOGO_OPEN = 'testing-logos/tp-open.png';
const LOGO_DRAFT = 'testing-logos/tp-draft.png';

const ROUTES: Record<string, string[]> = {
  jobs: ['POST /api/jobs/:id/close', 'POST /api/jobs/:id/submit-review'],
  // `POST /api/services/offerings/:id/engage` has no entry since D11284: it checks the venture with `canAccessProject`,
  // so the inventory reads it as gated. Its test below stays.
  testing: ['GET /api/testing/programmes/:uid/logo', 'POST /api/testing/applications/:uid/withdraw', 'POST /api/testing/programmes/:uid/apply'],
  'spinout-lab': ['POST /api/spinout-lab/certificates/:id/revoke'],
  linkedin: ['GET /api/linkedin/imports/:uid'],
};

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/jobs', jobsRoutes);
app.route('/api/services', servicesRoutes);
app.route('/api/testing', testing);
app.route('/api/spinout-lab', spinoutCertificateRoutes);
app.route('/api/linkedin', linkedinRoutes);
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
// A fixed clock (D5614): every stored timestamp is synthetic. The open programme opened before it and closes long after.
const AT = '2026-11-20T12:00:00.000Z';
const EARLIER = '2026-01-01T00:00:00.000Z';
const LATER = '2099-01-01T00:00:00.000Z';

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${PEER},'u-p','Pia Peer','pia@example.test','founder',102,NULL,1),
    (${THIRD_FOUNDER},'u-tf','Tia Third','tia@example.test','founder',103,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${OTHER_PARTNER},'u-op2','Otto Partner','otto@example.test','partner',NULL,113,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO partners (id, name, email) VALUES (112, 'Opal Firm', 'opal.firm@example.test'), (113, 'Otto Firm', 'otto.firm@example.test');
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-n', 'Numbat venture', 101);
  INSERT INTO job_postings (id, slug, host_user_id, project_id, title, summary, status, created_at, updated_at) VALUES
    (300, 'numbat-engineer', ${FOUNDER}, 20, 'Numbat engineer', 'Numbat private summary', 'draft', '${AT}', '${AT}');
  INSERT INTO service_offerings (id, uid, owner_user_id, title, summary, price_cents, is_active, created_at, updated_at) VALUES
    (400, 'so-n', ${PEER}, 'Numbat audit', 'Numbat private offering', 50000, 1, '${AT}', '${AT}'),
    (401, 'so-off', ${PEER}, 'Numbat retired audit', 'Numbat retired', 50000, 0, '${AT}', '${AT}');
  INSERT INTO product_testers (user_id, status, decided_at) VALUES
    (${FOUNDER}, 'active', '${AT}'), (${PEER}, 'active', '${AT}'), (${INVESTOR}, 'active', '${AT}');
  INSERT INTO product_testers (user_id, status) VALUES (${THIRD_FOUNDER}, 'applied');
  INSERT INTO testing_programmes (id, uid, owner_kind, owner_partner_id, created_by, product_name, logo_key, places, eligible_roles, questions, status, opens_at, closes_at, created_at, updated_at) VALUES
    (600, 'tp-open', 'hq', NULL, ${SUPER}, 'Numbat beta', '${LOGO_OPEN}', 5, '["founder"]', '["Why?"]', 'open', '${EARLIER}', '${LATER}', '${AT}', '${AT}'),
    (601, 'tp-draft', 'partner', 112, ${PARTNER}, 'Numbat draft', '${LOGO_DRAFT}', 5, '["founder"]', '[]', 'draft', NULL, NULL, '${AT}', '${AT}');
  INSERT INTO testing_applications (id, uid, programme_id, user_id, answers, status, created_at, updated_at) VALUES
    (700, 'ta-own', 600, ${FOUNDER}, '["Numbat answer"]', 'applied', '${AT}', '${AT}');
  INSERT INTO spinout_certificates (id, credential_id, user_id, project_id, public_name, public_issued_on, status, issued_at, created_at, updated_at) VALUES
    (500, 'AXAL-N-1', ${FOUNDER}, 20, 'Numbat Founder', '2026-11-01', 'issued', '${AT}', '${AT}', '${AT}');
  INSERT INTO contact_import_jobs (id, uid, owner_user_id, source, status, rows_total, error, started_at) VALUES
    (800, 'ij-own', ${FOUNDER}, 'linkedin_csv', 'failed', 3, 'Numbat private import error', '${AT}');`);
  const objects = new Map<string, Uint8Array>([[LOGO_OPEN, new Uint8Array([137, 80, 78, 71])], [LOGO_DRAFT, new Uint8Array([137, 80, 78, 71])]]);
  const FILES: any = {
    async get(key: string) { const b = objects.get(key); return b ? { body: b, httpMetadata: { contentType: 'image/png' } } : null; },
    async put(key: string, body: any) { objects.set(key, body); return { key }; },
    async head(key: string) { return objects.has(key) ? { key } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) objects.delete(k); },
  };
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(), FILES,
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
    const text = read && res.headers.get('content-type')?.startsWith('image/') ? '[image]' : await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json, type: res.headers.get('content-type') };
  }
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM job_postings ORDER BY rowid').all(),
    db.prepare('SELECT * FROM service_engagements ORDER BY rowid').all(),
    db.prepare('SELECT * FROM testing_applications ORDER BY rowid').all(),
    db.prepare('SELECT * FROM testing_events ORDER BY rowid').all(),
    db.prepare('SELECT * FROM spinout_certificates ORDER BY rowid').all(),
    db.prepare('SELECT * FROM contact_import_jobs ORDER BY rowid').all(),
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

test('#4570 slice 19: the suite covers each route it names, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
  }
});

test('#4570 slice 19: a job posting is submitted or closed by its host or an admin; nothing changes for anyone else', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const action of ['submit-review', 'close']) {
    const path = `/api/jobs/300/${action}`;
    assert.equal((await f.call(ANON, 'POST', path)).status, 401, `${action}: no session`);
    for (const who of [PEER, THIRD_FOUNDER, INVESTOR, PARTNER, OTHER_PARTNER]) {
      const res = await f.call(who, 'POST', path);
      assert.equal(res.status, 403, `${action}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${action}: ${WHO[who]}'s refusal names the posting`);
      assert.equal((await f.call(who, 'POST', `/api/jobs/399/${action}`)).status, 404, `${action}: an unknown posting`);
    }
  }
  assert.equal(f.snapshot(), before, 'a refused posting action changed a row');
  // The host submits and closes; an admin and the Super Admin close too.
  const submit = await f.call(FOUNDER, 'POST', '/api/jobs/300/submit-review');
  assert.equal(submit.status, 200, submit.text);
  assert.equal(f.db.prepare('SELECT status FROM job_postings WHERE id = 300').get().status, 'pending_review');
  for (const who of [ADMIN, SUPER, FOUNDER]) {
    const g = fixture();
    const res = await g.call(who, 'POST', '/api/jobs/300/close');
    assert.equal(res.status, 200, `${WHO[who]} close: ${res.text.slice(0, 160)}`);
    assert.equal(g.db.prepare('SELECT status FROM job_postings WHERE id = 300').get().status, 'closed');
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: an active offering is engaged by anyone but its owner, recorded for the caller and its owner only', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/services/offerings/400/engage';
  assert.equal((await f.call(ANON, 'POST', path, { note: 'x' })).status, 401);
  // The owner cannot engage their own offering; an inactive or unknown one is the same 404 for everyone.
  const own = await f.call(PEER, 'POST', path, { note: 'mine' });
  assert.equal(own.status, 400, own.text);
  for (const who of SIGNED_IN) {
    const off = await f.call(who, 'POST', '/api/services/offerings/401/engage', { note: 'x' });
    const none = await f.call(who, 'POST', '/api/services/offerings/499/engage', { note: 'x' });
    assert.deepEqual([off.status, off.text], [none.status, none.text], `${WHO[who]} can tell an inactive offering exists`);
    assert.equal(none.status, 404);
    assert.deepEqual(named(off), []);
  }
  assert.equal(f.snapshot(), before, 'a refused engagement changed a row');
  // Anyone else signed in requests it; the row names the caller and the offering's owner, whatever the body says.
  const res = await f.call(INVESTOR, 'POST', path, { note: 'Please quote', requester_user_id: FOUNDER, owner_user_id: INVESTOR });
  assert.equal(res.status, 200, res.text);
  const row = f.db.prepare('SELECT requester_user_id, owner_user_id, offering_id, status FROM service_engagements WHERE uid = ?').get(res.json.uid);
  assert.deepEqual({ ...row }, { requester_user_id: INVESTOR, owner_user_id: PEER, offering_id: 400, status: 'pending' });
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: a programme\'s logo is the Super Admin\'s, its own firm\'s, or every member\'s once it is open', async () => {
  const f = fixture();
  const before = f.snapshot();
  assert.equal((await f.call(ANON, 'GET', '/api/testing/programmes/tp-open/logo')).status, 401);
  // An open programme's logo is read by every signed-in member.
  for (const who of SIGNED_IN) {
    const res = await f.call(who, 'GET', '/api/testing/programmes/tp-open/logo');
    assert.equal(res.status, 200, `${WHO[who]} open logo: ${res.text.slice(0, 120)}`);
    assert.equal(res.type, 'image/png');
  }
  // A draft's logo: the owning firm and the Super Admin; everyone else gets the unknown programme's answer.
  const unknown = await f.call(FOUNDER, 'GET', '/api/testing/programmes/tp-none/logo');
  assert.equal(unknown.status, 404);
  for (const who of [FOUNDER, PEER, THIRD_FOUNDER, INVESTOR, OTHER_PARTNER, ADMIN]) {
    const res = await f.call(who, 'GET', '/api/testing/programmes/tp-draft/logo');
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the draft exists`);
  }
  for (const who of [PARTNER, SUPER]) {
    const res = await f.call(who, 'GET', '/api/testing/programmes/tp-draft/logo');
    assert.equal(res.status, 200, `${WHO[who]} draft logo: ${res.text.slice(0, 120)}`);
  }
  assert.equal(f.snapshot(), before, 'reading a logo changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: applying requires an active tester the programme takes; nothing is recorded for anyone else', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/testing/programmes/tp-open/apply';
  const body = { answers: ['Because'] };
  assert.equal((await f.call(ANON, 'POST', path, body)).status, 401);
  // Not an active tester: refused whatever the programme.
  for (const who of [THIRD_FOUNDER, PARTNER, OTHER_PARTNER, ADMIN, SUPER]) {
    const res = await f.call(who, 'POST', path, body);
    assert.equal(res.status, 403, `${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.equal(res.json?.code ?? res.json?.error, 'not_active_tester', WHO[who]);
    assert.deepEqual(named(res), []);
  }
  // An active tester in a role the programme does not take.
  const investor = await f.call(INVESTOR, 'POST', path, body);
  assert.equal(investor.status, 403, investor.text);
  assert.equal(investor.json?.code ?? investor.json?.error, 'not_eligible');
  // A draft programme takes no one, the programme's own firm included.
  const draft = await f.call(PEER, 'POST', '/api/testing/programmes/tp-draft/apply', { answers: [] });
  assert.equal(draft.status, 409, draft.text);
  assert.equal(draft.json?.code ?? draft.json?.error, 'not_open', 'the programme\'s own status refuses it, before any write');
  assert.deepEqual(named(draft), []);
  assert.equal(f.snapshot(), before, 'a refused application changed a row');
  // An active founder tester applies, as themselves, whatever the body names.
  const res = await f.call(PEER, 'POST', path, { answers: ['Because'], user_id: FOUNDER });
  assert.equal(res.status, 201, res.text);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM testing_applications WHERE programme_id = 600 AND user_id = ?").get(PEER).n, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM testing_applications WHERE programme_id = 600").get().n, 2, 'one new application, the caller\'s');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: an application is withdrawn by its applicant only; everyone else gets the unknown application\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/testing/applications/ta-own/withdraw';
  assert.equal((await f.call(ANON, 'POST', path)).status, 401);
  const unknown = await f.call(PEER, 'POST', '/api/testing/applications/ta-none/withdraw');
  assert.equal(unknown.status, 404);
  for (const who of SIGNED_IN.filter((w) => w !== FOUNDER)) {
    const res = await f.call(who, 'POST', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the application exists`);
    assert.deepEqual(named(res), []);
  }
  assert.equal(f.snapshot(), before, 'a refused withdrawal changed a row');
  const res = await f.call(FOUNDER, 'POST', path);
  assert.equal(res.status, 200, res.text);
  assert.equal(f.db.prepare("SELECT status FROM testing_applications WHERE uid = 'ta-own'").get().status, 'withdrawn');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: a lab certificate is revoked by an admin only, refused before the row is read', async () => {
  const f = fixture();
  const before = f.snapshot();
  const body = { reason: 'Issued in error for a test' };
  assert.equal((await f.call(ANON, 'POST', '/api/spinout-lab/certificates/500/revoke', body)).status, 401);
  // Everyone else, the certificate's own holder included, gets the same 403 for a real certificate and an unknown one.
  for (const who of [FOUNDER, PEER, THIRD_FOUNDER, INVESTOR, PARTNER, OTHER_PARTNER]) {
    const real = await f.call(who, 'POST', '/api/spinout-lab/certificates/500/revoke', body);
    const none = await f.call(who, 'POST', '/api/spinout-lab/certificates/599/revoke', body);
    assert.equal(real.status, 403, `${WHO[who]} got ${real.status}`);
    assert.deepEqual([real.status, real.text], [none.status, none.text], `${WHO[who]} can tell the certificate exists`);
    assert.deepEqual(named(real), []);
  }
  assert.equal(f.snapshot(), before, 'a refused revocation changed a row');
  for (const who of [ADMIN, SUPER]) {
    const g = fixture();
    const res = await g.call(who, 'POST', '/api/spinout-lab/certificates/500/revoke', body);
    assert.equal(res.status, 200, `${WHO[who]}: ${res.text.slice(0, 160)}`);
    assert.equal(g.db.prepare('SELECT status FROM spinout_certificates WHERE id = 500').get().status, 'revoked');
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 19: a contact import is read by its importer only; everyone else, an admin included, gets the unknown import\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/linkedin/imports/ij-own';
  assert.equal((await f.call(ANON, 'GET', path)).status, 401);
  const unknown = await f.call(PEER, 'GET', '/api/linkedin/imports/ij-none');
  assert.equal(unknown.status, 404);
  for (const who of SIGNED_IN.filter((w) => w !== FOUNDER)) {
    const res = await f.call(who, 'GET', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the import exists`);
    assert.deepEqual(named(res), []);
  }
  const own = await f.call(FOUNDER, 'GET', path);
  assert.equal(own.status, 200, own.text);
  assert.equal(own.json.job.uid, 'ij-own');
  assert.equal(f.snapshot(), before, 'reading an import changed a row');
  assert.deepEqual(outbound.splice(0), []);
});
