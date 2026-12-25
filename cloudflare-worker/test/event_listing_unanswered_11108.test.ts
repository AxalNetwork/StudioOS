/**
 * D11108 part 5 (#11108): one event row makes one listing on its channel, whatever happens to the answers.
 *
 *   1. Downstream failure: the draft is made and putting it on sale fails → the retry puts the same draft on sale.
 *   2. Lost response: the channel takes the create and the answer is lost → nothing creates it again, and the row says so.
 *   3. Process interruption: a run dies with the create out → a redelivery waits, then reads unknown; it never creates.
 *   4. Concurrent delivery: two deliveries of one message make one create.
 *   5. Late response: the answer of a run that was given up on is taken, and its listing goes on sale once.
 *   6. Replay and reconciliation: Retry reads the channel first: found → adopted; none → created; cannot tell → unknown still.
 *   7. Recovery: a create the channel refused is still retried, and a 429 too.
 *   8. A cancel or an untick while a call is out leaves no live listing and forgets none.
 *   9. A lost publish answer: the retry finds the event live and says posted.
 *
 * The in-memory Eventbrite below holds the listings it was asked for. Nothing here reaches a network.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/event_listing_unanswered_11108.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { encryptChannelCredentials } from '../src/integrations/secrets.ts';
import { clearSyndicationChannelsForTest, ChannelError } from '../src/services/eventSyndication/channels.ts';
import { CREATE_LOST_MS, markSyndicationDead, runSyndicationJob } from '../src/services/eventSyndication/jobs.ts';
import { onEventCancelled } from '../src/services/eventSyndication/hooks.ts';
import eventSyndication from '../src/routes/event_syndication.ts';
import { fakeAdapter } from './_syndication_fake.ts';

const SECRET = 'synthetic-listing-secret-'.repeat(2);
const HOST = 3, EVENT = 10;
const POST = { syndication_uid: 'syn-1', action: 'post' };

test.after(removeMigratedDatabases);

type Listing = { id: string; status: string; url: string; name: any; start: any; external_ticketing: any; description: any };
/** What the channel does with one call: it can do the work and lose the answer, or do nothing. */
type Fault = 'lost' | 'never' | number | (() => Promise<void> | void) | 'no-id';

/** An Eventbrite that keeps what it was sent. `faults` are taken in order per kind of call; after them it behaves. */
function eventbrite(faults: Partial<Record<'create' | 'publish' | 'list' | 'update', Fault[]>> = {}) {
  const listings: Listing[] = [];
  const took = { create: 0, publish: 0, list: 0, update: 0, cancel: 0 };
  const sold: string[] = [];
  const lists: { more?: boolean; paged?: boolean } = {};
  const real = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (raw: string, init: any = {}) => {
    const u = new URL(String(raw)); const post = init.method === 'POST';
    const one = u.pathname.match(/\/events\/(\d+)\/(?:(publish|cancel)\/)?$/);
    const kind = u.pathname.endsWith('/organizations/555/events/') ? (post ? 'create' : 'list') : one?.[2] ?? (post ? 'update' : 'read');
    if (kind in took) took[kind as 'create'] += 1;
    const fault = faults[kind as 'create']?.shift();
    if (fault === 'never') throw new Error('connection reset');
    if (typeof fault === 'number') return json({ error: 'NOPE' }, fault);
    let out: Response;
    if (kind === 'create') {
      const e = JSON.parse(init.body).event; const id = String(9001 + listings.length);
      listings.push({ id, status: 'draft', url: `https://www.eventbrite.com/e/${id}`, ...e });
      out = json(fault === 'no-id' ? {} : { id, url: `https://www.eventbrite.com/e/${id}` });
    } else if (kind === 'list') {
      // Paged: another event first, and what it was asked to keep on the second page.
      const second = u.searchParams.get('continuation') === 'page-2';
      out = lists.paged && !second ? json({ events: [], pagination: { has_more_items: true, continuation: 'page-2' } }) : json({ events: listings, pagination: { has_more_items: !!lists.more } });
    } else {
      const l = listings.find((x) => x.id === one![1])!;
      if (kind === 'publish') { if (l.status !== 'draft') return json({ error: 'ALREADY_PUBLISHED_OR_DELETED' }, 400); l.status = 'live'; sold.push(l.name.html); }
      if (kind === 'cancel') l.status = 'canceled';
      if (kind === 'update') Object.assign(l, JSON.parse(init.body).event);
      out = json(l);
    }
    if (typeof fault === 'function') await fault();
    if (fault === 'lost') throw new DOMException('timed out', 'TimeoutError');
    return out;
  }) as any;
  return { listings, took, lists, sold, live: () => listings.filter((l) => l.status === 'live').length, restore: () => { globalThis.fetch = real; } };
}

async function world(channel = 'eventbrite') {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO users (id, name, email, role, is_active) VALUES (1, 'Sue Made-up', 'sue@example.test', 'admin', 1), (${HOST}, 'Hana Made-up', 'hana@example.test', 'founder', 1);
    INSERT INTO user_sessions (user_id, jti, factor, assurance_level) VALUES (${HOST}, 'jti-${HOST}', 'password', 'password');
    INSERT INTO events (id, slug, host_user_id, type, title, summary, description, starts_at, ends_at, visibility, status, admin_published, created_at)
      VALUES (${EVENT}, 'founders-evening', ${HOST}, 'meetup', 'Founders evening', 'Drinks', 'A long description.', '2099-03-01T18:00:00Z', '2099-03-01T21:00:00Z', 'public', 'published', 1, '2026-10-01T00:00:00Z');
  `);
  const kv = new Map<string, string>();
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', EVENTBRITE_CLIENT_ID: 'client-made-up', EVENTBRITE_CLIENT_SECRET: 'secret-made-up',
    RATE_LIMITS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } },
  };
  const enc = await encryptChannelCredentials(env, 'acc-eb', { access_token: 'eb-token-made-up', organization_id: '555' });
  db.prepare("INSERT INTO event_channel_accounts (id, uid, channel, owner_kind, external_account_id, display_name, credentials_enc, connected_by, status) VALUES (1, 'acc-eb', ?, 'hq', '555', 'Axal', ?, 1, 'active')").run(channel, enc);
  db.prepare("INSERT INTO event_syndications (uid, event_id, account_id, channel, status) VALUES ('syn-1', ?, 1, ?, 'pending')").run(EVENT, channel);
  const row = () => db.prepare('SELECT * FROM event_syndications WHERE event_id = ?').get(EVENT) as any;
  const app = new Hono<any>().route('/api/events', eventSyndication);
  async function call(method: string, path: string, body: unknown = {}) {
    const token = await new SignJWT({ user_id: HOST, jti: `jti-${HOST}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/events/${EVENT}/syndication${path}`, { method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  /** One delivery. True when the queue would bring it back. */
  const deliver = async (payload = POST, at?: Date) => { try { await runSyndicationJob(env, payload, at ? () => at : undefined); return false; } catch { return true; } };
  /** Every queued job once, as the queue would. */
  const drain = async () => {
    const jobs = db.prepare("SELECT id, payload FROM queue_jobs WHERE job_type = 'event_syndication' AND status = 'pending' ORDER BY id").all() as any[];
    for (const j of jobs) { db.prepare("UPDATE queue_jobs SET status = 'completed' WHERE id = ?").run(j.id); await deliver(JSON.parse(j.payload)); }
    return jobs.map((j) => JSON.parse(j.payload).action);
  };
  const retry = async () => { const r = await call('POST', '/syn-1/retry'); assert.equal(r.status, 200, JSON.stringify(r.body)); await drain(); };
  const logs = () => db.prepare('SELECT action, outcome, detail FROM event_syndication_log ORDER BY id').all() as any[];
  return { db, env, row, call, deliver, drain, retry, logs };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200_000 && !ok(); i++) await new Promise((r) => setImmediate(r)); assert.ok(ok(), 'reached'); };
const SENT = new Date('2026-12-25T12:00:00Z');
const hang = () => new Promise<void>(() => {});

test('1. publishing fails after the draft is made: the retry puts the same draft on sale', async () => {
  // Mutation checked: the id stored only at the end → three drafts.
  for (const fault of [400, 503, 'lost', 'never'] as Fault[]) {
    const w = await world(); const eb = eventbrite({ publish: [fault] });
    try {
      assert.equal(await w.deliver(), true, 'the queue brings it back');
      assert.deepEqual([w.row().status, w.row().post_state, w.row().external_id], ['pending', 'publishing', '9001'], String(fault));
      assert.equal(await w.deliver(), false);
      assert.deepEqual([w.row().status, w.row().sync_state, w.row().external_id, w.row().external_url, w.row().post_state], ['posted', 'in_sync', '9001', 'https://www.eventbrite.com/e/9001', null], String(fault));
      assert.deepEqual([eb.took.create, eb.listings.length, eb.live()], [1, 1, 1]);
    } finally { eb.restore(); w.db.close(); }
  }
});

test('1b. an edit made between the draft and its sale is on the draft before it goes on sale', async () => {
  // Mutation checked: the update left out → the old title goes on sale; its result not stored → a second update.
  const w = await world(); const eb = eventbrite({ publish: [503, 503] });
  try {
    await w.deliver();
    w.db.prepare("UPDATE events SET title = 'Founders night' WHERE id = ?").run(EVENT);
    assert.equal(await w.deliver(), true);
    assert.deepEqual([eb.listings[0].name.html, eb.live(), eb.took.update], ['Founders night', 0, 1]);
    await w.deliver();
    // The third run is the last one, so nothing here waits for a person.
    assert.deepEqual([w.row().status, w.row().sync_state, eb.sold, eb.took.update, eb.listings.length], ['posted', 'in_sync', ['Founders night'], 1, 1]);
    assert.deepEqual(await w.drain(), []);
  } finally { eb.restore(); w.db.close(); }
});

test('1c. the draft cannot be brought up to date: it stays off sale, and the retry does both', async () => {
  const w = await world(); const eb = eventbrite({ publish: [503], update: [503] });
  try {
    await w.deliver();
    w.db.prepare("UPDATE events SET title = 'Founders night' WHERE id = ?").run(EVENT);
    assert.equal(await w.deliver(), true);
    assert.deepEqual([w.row().status, eb.live(), eb.took.publish], ['pending', 0, 1]);
    await w.deliver();
    assert.deepEqual([w.row().status, eb.sold, eb.took.create], ['posted', ['Founders night'], 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('2. the create was taken and its answer lost: no delivery creates it again, and the row says what is not known', async () => {
  // Mutation checked: an unanswered create treated as a refusal → two or three listings.
  for (const fault of ['lost', 'never', 502, 408, 'no-id'] as Fault[]) {
    const w = await world(); const eb = eventbrite({ create: [fault] });
    try {
      assert.equal(await w.deliver(), false, 'an unknown outcome is not retried');
      assert.deepEqual([w.row().status, w.row().post_state], ['failed', 'unknown'], String(fault));
      assert.match(w.row().last_error, /^Eventbrite did not confirm this listing, so it may already exist there\./);
      await w.deliver(); await w.deliver();
      assert.equal(eb.took.create, 1, String(fault));
      assert.ok(!JSON.stringify([w.row(), w.logs()]).includes('eb-token-made-up'));
    } finally { eb.restore(); w.db.close(); }
  }
});

test('2b. the answer came and the row could not take it: unknown, never a second create', async () => {
  const w = await world(); const eb = eventbrite();
  try {
    const env = { ...w.env, DB: { prepare: (sql: string) => { if (/RETURNING status/.test(sql)) throw new Error('D1 is overloaded'); return w.env.DB.prepare(sql); } } };
    await runSyndicationJob(env, POST);
    assert.deepEqual([w.row().status, w.row().post_state, eb.took.create], ['failed', 'unknown', 1]);
    await w.retry();
    assert.deepEqual([w.row().status, w.row().external_id, eb.listings.length, eb.live()], ['posted', '9001', 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('3. a run that died with the create out: a redelivery waits, then reads unknown, and never creates', async () => {
  // Mutation checked: a 'creating' row claimed again → a second create.
  const w = await world(); const eb = eventbrite({ create: [hang] });
  try {
    const t = SENT;
    void w.deliver(POST, t);
    await until(() => eb.took.create === 1);
    assert.equal(await w.deliver(POST, new Date(t.getTime() + CREATE_LOST_MS - 1)), true, 'it may still answer');
    assert.deepEqual([w.row().status, w.row().post_state], ['pending', 'creating']);
    assert.equal(await w.deliver(POST, new Date(t.getTime() + CREATE_LOST_MS)), false);
    assert.deepEqual([w.row().status, w.row().post_state, eb.took.create], ['failed', 'unknown', 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('3b. the retries end with the create still out: the dead letter reads unknown', async () => {
  // Mutation checked: the dead letter leaving 'creating' → Retry waits for ever.
  const w = await world(); const eb = eventbrite({ create: [hang] });
  try {
    void w.deliver(); await until(() => eb.took.create === 1);
    await markSyndicationDead(w.env, POST);
    assert.deepEqual([w.row().status, w.row().post_state], ['failed', 'unknown']);
    assert.match(w.row().last_error, /may already exist/);
    await w.retry();
    assert.deepEqual([w.row().status, eb.took.create, eb.live()], ['posted', 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('4. two deliveries at once make one create', async () => {
  // Mutation checked: the claim without its state condition → two creates.
  const w = await world(); const eb = eventbrite();
  try {
    // All three read the row before any of them claims it.
    let read = 0; const prepare = w.env.DB.prepare.bind(w.env.DB);
    const env = { ...w.env, DB: { prepare: (sql: string) => (!/SELECT \* FROM event_syndications WHERE uid/.test(sql) ? prepare(sql)
      : { bind: (...a: any[]) => ({ first: async () => { const row = await prepare(sql).bind(...a).first(); read += 1; await until(() => read === 3); return row; } }) }) } };
    await Promise.all([1, 2, 3].map(() => runSyndicationJob(env, POST).catch(() => {})));
    await w.deliver();
    assert.deepEqual([w.row().status, eb.took.create, eb.listings.length, eb.live()], ['posted', 1, 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('5. a late answer: the run that was given up on hands in its listing, once', async () => {
  // Mutation checked: the answer refused on a failed row → the listing is lost and the row stays unknown.
  let answer!: () => void;
  const w = await world(); const eb = eventbrite({ create: [() => new Promise<void>((r) => { answer = r; })] });
  try {
    const t = SENT;
    const slow = w.deliver(POST, t);
    await until(() => eb.took.create === 1 && !!answer);
    await w.deliver(POST, new Date(t.getTime() + CREATE_LOST_MS));
    assert.equal(w.row().status, 'failed');
    answer(); await slow;
    assert.deepEqual([w.row().status, w.row().external_id, w.row().last_error, eb.took.create, eb.live()], ['posted', '9001', null, 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('5b. a late answer after a newer create took the row: refused, and the log names the extra listing', async () => {
  // Mutation checked: the answer written without its run → the newer listing's id is overwritten.
  let answer!: () => void;
  const w = await world(); const eb = eventbrite({ create: [() => new Promise<void>((r) => { answer = r; })] });
  try {
    const t = SENT;
    const slow = w.deliver(POST, t);
    await until(() => eb.took.create === 1 && !!answer);
    await w.deliver(POST, new Date(t.getTime() + CREATE_LOST_MS));
    const made = eb.listings.pop()!; // Eventbrite's list does not show it yet
    await w.retry();
    const kept = w.row().external_id;
    eb.listings.push({ ...made, id: '7777' });
    answer(); await slow;
    assert.deepEqual([w.row().status, w.row().external_id, eb.took.create], ['posted', kept, 2]);
    assert.match(w.logs().at(-1).detail, /^An earlier try also made listing 9001 on Eventbrite/);
  } finally { eb.restore(); w.db.close(); }
});

test('6. Retry after an unknown outcome reads the channel first: a listing there is adopted', async () => {
  // Mutation checked: the check skipped → a second listing.
  const w = await world(); const eb = eventbrite({ create: ['lost'] });
  try {
    await w.deliver();
    await w.retry();
    assert.deepEqual([w.row().status, w.row().external_id, w.row().last_error, eb.took.list, eb.took.create, eb.live()], ['posted', '9001', null, 1, 1, 1]);
    await w.drain();
    assert.deepEqual([w.row().sync_state, eb.took.update], ['in_sync', 1], 'and brought up to date');
  } finally { eb.restore(); w.db.close(); }
});

test('6a. the listing is on a later page of the channel\'s list: found, not made again', async () => {
  // Mutation checked: only the first page read → a second listing.
  const w = await world(); const eb = eventbrite({ create: ['lost'] });
  try {
    await w.deliver(); eb.lists.paged = true;
    await w.retry();
    assert.deepEqual([w.row().status, w.row().external_id, eb.took.list, eb.took.create], ['posted', '9001', 2, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('6a2. a channel with no draft step: the listing found there is brought up to date by an update', async () => {
  const w = await world('luma');
  const luma = fakeAdapter('luma', { create: async () => { throw new ChannelError('No answer.'); }, find: async () => ({ external_id: 'ext-kept', external_url: null }) });
  try {
    await w.deliver();
    await w.retry();
    assert.deepEqual([w.row().status, w.row().sync_state, w.row().external_id], ['posted', 'pending', 'ext-kept']);
    assert.deepEqual(await w.drain(), ['update']);
    assert.deepEqual([w.row().sync_state, luma.calls.map((c) => [c.op, c.external_id])], ['in_sync', [['update', 'ext-kept']]]);
  } finally { clearSyndicationChannelsForTest(); w.db.close(); }
});

test('6b. Retry finds none in a complete read: the event is listed once', async () => {
  const w = await world(); const eb = eventbrite({ create: ['never'] });
  try {
    await w.deliver();
    await w.retry();
    assert.deepEqual([w.row().status, eb.took.create, eb.listings.length, eb.live()], ['posted', 2, 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('6c. Retry cannot tell: nothing is created, whatever stopped the read', async () => {
  // Mutation checked: `find`'s throw read as none; a partial page read as complete; a twin ignored → each creates again.
  const cases: Array<[string, (eb: ReturnType<typeof eventbrite>) => void, Fault[]]> = [
    ['the list fails', () => {}, [503]],
    ['the list is refused', () => {}, [403]],
    ['only part of the list', (eb) => { eb.listings.length = 0; eb.lists.more = true; }, []],
    ['the same event with no readable link', (eb) => { eb.listings[0].external_ticketing = null; eb.listings[0].description = null; }, []],
    ['two listings with the link', (eb) => { eb.listings.push({ ...eb.listings[0], id: '9002' }); }, []],
  ];
  for (const [name, set, list] of cases) {
    const w = await world(); const eb = eventbrite({ create: ['lost'], list });
    try {
      await w.deliver(); set(eb);
      await w.retry();
      assert.deepEqual([w.row().status, w.row().post_state, eb.took.create], ['failed', 'unknown', 1], name);
      assert.match(w.row().last_error, /may already exist/, name);
    } finally { eb.restore(); w.db.close(); }
  }
});

test('6d. a channel that cannot be read stays unknown on Retry', async () => {
  const w = await world('luma'); const at = { fail: true };
  const luma = fakeAdapter('luma', { failWith: () => (at.fail ? new ChannelError('Luma could not be reached.', null) : null) });
  try {
    await w.deliver(); at.fail = false;
    await w.retry();
    assert.deepEqual([w.row().status, w.row().post_state, luma.calls.length], ['failed', 'unknown', 0]);
    assert.match(w.row().last_error, /Luma cannot be checked from here/);
  } finally { clearSyndicationChannelsForTest(); w.db.close(); }
});

test('7. a create the channel refused made nothing, so it is retried', async () => {
  // Mutation checked: every failed create read as unknown → no second call.
  for (const status of [400, 401, 429]) {
    const w = await world(); const eb = eventbrite({ create: [status] });
    try {
      assert.equal(await w.deliver(), true);
      assert.deepEqual([w.row().status, w.row().post_state], ['pending', null], String(status));
      assert.equal(await w.deliver(), false);
      assert.deepEqual([w.row().status, eb.took.create, eb.took.list, eb.live()], ['posted', 2, 0, 1]);
    } finally { eb.restore(); w.db.close(); }
  }
});

test('8. the event is cancelled while the create is out: the draft never goes on sale', async () => {
  const w = await world();
  const eb = eventbrite({ create: [async () => { await onEventCancelled(w.env, EVENT); }] });
  try {
    await w.deliver();
    assert.deepEqual([w.row().status, w.row().external_id, w.row().post_state, eb.took.publish, eb.live()], ['cancelled', '9001', 'created', 0, 0]);
  } finally { eb.restore(); w.db.close(); }
});

test('8b. cancelled while the publish is out: the listing is cancelled on the channel', async () => {
  // Mutation checked: the close without its 'publishing' branch → a live listing for a cancelled event.
  const w = await world();
  const eb = eventbrite({ publish: [async () => { await onEventCancelled(w.env, EVENT); }] });
  try {
    await w.deliver();
    assert.deepEqual(await w.drain(), ['cancel']);
    assert.deepEqual([w.row().status, eb.live(), eb.listings[0].status], ['cancelled', 0, 'canceled']);
  } finally { eb.restore(); w.db.close(); }
});

test('8b2. made private while the publish is unconfirmed: the next delivery takes it down', async () => {
  // Mutation checked: the run-time check only skipping the row → the listing stays on sale.
  const w = await world(); const eb = eventbrite({ publish: ['lost'] });
  try {
    await w.deliver();
    w.db.prepare("UPDATE events SET visibility = 'private' WHERE id = ?").run(EVENT);
    await w.deliver();
    assert.deepEqual(await w.drain(), ['withdraw']);
    assert.deepEqual([w.row().status, eb.live()], ['withdrawn', 0]);
  } finally { eb.restore(); w.db.close(); }
});

test('8c. a channel whose create goes live at once: cancelled meanwhile, it is taken down', async () => {
  // Mutation checked: no takedown for a closed row → the listing stays up.
  const w = await world('luma');
  const luma = fakeAdapter('luma'); const create = luma.adapter.create;
  const swap = fakeAdapter('luma', { create: async (e, i) => { const r = await create(e, i); await onEventCancelled(w.env, EVENT); return r; } });
  try {
    await w.deliver();
    assert.deepEqual(await w.drain(), ['cancel']);
    assert.deepEqual([w.row().status, luma.calls.length, swap.calls.map((c) => [c.op, c.external_id])], ['cancelled', 1, [['cancel', 'ext-luma-1']]]);
  } finally { clearSyndicationChannelsForTest(); w.db.close(); }
});

test('8d. unticking a listing that may exist keeps its row, and ticking it again lists it once', async () => {
  // Mutation checked: the row deleted → the second tick makes a second listing.
  const w = await world(); const eb = eventbrite({ create: ['lost'] });
  const tick = async (on: boolean) => assert.equal((await w.call('PUT', '', { channels: [{ account_uid: 'acc-eb', on }] })).status, 200);
  try {
    w.db.exec('DELETE FROM event_syndications');
    await tick(true); await w.drain();
    await tick(false);
    assert.deepEqual([w.row().status, w.row().post_state], ['withdrawn', 'unknown']);
    await tick(true); await w.drain();
    assert.deepEqual([w.row().status, w.row().external_id, eb.took.create, eb.live()], ['posted', '9001', 1, 1]);
  } finally { eb.restore(); w.db.close(); }
});

test('8e. unticked while the publish is unconfirmed: it is taken down; unticked with nothing out: the row goes', async () => {
  const w = await world(); const eb = eventbrite({ publish: ['lost'] });
  try {
    await w.deliver();
    await w.call('PUT', '', { channels: [{ account_uid: 'acc-eb', on: false }] });
    assert.deepEqual(await w.drain(), ['withdraw']);
    assert.deepEqual([w.row().status, eb.live()], ['withdrawn', 0]);
  } finally { eb.restore(); w.db.close(); }
  const v = await world();
  try {
    await v.call('PUT', '', { channels: [{ account_uid: 'acc-eb', on: false }] });
    assert.equal(v.row(), undefined);
  } finally { v.db.close(); }
});
