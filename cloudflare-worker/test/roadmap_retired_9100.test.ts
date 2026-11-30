/**
 * D9100 (#9100) — the public roadmap stays removed (#2297, owner answer on #9100):
 *
 *   · GET, POST and DELETE /api/public/roadmap/votes are retired and answer 404, signed in or not;
 *   · the demo-request confirmation email no longer sends the lead to https://axal.vc/roadmap
 *     (a page that does not exist), in its text part or its HTML part, and still links pricing;
 *   · public.ts no longer creates `roadmap_votes` at runtime (the table from migration 054 is left as it is).
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/roadmap_retired_9100.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeD1 } from './_d1_sqlite.mjs';
import publicRoutes from '../src/routes/public.ts';

const SCHEMA = `
  CREATE TABLE demo_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, name TEXT NOT NULL,
    email TEXT NOT NULL, company TEXT, message TEXT, github_issue_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
`;
const LEAD = { topic: 'product', name: 'Ada Lovelace', email: 'ada@example.com', company: 'Analytical Engines', message: 'A walkthrough, please.' };
const MAIL_ENV = { GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh' };

test('GET, POST and DELETE /roadmap/votes are retired: 404, with or without a session', async () => {
  // Mutation checked: any one of the three handlers put back → its method answers 200/400/401 here.
  const { DB } = makeD1(SCHEMA);
  const env = { ENVIRONMENT: 'development', DB, JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef' };
  for (const method of ['GET', 'POST', 'DELETE']) {
    for (const headers of [{}, { authorization: 'Bearer not-a-session' }]) {
      const res = await publicRoutes.request('/roadmap/votes', {
        method, headers: { 'content-type': 'application/json', ...headers },
        ...(method === 'GET' ? {} : { body: JSON.stringify({ item_id: 'any' }) }),
      }, env);
      assert.equal(res.status, 404, `${method} /roadmap/votes`);
    }
  }
});

/** The decoded raw messages of each Gmail send the demo request makes. */
async function demoMails(): Promise<string[]> {
  const { DB } = makeD1(SCHEMA);
  const env = { ENVIRONMENT: 'development', DB, ...MAIL_ENV };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => {} };
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
    if (url.startsWith('https://gmail.googleapis.com/')) {
      const raw = (JSON.parse(String(init?.body)) as { raw: string }).raw.replace(/-/g, '+').replace(/_/g, '/');
      sent.push(Buffer.from(raw, 'base64').toString('utf8'));
      return new Response('{"id":"m"}', { status: 200 });
    }
    return new Response('unexpected', { status: 599 });
  }) as unknown as typeof fetch;
  try {
    const res = await publicRoutes.request('/demo-request', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(LEAD),
    }, env, ctx as any);
    assert.equal(res.status, 200);
    await Promise.all(pending);
    return sent;
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** A MIME message's parts, decoded where they are base64 or quoted-printable, joined. */
function bodyText(mail: string): string {
  const qp = (s: string) => s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const b64 = [...mail.matchAll(/Content-Transfer-Encoding: base64\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/g)]
    .map((m) => Buffer.from(m[1].replace(/\s/g, ''), 'base64').toString('utf8'));
  return [qp(mail), ...b64].join('\n');
}

test('the demo confirmation no longer sends the lead to the removed /roadmap, in text or HTML', async () => {
  // Mutation checked: the text sentence put back → the text part names the roadmap; the HTML link put back → so does the HTML.
  const mails = await demoMails();
  const confirmation = mails.find((m) => /^To: ada@example\.com$/m.test(m));
  assert.ok(confirmation, 'the lead gets a confirmation');
  const body = bodyText(confirmation!);
  assert.doesNotMatch(body, /axal\.vc\/roadmap/i);
  assert.doesNotMatch(body, /public roadmap/i);
  assert.match(body, /https:\/\/axal\.vc\/pricing/, 'pricing is still offered');
  assert.match(body, /<a href="https:\/\/axal\.vc\/pricing">pricing<\/a>/, 'in the HTML part too');
});

test('public.ts no longer mounts a roadmap vote route or creates roadmap_votes at runtime', () => {
  const src = readFileSync(new URL('../src/routes/public.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /publicRoutes\.(get|post|delete)\(\s*'\/roadmap/);
  assert.doesNotMatch(src, /CREATE TABLE IF NOT EXISTS roadmap_votes/);
});
