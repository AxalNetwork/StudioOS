/**
 * D10428 (#10428) — the Funds directory search compares the whole typed name and ignores accents, and its total, page
 * and facets count the same funds. Real schema on local SQLite, D1's 50-byte pattern limit applied; every fund, name
 * and organisation is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import { DirectoryQueryError, listDirectory, parseDirectoryQuery } from '../src/services/researchFundDirectory.ts';
import { observationStatements } from '../src/services/researchFundObservations.ts';
import { NAME_SEARCH_CAP } from '../src/services/researchFundNameSearch.ts';
import { viewerOf } from '../src/services/researchOrganizations.ts';
import { likeCut, likeNeedle } from '../src/util/likeSearch.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase } from './_storage_schema.ts';

const LIST = 'Synthetic Heron Index';
const HIDDEN = 'Synthetic Closed List';
const LONG = 'Synthetic Heron Opportunities Fund for Northern Regions';
const ACCENT_LONG = 'Sociedade Sintética de Investimentos Évora e Região Centro';
const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

function fixture() {
  const db: any = migratedDatabase();
  const src = db.prepare(`INSERT INTO research_fund_sources(source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, 'Synthetic list', 'not found', 'Synthetic', ?, 'Synthetic', '2026-10-04')`);
  src.run(LIST, 'cite only'); src.run(HIDDEN, 'not allowed');
  const ins = db.prepare(`INSERT INTO research_fund_directory(uid, name, fund_number, hq, fund_year, source_name, source_url, as_of)
    VALUES (?, ?, ?, ?, ?, ?, 'https://example.invalid/f', '2026-10-04')`);
  const add = (uid: string, name: string, o: { number?: string; hq?: string; year?: number; list?: string } = {}) =>
    ins.run(uid, name, o.number ?? null, o.hq ?? null, o.year ?? null, o.list ?? LIST);
  add('long-one', `${LONG} One`, { hq: 'Berlin', year: 2021 });
  add('long-two', `${LONG} Two`, { hq: 'Paris', year: 2022 });
  add('long-hidden', `${LONG} Two`, { list: HIDDEN });
  add('evora', 'Évora Seed', { year: 2020 });
  add('evora-plain', 'Evora Growth', { year: 2020 });
  add('evora-split', 'E\u0301vora Split'); // the accent as its own character
  add('evora-long-a', `${ACCENT_LONG} Um`);
  add('evora-long-b', `${ACCENT_LONG} Dois`);
  add('numbered', 'Plover Partners', { number: 'XVII' });
  add('percent', 'Fifty%Heron_Fund');
  add('known', 'Teal Capital');
  add('linked', 'Wren Capital');
  const said = db.prepare(`INSERT INTO research_record_names(record_kind, record_uid, name_type, name, source_name) VALUES ('fund', ?, ?, ?, 'Synthetic register')`);
  said.run('known', 'legal', 'Çedar Quiet Holdings');
  said.run('evora', 'alias', 'Evora Seed Fund');
  said.run('long-one', 'legal', `${LONG} Uno SCSp`);
  db.exec(`INSERT INTO research_organizations(id, uid, name) VALUES (901, 'org-w', 'Straße Management')`);
  db.exec(`INSERT INTO research_organization_record_links(organization_id, record_type, record_uid, origin, state, confirmed_at)
    VALUES (901, 'fund', 'linked', 'reviewed', 'confirmed', '2026-11-03 00:00:00')`);
  return { db, add, close: () => db.close() };
}
const ask = (db: any, q: Record<string, string>, viewer: any = null) => listDirectory({ DB: d1Over(db) } as any, parseDirectoryQuery((k) => q[k]), viewer) as Promise<any>;
const uids = (r: any) => r.items.map((x: any) => x.uid).sort();
const withDb = async (work: (f: ReturnType<typeof fixture>) => Promise<void>) => { const f = fixture(); try { await work(f); } finally { f.close(); } };

test('two funds whose names share their first 48 bytes are told apart, in the rows, the total and every facet', async () => withDb(async ({ db }) => {
  assert.ok(Buffer.byteLength(LONG) > 48, 'the names share more than a pattern can hold');
  for (const [end, uid, year] of [['One', 'long-one', 2021], ['Two', 'long-two', 2022]] as const) {
    const r = await ask(db, { q: `${LONG} ${end}` });
    assert.deepEqual([uids(r), r.total], [[uid], 1]);
    assert.deepEqual(r.facets.vintage.filter((v: any) => v.count).map((v: any) => [Number(v.value), v.count]), [[year, 1]]);
    assert.equal(r.facets.hq_country.reduce((n: number, v: any) => n + v.count, 0) + r.facets_unmapped.hq_country, 1);
    assert.equal(r.facets.kind.reduce((n: number, v: any) => n + v.count, 0), 1);
  }
  const both = await ask(db, { q: LONG });
  assert.deepEqual([uids(both), both.total], [['long-one', 'long-two'], 2]);
  const none = await ask(db, { q: `${LONG} Three` });
  assert.deepEqual([none.items, none.total], [[], 0]);
}));

test('a long search still pages and combines with the other filters', async () => withDb(async ({ db }) => {
  const first = await ask(db, { q: LONG, limit: '1', offset: '0' }); const second = await ask(db, { q: LONG, limit: '1', offset: '1' });
  assert.deepEqual([first.total, second.total, ...uids(first), ...uids(second)], [2, 2, 'long-one', 'long-two']);
  const r = await ask(db, { q: LONG, vintage: '2022' });
  assert.deepEqual([uids(r), r.total], [['long-two'], 1]);
}));

test('a name is found with or without its accents, typed either way', async () => withDb(async ({ db }) => {
  const want = ['evora', 'evora-long-a', 'evora-long-b', 'evora-plain', 'evora-split'];
  for (const q of ['evora', 'Évora', 'ÉVORA', 'E\u0301vora', 'évora']) {
    const r = await ask(db, { q });
    assert.deepEqual([uids(r), r.total], [want, want.length], q);
  }
}));

test('a long accented name is compared whole, with and without its accents', async () => withDb(async ({ db }) => {
  for (const q of [`${ACCENT_LONG} Um`, 'sociedade sintetica de investimentos evora e regiao centro um']) {
    const r = await ask(db, { q });
    assert.deepEqual([uids(r), r.total], [['evora-long-a'], 1], q);
  }
}));

test('a fund found by several names appears once and says which kinds of name matched, never the name', async () => withDb(async ({ db }) => {
  const by = async (q: string) => Object.fromEntries((await ask(db, { q })).items.map((x: any) => [x.uid, x.matched_by]));
  const evora = await ask(db, { q: 'evora seed' });
  assert.deepEqual([evora.total, evora.items.length], [1, 1]);
  assert.deepEqual(await by('evora seed'), { evora: ['name', 'recorded_name'] });
  assert.deepEqual(await by('cedar quiet'), { known: ['recorded_name'] });
  assert.deepEqual(await by('Partners XVII'), { numbered: ['fund_number'] });
  assert.deepEqual(await by('plover'), { numbered: ['name'] });
  assert.deepEqual(await by('strasse'), { linked: ['organization'] });
  assert.deepEqual(await by(`${LONG} Uno SCSp`), { 'long-one': ['recorded_name'] });
  for (const q of ['cedar quiet', 'strasse', `${LONG} Uno SCSp`]) {
    assert.doesNotMatch(JSON.stringify(await ask(db, { q })), /Çedar|Cedar|Straße|Uno SCSp/, q);
  }
  assert.equal('matched_by' in (await ask(db, {})).items[0], false, 'nothing was typed, so nothing matched');
}));

test('a name only an admitted viewer may see finds the fund for that viewer alone', async () => withDb(async ({ db }) => {
  db.exec(`INSERT INTO research_company_directory(uid, name, website, source_url, source_name, source_license, as_of)
    VALUES ('co-w', 'Synthetic Co', 'https://co.example.test', 'https://source.example.test/r', 'Synthetic', 'Synthetic', '2026-01-01')`);
  db.exec(`INSERT INTO research_organization_record_links(organization_id, record_type, record_uid, origin, state, confirmed_at)
    VALUES (901, 'company', 'co-w', 'reviewed', 'confirmed', '2026-11-03 00:00:00')`);
  assert.equal((await ask(db, { q: 'strasse' })).total, 0);
  const seen = await ask(db, { q: 'strasse' }, viewerOf({ id: 1, role: 'admin', licences: ['admin'] } as any));
  assert.deepEqual([uids(seen), seen.items[0].matched_by], [['linked'], ['organization']]);
}));

test('a manager statement and a name kept under a fund’s former id find the fund, accents or not', async () => withDb(async ({ db }) => {
  const DB: any = d1Over(db);
  await DB.batch(observationStatements(DB, [{ fund_uid: 'known', fact: 'manager_name', wording: 'Åkerlund & Söner Förvaltning', source_name: LIST,
    source_record_ref: 'known-manager', imported_on: '2026-11-19', method: 'rule', source_url: 'https://list.example.test/row' } as any]).statements);
  db.exec(`INSERT INTO research_fund_directory_uid_moves(old_uid, new_uid, moved_on) VALUES ('wren-old', 'linked', '2026-11-18');
    INSERT INTO research_record_names(record_kind, record_uid, name_type, name, source_name) VALUES ('fund', 'wren-old', 'former', 'Gärdsmyg Fond', 'Synthetic register')`);
  const manager = await ask(db, { q: 'akerlund & soner' });
  assert.deepEqual([uids(manager), manager.total, manager.items[0].matched_by], [['known'], 1, ['manager']]);
  const moved = await ask(db, { q: 'gardsmyg' });
  assert.deepEqual([uids(moved), moved.total, moved.items[0].matched_by], [['linked'], 1, ['recorded_name']]);
}));

test('a wildcard is a letter, and a term that is only an accent finds nothing rather than everything', async () => withDb(async ({ db }) => {
  assert.deepEqual(uids(await ask(db, { q: 'fifty%heron_' })), ['percent']);
  assert.equal((await ask(db, { q: '\u0301' })).total, 0);
}));

test('a long term whose start fits more than the cap is refused with a code; at the cap it answers', async () => withDb(async ({ db, add }) => {
  const crowd = 'Synthetic Crowded Umbrella Programme for Many Vehicles';
  for (let i = 0; i < NAME_SEARCH_CAP; i += 1) add(`crowd-${i}`, `${crowd} ${String(i).padStart(4, '0')}`);
  const at = await ask(db, { q: `${crowd} 0007` });
  assert.deepEqual([uids(at), at.total], [['crowd-7'], 1]);
  add('crowd-last', `${crowd} last`);
  await assert.rejects(ask(db, { q: `${crowd} 0007` }), (e: any) => e instanceof DirectoryQueryError && e.field === 'q' && e.code === 'search_too_broad');
  // A short term is SQL's to answer however many it finds.
  assert.equal((await ask(db, { q: 'Synthetic Crowded' })).total, NAME_SEARCH_CAP + 1);

  db.prepare(`INSERT INTO users (id, role, name, email) VALUES (77, 'founder', 'Fin', 'fin@example.test')`).run();
  const token = await new SignJWT({ user_id: 77, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(SECRET));
  const app = new Hono(); app.route('/api/research', research as any);
  const get = (q: string) => app.request(`/api/research/fund-directory?q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${token}` } }, { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'production' } as any);
  const refused = await get(`${crowd} 0007`);
  const body: any = await refused.json();
  assert.deepEqual([refused.status, body.field, body.code, body.items], [400, 'q', 'search_too_broad', undefined]);
  assert.equal((await get('Synthetic Crowded')).status, 200);
}));

test('a name store that fails while it is read fails the search; it is never an empty answer', async () => withDb(async ({ db }) => {
  const inner: any = d1Over(db);
  const DB = { ...inner, batch: (l: any) => inner.batch(l), prepare: (sql: string) => { if (/GLOB/.test(sql) && /research_record_names/.test(sql)) throw new Error('down'); return inner.prepare(sql); } };
  await assert.rejects(listDirectory({ DB } as any, parseDirectoryQuery((k) => ({ q: 'evora' } as any)[k])), /down/);
}));

test('likeCut says when a pattern was cut, and what it kept', () => {
  assert.equal(likeCut('short'), null);
  assert.equal(likeCut('x'.repeat(48)), null);
  assert.equal(likeCut('x'.repeat(49)), 'x'.repeat(48));
  assert.equal(likeCut(`${'_'.repeat(24)}a`), '_'.repeat(24), 'an escaped character takes two bytes');
  assert.equal(likeCut('\\'.repeat(30)), '\\'.repeat(24));
  assert.equal(likeCut('漢'.repeat(17)), '漢'.repeat(16));
  assert.equal(likeNeedle('x'.repeat(60), 0), `%${'x'.repeat(48)}%`, 'existing callers get what they got');
});
