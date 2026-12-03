/**
 * D9563 (#9563) — who may write a team reply into a customer chat thread.
 *
 * `POST /api/customer-chat/slack-reply` is called by Slack when the team answers a customer. These tests hold:
 *   - no signing secret: 503, and nothing is written;
 *   - an unsigned, stale or wrongly signed request: 401, nothing written, the registration handshake included;
 *   - a signed reply lands on the thread Slack names and on no other;
 *   - a placeholder thread is matched only for a reply inside a thread while exactly one placeholder waits;
 *   - two replies arriving together claim one placeholder once, for one Slack thread.
 *
 * Synthetic users and threads only. The secret below is a fixture, not a credential.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/customer_chat_slack_reply_9563.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import customerChat, { slackSigned } from '../src/routes/customer_chat.ts';
import { d1Over } from './_d1_sqlite.mjs';

const SCHEMA = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/migrations/056_customer_chat_threads.sql'), 'utf8');
const SECRET = 'synthetic-9563-signing-fixture';
const CHANNEL = 'C0SYNTHETIC1';
const ALICE = 11, BORIS = 12;

function world(seed = '') {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  if (seed) db.exec(seed);
  return db;
}
/** `secret: null` is an environment with no signing secret at all. */
const env = (db: DatabaseSync, secret: string | null = SECRET) =>
  ({ DB: d1Over(db), ENVIRONMENT: 'production', ...(secret === null ? {} : { SLACK_SIGNING_SECRET: secret }) }) as any;
/** The route's clock, fixed by `clock(t)` in every test: the signature window is measured against it. */
const NOW_MS = 1764500400_000;
const clock = (t: { mock: { method: (o: object, m: string, f: () => number) => unknown } }) => { t.mock.method(Date, 'now', () => NOW_MS); };
const now = () => String(NOW_MS / 1000);
const sign = (ts: string, raw: string, secret = SECRET) => `v0=${createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex')}`;

async function post(e: any, body: unknown, opts: { ts?: string; sig?: string | null; raw?: string } = {}) {
  const raw = opts.raw ?? JSON.stringify(body);
  const ts = opts.ts ?? now();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.sig !== null) {
    headers['x-slack-request-timestamp'] = ts;
    headers['x-slack-signature'] = opts.sig ?? sign(ts, raw);
  }
  const res = await customerChat.request('/slack-reply', { method: 'POST', headers, body: raw }, e);
  return { status: res.status, json: await res.json() as any };
}
const reply = (over: Record<string, unknown> = {}) => ({
  type: 'event_callback',
  event: { type: 'message', channel: CHANNEL, ts: '1764500100.000200', thread_ts: '1764500000.000100', text: 'Synthetic reply', ...over },
});
const messages = (db: DatabaseSync) => (db.prepare('SELECT thread_id, direction, body FROM customer_chat_messages ORDER BY id').all() as any[])
  .map((m) => ({ thread_id: m.thread_id, direction: m.direction, body: m.body }));
const threadTs = (db: DatabaseSync, id: number) => (db.prepare('SELECT slack_thread_ts AS ts FROM customer_chat_threads WHERE id = ?').get(id) as any).ts;

const TWO_THREADS = `
  INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
    (1, ${ALICE}, '${CHANNEL}', '1764500000.000100', 'Synthetic A'),
    (2, ${BORIS}, '${CHANNEL}', '1764500050.000300', 'Synthetic B');`;

test('no signing secret: the endpoint answers 503 and writes nothing, signed or not', async (t) => {
  clock(t);
  const db = world(TWO_THREADS);
  for (const secret of [null, ''] as const) {
    const unsigned = await post(env(db, secret), reply(), { sig: null });
    assert.equal(unsigned.status, 503);
    assert.equal(unsigned.json.error, 'slack_reply_unconfigured');
    assert.equal((await post(env(db, secret), reply())).status, 503, 'a signature was accepted with no secret to check it against');
    assert.equal((await post(env(db, secret), { type: 'url_verification', challenge: 'synthetic' }, { sig: null })).status, 503);
  }
  assert.deepEqual(messages(db), []);
});

test('unsigned, stale and wrongly signed requests are refused before the body is read', async (t) => {
  clock(t);
  const db = world(TWO_THREADS);
  const e = env(db);
  const cases: Array<[string, Parameters<typeof post>[2], string]> = [
    ['no signature headers', { sig: null }, 'stale_request'],
    ['signed with another secret', { sig: sign(now(), JSON.stringify(reply()), 'another-synthetic-secret') }, 'bad_signature'],
    ['an empty signature', { sig: '' }, 'bad_signature'],
    ['six minutes old', { ts: String(NOW_MS / 1000 - 360) }, 'stale_request'],
    ['six minutes ahead', { ts: String(NOW_MS / 1000 + 360) }, 'stale_request'],
    ['five minutes old, the edge', { ts: String(NOW_MS / 1000 - 300), sig: 'v0=synthetic' }, 'bad_signature'],
    ['a timestamp that is not a number', { ts: 'NaN' }, 'stale_request'],
  ];
  for (const [name, opts, code] of cases) {
    const r = await post(e, reply(), opts);
    assert.equal(r.status, 401, name);
    assert.equal(r.json.error, code, name);
  }
  // A signature made for one body does not carry another.
  const ts = now();
  const moved = await post(e, reply({ text: 'Synthetic other text' }), { ts, sig: sign(ts, JSON.stringify(reply())) });
  assert.equal(moved.status, 401);
  // The handshake is signed like any event: unsigned, no challenge is echoed.
  const hand = await post(e, { type: 'url_verification', challenge: 'synthetic-challenge' }, { sig: null });
  assert.equal(hand.status, 401);
  assert.equal(hand.json.challenge, undefined);
  // Not JSON, unsigned: refused for the signature, never parsed.
  assert.equal((await post(e, null, { raw: '{not json', sig: null })).status, 401);
  assert.deepEqual(messages(db), []);
});

test('a signed request: the handshake answers, a reply lands on the thread Slack names and no other', async (t) => {
  clock(t);
  const db = world(TWO_THREADS);
  const e = env(db);
  const hand = await post(e, { type: 'url_verification', challenge: 'synthetic-challenge' });
  assert.deepEqual([hand.status, hand.json], [200, { challenge: 'synthetic-challenge' }]);
  assert.equal((await post(e, null, { raw: '{not json' })).status, 400, 'a signed body that is not JSON');

  const a = await post(e, reply({ text: 'For the first customer' }));
  assert.deepEqual([a.status, a.json], [200, { ok: true }]);
  const b = await post(e, reply({ thread_ts: '1764500050.000300', text: 'For the second customer' }));
  assert.equal(b.status, 200);
  assert.deepEqual(messages(db), [
    { thread_id: 1, direction: 'out', body: 'For the first customer' },
    { thread_id: 2, direction: 'out', body: 'For the second customer' },
  ]);
  // The same thread id in another channel is no one's thread.
  const elsewhere = await post(e, reply({ channel: 'C0SYNTHETIC2', text: 'Wrong channel' }));
  assert.deepEqual(elsewhere.json, { ok: true, unmatched: true });
  // A bot's own echo and an event that is not a message write nothing.
  assert.deepEqual((await post(e, reply({ bot_id: 'B0SYNTHETIC' }))).json, { ok: true, ignored: true });
  assert.deepEqual((await post(e, { type: 'event_callback', event: { type: 'reaction_added' } })).json, { ok: true, ignored: true });
  assert.equal(messages(db).length, 2);
});

test('a placeholder thread is matched only for a reply in a thread while exactly one placeholder waits', async (t) => {
  clock(t);
  const one = `INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
    (5, ${ALICE}, '${CHANNEL}', 'pending:${ALICE}:1', 'Synthetic A');`;
  // One placeholder, a top-level channel message: not a reply to anyone.
  {
    const db = world(one);
    const r = await post(env(db), reply({ thread_ts: undefined, text: 'A message to the channel' }));
    assert.deepEqual(r.json, { ok: true, unmatched: true });
    const same = await post(env(db), reply({ thread_ts: '1764500100.000200', ts: '1764500100.000200', text: 'A thread root' }));
    assert.deepEqual(same.json, { ok: true, unmatched: true });
    assert.deepEqual(messages(db), []);
    assert.equal(threadTs(db, 5), `pending:${ALICE}:1`);
  }
  // One placeholder, a reply in a thread: reconciled, and the next reply takes the exact match.
  {
    const db = world(one);
    assert.deepEqual((await post(env(db), reply({ text: 'First reply' }))).json, { ok: true });
    assert.equal(threadTs(db, 5), '1764500000.000100');
    assert.deepEqual((await post(env(db), reply({ ts: '1764500200.000400', text: 'Second reply' }))).json, { ok: true });
    assert.deepEqual(messages(db).map((m) => [m.thread_id, m.body]), [[5, 'First reply'], [5, 'Second reply']]);
  }
  // Two customers waiting: a reply cannot be told apart, so it reaches neither.
  {
    const db = world(`${one}
      INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
        (6, ${BORIS}, '${CHANNEL}', 'pending:${BORIS}:2', 'Synthetic B');`);
    assert.deepEqual((await post(env(db), reply({ text: 'Ambiguous reply' }))).json, { ok: true, unmatched: true });
    assert.deepEqual(messages(db), []);
    assert.deepEqual([threadTs(db, 5), threadTs(db, 6)], [`pending:${ALICE}:1`, `pending:${BORIS}:2`]);
  }
  // A placeholder older than 30 minutes, or in another channel, is not waiting.
  {
    const db = world(`INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject, created_at) VALUES
      (7, ${ALICE}, '${CHANNEL}', 'pending:${ALICE}:3', 'Synthetic old', datetime('now', '-31 minutes')),
      (8, ${BORIS}, 'C0SYNTHETIC2', 'pending:${BORIS}:4', 'Synthetic elsewhere', datetime('now'));`);
    assert.deepEqual((await post(env(db), reply({ text: 'Late reply' }))).json, { ok: true, unmatched: true });
    assert.deepEqual(messages(db), []);
  }
});

/** A D1 whose every statement waits a turn, so two requests started together take their steps in turn. */
function inTurn(DB: any) {
  const turn = () => new Promise((r) => setImmediate(r));
  const wrap = (st: any): any => ({
    bind: (...a: unknown[]) => wrap(st.bind(...a)),
    first: async (...a: unknown[]) => { await turn(); return st.first(...a); },
    all: async (...a: unknown[]) => { await turn(); return st.all(...a); },
    run: async (...a: unknown[]) => { await turn(); return st.run(...a); },
  });
  return { ...DB, prepare: (sql: string) => wrap(DB.prepare(sql)) };
}

test('two replies arriving together: one placeholder is claimed once, by one Slack thread', async (t) => {
  // Mutations checked: the claim made by a read and then a write → both replies are stored on the one thread; the
  // "exactly one waiting" test dropped from the claim → a reply is stored while two customers wait; the claim's own
  // "still a placeholder" test dropped → a thread that already had Slack's ts is rewritten; either 30-minute test
  // dropped → the old placeholder is rewritten, or stops the waiting one being claimed; the "no thread holds this
  // ts" test dropped → a second customer's placeholder is given a ts another thread holds; the claim or its count
  // reading every channel → another channel's placeholder is rewritten, or stops this channel's claim.
  clock(t);
  const one = `INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
    (5, ${ALICE}, '${CHANNEL}', 'pending:${ALICE}:1', 'Synthetic A');`;
  const together = async (db: DatabaseSync, a: Record<string, unknown>, b: Record<string, unknown>) => {
    const e = { ...env(db), DB: inTurn(d1Over(db)) };
    return (await Promise.all([post(e, reply(a)), post(e, reply(b))])).map((r) => r.json);
  };
  // Two different Slack threads: a placeholder says nothing about which one is the customer's, so one reply binds
  // it and the other, which is now a reply in some other thread, reaches nobody.
  {
    const db = world(one);
    const out = await together(db,
      { thread_ts: '1764500000.000100', ts: '1764500100.000200', text: 'Reply in thread one' },
      { thread_ts: '1764500010.000900', ts: '1764500110.000300', text: 'Reply in thread two' });
    assert.deepEqual(out.map((j) => !!j.unmatched).sort(), [false, true], JSON.stringify(out));
    const stored = messages(db);
    assert.equal(stored.length, 1, `both replies were stored: ${JSON.stringify(stored)}`);
    const winner = out[0].unmatched ? ['1764500010.000900', 'Reply in thread two'] : ['1764500000.000100', 'Reply in thread one'];
    assert.deepEqual([threadTs(db, 5), stored[0].thread_id, stored[0].body], [winner[0], 5, winner[1]]);
  }
  // The same Slack thread twice: both are the team's replies to that customer.
  {
    const db = world(one);
    const out = await together(db,
      { thread_ts: '1764500000.000100', ts: '1764500100.000200', text: 'First of two' },
      { thread_ts: '1764500000.000100', ts: '1764500101.000300', text: 'Second of two' });
    assert.deepEqual(out, [{ ok: true }, { ok: true }]);
    assert.equal(threadTs(db, 5), '1764500000.000100');
    assert.deepEqual(messages(db).map((m) => [m.thread_id, m.body]).sort(), [[5, 'First of two'], [5, 'Second of two']]);
  }
  // Only the waiting placeholder is rewritten: not a thread that already has Slack's ts, not a placeholder too old to wait.
  {
    const db = world(`${one}
      INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject, created_at) VALUES
        (1, ${BORIS}, '${CHANNEL}', '1764500050.000300', 'Synthetic bound', datetime('now')),
        (7, ${BORIS}, '${CHANNEL}', 'pending:${BORIS}:3', 'Synthetic old', datetime('now', '-31 minutes'));`);
    assert.deepEqual((await post(env(db), reply({ text: 'For the one waiting' }))).json, { ok: true });
    assert.deepEqual([threadTs(db, 1), threadTs(db, 5), threadTs(db, 7)], ['1764500050.000300', '1764500000.000100', `pending:${BORIS}:3`]);
    assert.deepEqual(messages(db).map((m) => [m.thread_id, m.body]), [[5, 'For the one waiting']]);
  }
  // A customer waiting in another channel neither stops this channel's claim nor is touched by it.
  {
    const db = world(`${one}
      INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
        (8, ${BORIS}, 'C0SYNTHETIC2', 'pending:${BORIS}:4', 'Synthetic elsewhere');`);
    assert.deepEqual((await post(env(db), reply({ text: 'For this channel' }))).json, { ok: true });
    assert.deepEqual([threadTs(db, 5), threadTs(db, 8)], ['1764500000.000100', `pending:${BORIS}:4`]);
    assert.deepEqual(messages(db).map((m) => [m.thread_id, m.body]), [[5, 'For this channel']]);
  }
  // A reply that has looked for its thread and not found it, while an earlier reply in the same Slack thread binds
  // the placeholder and a second customer starts waiting: the second customer's placeholder is not given this ts.
  {
    const db = world(one);
    const DB = d1Over(db);
    let raced = false;
    const racing = { ...DB, prepare: (sql: string) => {
      if (!raced && /^\s*UPDATE customer_chat_threads SET slack_thread_ts/.test(sql)) {
        raced = true;
        db.exec(`UPDATE customer_chat_threads SET slack_thread_ts = '1764500000.000100' WHERE id = 5;
          INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES (6, ${BORIS}, '${CHANNEL}', 'pending:${BORIS}:2', 'Synthetic B');`);
      }
      return DB.prepare(sql);
    } };
    assert.deepEqual((await post({ ...env(db), DB: racing }, reply({ text: 'Late in the same thread' }))).json, { ok: true });
    assert.equal(raced, true, 'the fixture never reached the claim');
    assert.deepEqual([threadTs(db, 5), threadTs(db, 6)], ['1764500000.000100', `pending:${BORIS}:2`]);
    assert.deepEqual(messages(db).map((m) => [m.thread_id, m.body]), [[5, 'Late in the same thread']]);
  }
  // Two customers waiting when two replies arrive: neither is claimed, by either.
  {
    const db = world(`${one}
      INSERT INTO customer_chat_threads (id, user_id, slack_channel, slack_thread_ts, subject) VALUES
        (6, ${BORIS}, '${CHANNEL}', 'pending:${BORIS}:2', 'Synthetic B');`);
    const out = await together(db,
      { thread_ts: '1764500000.000100', ts: '1764500100.000200', text: 'Ambiguous one' },
      { thread_ts: '1764500010.000900', ts: '1764500110.000300', text: 'Ambiguous two' });
    assert.deepEqual(out, [{ ok: true, unmatched: true }, { ok: true, unmatched: true }]);
    assert.deepEqual(messages(db), []);
    assert.deepEqual([threadTs(db, 5), threadTs(db, 6)], [`pending:${ALICE}:1`, `pending:${BORIS}:2`]);
  }
});

test('slackSigned: the signature is over the timestamp and the exact body', async () => {
  const at = 1764500000_000;
  const ts = '1764500000';
  const raw = '{"synthetic":true}';
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw), raw, at), 'ok');
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw), `${raw} `, at), 'bad_signature');
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw).slice(0, -1), raw, at), 'bad_signature');
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw).toUpperCase(), raw, at), 'bad_signature');
  assert.equal(await slackSigned(SECRET, '1764500001', sign(ts, raw), raw, at), 'bad_signature');
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw), raw, at + 300_000), 'ok');
  assert.equal(await slackSigned(SECRET, ts, sign(ts, raw), raw, at + 301_000), 'stale_request');
  assert.equal(await slackSigned(SECRET, '', sign(ts, raw), raw, at), 'stale_request');
});
