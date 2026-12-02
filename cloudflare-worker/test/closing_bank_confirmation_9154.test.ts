/**
 * D9154 (#9154) — a bank confirmation PDF for a closing line (CP10 `ubD`):
 *
 *   · `POST /api/closings/:uid/lines/:lineUid/bank-confirmation` stores one PDF,
 *     at most 10 MB, for an open closing's line, and answers its key; it is the
 *     `closing.evidence` act, an Admin's in their own session, and audited;
 *   · the evidence route takes `file:<key>` only for a file stored for that
 *     same line and still stored: another closing's or line's key, or a key
 *     never stored, is refused and nothing is written;
 *   · `GET /api/closings/:uid/evidence/:evidenceUid/file` streams the PDF back
 *     to an Admin holding the act, scoped to the closing, and audits the open.
 *
 * Mercury and every bank read stay stubbed: `fetch` throws and is counted.
 * Every name, email and figure here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_bank_confirmation_9154.test.ts
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import closings from '../src/routes/closings.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { BANK_CONFIRMATION_MAX_BYTES, BANK_CONFIRMATION_PREFIX } from '../src/services/closings.ts';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const BASELINE = read('cloudflare-worker/sql/schema_baseline.sql');
const MIG = (f: string) => read(`cloudflare-worker/sql/migrations/${f}`);
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-bank-9154';
const PDF = new TextEncoder().encode('%PDF-1.7\nsynthetic receiving bank confirmation\n%%EOF');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const app = new Hono<any>();
app.route('/api/closings', closings);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const status = AUTH_ERROR_STATUSES[err?.message ?? ''];
  return c.json({ detail: err?.message }, status ?? 500);
});

let fetches = 0;
const realFetch = globalThis.fetch;
beforeEach(() => { fetches = 0; globalThis.fetch = (async () => { fetches += 1; throw new Error('no network in D9154'); }) as any; });
afterEach(() => { globalThis.fetch = realFetch; assert.equal(fetches, 0, 'fetch was called'); });

const ADMIN = 1, SUPER = 2, FOUNDER = 3, PARTNER = 5, INV_A = 6, INV_B = 7;
const ROLE: Record<number, string> = { 1: 'admin', 2: 'admin', 3: 'founder', 4: 'founder', 5: 'partner', 6: 'investor', 7: 'investor', 8: 'investor' };

function fakeR2() {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  return {
    objects,
    async put(key: string, body: any, opts?: any) {
      if (opts?.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
      objects.set(key, { bytes: new Uint8Array(body), type: opts?.httpMetadata?.contentType ?? '' });
      return { key };
    },
    async head(key: string) { return objects.has(key) ? { key } : null; },
    async get(key: string) { const o = objects.get(key); return o ? { body: o.bytes, httpMetadata: { contentType: o.type }, size: o.bytes.byteLength } : null; },
  };
}

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(BASELINE);
  for (const f of ['312_fund_call_ledger.sql', '335_deal_transfers_and_closing_checklists.sql', '340_deal_transfer_company.sql',
    '410_safe_issuances.sql', '599_deal_currency.sql', '202611161505_6195_commitment_route_preference.sql']) db.exec(MIG(f));
  db.exec('ALTER TABLE raise_prospects ADD COLUMN amount_cents INTEGER');
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (31, 'Fay Founder', 'fay@example.test'), (32, 'Otis Other', 'otis@example.test');
    INSERT INTO users (id, role, name, email, founder_id) VALUES
      (1, 'admin', 'Ada Admin', 'ada@example.test', NULL), (2, 'admin', 'Sam Super', 'sam@example.test', NULL),
      (3, 'founder', 'Fay Founder', 'fay@example.test', 31), (4, 'founder', 'Otis Other', 'otis@example.test', 32),
      (5, 'partner', 'Pia Partner', 'pia@example.test', NULL), (6, 'investor', 'Ivy Alpha', 'ivy@example.test', NULL),
      (7, 'investor', 'Ben Beta', 'ben@example.test', NULL), (8, 'investor', 'Cal Gamma', 'cal@example.test', NULL);
    INSERT INTO super_admins (user_id) VALUES (2);
    INSERT INTO projects (id, name, founder_id) VALUES (7, 'Fixture Venture', 31), (8, 'Other Venture', 32);
    INSERT INTO deals (id, uid, project_id, status, instrument, closing_deadline) VALUES
      (41, 'd-41', 7, 'active', 'safe', '2026-12-01'), (42, 'd-42', 8, 'active', 'spa', NULL);
    INSERT INTO commitments (id, uid, deal_id, investor_user_id, amount, status) VALUES
      (101, 'cm-a', 41, 6, 400000, 'confirmed'), (102, 'cm-b', 41, 7, 125000, 'pending'), (104, 'cm-o', 42, 8, 70000, 'confirmed');
  `);
  db.exec(MIG('612_closings.sql'));
  db.exec(MIG('202611151545_6198_closing_sender_declarations.sql'));
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), FILES: fakeR2() };
  return { db, env };
}

async function call(env: any, method: string, path: string, as: number, init: { body?: unknown; form?: FormData; impersonated?: boolean } = {}) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${await new SignJWT({ user_id: as, role: ROLE[as], ...(init.impersonated ? { impersonated_by: SUPER } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`,
  };
  if (!init.form && init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await app.request(path, {
    method, headers,
    ...(init.form ? { body: init.form } : init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }, env);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, bytes, headers: res.headers };
}

const pdf = (bytes: Uint8Array = PDF, name = 'confirmation.pdf', type = 'application/pdf') => {
  const fd = new FormData();
  fd.append('file', new File([bytes], name, { type }));
  return fd;
};
const all = (db: DatabaseSync, sql: string) => JSON.parse(JSON.stringify(db.prepare(sql).all()));
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as any).n);

async function opened(env: any, deal = 41) {
  const r = await call(env, 'POST', '/api/closings', ADMIN, { body: { deal_id: deal, round_label: 'Seed' } });
  assert.equal(r.status, 201, r.text);
  return { uid: r.body.uid as string, lines: Object.fromEntries(r.body.lines.map((l: any) => [l.investor_user_id, l.uid])) as Record<number, string> };
}
const uploadPath = (uid: string, lineUid: string) => `/api/closings/${uid}/lines/${lineUid}/bank-confirmation`;
const evidencePath = (uid: string, lineUid: string) => `/api/closings/${uid}/lines/${lineUid}/evidence`;

test('the upload is closing.evidence: never a founder\'s, a partner\'s, an investor\'s or a support session\'s, and a refusal stores nothing', async () => {
  const { db, env } = world();
  const { uid, lines } = await opened(env);
  for (const who of [FOUNDER, PARTNER, INV_A]) {
    assert.equal((await call(env, 'POST', uploadPath(uid, lines[INV_A]), who, { form: pdf() })).status, 403, ROLE[who]);
  }
  const support = await call(env, 'POST', uploadPath(uid, lines[INV_A]), ADMIN, { form: pdf(), impersonated: true });
  assert.deepEqual([support.status, support.body?.error], [403, 'support_session_refused']);
  assert.equal(env.FILES.objects.size, 0, 'a refused upload stores nothing');
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'fund_admin.closing.evidence'"), 0, 'a refusal is not audited as the act');
});

test('a PDF only, at most 10 MB, read from its bytes: a PNG named .pdf, an oversize file and no file are refused', async () => {
  const { env } = world();
  const { uid, lines } = await opened(env);
  const path = uploadPath(uid, lines[INV_A]);
  const png = await call(env, 'POST', path, ADMIN, { form: pdf(PNG, 'looks.pdf', 'application/pdf') });
  assert.deepEqual([png.status, png.body?.error], [415, 'confirmation_type']);
  const text = await call(env, 'POST', path, ADMIN, { form: pdf(new TextEncoder().encode('not a pdf at all'), 'x.pdf') });
  assert.deepEqual([text.status, text.body?.error], [415, 'confirmation_type']);
  const big = new Uint8Array(BANK_CONFIRMATION_MAX_BYTES + 1);
  big.set(PDF.subarray(0, 8));
  const over = await call(env, 'POST', path, ADMIN, { form: pdf(big) });
  assert.deepEqual([over.status, over.body?.error], [413, 'confirmation_too_large']);
  assert.equal(BANK_CONFIRMATION_MAX_BYTES, 10 * 1024 * 1024, 'the limit of the other evidence uploads');
  const atLimit = new Uint8Array(BANK_CONFIRMATION_MAX_BYTES);
  atLimit.set(PDF.subarray(0, 8));
  assert.equal((await call(env, 'POST', path, ADMIN, { form: pdf(atLimit) })).status, 201, 'exactly 10 MB is taken');
  const none = await call(env, 'POST', path, ADMIN, { body: { file: 'x' } });
  assert.deepEqual([none.status, none.body?.error], [400, 'confirmation_required']);
  const noFile = new FormData();
  noFile.append('note', 'no file here');
  const empty = await call(env, 'POST', path, ADMIN, { form: noFile });
  assert.deepEqual([empty.status, empty.body?.error], [400, 'confirmation_required'], 'a form with no file');
  assert.equal(env.FILES.objects.size, 1, 'only the PDF at the limit was stored');
  assert.doesNotMatch(JSON.stringify([png.body, over.body, none.body]), /looks\.pdf|x\.pdf/, 'a refusal echoes no input');
});

test('the key is the line\'s, the evidence route takes it, the line reads Received, and the audit row names no key', async () => {
  const { db, env } = world();
  const { uid, lines } = await opened(env);
  const up = await call(env, 'POST', uploadPath(uid, lines[INV_A]), ADMIN, { form: pdf() });
  assert.equal(up.status, 201, up.text);
  const key = up.body.file_key as string;
  assert.match(key, new RegExp(`^${BANK_CONFIRMATION_PREFIX}${uid}/${lines[INV_A]}/[0-9a-f]{32}\\.pdf$`));
  assert.equal(up.body.source_ref, `file:${key}`);
  assert.deepEqual([...env.FILES.objects.keys()], [key]);
  assert.equal(env.FILES.objects.get(key).type, 'application/pdf');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM closing_evidence'), 0, 'storing the file records nothing on the line');

  const ev = await call(env, 'POST', evidencePath(uid, lines[INV_A]), ADMIN, { body: { kind: 'bank_confirmation', source_ref: up.body.source_ref } });
  assert.equal(ev.status, 201, ev.text);
  assert.deepEqual(all(db, 'SELECT kind, side, file_key FROM closing_evidence'), [{ kind: 'bank_confirmation', side: 'receiving', file_key: key }]);
  assert.equal((db.prepare('SELECT status FROM closing_lines WHERE uid = ?').get(lines[INV_A]) as any).status, 'received');

  const audit = all(db, "SELECT filters_json AS details FROM admin_audit_log WHERE action = 'fund_admin.closing.evidence' ORDER BY id").map((r: any) => JSON.parse(r.details));
  assert.equal(audit.length, 2, 'the upload and the evidence are each audited');
  assert.equal(audit[0].confirmation_stored, true);
  assert.equal(audit[0].line_uid, lines[INV_A]);
  assert.doesNotMatch(JSON.stringify(all(db, 'SELECT * FROM admin_audit_log')), /closing-confirmations\//, 'no key in the audit rows');
});

test('another closing\'s key, another line\'s key and a key never stored are refused, and nothing is written', async () => {
  const { db, env } = world();
  const mine = await opened(env, 41);
  const other = await opened(env, 42);
  const theirs = await call(env, 'POST', uploadPath(other.uid, other.lines[8]), ADMIN, { form: pdf() });
  const sibling = await call(env, 'POST', uploadPath(mine.uid, mine.lines[INV_B]), ADMIN, { form: pdf() });
  assert.equal(theirs.status, 201, theirs.text);
  assert.equal(sibling.status, 201, sibling.text);
  const events = count(db, 'SELECT COUNT(*) AS n FROM closing_events');
  const path = evidencePath(mine.uid, mine.lines[INV_A]);
  const refs = {
    'another closing': theirs.body.source_ref,
    'another line': sibling.body.source_ref,
    'never stored': `file:${BANK_CONFIRMATION_PREFIX}${mine.uid}/${mine.lines[INV_A]}/${'a'.repeat(32)}.pdf`,
    'outside the folder': 'file:kyc/1/anything.pdf',
    'a dotted walk': `file:${BANK_CONFIRMATION_PREFIX}${mine.uid}/${mine.lines[INV_A]}/../${mine.lines[INV_B]}/${'b'.repeat(32)}.pdf`,
  };
  for (const [why, source_ref] of Object.entries(refs)) {
    const r = await call(env, 'POST', path, ADMIN, { body: { kind: 'bank_confirmation', source_ref } });
    assert.deepEqual([r.status, r.body?.error], [404, 'confirmation_not_found'], why);
  }
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM closing_evidence'), 0, 'no evidence written');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM closing_events'), events, 'no event written');
  assert.equal((db.prepare('SELECT status FROM closing_lines WHERE uid = ?').get(mine.lines[INV_A]) as any).status, 'open');
});

test('the read streams the stored PDF to an Admin holding the act, scoped to its closing, and audits the open', async () => {
  const { db, env } = world();
  const { uid, lines } = await opened(env);
  const other = await opened(env, 42);
  const up = await call(env, 'POST', uploadPath(uid, lines[INV_A]), ADMIN, { form: pdf() });
  const ev = await call(env, 'POST', evidencePath(uid, lines[INV_A]), ADMIN, { body: { kind: 'bank_confirmation', source_ref: up.body.source_ref } });
  const merc = await call(env, 'POST', evidencePath(uid, lines[INV_B]), ADMIN, { body: { kind: 'company_mercury', source_ref: 'mercury:txn-1' } });
  const path = `/api/closings/${uid}/evidence/${ev.body.uid}/file`;

  const got = await call(env, 'GET', path, ADMIN);
  assert.equal(got.status, 200, got.text);
  assert.deepEqual([...got.bytes], [...PDF], 'the stored bytes');
  assert.equal(got.headers.get('content-type'), 'application/pdf');
  assert.equal(got.headers.get('cache-control'), 'private, no-store');
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  const opens = all(db, "SELECT filters_json AS details FROM admin_audit_log WHERE action = 'fund_admin.closing.evidence'")
    .map((r: any) => JSON.parse(r.details)).filter((d: any) => d.confirmation_opened);
  assert.deepEqual(opens.map((d: any) => d.evidence_uid), [ev.body.uid], 'the open is audited');

  for (const who of [FOUNDER, PARTNER, INV_A]) assert.equal((await call(env, 'GET', path, who)).status, 403, ROLE[who]);
  const support = await call(env, 'GET', path, ADMIN, { impersonated: true });
  assert.deepEqual([support.status, support.body?.error], [403, 'support_session_refused']);
  const elsewhere = await call(env, 'GET', `/api/closings/${other.uid}/evidence/${ev.body.uid}/file`, ADMIN);
  assert.deepEqual([elsewhere.status, elsewhere.body?.error], [404, 'confirmation_not_found'], 'another closing does not reach this piece');
  const mercury = await call(env, 'GET', `/api/closings/${uid}/evidence/${merc.body.uid}/file`, ADMIN);
  assert.deepEqual([mercury.status, mercury.body?.error], [404, 'confirmation_not_found'], 'a piece of another kind has no file');
  const nowhere = await call(env, 'GET', `/api/closings/no-such-closing/evidence/${ev.body.uid}/file`, ADMIN);
  assert.equal(nowhere.status, 404);
  env.FILES.objects.clear();
  const gone = await call(env, 'GET', path, ADMIN);
  assert.deepEqual([gone.status, gone.body?.error], [404, 'confirmation_unreadable']);
});

test('a withdrawn line takes no confirmation, and a closed closing stores none', async () => {
  const { db, env } = world();
  const { uid, lines } = await opened(env);
  assert.equal((await call(env, 'POST', `/api/closings/${uid}/lines/${lines[INV_B]}/withdraw`, ADMIN, { body: {} })).status, 200);
  const w = await call(env, 'POST', uploadPath(uid, lines[INV_B]), ADMIN, { form: pdf() });
  assert.deepEqual([w.status, w.body?.error], [409, 'line_withdrawn']);
  db.exec("UPDATE closings SET status = 'closed'");
  const closed = await call(env, 'POST', uploadPath(uid, lines[INV_A]), ADMIN, { form: pdf() });
  assert.deepEqual([closed.status, closed.body?.error], [409, 'closing_not_open']);
  const missing = await call(env, 'POST', uploadPath(uid, 'no-such-line'), ADMIN, { form: pdf() });
  assert.equal(missing.status, 409, 'the closing is checked first');
  assert.equal(env.FILES.objects.size, 0);
});
