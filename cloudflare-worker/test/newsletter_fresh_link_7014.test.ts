/**
 * D7014 (#7014) — the newsletter's "email me a fresh link"
 * (`routes/newsletter_fresh_link.ts`): a pending address gets a new
 * confirmation link, a confirmed one its preferences link, and an unknown,
 * suppressed, unsubscribed or paced address gets the same answer with nothing
 * sent and nothing created. The per-IP cap is the real `rateLimitMiddleware`.
 *
 * The real routers over HTTP, against node:sqlite holding `users` from the
 * baseline plus migration 515. `fetch` is a recorder that plays Gmail (and
 * Turnstile where a test sets its secret), so every email is decoded and read
 * back; nothing leaves the process.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/newsletter_fresh_link_7014.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import newsletterRoutes from '../src/routes/newsletter.ts';
import freshLinkRoutes, { mount, FRESH_LINK_ANSWER } from '../src/routes/newsletter_fresh_link.ts';
import { rateLimitMiddleware, NEWSLETTER_PUBLIC } from '../src/middleware/rateLimit.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const M515 = readFileSync(resolve(ROOT, 'cloudflare-worker/sql/migrations/515_newsletter_lists.sql'), 'utf8');

const KEY = 'unit-test-newsletter-key-d7014';
const IP = '198.51.100.70';
const BASE = 'https://axal.vc';
const ANSWER = JSON.stringify(FRESH_LINK_ANSWER);

type Mail = { to: string; subject: string; text: string };

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(stripForeignKeys(tableFromBaseline(BASELINE, 'users')));
  db.exec(stripForeignKeys(tableFromBaseline(BASELINE, 'insight_subscriptions')));
  db.exec(M515);
  return db;
}

/** Reads an email the Gmail stub received: To, Subject and the decoded text part. */
function decodeMail(body: string): Mail {
  const raw = JSON.parse(body).raw as string;
  const mime = decodeURIComponent(escape(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))));
  const headers = mime.split('\r\n\r\n')[0];
  const textPart = /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n\r\n/.exec(mime)?.[1] || '';
  const text = new TextDecoder().decode(Uint8Array.from(atob(textPart.replace(/\r\n/g, '')), (ch) => ch.charCodeAt(0)));
  const subject = (/^Subject: (.*)$/m.exec(headers)?.[1] || '').trim();
  const word = /^=\?UTF-8\?B\?(.*)\?=$/i.exec(subject);
  return {
    to: /^To: (.*)$/m.exec(headers)?.[1] || '',
    subject: word ? new TextDecoder().decode(Uint8Array.from(atob(word[1]), (ch) => ch.charCodeAt(0))) : subject,
    text,
  };
}

function harness(envExtra: Record<string, unknown> = {}, turnstile = true) {
  const db = freshDb();
  const app = new Hono<any>();
  app.route('/api', newsletterRoutes);
  app.route(mount.path, mount.router);
  const env: Record<string, unknown> = {
    ENVIRONMENT: 'development', JWT_SECRET: ['synthetic', '7014', 'local', 'test', 'seed', 'not', 'a', 'credential'].join('-'), NEWSLETTER_TOKEN_KEY: KEY, APP_URL: BASE,
    GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh',
    DB: d1Over(db), ...envExtra,
  };
  const mails: Mail[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
    if (url.startsWith('https://gmail.googleapis.com/')) {
      mails.push(decodeMail(String(init?.body)));
      return new Response('{}', { status: 200 });
    }
    if (url.startsWith('https://challenges.cloudflare.com/')) return new Response(JSON.stringify({ success: turnstile, 'error-codes': [] }), { status: 200 });
    return new Response('unexpected', { status: 599 });
  }) as unknown as typeof fetch;
  const req = (path: string, init: RequestInit = {}) => app.request(path, {
    ...init, headers: { 'CF-Connecting-IP': IP, ...(init.headers as Record<string, string> || {}) },
  }, env);
  const json = (method: string, path: string, body?: unknown) => req(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ask = (email: string, extra: Record<string, unknown> = {}) => json('POST', '/api/newsletter/fresh-link', { email, turnstileToken: 'tt', ...extra });
  return { db, mails, req, json, ask, restore: () => { globalThis.fetch = realFetch; } };
}

function linkIn(text: string, path: string): string {
  const prefix = `${BASE}${path}?token=`;
  const at = text.indexOf(prefix);
  assert.ok(at >= 0, `no ${path} link in:\n${text}`);
  const rest = text.slice(at + prefix.length);
  const end = rest.search(/[\s&]/);
  return decodeURIComponent(end < 0 ? rest : rest.slice(0, end));
}

/** Lets the next email go: the per-address pacing reads `last_email_at`. */
function unpace(db: InstanceType<typeof DatabaseSync>) {
  db.exec(`UPDATE newsletter_subscribers SET last_email_at = datetime('now', '-1 hour')`);
}

const answerOf = async (res: Response) => `${res.status} ${await res.text()}`;
const count = (db: InstanceType<typeof DatabaseSync>, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number;

async function signUp(h: ReturnType<typeof harness>, email: string, topics: string[]) {
  const res = await h.json('POST', '/api/newsletter/subscribe', { email, topics });
  assert.equal(res.status, 200);
  return linkIn(h.mails.at(-1)!.text, '/newsletter/confirm');
}

const confirmPost = (h: ReturnType<typeof harness>, token: string) =>
  h.req(`/api/newsletter/confirm?token=${encodeURIComponent(token)}`, { method: 'POST', headers: { Accept: 'application/json' } });

test('the router mounts itself under /api/newsletter, and the per-IP bucket names its path', () => {
  assert.equal(mount.path, '/api/newsletter');
  assert.equal(mount.router, freshLinkRoutes);
  assert.equal(NEWSLETTER_PUBLIC.test('/api/newsletter/fresh-link'), true);
  assert.equal(NEWSLETTER_PUBLIC.test('/api/newsletter/fresh-link/x'), false);
});

test('a pending address gets a new confirmation link that works, and the old one is retired', async () => {
  const h = harness();
  try {
    const old = await signUp(h, 'pending@example.test', ['brief', 'events']);
    unpace(h.db);
    const rows = count(h.db, 'newsletter_subscribers');
    const res = await h.ask('Pending@Example.test');
    assert.equal(await answerOf(res), `200 ${ANSWER}`);
    assert.equal(h.mails.length, 2, 'the fresh link was sent');
    const m = h.mails.at(-1)!;
    assert.equal(m.to, 'pending@example.test');
    assert.match(m.subject, /Confirm your subscription/);
    assert.match(m.text, /You chose: The Axal VC Brief, Events\./, 'the topics waiting on the row are named');
    assert.doesNotMatch(m.text, /\/newsletter\/preferences\?token=/, 'a pending address gets no preferences link');
    const fresh = linkIn(m.text, '/newsletter/confirm');
    assert.notEqual(fresh, old);
    assert.equal(count(h.db, 'newsletter_subscribers'), rows, 'no row was added');
    assert.equal((h.db.prepare(`SELECT status FROM newsletter_subscribers`).get() as any).status, 'pending', 'asking for a link confirms nothing');

    assert.equal((await confirmPost(h, old)).status, 410, 'the old link is retired');
    const ok = await confirmPost(h, fresh);
    assert.equal(ok.status, 200, 'the fresh link confirms');
    assert.equal((h.db.prepare(`SELECT status FROM newsletter_subscribers`).get() as any).status, 'confirmed');
  } finally { h.restore(); }
});

test('a confirmed address gets its preferences link and nothing on the row changes', async () => {
  const h = harness();
  try {
    const token = await signUp(h, 'done@example.test', ['brief']);
    assert.equal((await confirmPost(h, token)).status, 200);
    unpace(h.db);
    const before = JSON.stringify(h.db.prepare(`SELECT status, confirm_token_hash, token_version, consented_at FROM newsletter_subscribers`).get());
    const sent = h.mails.length;
    const res = await h.ask('done@example.test');
    assert.equal(await answerOf(res), `200 ${ANSWER}`);
    assert.equal(h.mails.length, sent + 1);
    const m = h.mails.at(-1)!;
    assert.equal(m.to, 'done@example.test');
    assert.match(m.subject, /Your Axal VC subscription/);
    assert.doesNotMatch(m.text, /\/newsletter\/confirm\?token=/, 'a confirmed address gets no confirmation link');
    const prefs = linkIn(m.text, '/newsletter/preferences');
    const read = await h.req(`/api/newsletter/preferences?token=${encodeURIComponent(prefs)}`);
    assert.equal(read.status, 200, 'the preferences link opens');
    assert.equal((await read.json() as any).status, 'confirmed');
    assert.equal(JSON.stringify(h.db.prepare(`SELECT status, confirm_token_hash, token_version, consented_at FROM newsletter_subscribers`).get()), before);
  } finally { h.restore(); }
});

test('an unknown address gets the same answer, nothing sent and no row created', async () => {
  const h = harness();
  try {
    const res = await h.ask('nobody@example.test');
    assert.equal(await answerOf(res), `200 ${ANSWER}`);
    assert.equal(h.mails.length, 0, 'mail went to an unknown address');
    assert.equal(count(h.db, 'newsletter_subscribers'), 0, 'the request created a subscriber');
    assert.equal(count(h.db, 'newsletter_subscriber_topics'), 0);
  } finally { h.restore(); }
});

test('a bounced, a complained and an unsubscribed address get the same answer and nothing', async () => {
  const h = harness();
  try {
    await signUp(h, 'bounce@example.test', ['brief']);
    await signUp(h, 'complain@example.test', ['brief']);
    const token = await signUp(h, 'gone@example.test', ['brief']);
    assert.equal((await confirmPost(h, token)).status, 200);
    const prefs = linkIn(h.mails.at(-1)!.text, '/newsletter/preferences');
    assert.equal((await h.req(`/api/newsletter/unsubscribe?token=${encodeURIComponent(prefs)}`, { method: 'POST', headers: { Accept: 'application/json' } })).status, 200);
    h.db.exec(`INSERT INTO email_suppressions (email, reason, source) VALUES ('bounce@example.test', 'bounce', 'test'), ('complain@example.test', 'complaint', 'test')`);
    unpace(h.db);
    const sent = h.mails.length;
    const rows = JSON.stringify(h.db.prepare(`SELECT email, status, confirm_token_hash FROM newsletter_subscribers ORDER BY id`).all());
    for (const email of ['bounce@example.test', 'complain@example.test', 'gone@example.test']) {
      assert.equal(await answerOf(await h.ask(email)), `200 ${ANSWER}`, email);
    }
    assert.equal(h.mails.length, sent, 'a suppressed or unsubscribed address was mailed');
    assert.equal(JSON.stringify(h.db.prepare(`SELECT email, status, confirm_token_hash FROM newsletter_subscribers ORDER BY id`).all()), rows, 'a row changed');
  } finally { h.restore(); }
});

test('a paced address gets the same answer and no second email', async () => {
  const h = harness();
  try {
    const old = await signUp(h, 'paced@example.test', ['brief']);
    assert.equal(await answerOf(await h.ask('paced@example.test')), `200 ${ANSWER}`, 'the signup email paces the first ask');
    assert.equal(h.mails.length, 1);
    unpace(h.db);
    assert.equal(await answerOf(await h.ask('paced@example.test')), `200 ${ANSWER}`);
    assert.equal(h.mails.length, 2);
    assert.equal(await answerOf(await h.ask('paced@example.test')), `200 ${ANSWER}`, 'a second ask within ten minutes');
    assert.equal(h.mails.length, 2, 'a second ask within ten minutes sent mail');
    assert.equal((await confirmPost(h, old)).status, 410, 'only the sent ask replaced the token');
  } finally { h.restore(); }
});

test('every answer is one answer; a honeypot sends nothing; the refusals name no address', async () => {
  const h = harness();
  try {
    const token = await signUp(h, 'a@example.test', ['brief']);
    await signUp(h, 'b@example.test', ['brief']);
    assert.equal((await confirmPost(h, token)).status, 200);
    unpace(h.db);
    const sent = h.mails.length;
    const answers = new Set<string>();
    for (const email of ['a@example.test', 'b@example.test', 'c@example.test']) answers.add(await answerOf(await h.ask(email)));
    assert.equal(h.mails.length, sent + 2);
    unpace(h.db);
    answers.add(await answerOf(await h.ask('a@example.test', { hp: 'filled' })));
    assert.equal(h.mails.length, sent + 2, 'the honeypot sent mail');
    assert.deepEqual([...answers], [`200 ${ANSWER}`]);

    const bad = await h.ask('not-an-address');
    assert.equal(bad.status, 400);
    assert.equal((await bad.json() as any).error, 'invalid_email');
  } finally { h.restore(); }
});

test('a failed challenge is refused before any lookup; production without the key is unconfigured', async () => {
  const h = harness({ TURNSTILE_SECRET_KEY: 'turnstile-fixture' }, false);
  try {
    h.db.exec(`INSERT INTO newsletter_subscribers (uid, email, status) VALUES ('00000000robot', 'robot@example.test', 'confirmed')`);
    const res = await h.ask('robot@example.test');
    assert.equal(res.status, 403);
    assert.equal((await res.json() as any).error, 'turnstile_failed');
    assert.equal(h.mails.length, 0);
  } finally { h.restore(); }
  const p = harness({ ENVIRONMENT: 'production', NEWSLETTER_TOKEN_KEY: undefined });
  try {
    const res = await p.ask('x@example.test');
    assert.equal(res.status, 503);
    assert.equal((await res.json() as any).error, 'newsletter_unconfigured');
  } finally { p.restore(); }
});

test('the fresh-link route shares the public cap per IP: the eleventh in a minute is 429, failing closed', async () => {
  const app = new Hono();
  let handled = 0;
  app.use('/api/*', rateLimitMiddleware());
  app.all('/api/*', (c) => { handled += 1; return c.json({ ok: true }); });
  const store = new Map<string, string>();
  const env: any = {
    RATE_LIMITS: { get: async (k: string) => store.get(k), put: async (k: string, v: string) => { store.set(k, v); } },
    DB: { prepare: () => ({ bind: () => ({ run: async () => ({}) }) }) },
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
  const hit = (path: string, ip = IP, e = env) => app.request(path, { method: 'POST', headers: { 'cf-connecting-ip': ip } }, e, ctx);
  const previousNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await hit('/api/newsletter/fresh-link')).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 429]);
    assert.equal(handled, 10);
    assert.equal((await hit('/api/newsletter/subscribe')).status, 429, 'one cap with the signup');
    assert.equal((await hit('/api/newsletter/fresh-link', '203.0.113.9')).status, 200, 'another IP is unaffected');
    const down: any = { ...env, RATE_LIMITS: { get: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); } } };
    assert.equal((await hit('/api/newsletter/fresh-link', '192.0.2.1', down)).status, 503, 'a KV outage must not open the route');
  } finally { Date.now = previousNow; }
});
