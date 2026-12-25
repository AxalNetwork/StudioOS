/**
 * D10646 part 2 (#10646) — dated provider terms and eligibility, through the shipped routes on the shipped tables.
 *
 * Every offer, venture and figure here is synthetic. What must hold: terms nobody verified never pass for verified;
 * a fact nobody recorded is neither a pass nor a failure; one venture claims once, however its members race; a claim
 * keeps the version it was made under; and a listing with no terms at all behaves as it did before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN, FOUNDER, FOUNDER_B, FREE_FOUNDER, PARTNER, TODAY, addPerk, balance, claims, day, grant, harness,
} from './_perks_harness.ts';
import { usageEndsOn } from '../src/services/perkTerms.ts';
import { livePerks } from '../src/services/programCatalogue.ts';

const FULL = {
  regions: ['europe', 'uk_ireland'], plans: ['growth', 'studio'], stages: ['pre_seed', 'seed'],
  exclusions: ['An existing paid account with the provider'], usage_window_days: 365, cap_cents: 200_000,
  source_url: 'https://provider.example/startups/terms', source_checked_on: TODAY, valid_until: day(90),
};
const VENTURE = 100, OTHER_VENTURE = 101, FOREIGN = 200;

/** FOUNDER and FOUNDER_B run VENTURE together; FOREIGN is FREE_FOUNDER's. */
function setup() {
  const h = harness();
  h.db.exec(`ALTER TABLE users ADD COLUMN founder_id INTEGER;
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER, company_id INTEGER, deleted_at TEXT);
    CREATE TABLE company_profiles (id INTEGER PRIMARY KEY, stage TEXT, region_codes TEXT, international_presence TEXT);
    UPDATE users SET founder_id = id + 500 WHERE role = 'founder';
    INSERT INTO company_profiles (id, stage, region_codes) VALUES (1, 'seed', '["europe"]'), (2, 'seed', '["europe"]');
    INSERT INTO projects (id, founder_id, company_id) VALUES (${VENTURE}, ${FOUNDER + 500}, 1), (${OTHER_VENTURE}, ${FOUNDER + 500}, 1),
      (${FOREIGN}, ${FREE_FOUNDER + 500}, 2);
    CREATE TABLE project_members (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER, role TEXT NOT NULL DEFAULT 'advisor',
      status TEXT NOT NULL DEFAULT 'pending', email TEXT, invited_by INTEGER, created_at TEXT, updated_at TEXT);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (${VENTURE}, ${FOUNDER_B}, 'co_founder', 'accepted');`);
  addPerk(h.db, 'tools', { value_cents: 250_000 });
  const record = (terms: any = FULL, uid = 'tools') => h.call('POST', `/admin/${uid}/terms`, ADMIN, terms);
  const verify = (t: any, revision = t.revision) => h.call('POST', `/admin/terms/${t.uid}/verify`, ADMIN, { expected_revision: revision });
  const publish = async (terms: any = FULL, uid = 'tools') => {
    const r = await record(terms, uid);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const v = await verify(r.body.terms);
    assert.equal(v.status, 200, JSON.stringify(v.body));
    return r.body.terms;
  };
  const claim = (who = FOUNDER, body: any = { project_id: VENTURE, exclusions_confirmed: true }) => h.call('POST', '/tools/claim', who, body);
  const check = (q: string, who = FOUNDER) => h.call('GET', `/tools/eligibility?${q}`, who);
  return { ...h, record, verify, publish, claim, check };
}
/** What one claim's figures read, beside where its value comes from. */
const figuresOf = async (h: ReturnType<typeof setup>, who = FOUNDER) => {
  const [x] = (await h.call('GET', '/mine/value', who)).body.items;
  return [x.nominal.cents, x.eligible.cents, x.value_basis];
};
const revisionOf = (db: any, uid: string) => db.prepare('SELECT updated_at FROM perks WHERE uid = ?').get(uid).updated_at;
const result = (body: any, key: string) => body.items.find((i: any) => i.key === key).result;

test('a listing with no terms is listed, claimed, approved and featured as before', async () => {
  const h = setup();
  const list = await h.call('GET', '/', FOUNDER);
  assert.deepEqual(list.body.items.map((p: any) => [p.uid, p.has_verified_terms, p.claimable]), [['tools', false, true]]);
  const got = await h.call('POST', '/tools/claim', FOUNDER);
  assert.equal(got.status, 201);
  assert.deepEqual([got.body.project_id, got.body.terms_version, got.body.usage_ends_on], [null, null, null]);
  addPerk(h.db, 'waiting', { status: 'in_review' });
  const ok = await h.call('POST', '/admin/waiting/review', ADMIN, { action: 'approve', expected_revision: revisionOf(h.db, 'waiting') });
  assert.equal(ok.status, 200);
  assert.equal((await h.call('POST', '/admin/waiting/feature', ADMIN, { featured: true, expected_revision: ok.body.revision })).status, 200);
  const e = await h.check(`project_id=${VENTURE}`);
  assert.deepEqual([e.body.terms_state, e.body.eligible, e.body.eligible_cents], ['not_recorded', null, null]);
});

test('each missing term is named, and an incomplete version cannot be verified or promoted', async () => {
  for (const field of Object.keys(FULL)) {
    const h = setup();
    addPerk(h.db, 'waiting', { status: 'in_review' });
    const r = await h.record({ ...FULL, [field]: null }, 'waiting');
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.missing, [field]);
    assert.equal(r.body.terms[field], null, 'a missing term is null, never a default');
    const v = await h.verify(r.body.terms);
    assert.deepEqual([v.status, v.body.error, v.body.missing], [409, 'terms_incomplete', [field]]);
    const a = await h.call('POST', '/admin/waiting/review', ADMIN, { action: 'approve', expected_revision: revisionOf(h.db, 'waiting') });
    assert.deepEqual([a.status, a.body.error], [409, 'terms_incomplete']);
    assert.equal(h.db.prepare("SELECT status FROM perks WHERE uid = 'waiting'").get()!.status, 'in_review');
  }
  const h = setup();
  const two = await h.record({ ...FULL, cap_cents: null, valid_until: null });
  assert.match((await h.verify(two.body.terms)).body.message, /^Cap and Expiry are Not recorded\./);
  const none = await h.record({ ...FULL, exclusions: [] });
  assert.deepEqual(none.body.missing, [], 'no exclusions is an answer');
});

test('a complete but unverified version still blocks promotion, and leaves a live offer claimable', async () => {
  const h = setup();
  await h.record();
  const f = await h.call('POST', '/admin/tools/feature', ADMIN, { featured: true, expected_revision: revisionOf(h.db, 'tools') });
  assert.deepEqual([f.status, f.body.error], [409, 'terms_unverified']);
  assert.equal((await h.call('GET', '/', FOUNDER)).body.items.length, 1);
  assert.equal((await h.call('POST', '/tools/claim', FOUNDER)).status, 201);
});

test('expired terms take the offer out of the catalogue, the claim, approval and featuring, but not out of un-featuring', async () => {
  const h = setup();
  await h.publish();
  h.db.prepare('UPDATE perks SET featured = 1').run();
  h.db.prepare('UPDATE perk_terms_versions SET valid_until = ?').run(TODAY);
  assert.equal((await h.call('GET', '/', FOUNDER)).body.items.length, 1, 'the last day still counts');
  const last = await h.call('POST', '/admin/tools/feature', ADMIN, { featured: true, editorial_note: 'last day', expected_revision: revisionOf(h.db, 'tools') });
  assert.equal(last.status, 200, 'and still allows promotion');
  h.db.prepare('UPDATE perk_terms_versions SET valid_until = ?').run(day(-1));
  assert.equal((await h.call('GET', '/', FOUNDER)).body.items.length, 0);
  const c = await h.claim();
  assert.deepEqual([c.status, c.body.error], [409, 'terms_expired']);
  assert.equal(claims(h.db).length, 0);
  const e = await h.check(`project_id=${VENTURE}&exclusions_confirmed=true`);
  assert.deepEqual([e.body.terms_state, e.body.eligible, e.body.eligible_cents], ['expired', false, null]);
  const rev = () => revisionOf(h.db, 'tools');
  const on = await h.call('POST', '/admin/tools/feature', ADMIN, { featured: true, editorial_note: 'x', expected_revision: rev() });
  assert.deepEqual([on.status, on.body.error], [409, 'terms_expired']);
  assert.equal((await h.call('POST', '/admin/tools/feature', ADMIN, { featured: false, expected_revision: rev() })).status, 200);
  h.db.prepare("UPDATE perks SET status = 'paused'").run();
  const a = await h.call('POST', '/admin/tools/review', ADMIN, { action: 'approve', expected_revision: rev() });
  assert.deepEqual([a.status, a.body.error], [409, 'terms_expired']);
});

test('an eligible venture claims, and the claim keeps the venture, the version and the last day of use', async () => {
  const h = setup();
  await h.publish();
  const e = await h.check(`project_id=${VENTURE}&exclusions_confirmed=true`);
  assert.deepEqual(e.body.items.map((i: any) => [i.key, i.result]), [
    ['region', 'met'], ['plan', 'met'], ['stage', 'met'], ['redeemed_before', 'met'], ['usage_window', 'met'], ['exclusions', 'met']]);
  assert.deepEqual([e.body.eligible, e.body.nominal_cents, e.body.eligible_cents], [true, 250_000, 200_000], 'the cap is the eligible amount');
  const c = await h.claim();
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual([c.body.project_id, c.body.terms_version, c.body.usage_ends_on], [VENTURE, 1, day(364)]);
  const row = claims(h.db)[0];
  assert.deepEqual([row.project_id, row.terms_version_id, row.usage_ends_on], [VENTURE, 1, day(364)]);
});

test('the eligible amount is the stated value when that is lower, and the cap when no value is stated', async () => {
  const h = setup();
  await h.publish();
  const cents = async () => { const b = (await h.check(`project_id=${VENTURE}&exclusions_confirmed=true`)).body; return [b.nominal_cents, b.eligible_cents]; };
  h.db.prepare('UPDATE perks SET value_cents = 50000').run();
  assert.deepEqual(await cents(), [50_000, 50_000]);
  h.db.prepare('UPDATE perks SET value_cents = NULL').run();
  assert.deepEqual(await cents(), [null, 200_000]);
});

test('regional exclusion refuses the claim; a missing or ambiguous region is Not recorded, not a failure', async () => {
  const cases: Array<[string | null, string | null, string, string]> = [
    ['["europe"]', null, 'met', ''],
    ['["europe","uk_ireland"]', null, 'met', ''],
    ['["oceania"]', null, 'not_met', 'not_eligible'],
    ['["europe","oceania"]', null, 'not_recorded', 'eligibility_not_recorded'],
    ['["global"]', null, 'not_recorded', 'eligibility_not_recorded'],
    [null, null, 'not_recorded', 'eligibility_not_recorded'],
    [null, 'Germany', 'met', ''],
    [null, 'Germany, Atlantis', 'not_recorded', 'eligibility_not_recorded'],
    [null, 'Australia, Atlantis', 'not_recorded', 'eligibility_not_recorded'],
  ];
  for (const [codes, text, want, code] of cases) {
    const h = setup();
    await h.publish();
    h.db.prepare('UPDATE company_profiles SET region_codes = ?, international_presence = ? WHERE id = 1').run(codes, text);
    const e = await h.check(`project_id=${VENTURE}&exclusions_confirmed=true`);
    assert.equal(result(e.body, 'region'), want, `${codes} ${text}`);
    assert.equal(e.body.eligible, want === 'met' ? true : want === 'not_met' ? false : null);
    const c = await h.claim();
    assert.equal(c.status, want === 'met' ? 201 : 409);
    if (code) { assert.equal(c.body.error, code); assert.match(c.body.message, /region/); }
    assert.equal(claims(h.db).length, want === 'met' ? 1 : 0);
  }
  const h = setup();
  await h.publish({ ...FULL, regions: ['global'] });
  h.db.prepare('UPDATE company_profiles SET region_codes = NULL').run();
  assert.equal(result((await h.check(`project_id=${VENTURE}`)).body, 'region'), 'met', 'terms for everywhere need no region');
});

test('plan and stage: outside the terms is not met, missing is Not recorded', async () => {
  const cases: Array<[string, string, string, string]> = [
    ["UPDATE users SET subscription_tier = 'free' WHERE id = 1", 'plan', 'not_met', 'not_eligible'],
    ["UPDATE users SET subscription_status = 'unpaid' WHERE id = 1", 'plan', 'not_met', 'not_eligible'],
    ['UPDATE users SET subscription_tier = NULL WHERE id = 1', 'plan', 'not_recorded', 'eligibility_not_recorded'],
    ["UPDATE company_profiles SET stage = 'series_b'", 'stage', 'not_met', 'not_eligible'],
    ['UPDATE company_profiles SET stage = NULL', 'stage', 'not_recorded', 'eligibility_not_recorded'],
    ["UPDATE company_profiles SET stage = 'somewhere early'", 'stage', 'not_recorded', 'eligibility_not_recorded'],
    ['UPDATE projects SET company_id = NULL', 'stage', 'not_recorded', 'eligibility_not_recorded'],
  ];
  for (const [sql, key, want, code] of cases) {
    const h = setup();
    await h.publish();
    h.db.exec(sql);
    assert.equal(result((await h.check(`project_id=${VENTURE}&exclusions_confirmed=true`)).body, key), want, sql);
    const c = await h.claim();
    assert.deepEqual([c.status, c.body.error], [409, code], sql);
    assert.equal(claims(h.db).length, 0);
  }
});

test('a not-met item is named before one that is only not recorded', async () => {
  const h = setup();
  await h.publish();
  h.db.exec("UPDATE company_profiles SET region_codes = NULL, stage = 'series_b'");
  const c = await h.claim();
  assert.deepEqual([c.body.error, /stage/.test(c.body.message)], ['not_eligible', true]);
});

test('exclusions are the founder’s to confirm: silence is Not recorded, "false" is a refusal', async () => {
  const h = setup();
  await h.publish();
  const silent = await h.claim(FOUNDER, { project_id: VENTURE });
  assert.deepEqual([silent.status, silent.body.error], [409, 'eligibility_not_recorded']);
  const said = await h.claim(FOUNDER, { project_id: VENTURE, exclusions_confirmed: 'true' });
  assert.equal(said.body.error, 'eligibility_not_recorded', 'only a boolean confirms');
  const no = await h.claim(FOUNDER, { project_id: VENTURE, exclusions_confirmed: false });
  assert.deepEqual([no.status, no.body.error], [409, 'not_eligible']);
  assert.equal((await h.check(`project_id=${VENTURE}`)).body.eligible, null);
  assert.equal((await h.check(`project_id=${VENTURE}&exclusions_confirmed=false`)).body.eligible, false);
  const free = setup();
  await free.publish({ ...FULL, exclusions: [] });
  assert.equal((await free.claim(FOUNDER, { project_id: VENTURE })).status, 201, 'nothing to confirm');
});

test('a claim must name one of the caller’s own ventures', async () => {
  const h = setup();
  await h.publish();
  const none = await h.claim(FOUNDER, {});
  assert.deepEqual([none.status, none.body.error], [400, 'project_required']);
  for (const id of [FOREIGN, 999, 0, -1, 1.5, '100']) {
    const c = await h.claim(FOUNDER, { project_id: id, exclusions_confirmed: true });
    assert.deepEqual([c.status, c.body.error], [404, 'project_not_found'], String(id));
  }
  assert.equal((await h.check(`project_id=${FOREIGN}`)).status, 404);
  assert.equal((await h.check('')).status, 404);
  h.db.exec(`UPDATE projects SET deleted_at = '2026-01-01' WHERE id = ${VENTURE}`);
  assert.equal((await h.claim()).status, 404, 'a venture in Trash claims nothing');
  h.db.exec(`UPDATE projects SET deleted_at = NULL; UPDATE project_members SET role = 'advisor'`);
  assert.equal((await h.claim(FOUNDER_B)).status, 404, 'an advisor on the venture cannot claim for it');
  assert.equal(claims(h.db).length, 0);
  assert.equal((await h.check(`project_id=${VENTURE}`, PARTNER)).status, 403);
});

test('one venture claims once: a second member is refused, then and in a race', async () => {
  const h = setup();
  await h.publish();
  h.db.prepare('UPDATE perks SET credits = 40').run();
  grant(h.db, FOUNDER, 100); grant(h.db, FOUNDER_B, 100);
  // The rival's claim commits after this request has read that there is none.
  h.hooks.beforeBatch = (db) => { db.prepare(`INSERT INTO perk_claims (uid, perk_id, user_id, project_id, terms_version_id) VALUES ('rival', 1, ?, ?, 1)`).run(FOUNDER_B, VENTURE); };
  const lost = await h.claim();
  assert.deepEqual([lost.status, lost.body.error], [409, 'already_redeemed']);
  assert.deepEqual(claims(h.db).map((x: any) => x.uid), ['rival']);
  assert.equal(balance(h.db, FOUNDER), 100, 'the loser is not charged');
  const after = await h.claim();
  assert.deepEqual([after.status, after.body.error], [409, 'already_redeemed']);
  assert.equal(result((await h.check(`project_id=${VENTURE}`)).body, 'redeemed_before'), 'not_met');
  h.db.exec("UPDATE perk_claims SET status = 'revoked'");
  assert.equal((await h.claim()).status, 201, 'a revoked claim does not use up the offer');
});

test('two members claiming at the same moment leave one claim', async () => {
  const h = setup();
  await h.publish();
  const both = await Promise.all([h.claim(FOUNDER), h.claim(FOUNDER_B)]);
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
  assert.equal(claims(h.db).length, 1);
});

test('a founder’s first claim is not handed back as a claim for a second venture', async () => {
  const h = setup();
  await h.publish();
  assert.equal((await h.claim()).status, 201);
  const again = await h.claim();
  assert.deepEqual([again.status, again.body.already_claimed], [200, true]);
  const other = await h.claim(FOUNDER, { project_id: OTHER_VENTURE, exclusions_confirmed: true });
  assert.deepEqual([other.status, other.body.error], [409, 'already_redeemed']);
});

test('revised terms: an earlier claim keeps its version, a new one takes the new version', async () => {
  const h = setup();
  await h.publish();
  assert.equal((await h.claim()).status, 201);
  const second = await h.publish({ ...FULL, regions: ['uk_ireland'], usage_window_days: 180 });
  assert.equal(second.version, 2);
  assert.deepEqual(h.db.prepare('SELECT version, status FROM perk_terms_versions ORDER BY version').all().map((x: any) => [x.version, x.status]),
    [[1, 'superseded'], [2, 'verified']]);
  const row = claims(h.db)[0];
  assert.deepEqual([row.terms_version_id, row.usage_ends_on], [1, day(364)]);
  h.db.exec(`UPDATE users SET subscription_tier = 'growth' WHERE id = ${FREE_FOUNDER}`);
  const out = await h.claim(FREE_FOUNDER, { project_id: FOREIGN, exclusions_confirmed: true });
  assert.equal(out.body.error, 'not_eligible', 'the region v2 dropped');
  h.db.exec(`UPDATE company_profiles SET region_codes = '["uk_ireland"]' WHERE id = 2`);
  const got = await h.claim(FREE_FOUNDER, { project_id: FOREIGN, exclusions_confirmed: true });
  assert.deepEqual([got.status, got.body.terms_version, got.body.usage_ends_on], [201, 2, day(179)]);
});

test('the window counts the claim day, as PEV-03 draws it: 12 months from 2026-12-18 end on 2027-12-17', async () => {
  assert.equal(usageEndsOn('2026-12-18', 365), '2027-12-17');
  const h = setup();
  await h.publish({ ...FULL, usage_window_days: 1 });
  assert.equal((await h.claim()).body.usage_ends_on, TODAY, 'a window of one day is the claim day');
});

test('a claim keeps the stated value it was made with, whatever the listing says later', async () => {
  const h = setup();
  await h.publish();
  assert.equal((await h.claim()).status, 201);
  assert.deepEqual(await figuresOf(h), [250_000, 200_000, 'claim']);
  const uid = claims(h.db)[0].uid;
  const report = (used_cents: number) => h.call('POST', `/mine/${uid}/usage`, FOUNDER, { used_cents, used_from: TODAY, used_to: TODAY, avoided_cents: 'unknown', credits_expire_on: 'unknown' });
  for (const value_cents of [100, null, 900_000]) {
    const edit = await h.call('PATCH', '/partner/tools', PARTNER, { value_cents });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal(h.db.prepare("SELECT value_cents FROM perks WHERE uid = 'tools'").get().value_cents, value_cents);
    assert.deepEqual(await figuresOf(h), [250_000, 200_000, 'claim'], `the listing now says ${value_cents}`);
  }
  await h.call('PATCH', '/partner/tools', PARTNER, { value_cents: 100 });
  const sent = await report(200_000);
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal((await h.call('GET', '/admin/use-reports', ADMIN)).body.items[0].eligible_cents, 200_000, 'the reviewer reads the claim’s own amount');
});

test('a claim made with no stated value does not take one the listing gains, and an older claim says its value is the listing’s', async () => {
  const h = setup();
  h.db.prepare('UPDATE perks SET value_cents = NULL').run();
  assert.equal((await h.claim(FOUNDER, {})).status, 201);
  h.db.prepare('UPDATE perks SET value_cents = 70000').run();
  assert.deepEqual(await figuresOf(h), [null, null, 'claim']);
  // As a claim made before the value was kept reads.
  h.db.prepare('UPDATE perk_claims SET claimed_value_kept = 0').run();
  assert.deepEqual(await figuresOf(h), [70_000, null, 'listing_now']);
});

test('the Programs count of live perks is the catalogue’s: an offer whose verified terms ended is in neither', async () => {
  const h = setup();
  addPerk(h.db, 'plain'); addPerk(h.db, 'drafted');
  await h.publish(); await h.record(FULL, 'drafted');
  const both = async () => {
    return [(await h.call('GET', '/', FOUNDER)).body.items.length, (await livePerks(h.env as any, Date.parse(`${TODAY}T12:00:00Z`))).count];
  };
  assert.deepEqual(await both(), [3, 3]);
  h.db.prepare("UPDATE perk_terms_versions SET valid_until = ? WHERE status = 'verified'").run(TODAY);
  assert.deepEqual(await both(), [3, 3], 'the last day still counts');
  h.db.prepare('UPDATE perk_terms_versions SET valid_until = ?').run(day(-1));
  assert.deepEqual(await both(), [2, 2], 'a draft’s past date hides nothing');
});

test('terms verified or replaced while a claim is in flight stop that claim', async () => {
  for (const governed of [true, false]) {
    const h = setup();
    if (governed) await h.publish();
    h.hooks.beforeBatch = (db) => {
      db.exec("UPDATE perk_terms_versions SET status = 'superseded'");
      db.prepare(`INSERT INTO perk_terms_versions (uid, perk_id, version, regions_json, plans_json, stages_json, exclusions_json, usage_window_days, cap_cents, valid_until, status)
        VALUES ('new', 1, 9, '["oceania"]', '["growth"]', '["seed"]', '[]', 10, 1, ?, 'verified')`).run(day(5));
    };
    const c = await h.claim(FOUNDER, governed ? undefined : {});
    assert.deepEqual([c.status, c.body.error], [409, 'review_changed']);
    assert.equal(claims(h.db).length, 0);
  }
});

test('verifying: the revision reviewed must be the current one, once, and an older draft cannot replace a newer version', async () => {
  const h = setup();
  const one = (await h.record()).body.terms, two = (await h.record()).body.terms;
  assert.deepEqual([one.version, two.version], [1, 2]);
  assert.equal((await h.call('POST', `/admin/terms/${one.uid}/verify`, ADMIN, {})).body.error, 'expected_revision_required');
  assert.equal((await h.verify(two, 7)).body.error, 'review_changed');
  assert.equal((await h.verify(two)).status, 200);
  assert.equal((await h.verify(two)).body.error, 'review_changed', 'a second click verifies nothing');
  const old = await h.verify(one, 2);
  assert.deepEqual([old.status, old.body.error], [409, 'review_changed']);
  assert.equal((await h.call('POST', '/admin/terms/nope/verify', ADMIN, { expected_revision: 1 })).status, 404);
  const late = (await h.record({ ...FULL, valid_until: day(-1) })).body.terms;
  assert.equal((await h.verify(late)).body.error, 'terms_expired');
  assert.equal(h.db.prepare("SELECT version FROM perk_terms_versions WHERE status = 'verified'").get()!.version, 2);
});

test('a verification that loses a race supersedes nothing', async () => {
  const h = setup();
  await h.publish();
  const next = (await h.record()).body.terms;
  h.hooks.beforeBatch = (db) => { db.prepare('UPDATE perk_terms_versions SET revision = revision + 1 WHERE uid = ?').run(next.uid); };
  assert.equal((await h.verify(next)).body.error, 'review_changed');
  assert.deepEqual(h.db.prepare('SELECT version, status FROM perk_terms_versions ORDER BY version').all().map((x: any) => [x.version, x.status]),
    [[1, 'verified'], [2, 'draft']]);
});

test('terms are checked field by field and are only a reviewer’s to write or read', async () => {
  const h = setup();
  const bad: Array<[string, unknown]> = [
    ['regions', []], ['regions', ['mars']], ['regions', 'europe'], ['plans', ['gold']], ['stages', ['late']],
    ['exclusions', ['']], ['exclusions', 'none'], ['usage_window_days', 0], ['usage_window_days', 1.5], ['usage_window_days', '30'],
    ['cap_cents', -1], ['cap_cents', 1.5], ['source_url', 'http://provider.example/x'], ['source_url', 'javascript:alert(1)'],
    ['source_url', 'https://u:p@provider.example/'], ['source_checked_on', day(1)], ['source_checked_on', '2026-02-30'], ['valid_until', '2027-02-30'], ['valid_until', 'soon'],
  ];
  for (const [field, value] of bad) {
    const r = await h.record({ ...FULL, [field]: value });
    assert.deepEqual([r.status, r.body.error, r.body.field], [400, 'terms_invalid', field], `${field} ${value}`);
  }
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM perk_terms_versions').get()!.n, 0);
  assert.equal((await h.record(FULL, 'nope')).status, 404);
  const t = (await h.record()).body.terms;
  for (const who of [FOUNDER, PARTNER]) {
    assert.equal((await h.call('POST', '/admin/tools/terms', who, FULL)).status, 403);
    assert.equal((await h.call('POST', `/admin/terms/${t.uid}/verify`, who, { expected_revision: 1 })).status, 403);
    assert.equal((await h.call('GET', '/admin/terms', who)).status, 403);
  }
  assert.equal(h.db.prepare("SELECT status FROM perk_terms_versions WHERE uid = ?").get(t.uid)!.status, 'draft');
});

test('the reviewer’s list says what each version lacks, when it ends and what depends on it', async () => {
  const h = setup();
  for (const uid of ['b', 'c', 'd', 'e']) addPerk(h.db, uid);
  await h.publish();
  await h.claim();
  await h.publish({ ...FULL, valid_until: day(30), source_url: 'https://other.example/t' }, 'b');
  await h.record({ ...FULL, cap_cents: null }, 'c');
  await h.record({ ...FULL, source_url: 'https://third.example/t' }, 'd');
  await h.publish({ ...FULL, source_url: 'https://other.example/t' }, 'e'); // superseded below: it no longer depends on b's source
  await h.publish({ ...FULL, source_url: 'https://fourth.example/t', valid_until: day(31) }, 'e');
  h.db.prepare("UPDATE perk_terms_versions SET valid_until = ? WHERE source_url = 'https://third.example/t'").run(day(-2));
  const seen = await h.call('GET', '/admin/terms', ADMIN);
  const by = Object.fromEntries(seen.body.items.map((t: any) => [t.perk.uid, [t.state, t.claims, t.other_offers_on_source, t.missing_text]]));
  assert.deepEqual(by, {
    tools: ['verified', 1, 1, null], b: ['expiring', 0, 0, null], c: ['incomplete', 0, 1, 'Cap is Not recorded.'],
    d: ['expired', 0, 0, null], e: ['verified', 0, 0, null],
  });
  assert.equal(seen.body.expiring_within_days, 30);
  await h.record({ ...FULL, source_url: 'https://third.example/t' }, 'd');
  const d = (await h.call('GET', '/admin/terms', ADMIN)).body.items.filter((t: any) => t.perk.uid === 'd').map((t: any) => t.state);
  assert.deepEqual(d.sort(), ['expired', 'to_verify']);
});

test('no terms figure reaches the credit ledger', async () => {
  const h = setup();
  await h.publish();
  await h.claim();
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM perk_credit_ledger').get()!.n, 0);
});
