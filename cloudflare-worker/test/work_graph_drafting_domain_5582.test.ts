/** D5582 part 7: a domain screen finds its WorkGraph drafting asset and the saved version's digest (WG-15) on migrated D1. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';
import registry from '../src/routes/admin_workgraph_drafting_assets.ts';
import drafting from '../src/routes/admin_workgraph_drafting.ts';
import { WORK_GRAPH_DEPS } from '../src/services/workGraphRevisions.ts';
import { deckUnits, legalTemplateUnits, quoteUnits, unitsDigest } from '../src/services/workGraphUnits.ts';

const SECRET = 'workgraph-drafting-domain-fixture-secret-5582';
const SUPER = 920001, PLAIN = 920003, COMPANY = 920010, FOREIGN = 920011, PROJECT = 920020, FOREIGN_PROJECT = 920021;
const TENANT = 920100;
const DECK = 920030, FOREIGN_DECK = 920031, KEPT = 920032, TEMPLATE = 920040, QUOTE = 920050, FOREIGN_QUOTE = 920060;
const card = (uid: string, text: string) => ({ uid, title: uid, blocks: [{ id: 'body', kind: 'text', text }] });
const slides = [card('one', 'Opening'), card('two', 'Solution')];
const keptSlides = [card('one', 'Opening'), card('two', 'Solution, kept from the proposal')];
const BODY = '# 1. Opening\nOpening clause\n# 2. Process\nProcess clause';

let tick = Date.parse('2026-12-07T12:00:00.000Z');
WORK_GRAPH_DEPS.now = () => new Date(tick += 1000);

async function world(t: any) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  t.after(() => db.close());
  loadSchema(db);
  for (const [uid, name] of [[SUPER, 'Preview operator'], [PLAIN, 'Plain admin']] as const) {
    db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)').run(uid, 'admin', name, `${uid}@example.test`);
  }
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  for (const [cid, uid] of [[COMPANY, 'domain-company'], [FOREIGN, 'domain-foreign']] as const) {
    db.prepare('INSERT INTO company_profiles (id, uid, company_name) VALUES (?, ?, ?)').run(cid, uid, uid);
  }
  // The Super Admin is linked to both companies, so a foreign record is refused by the scope, not by the link.
  for (const [user, cid] of [[SUPER, COMPANY], [SUPER, FOREIGN], [PLAIN, COMPANY]] as const) {
    db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)').run(`link-${user}-${cid}`, cid, user);
  }
  db.prepare('INSERT INTO projects (id, name, company_id) VALUES (?, ?, ?)').run(PROJECT, 'Domain project', COMPANY);
  db.prepare('INSERT INTO projects (id, name, company_id) VALUES (?, ?, ?)').run(FOREIGN_PROJECT, 'Foreign project', FOREIGN);
  db.prepare('INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current) VALUES (?, ?, 1, ?, ?, 1)').run(DECK, PROJECT, JSON.stringify(slides), 'Domain deck');
  db.prepare('INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current) VALUES (?, ?, 1, ?, ?, 1)').run(FOREIGN_DECK, FOREIGN_PROJECT, JSON.stringify(slides), 'Foreign deck');
  db.prepare('INSERT INTO legal_templates (id, slug, title, body_md, version, category) VALUES (?, ?, ?, ?, 1, ?)').run(TEMPLATE, 'domain-fixture', 'Fixture', BODY, 'compliance');
  db.prepare('INSERT INTO legal_template_versions (template_id, slug, version, title, category, body_md) VALUES (?, ?, 1, ?, ?, ?)').run(TEMPLATE, 'domain-fixture', 'Fixture', 'compliance', BODY);
  db.prepare('INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, company_id) VALUES (?, ?, 1, 1, 1, ?, ?)').run(QUOTE, 'domain-quote', 'Fixture', COMPANY);
  db.prepare('INSERT INTO quote_versions (id, quote_id, version, change_summary, note, price_cents) VALUES (?, ?, 1, ?, NULL, 100)').run(920051, QUOTE, 'Initial');
  db.prepare('INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, company_id) VALUES (?, ?, 2, 2, 1, ?, ?)').run(FOREIGN_QUOTE, 'foreign-quote', 'Fixture', FOREIGN);
  db.prepare('INSERT INTO quote_versions (id, quote_id, version, change_summary, note, price_cents) VALUES (?, ?, 1, ?, NULL, 100)').run(920061, FOREIGN_QUOTE, 'Foreign');
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'preview', WORK_GRAPH_DRAFTING: 'preview', WORK_GRAPH_LEASES: 'off' };
  const bars = new Map([[SUPER, grantWriteBar(db, SUPER)], [PLAIN, grantWriteBar(db, PLAIN)]]);
  const token = (user: number) => new SignJWT({ user_id: user, role: 'admin' }).setProtectedHeader({ alg: 'HS256' })
    .setJti(bars.get(user)!).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const app = new Hono<any>();
  app.route('/api/admin/workgraph/drafting', drafting);
  app.route('/api/admin/workgraph/drafting-assets', registry);
  app.onError((err, c) => c.json({ detail: err.message }, 403));
  const call = async (path: string, body?: unknown, o: { who?: number; company?: number } = {}) => {
    const response = await app.request(`/api/admin/workgraph/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${await token(o.who ?? SUPER)}`, 'Content-Type': 'application/json', 'X-Company-Id': String(o.company ?? COMPANY) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, env);
    return { status: response.status, body: await response.json() as any };
  };
  const writes = () => ['work_graph_assets', 'work_graph_revisions', 'work_graph_events', 'admin_audit_log', 'pitch_decks', 'quote_versions', 'legal_template_versions']
    .map((table) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n));
  return { db, env, call, writes };
}
const lookup = (kind: string, id: number | string) => `drafting-assets/domain/${kind}/${id}`;

test('the lookup is off outside the HQ preview, needs a Super Admin and a verified company, and names a real record', async t => {
  const w = await world(t);
  assert.equal((await w.call(lookup('pitch_deck', DECK))).status, 200);
  const plain = await w.call(lookup('pitch_deck', DECK), undefined, { who: PLAIN });
  assert.equal(plain.status, 403, 'an admin who is not a Super Admin never reads it');
  for (const [environment, flag, branch] of [['production', 'preview', ''], ['preview', undefined, ''], ['preview', 'on', ''], ['preview', 'preview', 'fixture']]) {
    Object.assign(w.env, { ENVIRONMENT: environment, WORK_GRAPH_DRAFTING: flag, BRANCH_CODE: branch });
    const off = await w.call(lookup('pitch_deck', DECK));
    assert.equal(off.status, 404);
    assert.equal(off.body.error, 'drafting_unavailable');
  }
  Object.assign(w.env, { ENVIRONMENT: 'preview', WORK_GRAPH_DRAFTING: 'preview', BRANCH_CODE: '' });
  for (const bad of [lookup('legal_signed', 1), lookup('pitch_deck', 0), lookup('pitch_deck', 'x1'), lookup('pitch_deck', '01')]) {
    const r = await w.call(bad);
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.error, 'invalid_draft_request');
  }
  const missing = await w.call(lookup('offer', 999999));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'drafting_source_not_found');
});

test('another company’s deck and quote read as absent, from either company’s screen', async t => {
  const w = await world(t);
  assert.equal((await w.call('drafting-assets', { tenantId: TENANT, kind: 'pitch_deck', sourceId: DECK })).status, 201);
  for (const [kind, id] of [['pitch_deck', FOREIGN_DECK], ['offer', FOREIGN_QUOTE]] as const) {
    const r = await w.call(lookup(kind, id));
    assert.equal(r.status, 404, `${kind} of another company`);
    assert.equal(r.body.error, 'drafting_source_not_found');
  }
  // The registered deck, asked for while the other company is selected, is not this company's record.
  const crossed = await w.call(lookup('pitch_deck', DECK), undefined, { company: FOREIGN });
  assert.equal(crossed.status, 404);
  // A company the caller is not linked to is never verified.
  const unlinked = await w.call(lookup('pitch_deck', DECK), undefined, { company: 920099 });
  assert.equal(unlinked.status, 404);
  assert.equal(unlinked.body.error, 'drafting_asset_not_found');
});

test('an unregistered record has no asset and no digest, and the lookup writes nothing', async t => {
  const w = await world(t);
  const before = w.writes();
  const r = await w.call(lookup('pitch_deck', DECK));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { kind: 'pitch_deck', sourceId: DECK, asset: null, saved: null, savedIsHead: false });
  assert.deepEqual(w.writes(), before);
});

test('after Keep the deck screen serves the saved version’s digest, which Confirm publication accepts as the next head', async t => {
  const w = await world(t);
  const reg = await w.call('drafting-assets', { tenantId: TENANT, kind: 'pitch_deck', sourceId: DECK });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const atHead = await w.call(lookup('pitch_deck', DECK));
  assert.equal(atHead.status, 200, JSON.stringify(atHead.body));
  assert.equal(atHead.body.asset.assetUid, reg.body.assetUid);
  assert.equal(atHead.body.asset.headRevisionUid, reg.body.headRevisionUid);
  assert.equal(atHead.body.asset.headSeq, 1);
  assert.equal(atHead.body.asset.tenantId, TENANT);
  assert.equal(atHead.body.saved.publishedId, String(DECK));
  assert.equal(atHead.body.saved.digest, reg.body.digest);
  assert.equal(atHead.body.savedIsHead, true);
  // The founder keeps a proposal: a new current deck row, written as Keep writes it.
  w.db.prepare('UPDATE pitch_decks SET is_current = 0 WHERE id = ?').run(DECK);
  w.db.prepare('INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current) VALUES (?, ?, 2, ?, ?, 1)').run(KEPT, PROJECT, JSON.stringify(keptSlides), 'Domain deck');
  const expected = await unitsDigest(deckUnits({ id: KEPT, version: 2, slides: keptSlides }).units);
  const before = w.writes();
  const kept = await w.call(lookup('pitch_deck', KEPT));
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.deepEqual(w.writes(), before, 'the lookup writes nothing');
  assert.equal(kept.body.savedIsHead, false);
  assert.equal(kept.body.saved.publishedId, String(KEPT));
  assert.equal(kept.body.saved.digest, expected);
  assert.notEqual(kept.body.saved.digest, kept.body.asset.digest);
  assert.equal(kept.body.asset.headRevisionUid, reg.body.headRevisionUid, 'the head stays until a person confirms');
  // The old deck row is no longer current: the screen that shows it no longer finds a saved version to confirm.
  assert.equal((await w.call(lookup('pitch_deck', DECK))).status, 404);
  // Confirm publication with exactly what the strip showed.
  const confirm = { headRevisionUid: kept.body.asset.headRevisionUid, approvedDigest: kept.body.saved.digest,
    publishedId: kept.body.saved.publishedId, idempotencyKey: 'wg15-deck' };
  assert.equal((await w.call(`drafting/${reg.body.assetUid}/confirm-publication`, { ...confirm, approvedDigest: reg.body.digest })).status, 409,
    'the old head’s digest is not the saved version');
  const confirmed = await w.call(`drafting/${reg.body.assetUid}/confirm-publication`, confirm);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const after = await w.call(lookup('pitch_deck', KEPT));
  assert.equal(after.body.savedIsHead, true);
  assert.equal(after.body.asset.headSeq, 2);
  assert.equal(after.body.asset.digest, expected);
  // A stale head from the strip is refused: the strip that read head 1 cannot confirm again.
  const again = await w.call(`drafting/${reg.body.assetUid}/confirm-publication`, { ...confirm, idempotencyKey: 'wg15-deck-2' });
  assert.equal(again.status, 409);
});

test('a partner’s quote save is the latest version; a template is served only at its published version', async t => {
  const w = await world(t);
  w.db.prepare('INSERT INTO counsel_members (user_id, granted_by) VALUES (?, ?)').run(SUPER, SUPER);
  assert.equal((await w.call('drafting-assets', { tenantId: TENANT, kind: 'offer', sourceId: QUOTE })).status, 201);
  w.db.prepare('INSERT INTO quote_versions (id, quote_id, version, change_summary, note, price_cents) VALUES (?, ?, 2, ?, ?, 4800000)').run(920052, QUOTE, 'Second sprint', 'Valid to 31 Dec');
  const quote = await w.call(lookup('offer', QUOTE));
  assert.equal(quote.status, 200, JSON.stringify(quote.body));
  assert.equal(quote.body.saved.publishedId, '920052');
  assert.equal(quote.body.saved.digest, await unitsDigest(quoteUnits({ id: 920052, quote_id: QUOTE, version: 2, change_summary: 'Second sprint', note: 'Valid to 31 Dec', price_cents: 4800000 }).units));
  assert.equal(quote.body.savedIsHead, false);

  assert.equal((await w.call('drafting-assets', { tenantId: TENANT, kind: 'legal_template', sourceId: TEMPLATE })).status, 201);
  const unpublished = await w.call(lookup('legal_template', TEMPLATE));
  assert.equal(unpublished.status, 200);
  assert.ok(unpublished.body.asset, 'the asset is found');
  assert.equal(unpublished.body.saved, null, 'a saved template version is not served before it is published');
  assert.equal(unpublished.body.savedIsHead, false);
  const body2 = '# 1. Opening\nReviewed opening\n# 2. Process\nProcess clause';
  w.db.prepare('UPDATE legal_templates SET body_md = ?, version = 2 WHERE id = ?').run(body2, TEMPLATE);
  w.db.prepare('INSERT INTO legal_template_versions (template_id, slug, version, title, category, body_md) VALUES (?, ?, 2, ?, ?, ?)').run(TEMPLATE, 'domain-fixture', 'Fixture', 'compliance', body2);
  w.db.prepare('INSERT INTO legal_template_publications (template_id, slug, version, title, category, body_md, published_at, published_by) VALUES (?, ?, 2, ?, ?, ?, ?, ?)')
    .run(TEMPLATE, 'domain-fixture', 'Fixture', 'compliance', body2, '2026-12-07T12:00:00.000Z', SUPER);
  const published = await w.call(lookup('legal_template', TEMPLATE));
  assert.equal(published.body.saved.publishedId, '2');
  assert.equal(published.body.saved.digest, await unitsDigest(legalTemplateUnits({ template_id: TEMPLATE, version: 2, body_md: body2 }).units));
  assert.equal(published.body.savedIsHead, false);
  // Different published bytes are not the saved version: nothing is served for approval.
  w.db.prepare('UPDATE legal_template_publications SET body_md = ? WHERE template_id = ?').run('Other bytes', TEMPLATE);
  assert.equal((await w.call(lookup('legal_template', TEMPLATE))).body.saved, null);
});
