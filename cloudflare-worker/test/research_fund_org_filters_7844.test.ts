/**
 * D7844 (#7844) — the fund directory's organisation-type filter in the public read, a manager's statement answering
 * for its vehicles through a sourced 'manages' relationship, `q` over identity and organisation names, and the
 * manager's vehicle list read through that relationship. Scope B (S1, #9929): every caller reads as not admitted
 * unless a viewer is passed; #10112 passes it from the route.
 *
 * Real schema (`loadSchema`), statements through D7743's own writer. Every fund, organisation, company and source
 * here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_fund_org_filters_7844.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { OrgStoreUnavailableError } from '../src/services/researchFundOrgRole.ts';
import { viewerOf } from '../src/services/researchOrganizations.ts';
import { DirectoryQueryError, getFund, listDirectory, parseDirectoryQuery, type DirectoryRow } from '../src/services/researchFundDirectory.ts';
import { loadFundSources } from '../src/services/researchFundDirectory.ts';
import { vehicleHistory } from '../src/services/researchFundProfile.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const OPEN = 'Synthetic Larch Fund Index';
const DOWN = 'Synthetic Fen Fund Sheet';
const ADMITTED = viewerOf({ id: 1, role: 'admin', licences: ['admin'] } as any);

// uid, name, kind, list, hq, fund_size_cents (EUR)
const FUNDS: Array<[string, string, string, string, string | null, number | null]> = [
  ['larch-mgr', 'Larch Partners', 'manager', OPEN, 'Germany', null],      // org LM: fund_manager; manages LV1, LV2
  ['larch-i', 'Larch Fund I', 'vehicle', OPEN, 'Germany', 50e8],          // org LV1: fund_vehicle, no own stage
  ['larch-ii', 'Larch Fund II', 'vehicle', OPEN, 'France', 120e8],        // org LV2: fund_vehicle, own stage Series A
  ['twin-mgr', 'Twin Larch Partners', 'manager', OPEN, 'Germany', null],  // org TM: fund_manager, same manager_name text
  ['twin-i', 'Twin Larch Fund I', 'vehicle', OPEN, 'Germany', 30e8],      // org TV: managed by TM
  ['moss-mgr', 'Moss Capital', 'manager', OPEN, 'Spain', null],           // org MM: company-linked (served company)
  ['moss-i', 'Moss Fund I', 'vehicle', OPEN, 'Spain', 40e8],              // org MV: managed by MM
  ['gone-i', 'Gone Fund I', 'vehicle', OPEN, 'Italy', 20e8],              // org GV: relationship withdrawn
  ['past-i', 'Past Fund I', 'vehicle', OPEN, 'Italy', 25e8],              // org PV: manager PM states only a past stage
  ['past-mgr', 'Past Capital', 'manager', OPEN, 'Italy', null],           // org PM
  ['fen-i', 'Fen Fund I', 'vehicle', OPEN, 'Austria', 15e8],              // org FV: managed by FM, whose row is withheld
  ['plain-i', 'Plain Fund I', 'vehicle', OPEN, null, null],               // no organisation
  ['fen-mgr', 'Fen Capital', 'manager', DOWN, 'Austria', null],           // org FM: list not allowed
];
const SERVED = FUNDS.filter((f) => f[3] === OPEN).map((f) => f[0]).sort();

function fixture({ organisations = true } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const t of ['research_fund_observation_terms', 'research_fund_observations', 'research_fund_vehicle_facts', 'research_fund_directory_uid_moves',
    'research_fund_directory_reports', 'research_fund_directory', 'research_fund_sources', 'research_company_reviews', 'research_company_directory',
    'research_record_names', 'research_organization_relationships', 'research_organization_record_links', 'research_organization_roles',
    'research_organizations']) {
    db.exec(`DELETE FROM ${t}`);
  }
  db.exec(`INSERT INTO research_fund_sources (source_name,title,terms_status,evidence,verdict,verdict_reason,reviewed_on) VALUES
    ('${OPEN}','Larch','not found','x','cite only','x','2026-11-01'),
    ('${DOWN}','Fen','not found','x','not allowed','Terms forbid republication','2026-11-01')`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid,name,website,source_name,source_url,as_of,record_kind,hq,fund_size_cents,fund_size_currency)
    VALUES (?,?,'https://fund.example.test',?,'https://list.example.test','2026-11-01',?,?,?,?)`);
  for (const [uid, name, kind, list, hq, size] of FUNDS) ins.run(uid, name, list, kind, hq, size, size == null ? null : 'EUR');
  db.exec(`INSERT INTO research_company_directory(uid,name,website,source_url,source_name,source_license,as_of)
    VALUES ('co-moss','Moss Holdings','https://co.example.test','https://source.example.test/record','Synthetic publisher','Synthetic terms','2026-01-01')`);

  const org = db.prepare('INSERT INTO research_organizations (id, uid, name) VALUES (?, ?, ?)');
  const role = db.prepare(`INSERT INTO research_organization_roles (organization_id, role, source_name, stated_on) VALUES (?, ?, 'Synthetic register', '2026-01-15')`);
  const link = db.prepare(`INSERT INTO research_organization_record_links (organization_id, record_type, record_uid, origin, state, confirmed_at)
    VALUES (?, ?, ?, 'reviewed', 'confirmed', '2026-11-03 00:00:00')`);
  const orgs: Array<[number, string, string, string, string]> = [
    [1, 'org-lm', 'Larch Holdings Group', 'fund_manager', 'larch-mgr'], [2, 'org-lv1', 'Larch Fund I SCSp', 'fund_vehicle', 'larch-i'],
    [3, 'org-lv2', 'Larch Fund II SCSp', 'fund_vehicle', 'larch-ii'], [4, 'org-tm', 'Twin Larch Partners GmbH', 'fund_manager', 'twin-mgr'],
    [5, 'org-tv', 'Twin Larch Fund I KG', 'fund_vehicle', 'twin-i'], [6, 'org-mm', 'Moss Capital SL', 'fund_manager', 'moss-mgr'],
    [7, 'org-mv', 'Moss Fund I FCR', 'fund_vehicle', 'moss-i'], [8, 'org-gv', 'Gone Fund I', 'fund_vehicle', 'gone-i'],
    [9, 'org-pv', 'Past Fund I', 'fund_vehicle', 'past-i'], [10, 'org-pm', 'Past Capital SpA', 'fund_manager', 'past-mgr'],
    [11, 'org-fv', 'Fen Fund I', 'fund_vehicle', 'fen-i'], [12, 'org-fm', 'Fen Capital GmbH', 'fund_manager', 'fen-mgr'],
  ];
  for (const [id, uid, name, r, fund] of orgs) { org.run(id, uid, name); role.run(id, r); link.run(id, 'fund', fund); }
  link.run(6, 'company', 'co-moss');
  const rel = db.prepare(`INSERT INTO research_organization_relationships
    (subject_organization_id, relation, object_organization_id, source_url, source_locator, stated_on, state)
    VALUES (?, 'manages', ?, 'https://register.example.test/filing', 'Section 2', '2026-02-01', ?)`);
  for (const [m, v] of [[1, 2], [1, 3], [4, 5], [6, 7], [10, 9], [12, 11]]) rel.run(m, v, 'recorded');
  rel.run(1, 8, 'withdrawn');
  // Another relation between two visible organisations lends nothing: Twin Larch advises Larch Fund I.
  db.prepare(`INSERT INTO research_organization_relationships (subject_organization_id, relation, object_organization_id, source_url, source_locator, stated_on)
    VALUES (4, 'advises', 2, 'https://register.example.test/filing', 'Section 3', '2026-02-01')`).run();
  // Two managers named alike by a manager_name statement (D7167): the text match would join their lists.
  const fact = db.prepare(`INSERT INTO research_fund_vehicle_facts (fund_uid,field,value_text,source_name,imported_on) VALUES (?, 'manager_name', 'Larch Partners', ?, '2026-11-02')`);
  for (const uid of ['larch-i', 'larch-ii', 'twin-i']) fact.run(uid, OPEN);
  const name = db.prepare(`INSERT INTO research_record_names (record_kind, record_uid, name_type, name, source_name) VALUES ('fund', ?, ?, ?, 'Synthetic register')`);
  name.run('plain-i', 'alias', 'Quillwort Opportunities');
  name.run('plain-i', 'match_key', 'qwzx-secret-key');

  if (!organisations) {
    for (const t of ['research_organization_relationships', 'research_organization_record_links', 'research_organization_roles', 'research_organizations']) {
      db.exec(`DROP TABLE ${t}`);
    }
  }
  return { db, env: { ENVIRONMENT: 'production', DB: d1Over(db) } as any };
}

async function seeded(o: { organisations?: boolean } = {}) {
  const f = fixture(o);
  const S = (fund_uid: string, wording: string, extra: Partial<ObservationInput> = {}, source_name = OPEN) => ({
    fund_uid, fact: 'investment_stage', wording, source_name, source_record_ref: `${fund_uid}-stage-${wording}`,
    imported_on: '2026-11-19', method: 'rule', source_url: 'https://list.example.test/row', ...extra,
  }) as ObservationInput;
  const w = observationStatements(f.env.DB, [
    S('larch-mgr', 'Seed'), S('larch-ii', 'Series A'), S('twin-mgr', 'Series B'), S('moss-mgr', 'Seed'),
    S('past-mgr', 'Seed', { period_start: '2019-01-01', period_end: '2020-12-31' }), S('fen-mgr', 'Seed', {}, OPEN),
    S('larch-mgr', 'EUR 250k - 1m', { fact: 'initial_cheque' }),
  ]);
  await f.env.DB.batch(w.statements);
  return f;
}

const query = (o: Record<string, string>) => parseDirectoryQuery((k) => ({ limit: '100', ...o } as Record<string, string>)[k]);
const uids = (body: any) => body.items.map((i: any) => i.uid).sort();
const facetCounts = (list: any[]) => Object.fromEntries(list.map((v) => [v.value, v.count]));
const quiet = async <T>(fn: () => Promise<T>) => {
  const w = console.warn; console.warn = () => {};
  try { return await fn(); } finally { console.warn = w; }
};

test('org_type: exactly the rows whose visible organisation holds the role; an unknown role is a 400 naming them', async () => {
  const { env } = await seeded();
  assert.deepEqual(uids(await listDirectory(env, query({ org_type: 'fund_manager' }))), ['larch-mgr', 'past-mgr', 'twin-mgr'],
    'not admitted (no viewer): the company-linked Moss organisation is hidden; the withheld Fen row is not served');
  assert.deepEqual(uids(await listDirectory(env, query({ org_type: 'fund_manager' }), ADMITTED)), ['larch-mgr', 'moss-mgr', 'past-mgr', 'twin-mgr']);
  assert.deepEqual(uids(await listDirectory(env, query({ org_type: 'none' }))), ['moss-mgr', 'plain-i'], 'a hidden organisation answers as none');
  try { query({ org_type: 'fund' }); assert.fail('400 expected'); } catch (e: any) {
    assert.ok(e instanceof DirectoryQueryError);
    assert.equal(e.field, 'org_type');
    assert.match(e.reason, /^org_type must be one of operating_company, .*fund_manager, fund_vehicle, .*, none$/);
  }
});

test('each org_type facet count is the total picking it returns, and none, the roles and no_role cover the served total', async () => {
  const { env } = await seeded();
  for (const viewer of [undefined, ADMITTED]) {
    const whole = await listDirectory(env, query({}), viewer);
    assert.equal(whole.total, SERVED.length);
    for (const v of whole.facets.org_type!) {
      assert.equal((await listDirectory(env, query({ org_type: v.value }), viewer)).total, v.count, `${v.value} (${viewer ? 'admitted' : 'not admitted'})`);
    }
    const c = facetCounts(whole.facets.org_type!);
    // One role per organisation here, so the roles, none and no_role sum to the served total.
    assert.equal(Object.values(c).reduce((a: number, b: any) => a + b, 0) + whole.facets_unmapped.org_type!, SERVED.length);
    assert.equal(c.none, viewer ? 1 : 2);
    // The facet leaves its own filter out: asking a role does not narrow the role counts.
    assert.deepEqual((await listDirectory(env, query({ org_type: 'fund_vehicle' }), viewer)).facets.org_type, whole.facets.org_type);
  }
});

test('org_type combines with stage, invests_in, cheque, hq_country, focus, size and kind, and pages within the filtered set', async () => {
  const { env } = await seeded();
  const base = await listDirectory(env, query({ org_type: 'fund_vehicle' }));
  // Moss Fund I's own organisation has no company link, so it is visible though its manager's is not.
  assert.deepEqual(uids(base), ['fen-i', 'gone-i', 'larch-i', 'larch-ii', 'moss-i', 'past-i', 'twin-i']);
  for (const [k, v] of [['stage', 'seed'], ['invests_in', 'none'], ['cheque', 'none'], ['hq_country', 'DE'], ['focus', 'none'],
    ['size_band', 'none'], ['kind', 'vehicle']] as const) {
    const alone = uids(await listDirectory(env, query({ [k]: v })));
    const both = uids(await listDirectory(env, query({ [k]: v, org_type: 'fund_vehicle' })));
    assert.deepEqual(both, alone.filter((u: string) => uids(base).includes(u)), `${k}=${v}`);
  }
  // Paging: two pages of four partition the filtered rows, with the same total on each.
  const p1 = await listDirectory(env, query({ org_type: 'fund_vehicle', limit: '4', offset: '0' }));
  const p2 = await listDirectory(env, query({ org_type: 'fund_vehicle', limit: '4', offset: '4' }));
  assert.deepEqual([p1.total, p2.total, p1.items.length, p2.items.length], [7, 7, 4, 3]);
  assert.deepEqual([...uids(p1), ...uids(p2)].sort(), uids(base));
});

test('a vehicle matches its manager\'s served current statement only through a recorded, sourced, visible manages relationship', async () => {
  const { env } = await seeded();
  const seed = await listDirectory(env, query({ stage: 'seed' }));
  // larch-i: no stage of its own, its manager's Seed. gone-i: withdrawn relationship. past-i: the manager's stage is
  // past. fen-i: its manager's row is withheld. twin-i: its manager states Series B. moss-i: its manager is hidden.
  assert.deepEqual(uids(seed), ['larch-i', 'larch-ii', 'larch-mgr', 'moss-mgr']);
  assert.deepEqual(uids(await listDirectory(env, query({ stage: 'seed' }), ADMITTED)), ['larch-i', 'larch-ii', 'larch-mgr', 'moss-i', 'moss-mgr']);
  const i = seed.items.find((x: any) => x.uid === 'larch-i');
  assert.deepEqual(i.mandate.stage.terms, ['seed']);
  assert.deepEqual(i.mandate.stage.statements.map((s: any) => [s.wording, s.stated_for, s.manager_uid]), [['Seed', 'manager', 'larch-mgr']]);
  const ii = seed.items.find((x: any) => x.uid === 'larch-ii');
  assert.deepEqual(ii.mandate.stage.statements.map((s: any) => [s.wording, s.stated_for ?? 'own']).sort(), [['Seed', 'manager'], ['Series A', 'own']]);
  const own = seed.items.find((x: any) => x.uid === 'larch-mgr');
  assert.equal(own.mandate.stage.statements[0].stated_for, undefined, 'a row\'s own statement carries no new key');
  // Counted once per term whether own or the manager's: each stage facet count is the total picking it returns.
  const whole = await listDirectory(env, query({}));
  for (const v of whole.facets.stage) {
    assert.equal((await listDirectory(env, query({ stage: v.value }))).total, v.count, v.value);
  }
  assert.equal(facetCounts(whole.facets.stage).seed, 4);
  assert.equal(facetCounts(whole.facets.stage).series_a, 1);
  assert.deepEqual(uids(await listDirectory(env, query({ stage: 'series_b' }))), ['twin-i', 'twin-mgr'], 'an advises relationship lends nothing');
  // The cheque: the manager's comparable range answers for both vehicles, in the filter and in its facet alike.
  const cheque = await listDirectory(env, query({ cheque: '500000', cheque_currency: 'EUR' }));
  assert.deepEqual(uids(cheque), ['larch-i', 'larch-ii', 'larch-mgr']);
  assert.deepEqual(whole.facets.cheque!.currencies.map((c: any) => [c.currency, c.count]), [['EUR', 3]]);
  assert.equal(whole.facets.cheque!.none, SERVED.length - 3);
  assert.match(whole.mandate_basis, /manages relationship/);
});

test('with no relationship row nothing changes: the manager\'s statement does not make its vehicle match', async () => {
  const f = await seeded();
  f.db.exec(`DELETE FROM research_organization_relationships`);
  const seed = await listDirectory(f.env, query({ stage: 'seed' }));
  assert.deepEqual(uids(seed), ['larch-mgr', 'moss-mgr']);
  assert.ok(!JSON.stringify(seed.items).includes('stated_for'));
});

test('q finds a row by an alias, by a match key and by a visible organisation\'s name; no match key is ever returned', async () => {
  const { env } = await seeded();
  assert.deepEqual(uids(await listDirectory(env, query({ q: 'Quillwort' }))), ['plain-i']);
  const byKey = await listDirectory(env, query({ q: 'qwzx-secret' }));
  assert.deepEqual(uids(byKey), ['plain-i']);
  assert.ok(!JSON.stringify(byKey).includes('qwzx'), 'the match key matched and is not in the answer');
  assert.deepEqual(uids(await listDirectory(env, query({ q: 'Holdings Group' }))), ['larch-mgr']);
  assert.deepEqual(uids(await listDirectory(env, query({ q: 'Moss Capital SL' }))), [], 'a hidden organisation\'s name matches nothing');
  assert.deepEqual(uids(await listDirectory(env, query({ q: 'Moss Capital SL' }), ADMITTED)), ['moss-mgr']);
  assert.deepEqual(uids(await listDirectory(env, query({ q: 'Larch Fund II' }))), ['larch-ii'], 'the row name still matches');
});

test('no answer carries a fit figure or a ranking by fit', async () => {
  const { env } = await seeded();
  const text = JSON.stringify(await listDirectory(env, query({ org_type: 'fund_vehicle', stage: 'seed' }), ADMITTED));
  assert.doesNotMatch(text, /"fit[a-z_]*"\s*:/i);
});

test('the manager\'s vehicle list is read through the relationship: a same-named manager shares nothing, none is Not recorded', async () => {
  const { env } = await seeded();
  const reviews = await loadFundSources(env);
  const row = async (uid: string) => (await env.DB.prepare('SELECT * FROM research_fund_directory WHERE uid = ?').bind(uid).first()) as DirectoryRow;
  const manager = { status: 'recorded', value: 'Larch Partners' } as any;
  const h = await vehicleHistory(env, await row('larch-i'), manager, reviews);
  assert.deepEqual((h.vehicles as any[]).map((v) => [v.uid, v.current]).sort(), [['larch-i', true], ['larch-ii', false]],
    'not twin-i, whose manager is named alike');
  assert.equal(h.vehicles_status, 'ok');
  const m = await vehicleHistory(env, await row('larch-mgr'), { status: 'not_recorded' } as any, reviews);
  assert.deepEqual((m.vehicles as any[]).map((v) => v.uid).sort(), ['larch-i', 'larch-ii'], 'a manager row lists its vehicles');
  const lone = await vehicleHistory(env, await row('plain-i'), manager, reviews);
  assert.deepEqual([lone.vehicles_status, lone.vehicles, lone.vehicles_reason],
    ['not_recorded', [], 'No source names the manager of this vehicle, so its other vehicles cannot be listed.']);
  const hidden = await vehicleHistory(env, await row('moss-i'), manager, reviews);
  assert.equal(hidden.vehicles_status, 'not_recorded', 'a hidden manager lends no list to a viewer who is not admitted');
  assert.deepEqual(((await vehicleHistory(env, await row('moss-i'), manager, reviews, ADMITTED)).vehicles as any[]).map((v) => v.uid), ['moss-i']);
  // The fund read keeps history's keys.
  const fund = await getFund(env, 'larch-i');
  assert.deepEqual(Object.keys(fund!.history!).sort(), ['manager', 'observations', 'observations_status', 'unlabelled_reports', 'vehicles', 'vehicles_status']);
});

test('with the organisation tables absent the list and the mandate filters answer as before, and org_type is refused', async () => {
  const { env } = await seeded({ organisations: false });
  await assert.rejects(quiet(() => listDirectory(env, query({ org_type: 'fund_manager' }))), OrgStoreUnavailableError);
  const whole = await quiet(() => listDirectory(env, query({})));
  assert.deepEqual([whole.total, whole.org_status, whole.org_type, whole.facets.org_type, whole.facets_unmapped.org_type], [SERVED.length, 'unavailable', null, null, null]);
  assert.deepEqual(uids(await quiet(() => listDirectory(env, query({ stage: 'seed' })))), ['larch-mgr', 'moss-mgr'], 'no manager answers for a vehicle');
  assert.deepEqual(uids(await quiet(() => listDirectory(env, query({ q: 'Quillwort' })))), ['plain-i'], 'identity names still match');
  // The history answers as before D7844: the manager-name match.
  const reviews = await loadFundSources(env);
  const row = (await env.DB.prepare('SELECT * FROM research_fund_directory WHERE uid = ?').bind('larch-i').first()) as DirectoryRow;
  const h = await quiet(() => vehicleHistory(env, row, { status: 'recorded', value: 'Larch Partners' } as any, reviews));
  assert.deepEqual((h.vehicles as any[]).map((v) => v.uid).sort(), ['larch-i', 'larch-ii', 'twin-i']);
});
