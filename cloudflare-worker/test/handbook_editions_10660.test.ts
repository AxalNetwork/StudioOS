/**
 * D10660 part 2 (#10660) — a handbook's editions and what one correction touches, over the migrated schema and the
 * real routes. Every title, claim and reference is invented; no manuscript text is here.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/handbook_editions_10660.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { MESSAGES, mount } from '../src/routes/admin_handbooks.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { BATCH_MAX, ITEM_KINDS } from '../src/services/handbookEditions.ts';

const JWT_SECRET = 'synthetic-10660-only-not-a-real-credential'.repeat(2);
const ADMIN = 1, FOUNDER = 2, PARTNER = 3;
const TABLES = ['handbooks', 'handbook_editions', 'handbook_items', 'handbook_claims', 'handbook_claim_items', 'handbook_corrections'];

async function world() {
  const db = openSchema();
  db.exec("INSERT INTO users (id, role, name, email, is_active) VALUES (1,'admin','Synthetic Admin','a@example.invalid',1),(2,'founder','Synthetic Founder','f@example.invalid',1),(3,'partner','Synthetic Partner','p@example.invalid',1)");
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const app = new Hono<any>().route(mount.path, mount.router);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const call = async (method: string, path: string, body?: unknown, who: number | null = ADMIN) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
    const res = await app.request(`${mount.path}${path === "/" ? "" : path}`, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const ok = async (method: string, path: string, body?: unknown) => { const r = await call(method, path, body); assert.ok(r.status < 300, `${method} ${path}: ${JSON.stringify(r.body)}`); return r.body; };
  const count = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, call, ok, count };
}

/** Three editions with their items by reference; returns each item's uid by "edition ref". */
const HELD: Record<string, Partial<Record<typeof ITEM_KINDS[number], string[]>>> = {
  kids: { chapter: ['Ch 1', 'Ch 2'], passage: ['1.1', '2.4', '2.5'], exercise: ['Ex 2.4'], solution: ['Key 2.4'], objective: ['K1'], transcript: ['Audio 1'], rendition: ['print v1'] },
  beginner: { chapter: ['Ch 1', 'Ch 3'], passage: ['1.1', '3.2', '3.5'], exercise: ['Ex 3.2'], solution: ['Sol 3.2'], objective: ['B1', 'B2'], transcript: ['Audio 3'], rendition: ['web v1', 'print v1'] },
  expert: { chapter: ['Ch 4', 'Ch 6'], passage: ['4.1', '4.3', '6.2', '7.1'], exercise: ['Ex 4.1', 'Ex 4.2'], solution: ['Sol 4.1'], objective: ['E1'], rendition: ['web v1'] },
};
const RESTS = ['kids Ch 2', 'kids 2.4', 'kids Ex 2.4', 'kids Key 2.4', 'kids print v1', 'beginner Ch 3', 'beginner 3.2', 'beginner 3.5', 'beginner Ex 3.2', 'beginner B2', 'expert Ch 4', 'expert 4.1', 'expert 4.3', 'expert 6.2', 'expert Ex 4.1', 'expert web v1'];
const OTHER = ['kids 2.5', 'kids 2.4', 'kids K1', 'kids Ch 1', 'beginner 1.1', 'beginner B1', 'beginner Ch 1', 'expert E1'];

async function handbook(w: Awaited<ReturnType<typeof world>>, title = 'A made-up handbook') {
  const book = (await w.ok('POST', '/', { title })).handbook.uid, at: Record<string, string> = {}, editions: Record<string, string> = {};
  for (const audience of ['expert', 'kids', 'beginner']) {
    const e = (await w.ok('POST', `/${book}/editions`, { audience })).edition; editions[audience] = e.uid;
    const items = Object.entries(HELD[audience]).flatMap(([kind, refs]) => refs!.map((ref) => ({ kind, ref })));
    for (const i of (await w.ok('POST', `/${book}/editions/${e.uid}/items`, { items })).items) at[`${audience} ${i.ref}`] = i.uid;
  }
  const claim = async (ref: string, rests: string[]) => {
    const c = (await w.ok('POST', `/${book}/claims`, { ref, statement: `A made-up statement for ${ref}` })).claim.uid;
    if (rests.length) await w.ok('POST', `/${book}/claims/${c}/links`, { items: rests.map((k) => { assert.ok(at[k], k); return at[k]; }) });
    return c;
  };
  const one = await claim('Claim 1', RESTS), two = await claim('Claim 2', OTHER);
  const correction = (await w.ok('POST', `/${book}/claims/${one}/corrections`, { ref: 'C-1', change_note: 'A made-up figure was restated' })).correction.uid;
  return { book, at, editions, one, two, correction };
}
const cell = (impact: any, kind: string, edition: string) => impact.rows.find((r: any) => r.kind === kind).cells.find((c: any) => c.edition === edition);

test('one correction finds every item that rests on it in three editions, and nothing else', async () => {
  const w = await world(), h = await handbook(w);
  const i = await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`);
  assert.deepEqual(i.rows.map((r: any) => r.kind), [...ITEM_KINDS]); assert.deepEqual(i.editions.map((e: any) => e.audience), ['kids', 'beginner', 'expert']);
  const found = i.rows.flatMap((r: any) => r.cells.flatMap((c: any) => c.resting.map((x: any) => `${c.edition} ${x.ref}`)));
  assert.deepEqual([...found].sort(), [...RESTS].sort());
  const ids = i.rows.flatMap((r: any) => r.cells.flatMap((c: any) => c.resting.map((x: any) => x.uid)));
  assert.deepEqual([...ids].sort(), RESTS.map((k) => h.at[k]).sort());
  assert.deepEqual([i.correction.ref, i.correction.reviewer, i.claim.ref, i.claim.source_version], ['C-1', null, 'Claim 1', null]);
  assert.deepEqual(i.rows.filter((r: any) => r.staff_only).map((r: any) => r.kind), ['solution']);
});

test('a true zero, an incomplete count and Not recorded are three different answers', async () => {
  const w = await world(), h = await handbook(w);
  const i = await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`);
  const read = (k: string, e: string) => { const { resting: _, edition: __, ...c } = cell(i, k, e); return c; };
  assert.deepEqual(read('objective', 'kids'), { state: 'recorded', affected: 0, complete: true, items: 1, linked: 1, never_linked: 0 }, 'linked to the other claim only: a true zero');
  assert.deepEqual(read('transcript', 'kids'), { state: 'not_recorded', affected: null, complete: false, items: 1, linked: 0, never_linked: 1 }, 'never linked: not a zero');
  assert.deepEqual(read('transcript', 'expert'), { state: 'not_recorded', affected: null, complete: false, items: 0, linked: 0, never_linked: 0 }, 'no such item');
  assert.deepEqual(read('passage', 'expert'), { state: 'recorded', affected: 3, complete: false, items: 4, linked: 3, never_linked: 1 }, 'one passage was never checked');
  assert.deepEqual(read('chapter', 'kids'), { state: 'recorded', affected: 1, complete: true, items: 2, linked: 2, never_linked: 0 });
  const total = (k: string) => i.rows.find((r: any) => r.kind === k).total;
  assert.deepEqual(total('passage'), { affected: 6, not_recorded_editions: 0, complete: false });
  assert.deepEqual(total('objective'), { affected: 1, not_recorded_editions: 0, complete: true });
  assert.deepEqual(total('solution'), { affected: 1, not_recorded_editions: 2, complete: false });
  assert.deepEqual(total('transcript'), { affected: null, not_recorded_editions: 3, complete: false }, 'a total of nothing known is not zero');
});

test('the passages not linked to this claim include those of the other claim', async () => {
  const w = await world(), h = await handbook(w);
  const { passages_not_linked: p } = await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`);
  assert.deepEqual([p.count, p.linked_to_another_claim, p.never_linked], [4, 2, 2]);
  assert.deepEqual(p.passages.map((x: any) => [x.edition, x.ref, x.linked_to_another_claim]).sort(), [['beginner', '1.1', true], ['expert', '7.1', false], ['kids', '1.1', false], ['kids', '2.5', true]]);
});

test('another handbook never reaches the count, and its items cannot be linked here', async () => {
  const w = await world(), h = await handbook(w), other = await handbook(w, 'Another made-up handbook');
  const i = await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`);
  assert.equal(i.rows.reduce((n: number, r: any) => n + (r.total.affected ?? 0), 0), RESTS.length);
  const r = await w.call('POST', `/${h.book}/claims/${h.one}/links`, { items: [h.at['kids 1.1'], other.at['kids 1.1']] });
  assert.deepEqual([r.status, r.body.error, r.body.items], [404, 'item_not_found', [other.at['kids 1.1']]]);
  assert.equal(cell(await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`), 'passage', 'kids').affected, 1, 'nothing was linked');
  assert.throws(() => w.db.prepare('INSERT INTO handbook_claim_items (claim_id, item_id, linked_by_user_id) SELECT (SELECT id FROM handbook_claims WHERE uid = ?), id, 1 FROM handbook_items WHERE uid = ?').run(h.one, other.at['kids 1.1']), /another handbook/);
  for (const path of [`/${other.book}/corrections/${h.correction}/impact`, `/${h.book}/corrections/nope/impact`]) assert.deepEqual([(await w.call('GET', path)).status, (await w.call('GET', path)).body.error], [404, 'correction_not_found']);
  assert.equal((await w.call('POST', `/${other.book}/claims/${h.one}/links`, { items: [other.at['kids 1.1']] })).body.error, 'claim_not_found');
  assert.equal((await w.call('POST', `/${other.book}/claims/${h.one}/corrections`, { ref: 'x', change_note: 'x' })).body.error, 'claim_not_found');
  assert.equal((await w.call('POST', `/${other.book}/editions/${h.editions.kids}/items`, { items: [{ kind: 'passage', ref: 'x' }] })).body.error, 'edition_not_found');
  assert.equal((await w.call('DELETE', `/${other.book}/claims/${h.one}/links/${h.at['kids 2.4']}`)).body.error, 'claim_not_found');
});

test('the handbook reads back: Kids is supervised and paper-first, items keep their reading order', async () => {
  const w = await world(), h = await handbook(w);
  const b = await w.ok('GET', `/${h.book}`);
  assert.deepEqual(b.editions.map((e: any) => [e.audience, e.supervised, e.paper_first]), [['kids', true, true], ['beginner', false, false], ['expert', false, false]]);
  await w.ok('POST', `/${h.book}/editions/${h.editions.kids}/items`, { items: [{ kind: 'passage', ref: '0.9', title: 'Added last' }] });
  const kids = (await w.ok('GET', `/${h.book}`)).editions[0].items;
  assert.deepEqual(kids.filter((i: any) => i.kind === 'passage').map((i: any) => [i.position, i.ref, i.title]), [[1, '1.1', null], [2, '2.4', null], [3, '2.5', null], [4, '0.9', 'Added last']]);
  assert.deepEqual(kids.filter((i: any) => i.staff_only).map((i: any) => i.kind), ['solution']);
  assert.deepEqual(b.claims.map((c: any) => [c.ref, c.linked_items, c.source_version, c.corrections.map((k: any) => k.ref)]), [['Claim 1', RESTS.length, null, ['C-1']], ['Claim 2', OTHER.length, null, []]]);
  assert.throws(() => w.db.exec("INSERT INTO handbook_editions (uid, handbook_id, audience, supervised, paper_first, created_by_user_id) SELECT 'x', id + 100, 'kids', 1, 0, 1 FROM handbooks LIMIT 1"), /CHECK/);
  assert.deepEqual((await w.ok('GET', '/')).handbooks.map((x: any) => x.title), ['A made-up handbook']);
});

test('linking again changes nothing, and a mistaken link can be taken back', async () => {
  const w = await world(), h = await handbook(w), links = `/${h.book}/claims/${h.one}/links`;
  const audits = () => w.count('SELECT COUNT(*) n FROM admin_audit_log'), before = audits();
  assert.deepEqual(await w.ok('POST', links, { items: [h.at['kids 2.4']] }), { ok: true, linked: 0, already_linked: 1 }); assert.equal(audits(), before, 'nothing happened, so nothing is recorded');
  assert.equal(w.count("SELECT COUNT(*) n FROM activity_logs WHERE action LIKE 'handbook_%'"), before, 'in neither log');
  assert.deepEqual(await w.ok('POST', links, { items: [h.at['kids 1.1'], h.at['kids 1.1'], h.at['kids 2.4']] }), { ok: true, linked: 1, already_linked: 1 }); assert.equal(audits(), before + 1);
  assert.equal((await w.ok('DELETE', `${links}/${h.at['kids 1.1']}`)).unlinked, true); assert.equal(audits(), before + 2);
  const again = await w.call('DELETE', `${links}/${h.at['kids 1.1']}`); assert.deepEqual([again.status, again.body.error], [404, 'link_not_found']); assert.equal(audits(), before + 2);
  const i = await w.ok('GET', `/${h.book}/corrections/${h.correction}/impact`); assert.deepEqual(cell(i, 'passage', 'kids').resting.map((x: any) => x.ref), ['2.4']);
});

test('every write is audited with its actor, and a refused one saves and records nothing', async () => {
  const w = await world(), h = await handbook(w);
  const actions = (w.db.prepare('SELECT DISTINCT action, admin_user_id FROM admin_audit_log ORDER BY action').all() as any[]);
  assert.deepEqual(actions.map((a) => a.action), ['handbook_claim_added', 'handbook_claim_linked', 'handbook_correction_recorded', 'handbook_created', 'handbook_edition_added', 'handbook_items_added']); assert.ok(actions.every((a) => a.admin_user_id === ADMIN));
  assert.equal(w.count("SELECT COUNT(*) n FROM activity_logs WHERE action LIKE 'handbook_%'"), w.count('SELECT COUNT(*) n FROM admin_audit_log'));
  const all = () => TABLES.map((t) => w.count(`SELECT COUNT(*) n FROM ${t}`)).concat(w.count('SELECT COUNT(*) n FROM admin_audit_log')), before = all();
  const kids = `/${h.book}/editions/${h.editions.kids}/items`, item = { kind: 'passage', ref: 'new' };
  const cases: Array<[string, unknown, number, string]> = [
    ['/', {}, 400, 'invalid_title'], ['/', { title: 'x'.repeat(201) }, 400, 'invalid_title'], ['/', '[]', 400, 'invalid_body'], ['/', '{', 400, 'invalid_body'],
    [`/${h.book}/editions`, { audience: 'adult' }, 400, 'invalid_audience'], [`/${h.book}/editions`, { audience: 'kids' }, 409, 'edition_exists'], ['/nope/editions', { audience: 'kids' }, 404, 'handbook_not_found'],
    [kids, { items: [] }, 400, 'invalid_items'], [kids, { items: [item, { kind: 'quiz', ref: 'x' }] }, 400, 'invalid_items'], [kids, { items: [{ kind: 'passage', ref: ' ' }] }, 400, 'invalid_items'], [kids, { items: [{ ...item, title: '' }] }, 400, 'invalid_items'], [kids, { items: [null] }, 400, 'invalid_items'],
    [kids, { items: Array.from({ length: BATCH_MAX + 1 }, (_, n) => ({ kind: 'passage', ref: `r${n}` })) }, 400, 'invalid_items'], [kids, { items: [item, { kind: 'passage', ref: '2.4' }] }, 409, 'item_exists'],
    [`/${h.book}/claims`, { ref: 'Claim 3' }, 400, 'invalid_claim'], [`/${h.book}/claims`, { ref: 'Claim 1', statement: 'x' }, 409, 'claim_exists'], ['/nope/claims', { ref: 'a', statement: 'b' }, 404, 'handbook_not_found'],
    [`/${h.book}/claims/${h.one}/links`, { items: [] }, 400, 'invalid_links'], [`/${h.book}/claims/${h.one}/links`, { items: [7] }, 400, 'invalid_links'],
    [`/${h.book}/claims/${h.one}/corrections`, { ref: 'C-2' }, 400, 'invalid_correction'], [`/${h.book}/claims/${h.one}/corrections`, { ref: 'C-1', change_note: 'x' }, 409, 'correction_exists'],
  ];
  for (const [path, body, status, code] of cases) {
    const r = await w.call('POST', path, body);
    assert.deepEqual([r.status, r.body.error, r.body.message], [status, code, MESSAGES[code]], `${path} ${JSON.stringify(body).slice(0, 80)}`);
  }
  assert.deepEqual(all(), before);
});

test('only an admin reads or writes, and a learner has no way in', async () => {
  const w = await world(), h = await handbook(w);
  const before = w.count('SELECT COUNT(*) n FROM handbook_claim_items');
  const routes: Array<[string, string, unknown?]> = [
    ['GET', '/'], ['GET', `/${h.book}`], ['GET', `/${h.book}/corrections/${h.correction}/impact`], ['POST', '/', { title: 'x' }], ['POST', `/${h.book}/editions`, { audience: 'kids' }],
    ['POST', `/${h.book}/editions/${h.editions.kids}/items`, { items: [{ kind: 'passage', ref: 'x' }] }], ['POST', `/${h.book}/claims`, { ref: 'x', statement: 'x' }],
    ['POST', `/${h.book}/claims/${h.one}/links`, { items: [h.at['kids 1.1']] }], ['DELETE', `/${h.book}/claims/${h.one}/links/${h.at['kids 2.4']}`], ['POST', `/${h.book}/claims/${h.one}/corrections`, { ref: 'x', change_note: 'x' }],
  ];
  assert.equal(routes.length, mount.router.routes.length, 'every route is tried');
  for (const [m, path, body] of routes) {
    for (const who of [FOUNDER, PARTNER]) assert.equal((await w.call(m, path, body, who)).status, 403, `${m} ${path}`);
    assert.equal((await w.call(m, path, body, null)).status, 401, `${m} ${path}`);
  }
  assert.equal(w.count('SELECT COUNT(*) n FROM handbook_claim_items'), before); assert.equal(w.count('SELECT COUNT(*) n FROM handbooks'), 1);
});

test('a failed read is Unavailable, never a zero, and a failed write says nothing was saved', async () => {
  const w = await world(), h = await handbook(w), batch = w.env.DB.batch.bind(w.env.DB);
  w.env.DB.batch = async () => { throw new Error('D1_ERROR: synthetic outage'); };
  const r = await w.call('GET', `/${h.book}/corrections/${h.correction}/impact`);
  assert.deepEqual([r.status, r.body.error, r.body.message, r.body.rows], [503, 'handbook_unavailable', MESSAGES.handbook_unavailable, undefined]); assert.ok(!JSON.stringify(r.body).includes('synthetic outage'));
  const s = await w.call('POST', `/${h.book}/claims`, { ref: 'Claim 9', statement: 'x' }); assert.deepEqual([s.status, s.body.error], [503, 'handbook_not_saved']);
  w.env.DB.batch = async () => { throw new Error('UNIQUE constraint failed: handbook_items.edition_id, handbook_items.kind, handbook_items.position'); };
  const race = await w.call('POST', `/${h.book}/editions/${h.editions.kids}/items`, { items: [{ kind: 'passage', ref: 'x' }] }); assert.deepEqual([race.status, race.body.error], [503, 'handbook_not_saved'], 'a lost race is not a duplicate');
  w.env.DB.batch = batch; assert.equal(w.count('SELECT COUNT(*) n FROM handbook_claims'), 2);
});

test('it stands apart from publications, articles and the assessment pilot', () => {
  for (const f of ['services/handbookEditions.ts', 'routes/admin_handbooks.ts']) {
    const code = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/admin_publications|articles|assessment|learning_/.test(code), f);
  }
});
