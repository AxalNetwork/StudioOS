/**
 * D5458 part 6 (#5458) — who a released deal is listed to, by the owner's decision of 2026-12-23: a release to an
 * invited audience is listed only to its invited or committed investors, the deal staff and the venture's own founder,
 * and an investor on it without the venture's NDA reads the teaser. The real publish makes every release here; the
 * readers are the mounted `/api/deals` and `/api/deal-flow` routes with real sign-in. Synthetic people only.
 *
 *   L1  each reader's list, and what an investor without the NDA is sent of the row
 *   L2  the funnel counts what the caller's list shows
 *   L3  New for you, adding to a flow and asking for the room: nothing for an investor who is not on it
 *   L4  a teaser release and a deal with no preparation are listed as before
 *   L5  a withdrawn release: out of every list but its people's
 *   L6  an audience that cannot be read, or a published preparation with no live release, is never listed openly
 *   L8  the deal page: the teaser before the venture's NDA, the terms with it
 *   L9  the same in their deal flow, the printed summary, a draft's sources, the calendar, the thesis fit and the investment case
 *   L10 withdrawing or archiving a release does not open its terms
 *   L11 a thesis match and the closing overview withhold them too
 *   L12 a firm's shared deal flow names an invited release only to its seats that are on it
 *   L13 the latest release's audience decides
 *   L14 an investor's own flow keeps a deal they added
 *   L15 the round's totals, a stage's amounts and the answer to a commitment withhold them too
 *   L7  the D5454 reader inventory accepts `dealDiscovery` as the guard only while it is guarded itself
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_listing_audience_5458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check as checkReaders } from '../../scripts/check-deal-preparation-readers.mjs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import deals from '../src/routes/deals.ts';
import dealCase from '../src/routes/deal_case.ts';
import dealFlow from '../src/routes/deal_flow.ts';
import closingOverview from '../src/routes/deal_closing_overview.ts';
import dealWorkroom from '../src/routes/deal_workroom.ts';
import dealViews from '../src/routes/deal_views.ts';
import { TERMS_WITHHELD } from '../src/services/dealDiscovery.ts';
import { buildDealSummary } from '../src/services/dealSummary.ts';
import { dealSummarySources } from '../src/services/fills/formRun.ts';
import { dealClosingEvents } from '../src/services/calendar/sourceReaders.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { hiddenDealIds, type PreparationCapability } from '../src/services/dealPreparation.ts';
import { createPreparationDraft } from '../src/services/dealDraftStore.ts';
import { canonicalJson } from '../src/services/dealPackageManifest.ts';
import { decideReview, publishRelease, submitForReview, endRelease } from '../src/services/dealReleaseStore.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, PARTNER = 2, FOUNDER = 30;
const IVY = 20, IAN = 21, UNA = 22, COM = 23, OTHER = 31;
const ROLE: Record<number, string> = { 1: 'admin', 6: 'admin', 7: 'admin', 2: 'partner', 20: 'investor', 21: 'investor', 22: 'investor', 23: 'investor', 30: 'founder', 31: 'founder' };
const CO = 70, PROJ = 10;
const ALL: ReadonlySet<PreparationCapability> = new Set(['read', 'create', 'edit', 'submit', 'review', 'publish', 'withdraw']);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const deps = () => ({ capabilities: ALL, now: () => NOW }) as any;

const BASE = {
  title: 'Harbor Ledger Seed', summary: 'Ledger tooling for harbours.', description: 'A seed round for Harbor Ledger.', sector: 'fintech',
  instrument: 'SAFE', currency: 'USD', target_raise: 1000000, minimum_check: 25000, internal_notes: 'PRIVATE-NOTE do not show',
};
const CONTENT = { ...BASE, audience_manifest: { audience: 'invited', recipients: [IVY, IAN] }, package_items: [] };

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL), (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL),
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL), (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300),
      (23, 'investor', 'Cam Committed', 'cam@example.test', 1, NULL), (31, 'founder', 'Oz Other', 'oz@example.test', 1, 301);
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test'), (301, 'Oz Other', 'oz@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
  `);
  return db;
}

const env = (db: DatabaseSync) => ({ DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' }) as any;
const user = (id: number) => ({ id, role: ROLE[id], email: `${id}@example.test`, is_super_admin: id === SUPER ? 1 : 0 }) as any;
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as any).n);
let seq = 0;
const key = (tag: string) => `${tag}-${String(++seq).padStart(6, '0')}`;
const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);

/** A private draft, a revision carrying the package, submitted by the author, approved, published by a Super Admin. */
async function released(db: DatabaseSync, content: Record<string, unknown> = CONTENT) {
  const c: any = await createPreparationDraft(env(db), user(AUTHOR), { company_id: CO, project_id: PROJ, content: { title: BASE.title }, new_round: false, operation_key: key('c') }, deps());
  assert.equal(c.ok, true, JSON.stringify(c));
  const uid = c.preparation_uid as string;
  const p = row(db, 'SELECT id, company_id, project_id FROM deal_preparations WHERE uid = ?', uid);
  const json = canonicalJson(content);
  db.prepare(`INSERT INTO deal_preparation_revisions (uid, preparation_id, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id)
    VALUES (?, ?, 2, ?, ?, ?, ?, ?)`).run(`rev-${uid.slice(0, 8)}-2`, p.id, p.company_id, p.project_id, json, createHash('sha256').update(json).digest('hex'), AUTHOR);
  db.prepare(`UPDATE deal_preparations SET working_revision_id = (SELECT id FROM deal_preparation_revisions WHERE uid = ?), lock_version = lock_version + 1 WHERE id = ?`).run(`rev-${uid.slice(0, 8)}-2`, p.id);
  const s: any = await submitForReview(env(db), user(AUTHOR), uid, { expected_revision: lock(db, uid), operation_key: key('s') }, deps());
  assert.equal(s.ok, true, JSON.stringify(s));
  const a: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'approve', revision_uid: working(db, uid), operation_key: key('a') }, deps());
  assert.equal(a.ok, true, JSON.stringify(a));
  const out: any = await publishRelease(env(db), user(SUPER), uid, { revision_uid: working(db, uid), operation_key: key('p') }, deps());
  assert.equal(out.ok, true, JSON.stringify(out));
  const dealId = Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n);
  const invite = db.prepare("INSERT INTO deal_invitations (deal_id, investor_user_id, invited_by_user_id, status) VALUES (?, ?, ?, 'invited')");
  invite.run(dealId, IVY, SUPER); invite.run(dealId, IAN, SUPER);
  db.prepare("INSERT INTO commitments (deal_id, investor_user_id, amount, status) VALUES (?, ?, 50000, 'confirmed')").run(dealId, COM);
  return { uid, dealId };
}

/** A stored release never changes; a test that needs a state no code writes takes the triggers off first. */
const dropReleaseTriggers = (db: DatabaseSync) => {
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'deal_preparation_releases'").all() as any[]) db.exec(`DROP TRIGGER "${t.name}"`);
};

const app = (() => {
  const a = new Hono<any>();
  a.route('/api/deals', dealCase as any);
  a.route('/api/deals', closingOverview as any);
  a.route('/api/deals', dealViews as any);
  a.route('/api/deals', dealWorkroom as any);
  a.route('/api/deals', deals as any);
  a.route('/api/deal-flow', dealFlow as any);
  a.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));
  return a;
})();
async function call(e: any, who: number, path: string, method = 'GET', body?: unknown, firm?: number) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(firm ? { 'X-Company-Id': String(firm) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, e);
  return { status: res.status, body: await res.json() as any };
}
const list = async (db: DatabaseSync, who: number, query = '') => {
  const r = await call(env(db), who, `/api/deals${query}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as any[];
};
const ids = async (db: DatabaseSync, who: number, query = '') => (await list(db, who, query)).map((d) => Number(d.id));
const EVERYONE = [SUPER, PARTNER, FOUNDER, IVY, IAN, COM, UNA, OTHER];
const lists = async (db: DatabaseSync) => Object.fromEntries(await Promise.all(EVERYONE.map(async (who) => [who, (await ids(db, who)).length])));
const inbox = async (db: DatabaseSync, who: number, e: any = env(db)) => { const r = await call(e, who, '/api/deal-flow/inbox'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

test('L1 · an invited release is listed to its people only, and without the NDA the row is the teaser', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  assert.deepEqual(await lists(db), { [SUPER]: 1, [PARTNER]: 1, [FOUNDER]: 1, [IVY]: 1, [IAN]: 1, [COM]: 1, [UNA]: 0, [OTHER]: 0 });
  const [full] = await list(db, IVY);
  assert.deepEqual([full.id, full.target_raise, full.nda_required], [dealId, 1000000, undefined], 'the NDA in force reads the terms');
  for (const who of [IAN, COM]) {
    const [row] = await list(db, who);
    assert.deepEqual([row.project_name, row.project_sector, row.instrument, row.currency, row.can_read, row.nda_required], ['Harbor Ledger', 'fintech', 'SAFE', 'USD', true, true]);
    for (const k of ['target_raise', 'amount', 'minimum_check', 'capital_committed', 'valuation_cap', 'description', 'notes', 'row_founder_id']) assert.equal(k in row, false, `${who} ${k}`);
    assert.equal(row.progress_pct, null);
  }
  db.exec("UPDATE pairwise_ndas SET valid_until = '2020-01-01'");
  assert.equal((await list(db, IVY))[0].nda_required, true, 'an expired NDA reads the teaser on the next read');
  for (const q of ['?status=active', '?scope=mine']) assert.deepEqual(await ids(db, UNA, q), [], q);
  assert.deepEqual(await ids(db, IVY, '?scope=mine'), [dealId]);
});

test('L2 · the funnel counts what the caller\'s list shows', async () => {
  const db = freshDb();
  await released(db);
  for (const who of [SUPER, PARTNER, IVY, COM, UNA]) assert.equal((await call(env(db), who, '/api/deals/funnel')).body.total, (await ids(db, who)).length, String(who));
});

test('L3 · an investor who is not on it is suggested nothing, cannot add it and cannot ask for its room', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  // Her thesis fits the round exactly, and she is told nothing of it; a deal with no preparation still matches.
  db.prepare("INSERT INTO investor_profiles (user_id, sectors_json, ticket_min_usd, ticket_max_usd) VALUES (?, '[\"fintech\"]', 10000, 100000)").run(UNA);
  assert.deepEqual((await inbox(db, UNA)).items, []);
  db.exec("INSERT INTO deals (id, project_id, status, minimum_check, currency) VALUES (900, 10, 'active', 25000, 'USD')");
  assert.deepEqual((await inbox(db, UNA)).items.map((i: any) => [i.source, i.deal_id]), [['thesis', 900]]);
  db.prepare("INSERT INTO syndicates (name, deal_id, created_by, target_cents, min_commitment_cents, status) VALUES ('Synthetic', ?, ?, 100, 1, 'open')").run(dealId, PARTNER);
  assert.deepEqual((await inbox(db, UNA)).items.map((i: any) => i.deal_id), [900], 'nor through the syndicate');
  assert.ok((await inbox(db, IVY)).items.some((i: any) => i.deal_id === dealId), 'and an invited one is');
  assert.equal((await call(env(db), UNA, '/api/deal-flow', 'POST', { deal_id: dealId })).status, 404);
  assert.equal((await call(env(db), UNA, `/api/deals/${dealId}/dealroom/join`, 'POST', {})).status, 404);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM investor_dealroom_members'), 0);
  const added = await call(env(db), IVY, '/api/deal-flow', 'POST', { deal_id: dealId });
  assert.ok(added.status < 300, JSON.stringify(added.body));
});

test('L4 · a teaser release and a deal with no preparation are listed as before', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  // No policy lets a teaser release be published yet (`distribution_policy`), so the stored release is relabelled.
  dropReleaseTriggers(db);
  db.exec("UPDATE deal_preparation_releases SET audience = 'marketplace_teaser'");
  assert.deepEqual(await ids(db, UNA), [dealId]);
  db.exec("INSERT INTO deals (id, project_id, status, target_raise) VALUES (900, 10, 'active', 5)");
  assert.deepEqual((await ids(db, UNA)).sort(), [dealId, 900].sort());
  assert.equal((await list(db, IAN)).some((d) => d.nda_required), false, 'the NDA rule is for an invited audience');
  assert.deepEqual([...await hiddenDealIds(env(db), 'discovery')], []);
});

test('L5 · a withdrawn release leaves New for you too, and stays with its people', async () => {
  const db = freshDb();
  const { uid, dealId } = await released(db);
  db.prepare("INSERT INTO syndicates (name, deal_id, created_by, target_cents, min_commitment_cents, status) VALUES ('Synthetic', ?, ?, 100, 1, 'open')").run(dealId, PARTNER);
  const w: any = await endRelease(env(db), user(SUPER), uid, { action: 'withdraw', reason: 'Synthetic reason', operation_key: key('w'), release_uid: String(row(db, 'SELECT uid AS u FROM deal_preparation_releases').u) }, deps());
  assert.equal(w.ok, true, JSON.stringify(w));
  assert.deepEqual(await lists(db), { [SUPER]: 1, [PARTNER]: 1, [FOUNDER]: 1, [IVY]: 1, [IAN]: 1, [COM]: 1, [UNA]: 0, [OTHER]: 0 });
  assert.deepEqual((await inbox(db, UNA)).items, []);
  assert.equal((await call(env(db), IVY, '/api/deal-flow', 'POST', { deal_id: dealId })).status, 404, 'an ended release is offered to nobody');
});

test('L6 · an audience that cannot be read, or no live release behind a published one, never lists it openly', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  const e: any = env(db); const real = e.DB;
  e.DB = { ...real, batch: real.batch?.bind(real), prepare: (sql: string) => { if (/FROM deal_preparation_releases/.test(sql)) throw new Error('read failed'); return real.prepare(sql); } };
  assert.equal((await call(e, UNA, '/api/deals')).status, 500, 'the list fails rather than show it');
  const read = await inbox(db, UNA, e);
  assert.deepEqual(read.items, []);
  assert.deepEqual([read.sources.syndicate.unreadable, read.sources.thesis.unreadable], [true, true], 'and New for you says it could not read');
  dropReleaseTriggers(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('DELETE FROM deal_preparation_releases');
  assert.deepEqual([(await ids(db, UNA)).length, (await ids(db, IVY)).length], [0, 1]);
  assert.ok((await hiddenDealIds(env(db), 'discovery')).has(dealId), 'nor in a public count or the search index');
});

const onProfessional = (db: DatabaseSync) => db.prepare("UPDATE users SET investor_tier = 'professional', investor_subscription_status = 'active' WHERE id IN (?, ?)").run(IVY, IAN);
const TERMS = ['target_raise', 'amount', 'minimum_check', 'capital_committed', 'valuation_cap', 'carry_pct', 'closing_deadline', 'description', 'website', 'notes', 'lead_partner_name', 'project_founder_id'];

test('L8 · before the NDA the deal page is the teaser; with it, the terms; staff and the founder always', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  onProfessional(db);
  const page = async (who: number) => { const r = await call(env(db), who, `/api/deals/${dealId}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const gated = await page(IAN);
  assert.deepEqual([gated.id, gated.project_name, gated.instrument, gated.currency, gated.nda_required, gated.released_terms], [dealId, 'Harbor Ledger', 'SAFE', 'USD', true, { status: 'nda_required' }]);
  for (const k of TERMS) assert.equal(k in gated, false, k);
  for (const who of [IVY, SUPER, PARTNER, FOUNDER]) { const full = await page(who); assert.deepEqual([full.target_raise, full.nda_required], [1000000, undefined], String(who)); }
  const free = await page(COM);
  assert.deepEqual([free.plan_limited, free.nda_required, free.target_raise, free.closing_deadline, free.capital_committed, Number(free.my_commitment.amount)], [true, true, null, undefined, undefined, 50000], 'on the Free plan too, and their own commitment stays theirs');
  assert.equal((await call(env(db), UNA, `/api/deals/${dealId}`)).status, 403);

  // A deal that never went through a release keeps today's page.
  db.exec(`INSERT INTO deals (id, project_id, status, target_raise) VALUES (900, 10, 'active', 5); INSERT INTO deal_invitations (deal_id, investor_user_id, status) VALUES (900, ${IAN}, 'invited')`);
  const legacy = await call(env(db), IAN, '/api/deals/900');
  assert.deepEqual([legacy.body.target_raise, legacy.body.nda_required], [5, undefined]);
});

test('L9 · every other place that says the terms withholds them too, and says it does', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  onProfessional(db);
  db.prepare("UPDATE deals SET valuation_cap = 9000000, closing_deadline = '2027-01-15' WHERE id = ?").run(dealId);
  const e = env(db);
  for (const who of [IVY, IAN]) {
    const has = who === IVY;
    const add = await call(e, who, '/api/deal-flow', 'POST', { deal_id: dealId });
    assert.ok(add.status < 300, JSON.stringify(add.body));
    const flow = (await call(e, who, '/api/deal-flow')).body.items[0];
    assert.deepEqual([flow.ask, flow.nda_required], has ? [1000000, undefined] : [null, true], 'their own deal flow');

    const pdf = await buildDealSummary(e, { user: user(who), company: null, id: dealId, deal: { project_id: PROJ } }, { preparedOn: '4 Dec 2026' });
    const rows = pdf.blocks.filter((b) => ['strip', 'terms'].includes(b.key)).flatMap((b) => b.rows!);
    const at = (label: string) => rows.find((r) => r.label === label)!;
    assert.equal(at('Instrument').value, 'SAFE');
    assert.deepEqual([at('Round').value, at('Valuation cap').value, at('Closes').value], has ? ['$1,000,000', '$9,000,000', '15 Jan 2027'] : ['Not shared', 'Not shared', 'Not shared'], 'the printed summary');
    assert.equal(rows.some((r) => r.note === TERMS_WITHHELD), !has);

    const out: any = { existing: [] };
    await dealSummarySources(e, who, dealId, null, out, true, async () => null as any);
    assert.equal(/Target raise|Closing date/.test(out.context.join('\n')), has, 'what a draft is written from');
    assert.match(out.context.join('\n'), /Instrument: SAFE/);

    db.prepare('INSERT INTO investor_dealroom_members (investor_user_id, deal_id) VALUES (?, ?)').run(who, dealId);
    assert.equal((await dealClosingEvents(e, who, '2027-01-01', '2027-02-01')).length, has ? 1 : 0, 'the calendar');

    db.prepare("INSERT INTO investor_profiles (user_id, sectors_json, ticket_min_usd, ticket_max_usd) VALUES (?, '[\"fintech\"]', 10000, 20000)").run(who);
    const fits = { 'the fit': (await call(e, who, `/api/deals/fit?ids=${dealId}`)).body.items[0], 'the investment case': (await call(e, who, `/api/deals/${dealId}/case`)).body.thesis_fit.fit };
    for (const [where, fit] of Object.entries(fits)) {
      const ticket = fit.criteria.find((x: any) => x.key === 'ticket');
      assert.deepEqual([ticket.state, ticket.reason === TERMS_WITHHELD.replace('Shown', 'The minimum check is shown')], has ? ['outside', false] : ['not_recorded', true], where);
    }
  }
});

test('L10 · a release that is withdrawn or archived keeps its terms from an investor without the NDA', async () => {
  for (const action of ['withdraw', 'archive']) {
    const db = freshDb();
    const { uid, dealId } = await released(db);
    onProfessional(db);
    const ended: any = await endRelease(env(db), user(SUPER), uid, { action, reason: 'Synthetic reason', operation_key: key('w'), release_uid: String(row(db, 'SELECT uid AS u FROM deal_preparation_releases').u) }, deps());
    assert.equal(ended.ok, true, JSON.stringify(ended));
    for (const [who, target] of [[IAN, undefined], [IVY, 1000000]] as const) {
      const page = (await call(env(db), who, `/api/deals/${dealId}`)).body;
      const [listed] = await list(db, who);
      assert.deepEqual([page.target_raise, page.minimum_check, listed.target_raise], [target, target && 25000, target], `${action} ${who}`);
      assert.deepEqual([page.nda_required, listed.nda_required], target ? [undefined, undefined] : [true, true]);
    }
  }
});

test('L11 · a thesis match never rests on a withheld minimum check, and the closing overview withholds the total', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  // Answered invitations leave the invitation source, so the round can come back as a thesis match.
  db.exec("UPDATE deal_invitations SET status = 'interested'");
  for (const who of [IVY, IAN]) {
    db.prepare("INSERT INTO investor_profiles (user_id, sectors_json, ticket_min_usd, ticket_max_usd) VALUES (?, '[\"fintech\"]', 10000, 100000)").run(who);
    const match = (await inbox(db, who)).items.find((i: any) => i.source === 'thesis' && i.deal_id === dealId);
    assert.equal(!!match?.reasons.includes('ticket'), who === IVY, String(who));
  }
  db.prepare("UPDATE deals SET status = 'funded' WHERE id = ?").run(dealId);
  const overview = async (who: number) => { const d = (await call(env(db), who, '/api/deals/closing-overview')).body.deals[0]; return [d.capital_committed, d.nda_required]; };
  assert.deepEqual([await overview(IAN), await overview(IVY), await overview(FOUNDER), await overview(PARTNER)], [[null, true], [50000, undefined], [50000, undefined], [50000, undefined]]);
});

test('L12 · a firm\'s shared deal flow names an invited release only to its seats that are on it', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (90, 'co-90', 'Synthetic Firm');
    INSERT INTO user_company_links (uid, user_id, company_id) VALUES ('l-1', ${IVY}, 90), ('l-2', ${UNA}, 90);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (${FOUNDER}, ${UNA}, 'active');
    INSERT INTO deals (id, project_id, status) VALUES (900, ${PROJ}, 'active')`);
  const firm = (who: number, path = '', method = 'GET', body?: unknown) => call(env(db), who, `/api/deal-flow${path}`, method, body, 90);
  for (const id of [dealId, 900]) assert.equal((await firm(IVY, '', 'POST', { deal_id: id })).status, 201);
  const seen = async (who: number) => (await firm(who)).body.items.map((i: any) => i.deal_id).sort();
  assert.deepEqual([await seen(IVY), await seen(UNA)], [[dealId, 900].sort(), [900]]);
  assert.deepEqual([(await firm(UNA)).body.by_stage.sourcing, (await firm(UNA, `/${dealId}/events`)).status, (await firm(IVY, `/${dealId}/events`)).status], [1, 404, 200]);
  assert.equal((await firm(UNA, `/${dealId}/pass`, 'POST', { reason: 'early' })).status, 404);
  // Far ahead: the route refuses a revisit date that has passed.
  assert.equal((await firm(IVY, `/${dealId}/pass`, 'POST', { reason: 'early', revisit: 'date', revisit_at: '2099-12-31' })).status, 200);
  db.exec("UPDATE deal_flow_entries SET revisit_at = '2020-01-01'");
  for (const [who, n] of [[IVY, 1], [UNA, 0]]) assert.deepEqual([(await firm(who, '/passes')).body.total, (await firm(who, '/inbox')).body.items.filter((i: any) => i.source === 'revisit').length], [n, n], String(who));
});

test('L14 · an investor\'s own flow keeps a deal they added, even when they are no longer on the release', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  assert.equal((await call(env(db), IAN, '/api/deal-flow', 'POST', { deal_id: dealId })).status, 201);
  db.prepare('DELETE FROM deal_invitations WHERE investor_user_id = ?').run(IAN);
  const own = (await call(env(db), IAN, '/api/deal-flow')).body.items;
  assert.deepEqual(own.map((i: any) => i.deal_id), [dealId]);
});

test('L13 · when a deal was released more than once, the audience of the latest release decides', async () => {
  const db = freshDb();
  const { uid, dealId } = await released(db);
  onProfessional(db);
  const ended: any = await endRelease(env(db), user(SUPER), uid, { action: 'withdraw', reason: 'Synthetic reason', operation_key: key('w'), release_uid: String(row(db, 'SELECT uid AS u FROM deal_preparation_releases').u) }, deps());
  assert.equal(ended.ok, true, JSON.stringify(ended));
  const copy = (table: string, id: number, over: Record<string, unknown>) => {
    const { id: _id, ...rest } = row(db, `SELECT * FROM ${table} WHERE id = ?`, id); const next = { ...rest, ...over };
    return Number(db.prepare(`INSERT INTO ${table} (${Object.keys(next).join(', ')}) VALUES (${Object.keys(next).map(() => '?').join(', ')})`).run(...Object.values(next) as any[]).lastInsertRowid);
  };
  const first = row(db, 'SELECT id, revision_id FROM deal_preparation_releases');
  for (const [n, audience, target] of [[8, 'marketplace_teaser', 1000000], [9, 'invited', undefined]] as const) {
    const revision = copy('deal_preparation_revisions', first.revision_id, { uid: `rev-later-${n}`, revision_no: n });
    copy('deal_preparation_releases', first.id, { uid: `rel-later-${n}`, audience, revision_id: revision });
    assert.equal((await call(env(db), IAN, `/api/deals/${dealId}`)).body.target_raise, target, `the latest release is ${audience}`);
  }
});

test('L15 · the round, a stage\'s amounts and the answer to a commitment send no total before the NDA', async () => {
  const db = freshDb();
  const { dealId } = await released(db);
  onProfessional(db);
  const e = env(db);
  const active = async (who: number) => { const r = await call(e, who, '/api/deals/funnel'); return r.body.stages.find((s: any) => s.stage === 'active'); };
  const round = async (who: number) => (await call(e, who, `/api/deals/${dealId}/round`)).body;
  assert.deepEqual(await round(IAN), { investors: null, confirmed_total: null, pending_total: null, currency: 'USD', nda_required: true });
  assert.deepEqual(await round(IVY), { investors: 1, confirmed_total: 50000, pending_total: 0, currency: 'USD' });
  const amounts = (s: any) => [s.count, s.total_target, s.total_committed, s.terms_withheld];
  assert.deepEqual(amounts(await active(IAN)), [1, 0, 0, 1], 'counted, with its amounts left out');
  for (const who of [IVY, SUPER, PARTNER]) assert.deepEqual(amounts(await active(who)), [1, 1000000, 50000, 0], String(who));
  db.exec("INSERT INTO deals (id, project_id, status, target_raise) VALUES (900, 10, 'active', 5)");
  assert.deepEqual(amounts(await active(IAN)), [2, 5, 0, 1], 'another deal in the stage still adds up');
  db.exec(`UPDATE users SET kyc_status = 'approved' WHERE id IN (${IAN}, ${IVY})`);
  const said = async (who: number) => { const r = await call(e, who, `/api/deals/${dealId}/commitments`, 'POST', { amount: 30000 }); assert.equal(r.status, 200, JSON.stringify(r.body)); return [r.body.capital_committed, r.body.nda_required]; };
  assert.deepEqual(await said(IAN), [null, true]);
  assert.deepEqual(await said(IVY), [50000, undefined]);
  // The minimum is a term too: an investor who is not on the deal is refused the same way for any amount.
  db.exec(`UPDATE users SET kyc_status = 'approved' WHERE id = ${UNA}`);
  const refusals = [];
  for (const amount of [1, 900000]) { const r = await call(e, UNA, `/api/deals/${dealId}/commitments`, 'POST', { amount }); refusals.push([r.status, r.body.detail]); }
  assert.deepEqual(refusals[0], refusals[1]);
  assert.equal(refusals[0][0], 403);
});

test('L7 · the reader inventory accepts dealDiscovery for the guard only while dealDiscovery is itself guarded', () => {
  const root = mkdtempSync(join(tmpdir(), 'd5458-'));
  const src = join(root, 'cloudflare-worker/src/services'); const doc = join(root, 'documentation/architecture/decisions');
  mkdirSync(src, { recursive: true }); mkdirSync(doc, { recursive: true });
  const DISC = 'cloudflare-worker/src/services/dealDiscovery.ts'; const FLOW = 'cloudflare-worker/src/services/flow.ts';
  const problems = (discovery: string, flow: string, cls = 'guarded') => {
    writeFileSync(join(root, DISC), `${discovery}\nconst a = 'SELECT 1 FROM deals';`); writeFileSync(join(root, FLOW), `${flow}\nconst a = 'SELECT 1 FROM deals';`);
    writeFileSync(join(doc, 'D5454.md'), `<!-- d5454-inventory:begin -->\n| \`${DISC}\` | ${cls} | x |\n| \`${FLOW}\` | guarded | x |\n<!-- d5454-inventory:end -->`);
    return checkReaders(root).map((x: string) => x.split(':')[0]);
  };
  const GUARD = "import { a } from './dealPreparation';"; const VIA = "import { b } from './dealDiscovery';";
  try {
    assert.deepEqual(problems(GUARD, VIA), []);
    assert.deepEqual(problems('', VIA), [DISC], 'dealDiscovery itself must call the guard');
    assert.deepEqual(problems(GUARD, VIA, 'structural'), [FLOW]);
    assert.deepEqual(problems(GUARD, ''), [FLOW]);
    assert.deepEqual(problems(VIA, GUARD), [DISC], 'and not through itself');
  } finally { rmSync(root, { recursive: true, force: true }); }
  assert.deepEqual(checkReaders(), [], 'the real tree');
});
