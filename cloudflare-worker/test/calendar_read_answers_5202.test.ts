/**
 * D5202 part 3 (#5202): a calendar read says what happened to it.
 *
 *   1. Only a refused refresh asks the member to reconnect. A token endpoint that is down, busy, silent or
 *      redirecting leaves the grant alone, and says so.
 *   2. A token request never follows a redirect: its body carries the client secret and the refresh token.
 *   3. A 200 that is not a list of events is unreadable, never an empty calendar. A real empty list is empty.
 *   4. A Graph next link on another host is not followed, and the read is marked as not complete.
 *   5. Google's 403 for a quota is "busy", and every other 403 is still "reconnect".
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { googleEvents, microsoftEvents } from '../src/services/calendar/externalReaders.ts';
import { DeadlineExceeded } from '../src/util/deadline.ts';
import { exchangeGoogleCode, exchangeMicrosoftCode } from '../src/services/calendar.ts';

after(removeMigratedDatabases);
const FROM = '2026-11-01T00:00:00.000Z', TO = '2026-12-01T00:00:00.000Z';
const READERS = { google: googleEvents, microsoft: microsoftEvents } as const;
type Provider = keyof typeof READERS;
const BOTH = Object.keys(READERS) as Provider[];

function env() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users(id,role,name,email,is_active) VALUES (1,'founder','Fixture founder','member@example.test',1);
    INSERT INTO google_oauth_tokens(user_id,refresh_token,scope,google_email) VALUES (1,'synthetic-google','https://www.googleapis.com/auth/calendar.readonly','member@example.test');
    INSERT INTO microsoft_oauth_tokens(user_id,refresh_token,scope,microsoft_email) VALUES (1,'synthetic-microsoft','Calendars.Read offline_access','member@example.test');`);
  return { DB: d1Over(db), ENVIRONMENT: 'development', JWT_SECRET: 'x'.repeat(64), GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret',
    MICROSOFT_CLIENT_ID: 'm-id', MICROSOFT_CLIENT_SECRET: 'm-secret', PUBLIC_BASE_URL: 'https://axal.example.test' } as any;
}

/** Runs `go` with the token endpoints answering `token`; resolves to the events or `[code, reason]`, and the requests sent. */
async function read(provider: Provider, token: () => Response | Promise<Response>, events?: () => Response) {
  const real = globalThis.fetch;
  const sent: any[] = [];
  globalThis.fetch = (async (url: any, init: any = {}) => { sent.push([String(url), init.redirect ?? 'follow']); return token(); }) as typeof fetch;
  const fetcher = (async () => { sent.push(['events']); return events!(); }) as unknown as typeof fetch;
  try {
    const out = await READERS[provider](env(), 1, FROM, TO, { fetcher }).then((list) => list, (e: any) => [e.code, e.reason]);
    return { out, sent };
  } finally { globalThis.fetch = real; }
}
const good = () => Response.json({ access_token: 'synthetic-access', expires_in: 3600 });

test('1: only a refused refresh says reconnect', async () => {
  const cases: [string, () => Response | Promise<Response>, [string, string]][] = [
    ['400', () => Response.json({ error: 'invalid_grant' }, { status: 400 }), ['reconnect', 'refresh_refused']],
    ['401', () => new Response('', { status: 401 }), ['reconnect', 'refresh_refused']],
    ['403', () => new Response('', { status: 403 }), ['reconnect', 'refresh_refused']],
    ['429', () => new Response('', { status: 429 }), ['rate_limited', 'rate_limited']],
    ['500', () => new Response('', { status: 500 }), ['unreadable', 'http_5xx']],
    ['503', () => new Response('', { status: 503 }), ['unreadable', 'http_5xx']],
    ['307', () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example.test/' } }), ['unreadable', 'redirected']],
    ['network', () => Promise.reject(new TypeError('fetch failed')), ['unreadable', 'network']],
    ['timeout', () => Promise.reject(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })), ['unreadable', 'timeout']],
    ['our own deadline', () => Promise.reject(new DeadlineExceeded('External provider', 12_000)), ['unreadable', 'timeout']],
    ['not JSON', () => new Response('<html>busy</html>', { status: 200 }), ['unreadable', 'bad_body']],
    ['no token', () => Response.json({}), ['unreadable', 'bad_body']],
  ];
  for (const provider of BOTH) for (const [name, answer, want] of cases) {
    const { out, sent } = await read(provider, answer);
    assert.deepEqual(out, want, `${provider} ${name}`);
    assert.ok(!sent.some(([to]) => to === 'events'), `${provider} ${name}: events were asked for without a token`);
  }
});

test('2: no token request follows a redirect, at connect or at refresh', async () => {
  for (const provider of BOTH) {
    const { sent } = await read(provider, good, () => Response.json({ items: [], value: [] }));
    assert.deepEqual(sent.filter(([to]) => to !== 'events').map(([, mode]) => mode), ['manual'], provider);
  }
  const real = globalThis.fetch;
  const modes: string[] = [];
  globalThis.fetch = (async (_: any, init: any = {}) => { modes.push(init.redirect); return new Response(null, { status: 307, headers: { location: 'https://elsewhere.example.test/' } }); }) as typeof fetch;
  try {
    for (const exchange of [exchangeGoogleCode, exchangeMicrosoftCode]) await assert.rejects(exchange(env(), 'code'), /token_exchange_failed:307/);
  } finally { globalThis.fetch = real; }
  assert.deepEqual(modes, ['manual', 'manual']);
});

test('3: a 200 without a list of events is unreadable, and an empty list is empty', async () => {
  const failed = ['unreadable', 'bad_body'];
  for (const body of [{ error: { code: 503 } }, { items: 'nope', value: 'nope' }, { items: { a: 1 }, value: { a: 1 } }, []]) {
    for (const provider of BOTH) assert.deepEqual((await read(provider, good, () => Response.json(body))).out, failed, `${provider} ${JSON.stringify(body)}`);
  }
  assert.deepEqual((await read('microsoft', good, () => Response.json({}))).out, failed, 'Graph always sends `value`');
  assert.deepEqual((await read('google', good, () => Response.json({}))).out, [], 'Google may leave an empty field out');
  for (const provider of BOTH) assert.deepEqual([...(await read(provider, good, () => Response.json({ items: [], value: [] }))).out], []);
});

test('4: a next link on another host is not followed and marks the read as cut short', async () => {
  const page = (link?: string) => () => Response.json({ value: [], ...(link ? { '@odata.nextLink': link } : {}) });
  const away = await read('microsoft', good, page('https://elsewhere.example.test/next'));
  assert.equal(away.sent.filter(([to]) => to === 'events').length, 1);
  assert.equal((away.out as any).truncated, true);
  assert.equal(((await read('microsoft', good, page())).out as any).truncated, undefined);
});

test('5: a Google quota refusal is busy, any other 403 is reconnect', async () => {
  const refused = (reason?: string) => () => Response.json({ error: { code: 403, errors: reason ? [{ reason }] : [] } }, { status: 403 });
  for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']) assert.deepEqual((await read('google', good, refused(reason))).out, ['rate_limited', 'rate_limited'], reason);
  for (const answer of [refused('insufficientPermissions'), refused(), () => new Response('not json', { status: 403 })]) {
    assert.deepEqual((await read('google', good, answer)).out, ['reconnect', 'http_4xx']);
  }
});
