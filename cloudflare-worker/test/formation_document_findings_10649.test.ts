/**
 * D10649 part 2 (#10649): a valid file alone never establishes authority. Synthetic documents; no real filing.
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/formation_document_findings_10649.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/admin_formation_document_findings.ts';

const JWT_SECRET = 'synthetic-10649-only-not-a-real-credential'.repeat(2);
const OWNER = 1, OTHER = 2, SUPER = 3, FOUNDER = 10;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const SIGNED = sha('signed copy'), BANK = 'Open the company bank account';

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(OWNER, 'admin', 'Owen', 'o@example.invalid', null); u.run(OTHER, 'admin', 'Ada', 'a@example.invalid', null); u.run(SUPER, 'admin', 'Sam', 's@example.invalid', null); u.run(FOUNDER, 'founder', 'Fay', 'f@example.invalid', 1001);
  db.exec(`DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (${SUPER});
    INSERT INTO formation_cases (id, uid, user_id, intent, track, path, stage, waiting_on, hq_owner_user_id) VALUES (1, 'fc_a', ${FOUNDER}, 'new_company', 'v2', 'simple', 'preparing', 'hq', ${OWNER}), (2, 'fc_b', ${FOUNDER}, 'new_company', 'v2', 'simple', 'preparing', 'hq', ${OTHER});
    INSERT INTO formation_filings (id, uid, case_id, kind, state) VALUES (70, 'ff1', 1, 'name_reservation', 'submitted')`);
  const d = db.prepare("INSERT INTO documents (id, title, doc_type, status, content) VALUES (?, ?, 'other', 'generated', ?)");
  d.run(51, 'Bank mandate resolution', JSON.stringify({ kind: 'esign_signed_copy', sha256: SIGNED })); d.run(52, 'Articles', 'the articles'); d.run(53, 'Certificate', null);
  const cd = db.prepare('INSERT INTO formation_case_documents (uid, case_id, document_id, class, filing_id, origin, sha256) VALUES (?, 1, ?, ?, ?, ?, ?)');
  cd.run('signed', 51, 'other', 70, 'signed_copy', SIGNED); cd.run('made', 52, 'other', null, 'generated', sha('the articles')); cd.run('bare', 53, 'certificate', null, null, null);
  return { db, env: { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any };
}
const app = new Hono<any>(); app.route((mount as any).path, (mount as any).router);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function call(env: any, who: number | null, doc: string, body?: unknown, kase = 'fc_a') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const [w, e] = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const r = await app.request(`/api/admin/formation/cases/${kase}/documents/${doc}/findings`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) }, env);
    return { status: r.status, body: await r.json() as any, cache: r.headers.get('cache-control') };
  } finally { console.warn = w; console.error = e; }
}
const send = (env: any, doc: string, part: string, finding: string, digest: string | null, extra: object = {}) =>
  call(env, OWNER, doc, { part, finding, sha256: digest, note: `${part} checked`, ...(/authority|permitted/.test(part) ? { purpose: BANK } : {}), ...extra });
async function confirmAll(env: any, doc: string, digest: string, but: Record<string, string> = {}) {
  for (const p of ['issuer', 'integrity', 'signer', 'jurisdiction', 'authority', 'permitted_purpose']) assert.equal((await send(env, doc, p, but[p] ?? 'confirmed', digest)).status, 201, p);
  return (await call(env, OWNER, doc)).body;
}

test('a valid file with nothing found about it establishes nothing', async () => {
  const { env } = fixture(); const r = await call(env, OWNER, 'signed');
  assert.equal(r.status, 200); assert.equal(r.cache, 'private, no-store'); assert.equal(r.body.document.bytes, 'recorded');
  assert.deepEqual([Object.values(r.body.parts).map((p: any) => p.state), r.body.purposes, r.body.history], [Array(4).fill('not_recorded'), [], []]);
});
test('six confirmed parts say so for that purpose only, and never say ready', async () => {
  const { env } = fixture(); const out = await confirmAll(env, 'signed', SIGNED);
  assert.deepEqual([out.purposes[0].purpose, out.purposes[0].result, out.purposes[0].open, out.substantive_conclusion], [BANK, 'parts_confirmed', [], 'not_recorded']);
  assert.equal(out.history.length, 6); assert.deepEqual(out.history[0].recorded_by, { id: OWNER, name: 'Owen' });
  await send(env, 'signed', 'authority', 'confirmed', SIGNED, { purpose: 'File the accounts' });
  const next = (await call(env, OWNER, 'signed')).body.purposes;
  assert.deepEqual(next.map((p: any) => [p.purpose, p.result, p.open]), [['File the accounts', 'pending', ['permitted_purpose']], [BANK, 'parts_confirmed', []]]);
});
for (const [name, part, finding, result] of [['a document that names another entity', 'issuer', 'not_established', 'not_established'], ['a signatory who had left', 'authority', 'not_established', 'not_established'], ['pending evidence', 'jurisdiction', 'pending', 'pending']]) {
  test(`${name} stops the purpose, whatever else is confirmed; a later finding replaces it and both are kept`, async () => {
    const { env } = fixture(); const out = await confirmAll(env, 'signed', SIGNED, { [part]: finding });
    assert.deepEqual([out.purposes[0].result, out.purposes[0].open], [result, [part]]);
    await send(env, 'signed', part, 'confirmed', SIGNED); const next = (await call(env, OWNER, 'signed')).body;
    assert.equal(next.purposes[0].result, 'parts_confirmed'); assert.deepEqual(next.history.filter((f: any) => f.part === part).map((f: any) => f.finding), ['confirmed', finding]);
  });
}
test('changed bytes: a generated document and a stored file both lose every finding, and integrity cannot be confirmed', async () => {
  for (const [doc, id, was, content, now] of [['made', 52, sha('the articles'), 'other articles', sha('other articles')], ['signed', 51, SIGNED, JSON.stringify({ sha256: sha('v2') }), sha('v2')]] as const) {
    const { db, env } = fixture(); await confirmAll(env, doc, was);
    db.prepare('UPDATE documents SET content = ? WHERE id = ?').run(content, id);
    const out = (await call(env, OWNER, doc)).body;
    assert.deepEqual([out.document.bytes, out.document.sha256, out.document.recorded_sha256, out.parts.issuer.state, out.purposes[0].result], ['changed', now, was, 'stale', 'pending']);
    assert.equal((await send(env, doc, 'issuer', 'confirmed', was)).body.error, 'document_changed', 'a page read before the change');
    assert.equal((await send(env, doc, 'integrity', 'confirmed', now)).body.error, 'bytes_changed');
    for (const p of ['issuer', 'signer', 'jurisdiction', 'authority', 'permitted_purpose']) await send(env, doc, p, 'confirmed', now);
    const again = (await call(env, OWNER, doc)).body.purposes[0]; assert.deepEqual([again.result, again.open], ['pending', ['bytes_changed', 'integrity']]);
  }
});
test('a generated document whose text is gone reads as changed', async () => {
  const { db, env } = fixture(); db.exec('UPDATE documents SET content = NULL WHERE id = 52');
  const out = (await call(env, OWNER, 'made')).body.document; assert.deepEqual([out.bytes, out.sha256], ['changed', null]);
});
test('a document with no digest: nothing can be confirmed, and what is found stays pending', async () => {
  const { env } = fixture();
  assert.equal((await send(env, 'bare', 'issuer', 'confirmed', null)).body.error, 'digest_not_recorded');
  assert.equal((await send(env, 'bare', 'authority', 'pending', null)).status, 201);
  const out = (await call(env, OWNER, 'bare')).body; assert.equal(out.document.bytes, 'not_recorded');
  assert.deepEqual([out.purposes[0].result, out.purposes[0].open[0]], ['pending', 'digest_not_recorded']);
});
test('a document of a superseded filing is no longer enough', async () => {
  const { db, env } = fixture(); await confirmAll(env, 'signed', SIGNED);
  db.exec("UPDATE formation_filings SET state = 'rejected', decided_on = '2026-12-01' WHERE id = 70; INSERT INTO formation_filings (id, uid, case_id, kind, state, attempt, supersedes_filing_id) VALUES (71, 'ff2', 1, 'name_reservation', 'submitted', 2, 70)");
  const out = (await call(env, OWNER, 'signed')).body; assert.equal(out.document.filing_superseded, true);
  assert.deepEqual([out.purposes[0].result, out.purposes[0].open], ['pending', ['filing_superseded']]);
});
test('the same finding sent twice, or twice at once, is one; a change of mind and back is three', async () => {
  const { env } = fixture(); const [a, b] = await Promise.all([1, 2].map(() => send(env, 'signed', 'authority', 'pending', SIGNED)));
  assert.deepEqual([a.status, b.status].sort(), [200, 201]); assert.equal(a.body.uid, b.body.uid);
  assert.equal((await send(env, 'signed', 'authority', 'pending', SIGNED, { purpose: BANK.toUpperCase() })).status, 200, 'the same purpose, typed in capitals');
  await send(env, 'signed', 'authority', 'confirmed', SIGNED); await send(env, 'signed', 'authority', 'pending', SIGNED);
  const out = (await call(env, OWNER, 'signed')).body; assert.equal(out.history.length, 3); assert.equal(out.purposes.length, 1);
  assert.equal((await send(env, 'signed', 'authority', 'pending', SIGNED, { note: 'another reason' })).status, 201);
  await send(env, 'signed', 'permitted_purpose', 'confirmed', SIGNED, { purpose: BANK.toUpperCase() });
  const one = (await call(env, OWNER, 'signed')).body.purposes; assert.deepEqual([one.length, one[0].parts.authority.state, one[0].parts.permitted_purpose.state], [1, 'pending', 'confirmed'], 'capitals do not make a second purpose');
});
test('refused: a bad part, finding, purpose, note or digest', async () => {
  const { db, env } = fixture(); const ok = { part: 'issuer', finding: 'pending', sha256: SIGNED, note: 'n' };
  for (const [bad, code] of [[{ part: 'substantive_conclusion' }, 'invalid_part'], [{ finding: 'ready' }, 'invalid_finding'], [{ purpose: 'x' }, 'invalid_purpose'], [{ part: 'authority' }, 'invalid_purpose'],
    [{ part: 'authority', purpose: 'x'.repeat(201) }, 'invalid_purpose'], [{ note: ' ' }, 'note_required'], [{ note: 'x'.repeat(2001) }, 'note_required'], [{ sha256: undefined }, 'invalid_sha256'], [{ sha256: 'ABC' }, 'invalid_sha256']] as const) {
    const r = await call(env, OWNER, 'signed', { ...ok, ...bad }); assert.deepEqual([r.status, r.body.error], [400, code], JSON.stringify(bad).slice(0, 60)); assert.ok(r.body.message.length > 20);
  }
  assert.equal((await call(env, OWNER, 'signed', [])).body.error, 'body_not_object'); assert.equal(db.prepare('SELECT COUNT(*) n FROM formation_document_findings').get()!.n, 0);
});
test('who: the case owner and a Super Admin; nobody else reads or writes, and a read is logged', async () => {
  const { db, env } = fixture(); const body = { part: 'issuer', finding: 'pending', sha256: SIGNED, note: 'n' };
  for (const b of [undefined, body]) {
    assert.equal((await call(env, null, 'signed', b)).status, 401); assert.equal((await call(env, FOUNDER, 'signed', b)).status, 403);
    const other = await call(env, OTHER, 'signed', b); assert.deepEqual([other.status, other.body.error], [403, 'case_owner_required']); assert.ok(!JSON.stringify(other.body).includes('Bank'));
    assert.equal((await call({ ...env, BRANCH_CODE: 'uk' }, OWNER, 'signed', b)).status, 403);
    assert.equal((await call(env, OTHER, 'signed', b, 'fc_b')).status, 404, 'a document of another case'); assert.equal((await call(env, OWNER, 'signed', b, 'nope')).status, 404);
  }
  const logged = () => db.prepare("SELECT viewer_user_id v FROM formation_case_access_log WHERE what = 'documents'").all().map((r: any) => r.v);
  assert.deepEqual(logged(), []); assert.equal((await call(env, SUPER, 'signed', body)).status, 201); assert.equal((await call(env, SUPER, 'signed')).status, 200); assert.deepEqual(logged(), [SUPER]);
  db.exec('DROP TABLE formation_case_access_log'); const r = await call(env, OWNER, 'signed'); assert.deepEqual([r.status, r.body.history], [503, undefined], 'no log, no read');
});
test('a support session as the case owner neither reads nor records: a kept finding would name the wrong person', async () => {
  const { db, env } = fixture();
  const token = await new SignJWT({ user_id: OWNER, impersonated_by: SUPER }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  for (const init of [{ headers }, { method: 'POST', headers, body: JSON.stringify({ part: 'issuer', finding: 'confirmed', sha256: SIGNED, note: 'n' }) }]) {
    const r = await app.request('/api/admin/formation/cases/fc_a/documents/signed/findings', init, env);
    assert.deepEqual([r.status, (await r.json() as any).error], [403, 'support_session_refused']);
  }
  for (const table of ['formation_document_findings', 'formation_case_access_log']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()!.n, 0, table);
});
test('a finding is never edited or deleted, and the store itself refuses a confirmation without a digest', async () => {
  const { db, env } = fixture(); await send(env, 'signed', 'issuer', 'pending', SIGNED);
  assert.throws(() => db.exec("UPDATE formation_document_findings SET finding = 'confirmed'"), /never edited/); assert.throws(() => db.exec('DELETE FROM formation_document_findings'), /never deleted/);
  assert.throws(() => db.exec("INSERT INTO formation_document_findings (uid, case_id, case_document_id, part, finding, note, recorded_by_user_id) VALUES ('x', 1, 1, 'issuer', 'confirmed', 'n', 1)"), /CHECK/);
});
