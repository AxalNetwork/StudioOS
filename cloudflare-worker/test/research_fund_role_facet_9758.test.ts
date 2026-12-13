/**
 * D9758 (#9758, part of #7844) — the fund directory's organisation-role filter
 * (`org_type`) and facet for a supplied viewer over the filtered fund-row
 * selection (services/researchFundOrgRole.ts).
 *
 * Real schema (`loadSchema`: the baseline and every migration, so D7826's
 * organisation tables, D7819's company rows, D597's sources, D7166's uid
 * moves and D7743's statements); statements through D7743's own writer.
 * Every fund, company, organisation and source here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_fund_role_facet_9758.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  ORG_NONE_LABEL, OrgStoreUnavailableError, orgTypeCondition, orgTypeFacet, orgTypeRead, parseOrgTypeQuery,
  type OrgType, type OrgViewer,
} from '../src/services/researchFundOrgRole.ts';
import { ORGANIZATION_ROLES, organizationOfRecord, readOrganization, viewerOf } from '../src/services/researchOrganizations.ts';
import { DirectoryQueryError, SERVED_FUNDS, listDirectory, parseDirectoryQuery } from '../src/services/researchFundDirectory.ts';
import { mandateConditions, termFacet } from '../src/services/researchFundMandate.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const OPEN = 'Synthetic Wren Fund Index';
const DOWN = 'Synthetic Tarn Fund Sheet';

/** Two differently entitled readers (D7178): the Companies rule admits one and not the other. */
const ADMITTED_USER = { id: 1, role: 'admin', licences: ['admin'] } as any;
const WITHHELD_USER = { id: 2, role: 'investor', licences: ['investor'] } as any;
const ADMITTED: OrgViewer = viewerOf(ADMITTED_USER);
const WITHHELD: OrgViewer = viewerOf(WITHHELD_USER);

// uid, name, kind, list
const FUNDS: Array<[string, string, string, string]> = [
  ['wren-mgr', 'Wren Partners', 'manager', OPEN],          // org A: fund_manager + venture_capital, fund link only
  ['wren-i', 'Wren Fund I', 'vehicle', OPEN],              // org V: fund_vehicle
  ['corvid-mgr', 'Corvid Ventures', 'manager', OPEN],      // org C: fund_manager + corporate_venture, served company link
  ['heron-mgr', 'Heron Capital', 'manager', OPEN],         // org W: fund_manager, company link to a withdrawn company
  ['kite-lab', 'Kite Lab', 'accelerator', OPEN],           // org N: no role recorded
  ['wren-ii', 'Wren Fund II', 'vehicle', OPEN],            // org VB: linked under a uid that has since moved here
  ['plover', 'Plover Fund', 'vehicle', OPEN],              // org P: a proposed link only
  ['snipe', 'Snipe Fund', 'vehicle', OPEN],                // org X: a withdrawn link only
  ['dunlin', 'Dunlin Fund', 'vehicle', OPEN],              // no organisation
  ['tarn-mgr', 'Tarn Capital', 'manager', DOWN],           // org D: fund_manager, but its list is withheld
];
const SERVED = FUNDS.filter((f) => f[3] === OPEN).map((f) => f[0]).sort();

function fixture({ organisations = true } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  // The migrations seed real lists; this test starts from invented rows only.
  for (const t of ['research_fund_observation_terms', 'research_fund_observations', 'research_fund_vehicle_facts', 'research_fund_directory_uid_moves',
    'research_fund_directory', 'research_fund_sources', 'research_company_reviews', 'research_company_directory',
    'research_organization_relationships', 'research_organization_record_links', 'research_organization_roles', 'research_organizations']) {
    db.exec(`DELETE FROM ${t}`);
  }
  db.exec(`INSERT INTO research_fund_sources (source_name,title,terms_status,evidence,verdict,verdict_reason,reviewed_on) VALUES
    ('${OPEN}','Wren','not found','x','cite only','x','2026-11-01'),
    ('${DOWN}','Tarn','not found','x','not allowed','Terms forbid republication','2026-11-01')`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid,name,website,source_name,source_url,as_of,record_kind)
    VALUES (?,?,'https://fund.example.test',?,'https://list.example.test','2026-11-01',?)`);
  for (const [uid, name, kind, list] of FUNDS) ins.run(uid, name, list, kind);
  db.exec(`INSERT INTO research_fund_directory_uid_moves (old_uid,new_uid,moved_on) VALUES ('wren-ii-old','wren-ii','2026-11-02')`);
  const co = db.prepare(`INSERT INTO research_company_directory(uid,name,website,source_url,source_name,source_license,as_of)
    VALUES (?,?,'https://co.example.test','https://source.example.test/record','Synthetic publisher','Synthetic terms','2026-01-01')`);
  co.run('co-corvid', 'Corvid Holdings');
  co.run('co-heron', 'Heron Holdings');
  db.exec(`INSERT INTO research_company_reviews(uid,status,reason_code,reviewer,reviewed_on)
    VALUES ('co-heron','withdrawn','source_withdrawn',9,'2026-02-01 00:00:00')`);

  const org = db.prepare('INSERT INTO research_organizations (id, uid, name) VALUES (?, ?, ?)');
  const role = db.prepare(`INSERT INTO research_organization_roles (organization_id, role, source_name, stated_on) VALUES (?, ?, 'Synthetic register', '2026-01-15')`);
  const link = db.prepare(`INSERT INTO research_organization_record_links (organization_id, record_type, record_uid, origin, state, confirmed_at)
    VALUES (?, ?, ?, 'reviewed', ?, ?)`);
  const confirmed = (id: number, type: string, uid: string) => link.run(id, type, uid, 'confirmed', '2026-11-03 00:00:00');
  const orgs: Array<[number, string, string[]]> = [
    [1, 'org-a', ['fund_manager', 'venture_capital']], [2, 'org-v', ['fund_vehicle']],
    [3, 'org-c', ['fund_manager', 'corporate_venture']], [4, 'org-w', ['fund_manager']], [5, 'org-n', []],
    [6, 'org-vb', ['fund_vehicle']], [7, 'org-p', ['fund_manager']], [8, 'org-x', ['fund_vehicle']], [9, 'org-d', ['fund_manager']],
  ];
  for (const [id, uid, roles] of orgs) { org.run(id, uid, `Organisation ${uid}`); for (const r of roles) role.run(id, r); }
  confirmed(1, 'fund', 'wren-mgr');
  confirmed(2, 'fund', 'wren-i');
  confirmed(3, 'fund', 'corvid-mgr'); confirmed(3, 'company', 'co-corvid');
  confirmed(4, 'fund', 'heron-mgr'); confirmed(4, 'company', 'co-heron');
  confirmed(5, 'fund', 'kite-lab');
  confirmed(6, 'fund', 'wren-ii-old');
  link.run(7, 'fund', 'plover', 'proposed', null);
  link.run(8, 'fund', 'snipe', 'withdrawn', null);
  confirmed(9, 'fund', 'tarn-mgr');

  if (!organisations) {
    for (const t of ['research_organization_relationships', 'research_organization_record_links', 'research_organization_roles', 'research_organizations']) {
      db.exec(`DROP TABLE ${t}`);
    }
  }
  const env = { ENVIRONMENT: 'production', DB: d1Over(db) } as any;
  return { db, env };
}

async function seeded(o: { organisations?: boolean } = {}) {
  const f = fixture(o);
  const S = (fund_uid: string, wording: string) => ({
    fund_uid, fact: 'investment_stage', wording, source_name: OPEN, source_record_ref: `${fund_uid}-stage`,
    imported_on: '2026-11-19', method: 'rule', source_url: 'https://list.example.test/row',
  }) as ObservationInput;
  const w = observationStatements(f.env.DB, [S('wren-mgr', 'Seed'), S('wren-i', 'Seed'), S('corvid-mgr', 'Seed'), S('heron-mgr', 'Seed'), S('dunlin', 'Series A')]);
  await f.env.DB.batch(w.statements);
  return f;
}

/** The served rows with `extra` conditions (every filter but org_type), as the directory's `matchesFor` builds it. */
const selection = (where: string[] = [], binds: unknown[] = []) =>
  ({ sql: `SELECT uid FROM ${SERVED_FUNDS} AS f ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, binds });
const ALL = selection();

async function matched(db: DatabaseSync, sel: { sql: string; binds: unknown[] }, viewer: OrgViewer | null | undefined, orgType: OrgType) {
  const c = orgTypeCondition(viewer, orgType);
  return (db.prepare(`SELECT uid FROM (${sel.sql}) WHERE ${c.sql} ORDER BY uid`).all(...(sel.binds as any[]), ...(c.binds as any[])) as any[]).map((r) => r.uid);
}
const counts = (facet: any) => Object.fromEntries(facet.values.map((v: any) => [v.value, v.count]));
const quiet = async <T>(fn: () => Promise<T>) => {
  const w = console.warn; console.warn = () => {};
  try { return await fn(); } finally { console.warn = w; }
};

test('org_type: one role of D7826\'s closed set or none; an unknown value is the directory\'s 400 naming every allowed value', () => {
  const fail = (field: string, reason: string) => new DirectoryQueryError(field, reason);
  const parse = (v?: string) => parseOrgTypeQuery((k) => (k === 'org_type' ? v : undefined), fail);
  assert.equal(parse(), null);
  assert.equal(parse('  '), null);
  assert.equal(parse('Fund_Manager'), 'fund_manager');
  assert.equal(parse('none'), 'none');
  for (const r of ORGANIZATION_ROLES) assert.equal(parse(r), r);
  for (const bad of ['fund manager', 'manager', 'adviser', 'fund_manager,other', "x' OR 1=1"]) {
    assert.throws(() => parse(bad), (e: any) => {
      assert.ok(e instanceof DirectoryQueryError);
      assert.equal(e.field, 'org_type');
      assert.equal(e.reason, `org_type must be one of ${ORGANIZATION_ROLES.join(', ')}, none`);
      return true;
    }, bad);
  }
});

test('facet per reader: a hidden organisation matches nothing and counts under none; each count is what picking it returns', async () => {
  const { db, env } = fixture();
  const withheld = await orgTypeFacet(env, WITHHELD, ALL);
  const admitted = await orgTypeFacet(env, ADMITTED, ALL);
  assert.equal(withheld.status, 'ok');
  assert.equal(admitted.status, 'ok');
  // Not admitted: org C (served company link) and org W (withdrawn company) are hidden; P and X are not confirmed;
  // the withheld list's row is outside the selection; the moved link follows its uid.
  assert.deepEqual(counts(withheld), { fund_manager: 1, fund_vehicle: 2, venture_capital: 1, none: 5 });
  assert.equal(withheld.no_role, 1);
  // Admitted: org C is shown (its company is served); org W stays hidden (its company is withdrawn).
  assert.deepEqual(counts(admitted), { fund_manager: 2, fund_vehicle: 2, venture_capital: 1, corporate_venture: 1, none: 4 });
  assert.equal(admitted.no_role, 1);
  assert.deepEqual(withheld.values!.map((v) => v.value), ['fund_manager', 'fund_vehicle', 'venture_capital', 'none'], 'roles in D7826 order, none last');
  assert.equal(withheld.values!.at(-1)!.label, ORG_NONE_LABEL);

  assert.deepEqual(await matched(db, ALL, WITHHELD, 'fund_manager'), ['wren-mgr']);
  assert.deepEqual(await matched(db, ALL, ADMITTED, 'fund_manager'), ['corvid-mgr', 'wren-mgr']);
  assert.deepEqual(await matched(db, ALL, WITHHELD, 'corporate_venture'), []);
  assert.deepEqual(await matched(db, ALL, ADMITTED, 'corporate_venture'), ['corvid-mgr']);
  assert.deepEqual(await matched(db, ALL, WITHHELD, 'fund_vehicle'), ['wren-i', 'wren-ii']);
  assert.deepEqual(await matched(db, ALL, WITHHELD, 'none'), ['corvid-mgr', 'dunlin', 'heron-mgr', 'plover', 'snipe']);
  assert.deepEqual(await matched(db, ALL, ADMITTED, 'none'), ['dunlin', 'heron-mgr', 'plover', 'snipe']);
  assert.ok(!(await matched(db, ALL, ADMITTED, 'fund_manager')).includes('tarn-mgr'), 'a withheld list\'s row never matches');

  for (const [viewer, facet] of [[WITHHELD, withheld], [ADMITTED, admitted]] as const) {
    for (const v of facet.values!) assert.equal((await matched(db, ALL, viewer, v.value)).length, v.count, `${viewer.admitted} ${v.value}`);
    for (const r of ORGANIZATION_ROLES) {
      if (!facet.values!.some((v) => v.value === r)) assert.equal((await matched(db, ALL, viewer, r)).length, 0, `${viewer.admitted} ${r}`);
    }
    // A row is in none, under a role, or linked with no role recorded: never two of them, never none of them.
    const none = new Set(await matched(db, ALL, viewer, 'none'));
    const roled = new Set((await Promise.all(ORGANIZATION_ROLES.map((r) => matched(db, ALL, viewer, r)))).flat());
    assert.equal(none.size + roled.size + facet.no_role!, SERVED.length);
    for (const u of none) assert.ok(!roled.has(u));
  }
});

test('the access decision is D7826\'s: a row\'s roles are visible exactly when organizationOfRecord shows its organisation', async () => {
  const { db, env } = fixture();
  for (const [user, viewer] of [[ADMITTED_USER, ADMITTED], [WITHHELD_USER, WITHHELD]] as const) {
    const roled = new Set((await Promise.all(ORGANIZATION_ROLES.map((r) => matched(db, ALL, viewer, r)))).flat());
    for (const uid of SERVED) {
      // The record read looks a link up by the row's current uid, so it misses a link stored under a uid that moved
      // later (wren-ii-old); D7826 has the organisation read follow the move one hop, so that row is held to it.
      const org = uid === 'wren-ii'
        ? await readOrganization(env, user, 'org-vb').then((o) => (o?.records.some((r: any) => r.uid === uid) ? o : null))
        : await organizationOfRecord(env, user, 'fund', uid);
      const expected = org ? org.roles.map((r: any) => r.role).sort() : [];
      const got = (await Promise.all(ORGANIZATION_ROLES.map(async (r) => ((await matched(db, ALL, viewer, r)).includes(uid) ? [r] : [])))).flat().sort();
      assert.deepEqual(got, expected, `${user.role} ${uid}`);
      assert.equal((await matched(db, ALL, viewer, 'none')).includes(uid), org == null, `${user.role} ${uid} none`);
      if (org == null) assert.ok(!roled.has(uid));
    }
  }
});

test('no viewer, or anything but admitted === true, reads as the withheld reader: no default grants broader access', async () => {
  const { db, env } = fixture();
  const withheld = await orgTypeFacet(env, WITHHELD, ALL);
  for (const v of [undefined, null, {}, { admitted: 'true' }, { admitted: 1 }] as any[]) {
    assert.deepEqual(await orgTypeFacet(env, v, ALL), withheld, JSON.stringify(v));
    assert.deepEqual(await matched(db, ALL, v, 'corporate_venture'), [], JSON.stringify(v));
  }
});

test('counts apply every other fund filter and leave org_type\'s own out; org_type applies to the other facets', async () => {
  const { db, env } = await seeded();
  // stage=seed and kind=manager, built from D7749's clause and the kind column as the directory builds them.
  const m = mandateConditions({ stage: 'seed' }, null);
  const sel = selection([...m.where, `record_kind = ?`], [...m.binds, 'manager']);
  const read = await orgTypeRead(env, ADMITTED, 'fund_manager', sel);
  assert.equal(read.facet.status, 'ok');
  assert.deepEqual(counts(read.facet), { fund_manager: 2, venture_capital: 1, corporate_venture: 1, none: 1 },
    'the vehicles and unstaged rows are filtered out; the own filter does not narrow the facet to fund_manager');
  for (const v of read.facet.values!) assert.equal((await matched(db, sel, ADMITTED, v.value)).length, v.count, v.value);
  assert.deepEqual(await matched(db, sel, ADMITTED, 'fund_manager'), ['corvid-mgr', 'wren-mgr']);

  // The stage facet with org_type applied (its own stage filter left out): only the fund_manager rows count.
  const c = read.condition!;
  const stage = await termFacet(env, 'stage', selection([c.sql], c.binds).sql, c.binds, new Map());
  assert.deepEqual(stage.values.map((v) => [v.value, v.count]), [['seed', 2], ['none', 0]]);
  const stageWithheld = await termFacet(env, 'stage', selection([orgTypeCondition(WITHHELD, 'fund_manager').sql], ['fund_manager']).sql, ['fund_manager'], new Map());
  assert.deepEqual(stageWithheld.values.map((v) => [v.value, v.count]), [['seed', 1], ['none', 0]], 'a hidden organisation adds no row to another facet');
  const stageNone = await termFacet(env, 'stage', selection([orgTypeCondition(WITHHELD, 'none').sql]).sql, [], new Map());
  assert.deepEqual(stageNone.values.map((v) => [v.value, v.count]), [['seed', 2], ['series_a', 1], ['none', 2]]);
});

test('an absent organisation store is unavailable, never zeros, and org_type is refused; an empty store is unlinked rows', async () => {
  const absent = fixture({ organisations: false });
  for (const viewer of [ADMITTED, WITHHELD]) {
    const facet = await quiet(() => orgTypeFacet(absent.env, viewer, ALL));
    assert.deepEqual(facet, { status: 'unavailable', reason: 'Unavailable: the organisation store could not be read', values: null, no_role: null });
    for (const t of ['fund_manager', 'none'] as const) {
      await assert.rejects(quiet(() => orgTypeRead(absent.env, viewer, t, ALL)), (e: any) => e instanceof OrgStoreUnavailableError);
    }
    const unasked = await quiet(() => orgTypeRead(absent.env, viewer, null, ALL));
    assert.equal(unasked.facet.status, 'unavailable');
    assert.equal(unasked.condition, null);
  }

  // Present but empty: readable, every served row is unlinked.
  const empty = fixture();
  empty.db.exec('DELETE FROM research_organization_roles; DELETE FROM research_organization_record_links;');
  const facet = await orgTypeFacet(empty.env, ADMITTED, ALL);
  assert.deepEqual(facet, { status: 'ok', values: [{ value: 'none', label: ORG_NONE_LABEL, count: SERVED.length }], no_role: 0 });
  const read = await orgTypeRead(empty.env, ADMITTED, 'fund_manager', ALL);
  assert.deepEqual(await matched(empty.db, ALL, ADMITTED, 'fund_manager'), []);
  assert.ok(read.condition);
});

test('D7844 wires it in: listDirectory parses and applies org_type, not admitted unless a viewer is passed, and refuses it with no store', async () => {
  // Was "the public directory is unchanged" (D9758, before its parent #7844 wired the filter in).
  const { env } = await seeded();
  const q = parseDirectoryQuery((k) => ({ org_type: 'fund_manager', limit: '100' } as Record<string, string>)[k]);
  assert.equal(q.org_type, 'fund_manager');
  const body = await listDirectory(env, q);
  assert.deepEqual(body.items.map((i: any) => i.uid).sort(), await matched((await seeded()).db, ALL, undefined, 'fund_manager'));
  assert.deepEqual(body.items.map((i: any) => i.uid).sort(), ['wren-mgr'], 'company-linked organisations stay hidden without a viewer');
  assert.deepEqual((await listDirectory(env, q, ADMITTED)).items.map((i: any) => i.uid).sort(), ['corvid-mgr', 'wren-mgr']);
  const none = await seeded({ organisations: false });
  await assert.rejects(quiet(() => listDirectory(none.env, q)), OrgStoreUnavailableError);
  const plain = await quiet(() => listDirectory(none.env, parseDirectoryQuery((k) => ({ limit: '100' } as Record<string, string>)[k])));
  assert.equal(plain.total, SERVED.length, 'with no store the list answers as before');
  assert.deepEqual([plain.org_status, plain.facets.org_type], ['unavailable', null]);
});
