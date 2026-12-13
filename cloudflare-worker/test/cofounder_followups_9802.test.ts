/**
 * D9802 (#9802): the co-founder connection follow-ups: a notice to the other founder on signing, and the signed
 * NDA as a PDF. Invented founders on node:sqlite with the schema_baseline tables (as cofounder_nda_drawer_9089).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import cofounder from '../src/routes/cofounder.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
function ddl(name: string): string {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is no longer defined in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
}
const ROLE: Record<number, string> = { 1: 'founder', 2: 'founder', 3: 'founder', 9: 'admin' };
const NAME: Record<number, string> = { 1: 'Ada', 2: 'Ben', 3: 'Cy', 9: 'Admin' };

function freshDb() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'cofounder_profiles', 'cofounder_connections', 'documents', 'notifications_inbox']) db.exec(ddl(t));
  const u = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  for (const [id, role] of Object.entries(ROLE)) u.run(Number(id), `${NAME[Number(id)].toLowerCase()}@example.test`, NAME[Number(id)], role);
  const c = db.prepare(`INSERT INTO cofounder_connections (uid, user_a_id, user_b_id, nda_signed_at_a, nda_signed_name_a, nda_signed_at_b,
    nda_signed_name_b, status, closed_at, closed_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  c.run('c-open', 1, 2, null, null, null, null, 'pending_nda', null, null);
  // A stale name on a side with no signature must not be shown as a signature.
  c.run('c-half', 1, 3, '2026-11-01 10:00:00', 'Ada Lovelace', null, 'Cy (draft)', 'pending_nda', null, null);
  c.run('c-shut', 2, 3, null, null, null, null, 'closed', '2026-11-02 09:00:00', 'We went separate ways');
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route('/api/cofounder', cofounder as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, who: number, method: string, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.fetch(new Request(`http://x/api/cofounder${path}`, init), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}


/** Give c-open both NDA documents, as `ensureConnectionWithNdas` mints them: each holds its own signer's email. */
function withDocs(db: DatabaseSync) {
  const d = db.prepare(`INSERT INTO documents (id, title, content, status) VALUES (?, ?, ?, 'sent')`);
  d.run(501, 'Mutual NDA — u-1', 'Mutual NDA between Ada (ada@example.test) and your co-founder.');
  d.run(502, 'Mutual NDA — u-2', 'Mutual NDA between Ben (ben@example.test) and your co-founder.');
  db.prepare(`UPDATE cofounder_connections SET nda_doc_a_id = 501, nda_doc_b_id = 502 WHERE uid = 'c-open'`).run();
}
const notices = (db: DatabaseSync, userId?: number) =>
  db.prepare(`SELECT user_id, type, title, body, payload FROM notifications_inbox WHERE type = 'cofounder_nda_signed' ${userId ? 'AND user_id = ?' : ''} ORDER BY id`)
    .all(...(userId ? [userId] : [])) as any[];

async function pdf(db: DatabaseSync, who: number, path: string) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/cofounder${path}`, { headers: { Authorization: `Bearer ${tok}` } }),
    { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition'), bytes,
    text: new TextDecoder().decode(bytes) };
}

test('D9802: the other founder gets one in-app notice per signature, naming the signer, with no email', async () => {
  const db = freshDb(); withDocs(db);
  // A real profile name (the fixture's "Ben" is his email's local part, which ndaName refuses: D639).
  db.prepare(`UPDATE users SET name = 'Ben Okafor' WHERE id = 2`).run();
  assert.equal((await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' })).status, 200);
  let toAda = notices(db, 1);
  assert.equal(toAda.length, 1);
  assert.equal(toAda[0].title, 'Ben Okafor signed the NDA');
  assert.match(toAda[0].body, /Sign it too/);
  assert.deepEqual(JSON.parse(toAda[0].payload), { connection_uid: 'c-open', both_signed: false });
  // Signing again changes nothing and writes no second notice.
  assert.equal((await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Again' })).status, 200);
  assert.equal(notices(db, 1).length, 1);
  assert.equal((db.prepare(`SELECT nda_signed_name_b AS n FROM cofounder_connections WHERE uid = 'c-open'`).get() as any).n, 'Ben Okafor');
  // Ada signs: Ben hears once, and that both have signed.
  assert.equal((await call(db, 1, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ada Lovelace' })).status, 200);
  const toBen = notices(db, 2);
  assert.equal(toBen.length, 1);
  assert.deepEqual(JSON.parse(toBen[0].payload), { connection_uid: 'c-open', both_signed: true });
  assert.equal(notices(db).length, 2, 'one notice per signature');
  assert.doesNotMatch(JSON.stringify(notices(db)), /@example\.test/, 'no notice carries an email');
});

test('D9802: two presses of Sign at once write one signature and one notice', async () => {
  // Both requests must read the row unsigned before either writes, as two Workers can. A D1 over node:sqlite runs
  // one request to the end before the next reads, so the signing UPDATE is held until both requests reach it.
  const db = freshDb(); withDocs(db);
  const base = d1Over(db) as any;
  // #10195: which press reaches the write first is the scheduler's choice, so the held writes then run one after the
  // other in the order the presses arrived, and the test names the first arrival as the winner, not 'Ben First'.
  let waiting = 0; let release!: () => void;
  const both = new Promise<void>((r) => { release = r; });
  const arrived: string[] = [];
  let turn: Promise<unknown> = both;
  const held = {
    ...base,
    prepare(sql: string) {
      const st = base.prepare(sql);
      if (!/^\s*UPDATE cofounder_connections\s+SET nda_signed_at_b/.test(sql)) return st;
      return { ...st, bind: (...a: unknown[]) => { const b = st.bind(...a); return { ...b, run: async () => {
        arrived.push(String(a[1])); waiting += 1; if (waiting === 2) release();
        const mine = turn.then(() => b.run()); turn = mine.catch(() => undefined); return mine;
      } }; } };
    },
  };
  const tok = await new SignJWT({ user_id: 2, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const press = (name: string) => app.fetch(new Request('http://x/api/cofounder/connections/c-open/nda/sign', {
    method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify({ accepted: true, signer_name: name }),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: held } as any);
  const [a, b] = await Promise.all([press('Ben First'), press('Ben Second')]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(waiting, 2, 'both requests read the row unsigned and reached the write');
  assert.equal(notices(db, 1).length, 1, 'one signature, one notice');
  assert.deepEqual([...arrived].sort(), ['Ben First', 'Ben Second'], 'each press reached the write once');
  assert.equal((db.prepare(`SELECT nda_signed_name_b AS n FROM cofounder_connections WHERE uid = 'c-open'`).get() as any).n, arrived[0],
    'the second press does not overwrite the first signature');
});

test('D9802: a signer whose profile name is their email is never named by it', async () => {
  const db = freshDb(); withDocs(db);
  db.prepare(`UPDATE users SET name = 'ben' WHERE id = 2`).run();
  await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' });
  assert.equal(notices(db, 1)[0].title, 'Your co-founder match signed the NDA');
});

test('D9802: the signed NDA PDF waits for both signatures, and only the parties and an admin get it', async () => {
  const db = freshDb(); withDocs(db);
  const before = await pdf(db, 1, '/connections/c-open/nda.pdf');
  assert.equal(before.status, 409);
  assert.equal(JSON.parse(before.text).error, 'nda_not_fully_signed');
  await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' });
  assert.equal((await pdf(db, 1, '/connections/c-open/nda.pdf')).status, 409, 'one signature is not enough');
  await call(db, 1, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ada Lovelace' });
  const mine = await pdf(db, 1, '/connections/c-open/nda.pdf');
  assert.equal(mine.status, 200);
  assert.equal(mine.type, 'application/pdf');
  assert.match(mine.disposition ?? '', /attachment; filename="cofounder-nda-c-open-a\.pdf"/);
  assert.equal(mine.text.slice(0, 5), '%PDF-');
  // Cy is in neither side of c-open and is not an admin; no session at all is 401.
  assert.equal((await pdf(db, 3, '/connections/c-open/nda.pdf')).status, 403);
  const anon = await app.fetch(new Request('http://x/api/cofounder/connections/c-open/nda.pdf'), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  assert.equal(anon.status, 401);
  // An admin picks a copy; Ben's own read is always his own copy, whatever he asks for.
  assert.match((await pdf(db, 9, '/connections/c-open/nda.pdf?party=a')).disposition ?? '', /-a\.pdf"/);
  assert.match((await pdf(db, 9, '/connections/c-open/nda.pdf')).disposition ?? '', /-b\.pdf"/);
  assert.match((await pdf(db, 2, '/connections/c-open/nda.pdf?party=a')).disposition ?? '', /-b\.pdf"/);
});

test('D9802: a copy\'s Signed line carries only its own signer\'s email; the other founder is named without one', async () => {
  const { signedLines } = await import('../src/services/cofounderNdaPdf.ts');
  const lines = signedLines({
    signer: { name: 'Ada Lovelace', at: '2026-12-01T10:00:00.000Z', email: 'ada@example.test' },
    counterparty: { name: 'Ben Okafor', at: '2026-12-02T09:00:00.000Z', email: 'ben@example.test' } as any,
  });
  assert.deepEqual(lines, ['Signed: Ada Lovelace, 2026-12-01 (ada@example.test)', 'Countersigned: Ben Okafor, 2026-12-02']);
  assert.deepEqual(signedLines({ signer: { name: null, at: null }, counterparty: { name: null, at: null } }),
    ['Signed: Not recorded, Not recorded', 'Countersigned: Not recorded, Not recorded']);
  // A party's own copy: the other founder countersigned, and when, without the name they typed.
  assert.deepEqual(signedLines({ signer: { name: 'Ada Lovelace', at: '2026-12-01T10:00:00.000Z', email: 'ada@example.test' },
    counterparty: { name: 'Ben Okafor', nameWithheld: true, at: '2026-12-02T09:00:00.000Z' } }),
  ['Signed: Ada Lovelace, 2026-12-01 (ada@example.test)', 'Countersigned by the other founder, 2026-12-02']);
});

/** The text a PDF draws: every Flate stream inflated, then its hex and literal strings decoded (pdf-lib writes both). */
async function pdfText(bytes: Uint8Array): Promise<string> {
  const { inflateSync } = await import('node:zlib');
  const raw = Buffer.from(bytes);
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const s = raw.indexOf('stream', at);
    if (s < 0) break;
    const start = s + (raw[s + 6] === 0x0d ? 8 : 7);
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try { out.push(inflateSync(raw.subarray(start, end)).toString('latin1')); } catch { out.push(raw.subarray(start, end).toString('latin1')); }
    at = end + 9;
  }
  const text = out.join('\n');
  const hex = [...text.matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1'));
  const lit = [...text.matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((m) => m[1]);
  return [...hex, ...lit].join('\n');
}

test('D9802: a founder\'s own PDF never carries the other founder\'s typed name; an admin\'s read carries both', async () => {
  const db = freshDb(); withDocs(db);
  await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' });
  await call(db, 1, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ada Lovelace' });
  const ada = await pdfText((await pdf(db, 1, '/connections/c-open/nda.pdf')).bytes);
  assert.match(ada, /Signed: Ada Lovelace, \d{4}-\d{2}-\d{2} \(ada@example\.test\)/);
  assert.match(ada, /Countersigned by the other founder, \d{4}-\d{2}-\d{2}/);
  assert.ok(!ada.includes('Ben Okafor'), 'Ada read the name Ben typed');
  assert.ok(!ada.includes('ben@example.test'), 'Ada read Ben\'s email on her copy');
  // Asking for the other copy changes nothing for a party.
  const ben = await pdfText((await pdf(db, 2, '/connections/c-open/nda.pdf?party=a')).bytes);
  assert.match(ben, /Signed: Ben Okafor/);
  assert.ok(!ben.includes('Ada Lovelace'), 'Ben read the name Ada typed');
  // The admin's read is the separate projection that may carry both typed names.
  const admin = await pdfText((await pdf(db, 9, '/connections/c-open/nda.pdf?party=a')).bytes);
  assert.match(admin, /Signed: Ada Lovelace/);
  assert.match(admin, /Countersigned: Ben Okafor, \d{4}-\d{2}-\d{2}/);
});

test('D9802: a founder whose co-founder access was taken away gets neither the PDF nor a signature', async () => {
  const db = freshDb(); withDocs(db);
  await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' });
  await call(db, 1, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ada Lovelace' });
  const was = ROLE[3];
  try {
    db.prepare(`UPDATE users SET role = 'investor' WHERE id = 3`).run();
    ROLE[3] = 'investor';
    // Cy holds one signature on c-half; with founder access gone, the PDF and a second signature are both refused.
    const half = await pdf(db, 3, '/connections/c-half/nda.pdf');
    assert.equal(half.status, 403);
    const sign = await call(db, 3, 'POST', '/connections/c-half/nda/sign', { accepted: true, signer_name: 'Cy Ng' });
    assert.equal(sign.status, 403);
    assert.equal((db.prepare(`SELECT nda_signed_at_b FROM cofounder_connections WHERE uid = 'c-half'`).get() as any).nda_signed_at_b, null);
    assert.equal(notices(db, 1).filter((n) => JSON.parse(n.payload).connection_uid === 'c-half').length, 0, 'a refused signature sent a notice');
  } finally { ROLE[3] = was; }
});
