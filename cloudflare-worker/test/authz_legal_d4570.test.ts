// #4570 slice 11 (S1 of #4554) — the `/api/legal` ledger routes, on the real Worker.
//
// From cloudflare-worker/test/README.md (moved by #6472): (#4570, D4570 part
// 11) asks the 13 `/api/legal` ledger routes through `legal.ts` (with its
// entity and 83(b) sub-routers) and the e-sign router, mounted in the Worker's
// order on the full schema. Staff-only entity reads refuse everyone else before
// the entity is read; the two libraries answer by role, before the record; an
// 83(b) tracker is changed only by its owner or staff; a co-founder agreement's
// positions are read by a party, the venture's owner or staff and written only
// by a party, for themselves; a signing link is its own gate, and a link bound
// to an account also needs that account's session to sign. Its first test fails
// if a `/api/legal` route is left `unreviewed`.
//
// Five groups, each refusal checked to change nothing (17 tables, the admin audit count, the route-written activity
// count and the object store) and to name nothing of the record:
//
//   * Staff-only entity reads (2): an entity's officers and its obligations calendar. Only an admin or an Operating
//     Partner (`isStaff`) reads them; everyone else, the venture's own founder included, gets one 403 whether or not
//     the entity exists. Founders read their company through the D1415 company record, not here.
//   * The two libraries (2): the legal library (founders and admins, D758) and the e-sign template a caller may send
//     (D411). Each decides by role before it reads, so an outside role gets the same answer for a real and an unknown
//     key.
//   * 83(b) tracker writes (2, plus the create): the tracker's own founder or an admin. An Operating Partner reads every
//     tracker (D6038) but writes none (D4570-p11, the owner's answer). Anyone else is refused and nothing changes; a receipt document from another venture is refused even for the owner.
//   * Co-founder agreement positions (2, D354): a named party, the venture's owner or staff reads; anyone else gets
//     the draft-not-found 404 a missing draft gets. Only a named party records a position, and only their own.
//   * The signing link (5): no session; the token alone opens its own recipient's row. An unknown, expired or voided
//     link opens nothing. A recipient bound to an account signs only in that account's session (Y-1), and a session
//     of any other account adds nothing to a link.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_legal_d4570.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import legal from '../src/routes/legal.ts';
import esign from '../src/routes/esign.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'legal', 'fixture', 'only', 'signing', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_legal_d4570.test.ts';

// The parties.
const FOUNDER = 2;        // founder of venture 20 (entity 300): the 83(b) tracker, a party to the agreement
const COFOUNDER = 3;      // the other named party to the agreement
const INVESTOR = 4;       // the signer the envelope is bound to
const PARTNER = 5;        // an Operating Partner: staff for these routes (isStaff, D6038)
const OTHER_FOUNDER = 6, ADVISOR = 7, ADMIN = 8, SUPER = 9;
const WHO: Record<number, string> = {
  [FOUNDER]: 'the venture\'s founder', [COFOUNDER]: 'the co-founder', [INVESTOR]: 'the bound signer',
  [PARTNER]: 'an Operating Partner', [OTHER_FOUNDER]: 'another founder', [ADVISOR]: 'an advisor', [ADMIN]: 'an admin',
  [SUPER]: 'the Super Admin',
};
const EVERYONE = [FOUNDER, COFOUNDER, INVESTOR, PARTNER, OTHER_FOUNDER, ADVISOR, ADMIN, SUPER];
const STAFF = [PARTNER, ADMIN, SUPER];
// D4570-p11 (the owner's answer, 2026-11-29): Operating Partners read every 83(b) tracker but write none.
const TRACKER_WRITERS = [ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
// Signing links: 64 characters each, as genToken makes them. Synthetic, held only in the in-memory database.
const link = (c: string) => c.repeat(64);
const T_BOUND = link('a'), T_OPEN = link('b'), T_EXPIRED = link('c'), T_VOIDED = link('d'), T_UNKNOWN = link('e');

const ENTITY_READS = [
  { route: 'GET /api/legal/entities/:id/officers', path: '/api/legal/entities/300/officers', missing: '/api/legal/entities/999/officers', key: 'officers' },
  { route: 'GET /api/legal/entities/:id/obligations', path: '/api/legal/entities/300/obligations', missing: '/api/legal/entities/999/obligations', key: 'obligations' },
];
const LIBRARY = { route: 'GET /api/legal/templates/:key', path: '/api/legal/templates/operating_agreement', missing: '/api/legal/templates/no_such_key' };
const SEND_TEMPLATE = { route: 'GET /api/legal/esign/templates/:doc_type', path: '/api/legal/esign/templates/founder_nda_v1', missing: '/api/legal/esign/templates/no_such_type' };
const TRACKER_WRITES = [
  { route: 'PATCH /api/legal/83b/trackers/:id', method: 'PATCH', path: '/api/legal/83b/trackers/501', missing: '/api/legal/83b/trackers/599', body: { notes: 'changed' } },
  { route: 'POST /api/legal/83b/trackers/:id/receipt', method: 'POST', path: '/api/legal/83b/trackers/501/receipt', missing: '/api/legal/83b/trackers/599/receipt', body: {} },
];
const POSITIONS_READ = { route: 'GET /api/legal/cofounder-agreement/:docId{[0-9]+}/positions', path: '/api/legal/cofounder-agreement/601/positions', missing: '/api/legal/cofounder-agreement/699/positions' };
const POSITIONS_WRITE = { route: 'PUT /api/legal/cofounder-agreement/:docId{[0-9]+}/positions/:clauseKey', path: '/api/legal/cofounder-agreement/601/positions/equity', missing: '/api/legal/cofounder-agreement/699/positions/equity', body: { position: 'accepted', note: 'agreed' } };
const SIGNING = [
  { route: 'GET /api/legal/esign/sign/:token', method: 'GET', sub: '' },
  { route: 'GET /api/legal/esign/sign/:token/paper', method: 'GET', sub: '/paper' },
  { route: 'GET /api/legal/esign/sign/:token/document', method: 'GET', sub: '/document' },
  { route: 'POST /api/legal/esign/sign/:token', method: 'POST', sub: '', body: { accepted: true, typed_name: 'Ivy Investor', signature_data_url: PNG } },
  { route: 'POST /api/legal/esign/sign/:token/reject', method: 'POST', sub: '/reject', body: { reason: 'no' } },
];
const SESSION_ROUTES = [...ENTITY_READS.map((r) => ({ ...r, method: 'GET' })), { ...LIBRARY, method: 'GET' }, { ...SEND_TEMPLATE, method: 'GET' },
  ...TRACKER_WRITES, { ...POSITIONS_READ, method: 'GET' }, { ...POSITIONS_WRITE, method: 'PUT' }];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts, in its order (index.ts): /api/legal, then /api/legal/esign.
const app = new Hono<any>()
  .route('/api/legal', legal)
  .route('/api/legal/esign', esign);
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

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active, kyc_status) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',102,NULL,1,NULL),
    (${COFOUNDER},'u-cf','Cal Cofounder','cal@example.test','founder',104,NULL,1,NULL),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1,'approved'),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1,NULL),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',103,NULL,1,NULL),
    (${ADVISOR},'u-adv','Ada Advisor','ada@example.test','advisor',NULL,NULL,1,NULL),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1,NULL),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1,NULL);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO entities (id, uid, name, entity_type, jurisdiction) VALUES
    (300,'e-n','Numbat Robotics Inc','project','DE'), (301,'e-else','Elsewhere Inc','project','DE');
  INSERT INTO projects (id, uid, name, founder_id, entity_id) VALUES
    (20,'p-n','Numbat venture',102,300), (30,'p-else','Elsewhere venture',103,301);
  INSERT INTO entity_officers (uid, entity_id, name, title, appointed_on) VALUES ('off-n',300,'Numbat Officer','CEO','2026-01-01');
  INSERT INTO entity_obligations (uid, entity_id, kind, title, cadence, due_date, status) VALUES
    ('ob-n',300,'annual_report','Numbat annual report','annual','2027-03-01','open');
  INSERT INTO legal_templates (slug, title, category, body_md, version, is_active, is_stub) VALUES
    ('operating_agreement','Numbat Operating Agreement','gp','Numbat operating terms.',1,1,0);
  INSERT INTO documents (id, project_id, title, doc_type, status, content, template_name) VALUES
    (590,20,'Numbat election','section_83b','generated','Numbat election body','section_83b'),
    (591,30,'Elsewhere receipt','other','generated','theirs','83b_certified_receipt'),
    (592,20,'Numbat receipt','other','generated','Numbat receipt body','83b_certified_receipt'),
    (601,20,'Numbat co-founder agreement','cofounder_agreement','generated','Numbat agreement body','cofounder_agreement');
  INSERT INTO section_83b_trackers (id, uid, project_id, user_id, taxpayer_name, grant_date, deadline_date, election_doc_id, status) VALUES
    (501,'t-n',20,${FOUNDER},'Numbat Taxpayer','2026-11-01','2026-12-01',590,'pending');
  INSERT INTO cofounder_agreement_parties (document_id, party_index, name, email, user_id) VALUES
    (601,0,'Numbat Party One','fay@example.test',${FOUNDER}), (601,1,'Numbat Party Two','cal@example.test',${COFOUNDER});
  INSERT INTO esign_envelopes (id, envelope_uuid, user_id, document_type, document_title, document_body, body_sha256, status, created_by) VALUES
    (701,'env-n',${INVESTOR},'investor_nda_axal','Numbat NDA','Numbat confidential terms.','sha-n','sent',${ADMIN}),
    (702,'env-v',NULL,'investor_nda_axal','Numbat voided NDA','Numbat voided terms.','sha-v','voided',${ADMIN});
  INSERT INTO esign_recipients (id, envelope_id, user_id, recipient_email, recipient_name, signing_token, token_expires_at, status) VALUES
    (711,701,${INVESTOR},'ivy@example.test','Ivy Investor','${T_BOUND}','2099-01-01T00:00:00.000Z','pending'),
    (712,701,NULL,'counsel@example.test','Numbat Counsel','${T_OPEN}','2099-01-01T00:00:00.000Z','pending'),
    (713,701,NULL,'late@example.test','Numbat Late','${T_EXPIRED}','2020-01-01T00:00:00.000Z','pending'),
    (714,702,NULL,'void@example.test','Numbat Void','${T_VOIDED}','2099-01-01T00:00:00.000Z','pending');`);
  const objects = new Map<string, Uint8Array>();
  const erased: string[] = [];
  const FILES = {
    async put(key: string, body: unknown) { objects.set(key, body instanceof Uint8Array ? body : new TextEncoder().encode(String(body))); return { key }; },
    async get(key: string) { const b = objects.get(key); return b ? { body: b, arrayBuffer: async () => b.slice().buffer, httpMetadata: {}, customMetadata: {} } : null; },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length, httpMetadata: {}, customMetadata: {} } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) { erased.push(k); objects.delete(k); } },
    async list() { return { objects: [], truncated: false }; },
  };
  const env: any = {
    DB: d1Over(db), FILES, JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, method: string, path: string, body?: unknown, form?: FormData) {
    const read = method === 'GET' || method === 'DELETE';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}), ...(read || form ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : form ?? JSON.stringify(body ?? {}),
    // A fresh limiter per request: this suite is about gates, and the limiter would otherwise answer 429 first.
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  const TABLES = ['entities', 'entity_officers', 'entity_obligations', 'projects', 'legal_templates', 'documents',
    'section_83b_trackers', 'cofounder_agreement_parties', 'cofounder_clause_positions', 'esign_envelopes', 'esign_recipients',
    'legal_document_files', 'notifications_inbox', 'queue_jobs', 'users', 'super_admins', 'licences'];
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    ...TABLES.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
    [...objects.keys()].sort(),
  ]);
  return { db, env, call, snapshot, erased, objects };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));
const pdfForm = () => {
  const form = new FormData();
  form.set('file', new File([new TextEncoder().encode('%PDF-1.4 receipt')], 'receipt.pdf', { type: 'application/pdf' }));
  return form;
};

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of EVERYONE) sessions[id] = await jwt({ user_id: id });
});
after(() => { if (realFetch) globalThis.fetch = realFetch; removeMigratedDatabases(); });

test('#4570 slice 11: the suite covers every /api/legal route the ledger left unreviewed, and each is verified by it', () => {
  const ledger = JSON.parse(readFileSync(new URL('../../scripts/baselines/auth-inventory/%252Fapi%252Flegal.json', import.meta.url), 'utf8'));
  const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
  const covered = [...SESSION_ROUTES.map((r) => r.route), ...SIGNING.map((s) => s.route)].sort();
  assert.deepEqual(mine, covered);
  for (const key of covered) assert.equal(ledger[key].state, 'verified', key);
  assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
    'no /api/legal route is left unreviewed');
});

test('#4570 slice 11: an entity\'s officers and obligations answer only staff; everyone else gets one 403, whether or not the entity exists', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of ENTITY_READS) {
    for (const who of EVERYONE.filter((w) => !STAFF.includes(w))) {
      const real = await f.call(who, 'GET', r.path);
      const gone = await f.call(who, 'GET', r.missing);
      assert.equal(real.status, 403, `${r.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.deepEqual([real.status, real.text], [gone.status, gone.text], `${r.route}: ${WHO[who]} can tell the entity exists`);
      assert.deepEqual(named(real), [], `${r.route}: ${WHO[who]}'s refusal names the entity`);
    }
    for (const who of STAFF) {
      const real = await f.call(who, 'GET', r.path);
      assert.equal(real.status, 200, `${r.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.equal(real.json[r.key].length, 1, `${r.route}: ${WHO[who]} reads the entity's row`);
      assert.equal((await f.call(who, 'GET', r.missing)).status, 404, `${r.route}: a missing entity`);
    }
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: the legal library and the send template answer by role, before the record is read', async () => {
  const f = fixture();
  const before = f.snapshot();
  // The legal library: founders and admins (D758). Every other role gets one 403 for a real and an unknown key.
  for (const who of EVERYONE) {
    const real = await f.call(who, 'GET', LIBRARY.path);
    const gone = await f.call(who, 'GET', LIBRARY.missing);
    if ([FOUNDER, COFOUNDER, OTHER_FOUNDER, ADMIN, SUPER].includes(who)) {
      assert.equal(real.status, 200, `${LIBRARY.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.equal(real.json.key, 'operating_agreement');
      assert.equal(gone.status, 404, `${LIBRARY.route}: ${WHO[who]}, an unknown key`);
    } else {
      assert.equal(real.status, 403, `${LIBRARY.route}: ${WHO[who]} got ${real.status}`);
      assert.equal(real.json?.error, 'legal_library_forbidden');
      assert.deepEqual([real.status, real.text], [gone.status, gone.text], `${LIBRARY.route}: ${WHO[who]} can tell the key exists`);
      assert.deepEqual(named(real), []);
    }
  }
  // The send template: only one a caller's role may originate (D411). Any other is the unknown type's 404.
  for (const who of EVERYONE) {
    const real = await f.call(who, 'GET', SEND_TEMPLATE.path);
    const gone = await f.call(who, 'GET', SEND_TEMPLATE.missing);
    assert.equal(gone.status, 404, `${SEND_TEMPLATE.route}: ${WHO[who]}, an unknown type`);
    // A founder's mutual NDA is offered to founders, Operating Partners (esignOriginators.ts) and admins.
    if ([FOUNDER, COFOUNDER, OTHER_FOUNDER, PARTNER, ADMIN, SUPER].includes(who)) {
      assert.equal(real.status, 200, `${SEND_TEMPLATE.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 160)}`);
      assert.ok(Array.isArray(real.json.fields), `${SEND_TEMPLATE.route}: ${WHO[who]} reads the fields`);
    } else {
      assert.deepEqual([real.status, real.text], [gone.status, gone.text], `${SEND_TEMPLATE.route}: ${WHO[who]} reads a template their role does not send`);
    }
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: an 83(b) tracker is created and changed only by its founder or an admin; an Operating Partner and everyone else are refused and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of TRACKER_WRITES) {
    for (const who of EVERYONE.filter((w) => w !== FOUNDER && !TRACKER_WRITERS.includes(w))) {
      const res = r.method === 'POST' ? await f.call(who, 'POST', r.path, undefined, pdfForm()) : await f.call(who, r.method, r.path, r.body);
      assert.equal(res.status, 403, `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the tracker`);
      assert.equal(f.snapshot(), before, `${r.route}: ${WHO[who]}'s refusal changed a row`);
    }
    // A missing tracker is a 404 for everyone.
    assert.equal((await f.call(OTHER_FOUNDER, r.method, r.missing, r.body)).status, 404, `${r.route}: a missing tracker`);
  }
  // Creating a tracker for the venture: an Operating Partner is refused like any non-owner (D4570-p11).
  for (const who of [PARTNER, OTHER_FOUNDER, INVESTOR, ADVISOR, COFOUNDER]) {
    const res = await f.call(who, 'POST', '/api/legal/83b/trackers', { project_id: 20, taxpayer_name: 'Synthetic Taxpayer', grant_date: '2026-11-20' });
    assert.equal(res.status, 403, `create: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.equal(f.snapshot(), before, `create: ${WHO[who]}'s refusal changed a row`);
  }
  // The owner's own tracker cannot take another venture's document as its receipt.
  const cross = await f.call(FOUNDER, 'PATCH', '/api/legal/83b/trackers/501', { receipt_doc_id: 591 });
  assert.equal(cross.status, 400, cross.text);
  assert.deepEqual(named(cross), []);
  assert.equal(f.snapshot(), before, 'another venture\'s document became a receipt');
  assert.deepEqual(f.erased, []);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: an agreement\'s positions are read by a party, its venture\'s owner or staff, and written only by a party for themselves', async () => {
  const f = fixture();
  const before = f.snapshot();
  const readers = [FOUNDER, COFOUNDER, ...STAFF];
  for (const who of EVERYONE) {
    const real = await f.call(who, 'GET', POSITIONS_READ.path);
    const gone = await f.call(who, 'GET', POSITIONS_READ.missing);
    if (readers.includes(who)) {
      assert.equal(real.status, 200, `${POSITIONS_READ.route}: ${WHO[who]} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.equal(real.json.parties.length, 2);
      assert.equal(real.json.can_record, who === FOUNDER || who === COFOUNDER, `${POSITIONS_READ.route}: ${WHO[who]}'s can_record`);
    } else {
      assert.equal(real.status, 404, `${POSITIONS_READ.route}: ${WHO[who]} got ${real.status}`);
      assert.deepEqual([real.status, real.text], [gone.status, gone.text], `${POSITIONS_READ.route}: ${WHO[who]} can tell the draft exists`);
      assert.deepEqual(named(real), []);
    }
  }
  for (const who of EVERYONE.filter((w) => w !== FOUNDER && w !== COFOUNDER)) {
    const real = await f.call(who, 'PUT', POSITIONS_WRITE.path, POSITIONS_WRITE.body);
    if (readers.includes(who)) {
      assert.equal(real.status, 403, `${POSITIONS_WRITE.route}: ${WHO[who]} got ${real.status}`);
      assert.equal(real.json?.error, 'not_a_party');
    } else {
      const gone = await f.call(who, 'PUT', POSITIONS_WRITE.missing, POSITIONS_WRITE.body);
      assert.equal(real.status, 404, `${POSITIONS_WRITE.route}: ${WHO[who]} got ${real.status}`);
      assert.deepEqual([real.status, real.text], [gone.status, gone.text], `${POSITIONS_WRITE.route}: ${WHO[who]} can tell the draft exists`);
    }
    assert.deepEqual(named(real), []);
    assert.equal(f.snapshot(), before, `${POSITIONS_WRITE.route}: ${WHO[who]}'s refusal changed a row`);
  }
  // A party never records another party's position.
  const forOther = await f.call(FOUNDER, 'PUT', POSITIONS_WRITE.path, { ...POSITIONS_WRITE.body, user_id: COFOUNDER });
  assert.equal(forOther.status, 400);
  assert.equal(forOther.json?.error, 'party_mismatch');
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: a signing link opens only its own recipient\'s row; an unknown, expired or voided link opens nothing', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const s of SIGNING) {
    const path = (t: string) => `/api/legal/esign/sign/${t}${s.sub}`;
    const unknown = await f.call(null, s.method, path(T_UNKNOWN), s.body);
    assert.equal(unknown.status, 404, `${s.route}: an unknown link got ${unknown.status} ${unknown.text.slice(0, 120)}`);
    assert.deepEqual(named(unknown), []);
    const expired = await f.call(null, s.method, path(T_EXPIRED), s.body);
    assert.equal(expired.status, 410, `${s.route}: an expired link got ${expired.status} ${expired.text.slice(0, 120)}`);
    assert.deepEqual(named(expired), [], `${s.route}: an expired link names the document`);
    if (s.sub !== '/document') {
      const voided = await f.call(null, s.method, path(T_VOIDED), s.body);
      assert.equal(voided.status, 410, `${s.route}: a voided link got ${voided.status}`);
      assert.equal(voided.json?.error, 'envelope_voided');
      assert.deepEqual(named(voided), []);
    }
    // Any account's session adds nothing to a link that opens nothing.
    for (const who of EVERYONE) {
      const r = await f.call(who, s.method, path(T_UNKNOWN), s.body);
      assert.deepEqual([r.status, r.text], [unknown.status, unknown.text], `${s.route}: ${WHO[who]}'s session changed an unknown link's answer`);
    }
    assert.equal(f.snapshot(), before, `${s.route}: a refused link changed a row`);
  }
  // A recipient bound to an account signs only in that account's session (Y-1): no session, or any other account's,
  // is refused and records nothing.
  const sign = SIGNING.find((s) => s.route === 'POST /api/legal/esign/sign/:token')!;
  for (const who of [null, ...EVERYONE.filter((w) => w !== INVESTOR)]) {
    const r = await f.call(who, 'POST', `/api/legal/esign/sign/${T_BOUND}`, sign.body);
    assert.equal(r.status, 403, `${who ? WHO[who] : 'no session'} signed for the bound recipient: ${r.status} ${r.text.slice(0, 120)}`);
    assert.equal(r.json?.code, 'signer_identity_mismatch');
    assert.deepEqual(named(r), []);
    assert.equal(f.snapshot(), before, 'a refused signature changed a row');
  }
  // The signed copy is the signer's own: an unsigned recipient's link has no copy to give.
  const notYet = await f.call(null, 'GET', `/api/legal/esign/sign/${T_OPEN}/document`);
  assert.equal(notYet.status, 409);
  assert.deepEqual(named(notYet), []);
  assert.equal(f.snapshot(), before);
  assert.deepEqual(f.erased, []);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: no credentials, and an account that is disabled, get 401 on every session route', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of SESSION_ROUTES) {
    const owner = r.route.includes('83b') || r.route.includes('cofounder') ? FOUNDER : ADMIN;
    assert.equal((await f.call(null, r.method, r.path, (r as any).body)).status, 401, `${r.route}: no credentials`);
    f.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(owner);
    const res = await f.call(owner, r.method, r.path, (r as any).body);
    f.db.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(owner);
    assert.equal(res.status, 401, `${r.route}: the disabled account got ${res.status}`);
    assert.deepEqual(named(res), []);
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 11: the rightful caller passes every gate, so each refusal above is the gate', async () => {
  // 83(b): the founder and an admin change the tracker; the receipt is stored and linked.
  for (const who of [FOUNDER, ...TRACKER_WRITERS]) {
    const f = fixture();
    const r = await f.call(who, 'PATCH', '/api/legal/83b/trackers/501', { notes: `noted by ${who}`, receipt_doc_id: 592 });
    assert.equal(r.status, 200, `${WHO[who]} PATCH: ${r.text.slice(0, 160)}`);
    assert.equal(f.db.prepare('SELECT notes, receipt_doc_id FROM section_83b_trackers WHERE id = 501').get()!.notes, `noted by ${who}`);
    const up = await f.call(who, 'POST', '/api/legal/83b/trackers/501/receipt', undefined, pdfForm());
    assert.equal(up.status, 200, `${WHO[who]} receipt: ${up.text.slice(0, 160)}`);
    assert.equal([...f.objects.keys()].filter((k) => k.startsWith('83b-receipts/t-n/')).length, 1, `${WHO[who]}'s receipt is stored`);
  }
  // Create: the venture's founder and an admin may open a tracker for it.
  for (const who of [FOUNDER, ...TRACKER_WRITERS]) {
    const f = fixture();
    const res = await f.call(who, 'POST', '/api/legal/83b/trackers', { project_id: 20, taxpayer_name: 'Synthetic Taxpayer', grant_date: '2026-11-20' });
    assert.ok(res.status === 200 || res.status === 201, `${WHO[who]} create: ${res.status} ${res.text.slice(0, 160)}`);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM section_83b_trackers WHERE project_id = 20 AND taxpayer_name = 'Synthetic Taxpayer'").get()!.n, 1);
  }
  // Positions: each party records their own.
  {
    const f = fixture();
    for (const who of [FOUNDER, COFOUNDER]) {
      const r = await f.call(who, 'PUT', POSITIONS_WRITE.path, POSITIONS_WRITE.body);
      assert.equal(r.status, 200, `${WHO[who]}: ${r.text.slice(0, 160)}`);
    }
    assert.deepEqual(f.db.prepare('SELECT user_id FROM cofounder_clause_positions WHERE document_id = 601 ORDER BY user_id').all().map((x: any) => x.user_id),
      [FOUNDER, COFOUNDER]);
  }
  // Signing: each link reads its own recipient; the bound signer signs in their own session, the open link without
  // one; each then downloads their own copy; a pending link declines.
  {
    const f = fixture();
    for (const t of [T_BOUND, T_OPEN]) {
      const view = await f.call(null, 'GET', `/api/legal/esign/sign/${t}`);
      assert.equal(view.status, 200, view.text.slice(0, 160));
      assert.equal(view.json.recipient_email, t === T_BOUND ? 'ivy@example.test' : 'counsel@example.test');
      const paper = await f.call(null, 'GET', `/api/legal/esign/sign/${t}/paper`);
      assert.equal(paper.status, 200, paper.text.slice(0, 160));
    }
    const signed = await f.call(INVESTOR, 'POST', `/api/legal/esign/sign/${T_BOUND}`, SIGNING[3].body);
    assert.equal(signed.status, 200, signed.text.slice(0, 200));
    assert.equal(f.db.prepare('SELECT status FROM esign_recipients WHERE id = 711').get()!.status, 'signed');
    const mine = await f.call(null, 'GET', `/api/legal/esign/sign/${T_BOUND}/document`);
    assert.equal(mine.status, 200, mine.text.slice(0, 160));
    // Another recipient of the same envelope who has not signed still has no copy: the signer's is theirs alone.
    assert.equal((await f.call(null, 'GET', `/api/legal/esign/sign/${T_OPEN}/document`)).status, 409);
    const declined = await f.call(null, 'POST', `/api/legal/esign/sign/${T_OPEN}/reject`, { reason: 'no' });
    assert.equal(declined.status, 200, declined.text.slice(0, 160));
    assert.equal(f.db.prepare('SELECT status FROM esign_recipients WHERE id = 712').get()!.status, 'rejected');
    // Once signed, the link signs nothing again, and a declined link cannot sign.
    assert.equal((await f.call(INVESTOR, 'POST', `/api/legal/esign/sign/${T_BOUND}`, SIGNING[3].body)).status, 409);
    assert.equal((await f.call(null, 'POST', `/api/legal/esign/sign/${T_OPEN}`, SIGNING[3].body)).status, 409);
    // A signed link cannot be declined after the fact.
    assert.equal((await f.call(null, 'POST', `/api/legal/esign/sign/${T_BOUND}/reject`, { reason: 'late' })).status, 409);
    assert.deepEqual(f.db.prepare('SELECT id, status FROM esign_recipients WHERE id IN (711, 712) ORDER BY id').all().map((x: any) => x.status),
      ['signed', 'rejected'], 'a second signature or a late decline changed a recipient');
  }
  assert.deepEqual(outbound.splice(0), []);
});
