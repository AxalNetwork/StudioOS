// #4570 slice 17 (S1 of #4554) — the `/api/reporting`, `/api/networkfx`, `/api/investor-seats`, `/api/cofounder` and
// `/api/comarketing` ledger routes the ledger left unreviewed, on the Worker's own routers and the full migrated schema,
// every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_portfolio_records_d4570.test.ts
//
// Five groups, each refusal checked to change nothing (the reporting, report-document, syndicate, seat, co-founder,
// document and pitch tables, the stored objects, the admin audit and the route-written activity), to make no outbound
// request, and to name nothing:
//   * Reporting (`/periods/:uid/waive`, `/reports/:uid/documents`): a period is waived only by its duty's holder; every
//     other account gets the unknown period's 404. A statement is attached only by the venture's founder team; an admin
//     gets `founders_only`, everyone else the unknown report's 404.
//   * Syndicates (`/syndicates/:id`, its close): read by the lead, a member or an admin; closed by the lead or an admin.
//   * Investor seats (`DELETE /:id`): revoked by the account that bought the plan or an admin.
//   * Co-founder matching (`/interest/:user_uid`, `/connections/:uid/nda`, and the `/matches` and `/me/preferences`
//     aliases): founder accounts or an admin; a withdrawal touches only the caller's own interest; an NDA is read by
//     the connection's two parties or an admin.
//   * Co-marketing pitches (`/me/pitches/:uid`, its edit and its withdrawal): the pitching partner's own; an admin reads
//     any pitch, and only the pitching partner edits or withdraws it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import reporting from '../src/routes/reporting.ts';
import reportingReports from '../src/routes/reporting_reports.ts';
import networkfx from '../src/routes/networkfx.ts';
import investorSeatsRoutes from '../src/routes/investor_seats.ts';
import cofounderRoutes from '../src/routes/cofounder.ts';
import comarketingRoutes from '../src/routes/comarketing.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'portfolio', 'records', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_portfolio_records_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 1;         // founds venture 20; party A of co-founder connection cc-1; sent interest to OTHER_FOUNDER
const OTHER_FOUNDER = 2;   // founds venture 30; party B of cc-1
const THIRD_FOUNDER = 3;   // a founder in no connection
const INVESTOR = 4;        // holds reporting duty 500 on venture 20; leads syndicate 400; bought investor seat 600
const MEMBER = 5;          // an investor, member of syndicate 400
const OTHER_INVESTOR = 6;  // an investor tied to nothing here
const PARTNER = 7;         // an Operating Partner (partner 112), pitched cp-own
const OTHER_PARTNER = 8;   // an Operating Partner (partner 113), pitched cp-other
const ADMIN = 9;
const SUPER = 10;          // the Super Admin
const WHO: Record<number, string> = {
  [FOUNDER]: 'the venture\'s founder', [OTHER_FOUNDER]: 'another founder', [THIRD_FOUNDER]: 'a third founder',
  [INVESTOR]: 'the holder and lead', [MEMBER]: 'a syndicate member', [OTHER_INVESTOR]: 'another investor',
  [PARTNER]: 'the pitching partner', [OTHER_PARTNER]: 'another partner', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, OTHER_FOUNDER, THIRD_FOUNDER, INVESTOR, MEMBER, OTHER_INVESTOR, PARTNER, OTHER_PARTNER, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES = {
  reporting: ['POST /api/reporting/periods/:uid/waive', 'POST /api/reporting/reports/:uid/documents'],
  networkfx: ['GET /api/networkfx/syndicates/:id', 'POST /api/networkfx/syndicates/:id/close'],
  'investor-seats': ['DELETE /api/investor-seats/:id'],
  cofounder: [
    'DELETE /api/cofounder/interest/:user_uid', 'GET /api/cofounder/connections/:uid/nda', 'GET /api/cofounder/matches',
    'POST /api/cofounder/me/preferences',
  ],
  comarketing: [
    'GET /api/comarketing/me/pitches/:uid', 'PATCH /api/comarketing/me/pitches/:uid', 'POST /api/comarketing/me/pitches/:uid/withdraw',
  ],
};

const PERIOD = 'a1'.repeat(16);   // reporting period uid
const REPORT = 'b2'.repeat(16);   // report (portfolio update) uid
const MISSING_UID = 'c3'.repeat(16);
const PDF = `data:application/pdf;base64,${btoa('%PDF-1.4\n% synthetic statement\n')}`;

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/reporting', reporting);
app.route('/api/reporting', reportingReports);
app.route('/api/networkfx', networkfx);
app.route('/api/cofounder', cofounderRoutes);
app.route('/api/investor-seats', investorSeatsRoutes);
app.route('/api/comarketing', comarketingRoutes);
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
// A fixed clock (D5614): every stored timestamp is synthetic.
const AT = '2026-11-20T12:00:00.000Z';

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',102,NULL,1),
    (${THIRD_FOUNDER},'u-tf','Tia Third','tia@example.test','founder',103,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${MEMBER},'u-mem','Max Member','max@example.test','investor',NULL,NULL,1),
    (${OTHER_INVESTOR},'u-inv2','Ira Investor','ira@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${OTHER_PARTNER},'u-op2','Otto Partner','otto@example.test','partner',NULL,113,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-n', 'Numbat venture', 101), (30, 'p-else', 'Elsewhere venture', 102);
  INSERT INTO reporting_duties (id, uid, closing_id, closing_line_id, closing_line_uid, project_id, holder_user_id, kind, cadence, due_days,
      source_document, source_clause, source_kind, starts_on, status) VALUES
    (500, 'duty-n', 1, 1, 'line-n', 20, ${INVESTOR}, 'quarterly_update', 'quarterly', 45, 'Numbat side letter', 'Numbat clause 4', 'closing_template', '2026-01-01', 'active');
  INSERT INTO reporting_periods (id, uid, duty_id, period_label, period_start, period_end, due_on) VALUES
    (510, '${PERIOD}', 500, 'Q3 2026', '2026-07-01', '2026-09-30', '2026-11-14');
  INSERT INTO portfolio_updates (id, uid, project_id, author_user_id, title, kind, status, created_at, updated_at) VALUES
    (520, '${REPORT}', 20, ${FOUNDER}, 'Numbat Q3 report', 'report', 'draft', '${AT}', '${AT}');
  INSERT INTO syndicates (id, name, description, created_by, deal_id, status, created_at) VALUES
    (400, 'Numbat syndicate', 'Numbat private terms', ${INVESTOR}, 20, 'open', '${AT}');
  INSERT INTO syndicate_members (syndicate_id, user_id, commitment_cents, status, joined_at) VALUES
    (400, ${MEMBER}, 2500000, 'committed', '${AT}');
  INSERT INTO investor_seats (id, primary_user_id, seat_email, invited_at) VALUES (600, ${INVESTOR}, 'numbat-seat@example.test', '${AT}');
  INSERT INTO documents (id, uid, title, doc_type, status, content, created_at, updated_at) VALUES
    (700, 'doc-a', 'Numbat NDA (A)', 'nda', 'draft', 'Numbat mutual NDA body A', '${AT}', '${AT}'),
    (701, 'doc-b', 'Numbat NDA (B)', 'nda', 'draft', 'Numbat mutual NDA body B', '${AT}', '${AT}');
  INSERT INTO cofounder_connections (id, uid, user_a_id, user_b_id, nda_doc_a_id, nda_doc_b_id, status, created_at, updated_at) VALUES
    (710, 'cc-1', ${FOUNDER}, ${OTHER_FOUNDER}, 700, 701, 'active', '${AT}', '${AT}');
  INSERT INTO cofounder_interests (from_user_id, to_user_id, message, status, created_at, updated_at) VALUES
    (${FOUNDER}, ${OTHER_FOUNDER}, 'Numbat private message', 'pending', '${AT}', '${AT}');
  INSERT INTO partners (id, uid, name, email, status) VALUES
    (112, 'pt-op', 'Opal Partner', 'opal@example.test', 'active'), (113, 'pt-op2', 'Otto Partner', 'otto@example.test', 'active');
  INSERT INTO comarketing_pitches (id, uid, partner_id, submitter_user_id, title, summary, asset_type, status, created_at, updated_at) VALUES
    (800, 'cp-own', 112, ${PARTNER}, 'Numbat webinar', 'Numbat private pitch summary', 'webinar', 'proposed', '${AT}', '${AT}'),
    (801, 'cp-other', 113, ${OTHER_PARTNER}, 'Other webinar', 'Their summary', 'webinar', 'proposed', '${AT}', '${AT}');`);
  const objects = new Map<string, Uint8Array>();
  const FILES: any = {
    async put(key: string, body: any) { objects.set(key, body instanceof Uint8Array ? body : new Uint8Array([0])); return { key }; },
    async get(key: string) { const b = objects.get(key); return b ? { body: b, arrayBuffer: async () => b.slice().buffer, httpMetadata: {}, customMetadata: {} } : null; },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) objects.delete(k); },
    async list() { return { objects: [...objects.keys()].map((key) => ({ key })), truncated: false }; },
  };
  const env: any = {
    DB: d1Over(db), FILES, JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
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
    db.prepare('SELECT * FROM reporting_periods ORDER BY rowid').all(),
    db.prepare('SELECT * FROM reporting_events ORDER BY rowid').all(),
    db.prepare('SELECT * FROM report_documents ORDER BY rowid').all(),
    db.prepare('SELECT * FROM syndicates ORDER BY rowid').all(),
    db.prepare('SELECT * FROM syndicate_members ORDER BY rowid').all(),
    db.prepare('SELECT * FROM investor_seats ORDER BY rowid').all(),
    db.prepare('SELECT id, investor_tier, investor_subscription_status, investor_seat_count FROM users ORDER BY id').all(),
    db.prepare('SELECT * FROM cofounder_interests ORDER BY rowid').all(),
    db.prepare('SELECT * FROM cofounder_connections ORDER BY rowid').all(),
    db.prepare('SELECT * FROM cofounder_profiles ORDER BY rowid').all(),
    db.prepare('SELECT * FROM documents ORDER BY rowid').all(),
    db.prepare('SELECT * FROM comarketing_pitches ORDER BY rowid').all(),
    [...objects.keys()].sort(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, call, snapshot, objects };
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

test('#4570 slice 17: the suite covers every route of the five families the ledger left unreviewed, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
    assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
      `no /api/${family} route is left unreviewed`);
  }
});

test('#4570 slice 17: a reporting period is waived only by its duty\'s holder; everyone else gets the unknown period\'s 404 and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = `/api/reporting/periods/${PERIOD}/waive`;
  assert.equal((await f.call(ANON, 'POST', path)).status, 401);
  const unknown = await f.call(OTHER_INVESTOR, 'POST', `/api/reporting/periods/${MISSING_UID}/waive`);
  assert.equal(unknown.status, 404);
  for (const who of SIGNED_IN.filter((w) => w !== INVESTOR)) {
    const res = await f.call(who, 'POST', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the period exists`);
  }
  assert.equal(f.snapshot(), before, 'a refused waive changed a row');
  const ok = await f.call(INVESTOR, 'POST', path);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.waived, true);
  assert.ok(f.db.prepare('SELECT waived_at FROM reporting_periods WHERE id = 510').get().waived_at, 'the holder\'s waive is stored');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: a statement is attached only by the venture\'s founder team; an admin gets founders_only, everyone else the unknown report\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = `/api/reporting/reports/${REPORT}/documents`;
  const body = { filename: 'q3.pdf', label: 'Q3 statement', data: PDF };
  assert.equal((await f.call(ANON, 'POST', path, body)).status, 401);
  const unknown = await f.call(OTHER_FOUNDER, 'POST', `/api/reporting/reports/${MISSING_UID}/documents`, body);
  assert.equal(unknown.status, 404);
  for (const who of [OTHER_FOUNDER, THIRD_FOUNDER, INVESTOR, MEMBER, OTHER_INVESTOR, PARTNER, OTHER_PARTNER]) {
    const res = await f.call(who, 'POST', path, body);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the report exists`);
  }
  for (const who of [ADMIN, SUPER]) {
    const res = await f.call(who, 'POST', path, body);
    assert.equal(res.status, 403, `${WHO[who]}: ${res.text.slice(0, 120)}`);
    assert.equal(res.json?.code ?? res.json?.error, 'founders_only');
    assert.deepEqual(named(res), []);
  }
  assert.equal(f.snapshot(), before, 'a refused attachment changed a row or stored a file');
  const ok = await f.call(FOUNDER, 'POST', path, body);
  assert.equal(ok.status, 201, ok.text);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM report_documents WHERE update_id = 520').get().n, 1);
  assert.equal(f.objects.size, 1, 'the founder\'s statement is stored');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: a syndicate is read by its lead, a member or an admin, and closed by its lead or an admin; everyone else changes nothing', async () => {
  const f = fixture();
  const before = f.snapshot();
  const read = '/api/networkfx/syndicates/400';
  const close = '/api/networkfx/syndicates/400/close';
  assert.equal((await f.call(ANON, 'GET', read)).status, 401);
  assert.equal((await f.call(ANON, 'POST', close)).status, 401);
  for (const who of [FOUNDER, OTHER_FOUNDER, OTHER_INVESTOR, PARTNER]) {
    const r = await f.call(who, 'GET', read);
    assert.equal(r.status, 403, `read: ${WHO[who]} got ${r.status}`);
    assert.deepEqual(named(r), [], `read: ${WHO[who]}'s refusal names the syndicate`);
  }
  for (const who of [FOUNDER, OTHER_FOUNDER, OTHER_INVESTOR, PARTNER, MEMBER]) {
    const r = await f.call(who, 'POST', close);
    assert.equal(r.status, 403, `close: ${WHO[who]} got ${r.status}`);
    assert.deepEqual(named(r), [], `close: ${WHO[who]}'s refusal names the syndicate`);
  }
  assert.equal((await f.call(OTHER_INVESTOR, 'GET', '/api/networkfx/syndicates/499')).status, 404, 'an unknown syndicate');
  assert.equal(f.snapshot(), before, 'a refused syndicate call changed a row');
  // The rightful readers: the lead sees the member names; a member sees their own line only.
  const lead = await f.call(INVESTOR, 'GET', read);
  assert.equal(lead.status, 200, lead.text);
  assert.equal(lead.json.show_member_names, true);
  const member = await f.call(MEMBER, 'GET', read);
  assert.equal(member.status, 200, member.text);
  assert.deepEqual([member.json.show_member_names, member.json.members.length, member.json.my_line.commitment_cents], [false, 0, 2500000]);
  for (const who of [ADMIN, SUPER]) assert.equal((await f.call(who, 'GET', read)).status, 200, WHO[who]);
  // The rightful closers, each on a fresh syndicate.
  for (const who of [INVESTOR, ADMIN, SUPER]) {
    const g = fixture();
    const r = await g.call(who, 'POST', close);
    assert.equal(r.status, 200, `${WHO[who]} close: ${r.text.slice(0, 160)}`);
    assert.equal(g.db.prepare('SELECT status FROM syndicates WHERE id = 400').get().status, 'closed');
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: an investor seat is revoked only by the account that bought the plan or an admin', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/investor-seats/600';
  assert.equal((await f.call(ANON, 'DELETE', path)).status, 401);
  for (const who of SIGNED_IN.filter((w) => w !== INVESTOR && w !== ADMIN && w !== SUPER)) {
    const r = await f.call(who, 'DELETE', path);
    assert.equal(r.status, 403, `${WHO[who]} got ${r.status} ${r.text.slice(0, 120)}`);
    assert.deepEqual(named(r), []);
  }
  assert.equal((await f.call(OTHER_INVESTOR, 'DELETE', '/api/investor-seats/699')).status, 404, 'an unknown seat');
  assert.equal(f.snapshot(), before, 'a refused revoke changed a row');
  for (const who of [INVESTOR, ADMIN, SUPER]) {
    const g = fixture();
    const r = await g.call(who, 'DELETE', path);
    assert.equal(r.status, 200, `${WHO[who]}: ${r.text.slice(0, 160)}`);
    assert.ok(g.db.prepare('SELECT revoked_at FROM investor_seats WHERE id = 600').get().revoked_at, `${WHO[who]}'s revoke is stored`);
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: co-founder matching is a founder\'s; a withdrawal touches only the caller\'s own interest, and an NDA is read by its two parties or an admin', async () => {
  const f = fixture();
  const before = f.snapshot();
  const withdraw = '/api/cofounder/interest/u-of';
  const nda = '/api/cofounder/connections/cc-1/nda';
  for (const [method, path] of [['DELETE', withdraw], ['GET', nda]] as const) {
    assert.equal((await f.call(ANON, method, path)).status, 401, `${path}: no session`);
    // Not a founder account: refused by the role gate before any row is read.
    for (const who of [INVESTOR, OTHER_INVESTOR, PARTNER]) {
      const r = await f.call(who, method, path);
      assert.equal(r.status, 403, `${method} ${path}: ${WHO[who]} got ${r.status}`);
      assert.deepEqual(named(r), []);
    }
  }
  // Another founder's withdrawal finds no interest of their own and changes nothing.
  for (const who of [OTHER_FOUNDER, THIRD_FOUNDER]) {
    const r = await f.call(who, 'DELETE', withdraw);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.withdrew, false, `${WHO[who]} withdrew another person's interest`);
  }
  // A founder outside the connection is refused its NDA, and the refusal names nothing.
  const outsider = await f.call(THIRD_FOUNDER, 'GET', nda);
  assert.equal(outsider.status, 403);
  assert.deepEqual(named(outsider), []);
  assert.equal((await f.call(THIRD_FOUNDER, 'GET', '/api/cofounder/connections/cc-none/nda')).status, 404, 'an unknown connection');
  assert.equal(f.snapshot(), before, 'a refused co-founder call changed a row');
  // The rightful callers: each party reads their own NDA; an admin reads one; the sender withdraws their own interest.
  assert.equal((await f.call(FOUNDER, 'GET', nda)).json.document_id, 700);
  assert.equal((await f.call(OTHER_FOUNDER, 'GET', nda)).json.document_id, 701);
  // An admin reads for support and chooses the side (the owner's answer A, D4570-p17): party B's by default, as before.
  for (const who of [ADMIN, SUPER]) {
    assert.equal((await f.call(who, 'GET', nda)).json.document_id, 701, `${WHO[who]}: the default side`);
    assert.equal((await f.call(who, 'GET', `${nda}?party=a`)).json.document_id, 700, `${WHO[who]}: party A's`);
    assert.equal((await f.call(who, 'GET', `${nda}?party=b`)).json.document_id, 701, `${WHO[who]}: party B's`);
  }
  // A party always reads their own, whatever side they name.
  assert.equal((await f.call(FOUNDER, 'GET', `${nda}?party=b`)).json.document_id, 700, 'party A read party B\'s NDA');
  assert.equal((await f.call(OTHER_FOUNDER, 'GET', `${nda}?party=a`)).json.document_id, 701, 'party B read party A\'s NDA');
  const mine = await f.call(FOUNDER, 'DELETE', withdraw);
  assert.equal(mine.json.withdrew, true, mine.text);
  assert.equal(f.db.prepare(`SELECT status FROM cofounder_interests WHERE from_user_id = ${FOUNDER}`).get().status, 'withdrawn');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: the co-founder /matches and /me/preferences aliases reach no handler, for anyone, and change nothing', async () => {
  // Each forwards to `/api/cofounder/...` on the co-founder router itself, which routes on `/` (D4570-p17): the same
  // shape as the journal's and the watchlist's aliases. So every caller, signed in or not, gets the router's plain 404.
  const f = fixture();
  const before = f.snapshot();
  for (const [method, path] of [['GET', '/api/cofounder/matches'], ['POST', '/api/cofounder/me/preferences']] as const) {
    for (const who of [ANON, ...SIGNED_IN]) {
      const r = await f.call(who, method, path, { bio: 'A rewritten bio of some length' });
      assert.deepEqual([r.status, r.text], [404, '404 Not Found'], `${method} ${path}: ${who == null ? 'no session' : WHO[who]}`);
    }
  }
  assert.equal(f.snapshot(), before, 'an alias call changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 17: a co-marketing pitch is its partner\'s; an admin reads any pitch, and only its partner edits or withdraws it', async () => {
  const f = fixture();
  const before = f.snapshot();
  const read = '/api/comarketing/me/pitches/cp-own';
  const edit = '/api/comarketing/me/pitches/cp-own';
  const withdraw = '/api/comarketing/me/pitches/cp-own/withdraw';
  for (const [method, path] of [['GET', read], ['PATCH', edit], ['POST', withdraw]] as const) {
    assert.equal((await f.call(ANON, method, path)).status, 401, `${method} ${path}: no session`);
    // Not a partner account: refused before any pitch is read.
    for (const who of [FOUNDER, INVESTOR]) {
      const r = await f.call(who, method, path, { title: 'A rewritten title' });
      assert.equal(r.status, 403, `${method} ${path}: ${WHO[who]} got ${r.status} ${r.text.slice(0, 120)}`);
      assert.deepEqual(named(r), []);
    }
    // Another partner gets the unknown pitch's 404.
    const r = await f.call(OTHER_PARTNER, method, path, { title: 'A rewritten title' });
    const none = await f.call(OTHER_PARTNER, method, path.replace('cp-own', 'cp-none'), { title: 'A rewritten title' });
    assert.deepEqual([r.status, r.text], [none.status, none.text], `${method} ${path}: another partner can tell the pitch exists`);
    assert.equal(r.status, 404);
  }
  // An admin edits and withdraws nothing: they hold no partner profile of their own.
  for (const who of [ADMIN, SUPER]) {
    for (const [method, path] of [['PATCH', edit], ['POST', withdraw]] as const) {
      const r = await f.call(who, method, path, { title: 'A rewritten title' });
      assert.ok(r.status >= 400 && r.status < 500, `${method} ${path}: ${WHO[who]} got ${r.status}`);
      assert.deepEqual(named(r), []);
    }
  }
  assert.equal(f.snapshot(), before, 'a refused pitch call changed a row');
  // The rightful callers: an admin and the partner read it; the partner edits and withdraws it.
  for (const who of [ADMIN, SUPER, PARTNER]) {
    const r = await f.call(who, 'GET', read);
    assert.equal(r.status, 200, `${WHO[who]}: ${r.text.slice(0, 160)}`);
  }
  const ed = await f.call(PARTNER, 'PATCH', edit, { title: 'A webinar retitled by its partner' });
  assert.equal(ed.status, 200, ed.text);
  assert.equal(f.db.prepare("SELECT title FROM comarketing_pitches WHERE uid = 'cp-own'").get().title, 'A webinar retitled by its partner');
  const wd = await f.call(PARTNER, 'POST', withdraw);
  assert.equal(wd.status, 200, wd.text);
  assert.equal(f.db.prepare("SELECT status FROM comarketing_pitches WHERE uid = 'cp-own'").get().status, 'withdrawn');
  assert.deepEqual(outbound.splice(0), []);
});
