/** D10818 (#10818) — Channels cards read the caller's own connection for each connector on main, and results count this month. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { channelConnections, channelReadings, connectionSummary } from '../src/services/growChannels.ts';
import { getProviderImpl, registerProvider } from '../src/integrations/registry.ts';
import { d1Over } from './_d1_sqlite.mjs';

const NOW = new Date('2026-12-20T12:00:00Z');
const FOUNDER = { id: 1, role: 'founder', founder_id: 10 } as any;
const CONNECTORS = ['whatsapp', 'telegram', 'mercury', 'meta', 'x', 'tiktok'];
/** Whether this environment holds each sign-in: true, false, or an Error for a check that fails. */
const ready: Record<string, boolean | Error> = {};
for (const key of ['facebook', 'x', 'tiktok']) registerProvider({ ...getProviderImpl(key), key, async ready() { const v = ready[key]; if (v instanceof Error) throw v; return v; } } as any);

function fixture(rows: [number, string, string][] = []) {
  Object.assign(ready, { facebook: true, x: true, tiktok: true });
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE projects(id INTEGER, company_id INTEGER, founder_id INTEGER);
    CREATE TABLE mail_accounts(id INTEGER, uid TEXT, user_id INTEGER, address TEXT, status TEXT, last_error TEXT);
    CREATE TABLE integrations(id INTEGER PRIMARY KEY, user_id INTEGER, provider_key TEXT, status TEXT, last_error TEXT);
    CREATE TABLE lovable_app_links(id INTEGER, uid TEXT, project_id INTEGER, last_status TEXT);
    CREATE TABLE publish_destinations(integration_id INTEGER, company_id INTEGER, provider_key TEXT, enabled INTEGER);
    INSERT INTO projects VALUES (7, 70, 10), (8, 80, 20);`);
  const add = db.prepare('INSERT INTO integrations(user_id, provider_key, status, last_error) VALUES (?, ?, ?, ?)');
  for (const row of rows) add.run(...row, row[1] === 'whatsapp_link' ? null : 'private diagnostic');
  const cards = async (user: any = FOUNDER, support = false, env: any = {}) =>
    Object.fromEntries((await channelConnections({ ...env, DB: d1Over(db) } as any, user, 7, support)).map((c) => [c.key, c]));
  return { db, cards };
}

test('each connector card reads the caller\'s own connection, and never another member\'s', async () => {
  const f = fixture([[1, 'facebook', 'active'], [1, 'x', 'error'], [1, 'tiktok', 'disconnected'], [1, 'mercury', 'active'], [2, 'tiktok', 'active'], [2, 'telegram', 'active']]);
  const cards = await f.cards();
  assert.deepEqual(CONNECTORS.map((k) => [k, cards[k].status]), [['whatsapp', 'not_connected'], ['telegram', 'not_connected'], ['mercury', 'connected'], ['meta', 'connected'], ['x', 'error'], ['tiktok', 'not_connected']]);
  assert.deepEqual(CONNECTORS.map((k) => cards[k].href), ['whatsapp', 'telegram', 'mercury', 'facebook', 'x', 'tiktok'].map((k) => `/account/connectors/${k}`));
  assert.match(cards.x.reason, /needs attention/);
  const text = JSON.stringify(cards);
  assert.doesNotMatch(text, /private diagnostic/);
  for (const k of CONNECTORS) assert.doesNotMatch(JSON.stringify(cards[k]), /No connection exists/);
});

test('either way of connecting WhatsApp counts, and a paused one is not called missing', async () => {
  assert.equal((await fixture([[1, 'whatsapp_link', 'active']]).cards()).whatsapp.status, 'connected');
  assert.equal((await fixture([[1, 'whatsapp', 'disconnected'], [1, 'whatsapp_link', 'paused']]).cards()).whatsapp.status, 'paused');
  assert.equal((await fixture([[1, 'whatsapp', 'error'], [1, 'whatsapp_link', 'active']]).cards()).whatsapp.status, 'connected');
});

test('an active WhatsApp link whose last check failed needs attention', async () => {
  const f = fixture([[1, 'whatsapp_link', 'active']]); f.db.exec("UPDATE integrations SET last_error = 'x'");
  assert.equal((await f.cards()).whatsapp.status, 'error');
});

test('the Overview line says what the cards say, once per account, connected if any mailbox is', async () => {
  const f = fixture([[1, 'facebook', 'active'], [1, 'x', 'error']]);
  f.db.exec("INSERT INTO mail_accounts VALUES (1, 'a', 1, 'a@example.test', 'expired', NULL), (2, 'b', 1, 'b@example.test', 'active', NULL), (3, 'c', 1, 'c@example.test', 'expired', NULL)");
  const rows = await connectionSummary({ DB: d1Over(f.db) } as any, FOUNDER, 7, false); const line = Object.fromEntries(rows.map((r) => [r.name, r.status]));
  assert.equal(rows.length, 11); assert.deepEqual([line.Email, line.Meta, line.X, line.LinkedIn], ['Connected', 'Connected', 'Reconnect', 'Needs approval']);
  assert.ok(rows.every((r) => r.status)); assert.doesNotMatch(JSON.stringify(rows), /example\.test/);
});

test('a connector this environment has not set up is not offered; a failed check is unreadable; a held connection still shows', async () => {
  const f = fixture([[1, 'x', 'active']]);
  Object.assign(ready, { facebook: false, x: false, tiktok: new Error('synthetic') });
  const cards = await f.cards();
  assert.deepEqual([cards.meta.status, cards.meta.href, cards.meta.permission], ['not_offered', null, null]);
  assert.match(cards.meta.reason, /not turned this connection on/);
  assert.equal(cards.tiktok.status, 'unreadable'); assert.match(cards.tiktok.reason, /not a sign it is disconnected/);
  assert.equal(cards.x.status, 'connected');
});

test('a profile that cannot hold the connection is told so, and a plan without X says so before Connect', async () => {
  const f = fixture();
  const partner = await f.cards({ id: 3, role: 'partner', founder_id: null });
  assert.equal(partner.meta.status, 'not_offered'); assert.match(partner.meta.reason, /profile does not hold/);
  assert.equal(partner.whatsapp.status, 'not_connected');
  const free = await f.cards();
  assert.equal(free.x.status, 'not_connected'); assert.match(free.x.reason, /plan does not include/); assert.equal(free.meta.reason, null);
});

test('accounts with no connector keep their own words, and Beehiiv is on the Publish card only', async () => {
  const cards = await fixture().cards();
  assert.deepEqual([cards.linkedin.status, cards.google_ads_youtube.status], ['needs_approval', 'not_offered']);
  assert.match(cards.google_ads_youtube.reason, /^No connection exists yet/);
  assert.match(cards.publish.permission, /Beehiiv/);
  assert.equal(Object.values(cards).filter((c) => /beehiiv/i.test(JSON.stringify(c))).length, 1);
  assert.equal(new Set(Object.keys(cards)).size, 11);
});

test('Publish follows the caller\'s own enabled destination for this company', async () => {
  const status = async (setup: string, rows: [number, string, string][]) => { const f = fixture(rows); f.db.exec(setup); return (await f.cards()).publish.status; };
  const to = (company: number, enabled = 1, key = 'beehiiv') => `INSERT INTO publish_destinations VALUES (1, ${company}, '${key}', ${enabled})`;
  assert.equal(await status(to(70), [[1, 'beehiiv', 'active']]), 'connected');
  assert.equal(await status(to(70), [[1, 'beehiiv', 'error']]), 'error');
  assert.equal(await status(to(70), [[1, 'beehiiv', 'paused']]), 'paused');
  assert.equal(await status(to(70), [[1, 'beehiiv', 'disconnected']]), 'not_connected');
  assert.equal(await status(to(80), [[1, 'beehiiv', 'active']]), 'not_connected');
  assert.equal(await status(to(70, 0), [[1, 'beehiiv', 'active']]), 'not_connected');
  assert.equal(await status(to(70), [[2, 'beehiiv', 'active']]), 'not_connected');
  assert.equal(await status(to(70, 1, 'other'), [[1, 'other', 'active']]), 'not_connected');
});

test('a support session reads no private connection, and a failed read marks each card by name', async () => {
  let reads = 0;
  const cards = await channelConnections({ DB: { prepare() { reads += 1; throw new Error('private'); } } } as any, FOUNDER, 7, true);
  assert.equal(reads, 0);
  assert.deepEqual(cards.filter((c) => c.status === 'unavailable').map((c) => c.key), ['email', ...CONNECTORS, 'lovable', 'publish']);
  assert.deepEqual(cards.filter((c) => c.status !== 'unavailable').map((c) => c.key), ['linkedin', 'google_ads_youtube']);
  const f = fixture(); f.db.exec('DROP TABLE integrations');
  const failed = await f.cards();
  for (const k of [...CONNECTORS, 'publish']) assert.equal(failed[k].status, 'unreadable', k);
  assert.equal(failed.email.status, 'not_connected');
});

test('results count this UTC month; a tag seen only earlier is zero, and a tag never seen is not recorded', async () => {
  const f = fixture();
  f.db.exec(`CREATE TABLE growth_channels(id INTEGER, uid TEXT, project_id INTEGER, name TEXT, state TEXT, kind TEXT, purpose TEXT, owner_user_id INTEGER, utm_source TEXT);
    CREATE TABLE users(id INTEGER, uid TEXT, name TEXT, headshot_r2_key TEXT, is_active INTEGER, founder_id INTEGER);
    CREATE TABLE project_members(project_id INTEGER, user_id INTEGER, status TEXT);
    CREATE TABLE contacts(project_id INTEGER, audience TEXT, utm_json TEXT, created_at TEXT);
    INSERT INTO growth_channels(id, uid, project_id, name, utm_source) VALUES (1, 'now', 7, 'A', 'now'), (2, 'old', 7, 'B', 'old'), (3, 'none', 7, 'C', 'none');`);
  const add = f.db.prepare("INSERT INTO contacts VALUES (7, 'customer', ?, ?)");
  for (const [tag, at] of [['now', '2026-12-01 00:00:00'], ['now', '2026-12-19T10:00:00Z'], ['now', '2026-11-30 23:59:59'], ['now', '2025-12-10 10:00:00'], ['old', '2026-11-30T23:59:59Z']]) add.run(JSON.stringify({ utm_source: tag }), at);
  const { channels } = await channelReadings({ DB: d1Over(f.db) } as any, 7, NOW);
  assert.deepEqual(channels.map((c) => [c.uid, c.results, c.results_reason]), [['now', 2, null], ['old', 0, null], ['none', null, 'Not recorded: no UTM tag']]);
});
