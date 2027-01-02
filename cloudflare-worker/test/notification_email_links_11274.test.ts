// #11274 — a notification email carries its link as an absolute URL, and a weekly digest says how many items it holds.
//
// Every case reads the message Gmail's send endpoint received: its text part and its HTML part.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/notification_email_links_11274.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { flushPendingDigests, notify } from '../src/services/notify.ts';
import { d1Over } from './_d1_sqlite.mjs';

const ME = 41;
// A Monday at 09:00 UTC: the send slot of both cadences.
const SEND_TIME = new Date('2026-10-05T09:00:00Z');

function world(digest: 'off' | 'daily' | 'weekly', extra: Record<string, unknown> = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, notification_prefs TEXT);
    CREATE TABLE activity_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, details TEXT, actor TEXT, user_id INTEGER);
    CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, digest_frequency TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_tz TEXT DEFAULT 'UTC', timezone TEXT);
    CREATE TABLE notification_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT, title TEXT, body TEXT, link TEXT,
      payload TEXT, category TEXT, reason TEXT, created_at TIMESTAMP DEFAULT '2026-10-01 12:00:00', flushed_at TIMESTAMP, flushed_digest_id TEXT);
    INSERT INTO users (id, email) VALUES (${ME}, 'member@example.test');`);
  db.prepare('INSERT INTO user_settings (user_id, digest_frequency) VALUES (?, ?)').run(ME, digest);
  const env: any = { ENVIRONMENT: 'development', DB: d1Over(db), GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'x', GMAIL_REFRESH_TOKEN: 'x', ...extra };
  const buffer = (n: number, link: string | null = '/deals/7') => {
    for (let i = 1; i <= n; i += 1) {
      db.prepare("INSERT INTO notification_outbox (user_id, type, title, body, link, reason) VALUES (?, 'score_generated', ?, 'A body', ?, 'digest')").run(ME, `Item ${i}.`, link);
    }
  };
  return { db, env, buffer };
}

/** Runs `send` with Gmail stubbed; returns the one message's text and HTML. */
async function mailOf(send: () => Promise<unknown>): Promise<{ text: string; html: string }> {
  const real = globalThis.fetch;
  const sent: string[] = [];
  (globalThis as any).fetch = async (url: string, init: any) => {
    const host = new URL(String(url)).hostname;
    if (host === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'fake' }));
    assert.equal(host, 'gmail.googleapis.com');
    sent.push(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString('utf8'));
    return new Response(JSON.stringify({ id: 'fake' }));
  };
  try { await send(); } finally { globalThis.fetch = real; }
  assert.equal(sent.length, 1);
  const part = (type: string) => {
    const m = sent[0].match(new RegExp(`Content-Type: text/${type}[^\\r\\n]*\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([\\s\\S]*?)\\r\\n\\r\\n--`));
    assert.ok(m, `no ${type} part`);
    return Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8');
  };
  return { text: part('plain'), html: part('html') };
}

const now = (env: any, over: Record<string, unknown> = {}) => mailOf(() => notify(env, {
  userId: ME, type: 'capital_call_issued', title: 'Capital call: $5000', body: 'A capital call has been issued.',
  link: '/spinout-lab/investor-workspace', channels: ['email'], ...over,
} as any));

test('#11274: the capital call email holds its link as an absolute URL, in both parts', async () => {
  const URL_ = 'https://axal.vc/spinout-lab/investor-workspace';
  const m = await now(world('off').env);
  assert.equal(m.text, `A capital call has been issued.\n\n${URL_}`);
  assert.ok(m.html.includes(`<br><a href="${URL_}">${URL_}</a>`), m.html);
  const other = await now(world('off', { APP_URL: 'https://preview.example/' }).env, { link: 'inbox' });
  assert.ok(other.text.endsWith('\n\nhttps://preview.example/inbox'), 'the site\'s own root, one slash');
});

test('#11274: an absolute link is kept, one already in the body is not repeated, and no link adds nothing', async () => {
  const out = 'https://provider.example/doc?a=1&b=2';
  const kept = await now(world('off').env, { link: out });
  assert.ok(kept.text.endsWith(`\n\n${out}`));
  assert.ok(kept.html.includes('<a href="https://provider.example/doc?a=1&amp;b=2">'), 'escaped in the HTML');
  const said = await now(world('off').env, { link: out, body: `Open ${out} today.` });
  assert.equal(said.text, `Open ${out} today.`);
  const plain = await now(world('off').env, { link: undefined, body: 'Nothing <b>to open</b>.' });
  assert.equal(plain.text, 'Nothing <b>to open</b>.');
  assert.doesNotMatch(plain.html, /<a |<b>/);
  const marked = await now(world('off').env, { body: 'A <b>name</b>' });
  assert.ok(marked.html.includes('A &lt;b&gt;name&lt;/b&gt;'), 'a body beside a link is still escaped');
});

test('#11274: each daily digest line holds an absolute URL, in both parts', async () => {
  const w = world('daily');
  w.buffer(2);
  const m = await mailOf(() => flushPendingDigests(w.env, SEND_TIME));
  assert.equal(m.text.match(/^ {2}https:\/\/axal\.vc\/deals\/7$/gm)?.length, 2, m.text);
  assert.equal(m.html.match(/<a href="https:\/\/axal\.vc\/deals\/7">/g)?.length, 2);
});

test('#11274: a weekly digest shows ten of ten, counts what it leaves out, and its heading follows the count', async () => {
  const weekly = async (n: number) => {
    const w = world('weekly');
    w.buffer(n);
    const m = await mailOf(() => flushPendingDigests(w.env, SEND_TIME));
    return { ...m, items: m.html.match(/Item \d+\./g)?.length ?? 0, heading: m.html.match(/<h1[^>]*>([^<]*)</)?.[1] };
  };
  const ten = await weekly(10);
  assert.deepEqual([ten.items, ten.heading], [10, '10 things from your week']);
  assert.doesNotMatch(ten.html, /more in your inbox/);
  const single = await weekly(1);
  assert.deepEqual([single.items, single.heading], [1, 'One thing from your week']);
  assert.equal((await weekly(3)).heading, 'Three things from your week');
  const many = await weekly(27);
  assert.deepEqual([many.items, many.heading], [20, '27 things from your week']);
  assert.match(many.html, /<a href="https:\/\/axal\.vc\/inbox"[^>]*>and 7 more in your inbox<\/a>/);
  assert.equal(many.text.match(/Item \d+\./g)?.length, 27, 'the text part lists every row');
});
