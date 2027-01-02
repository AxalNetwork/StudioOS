/**
 * D11104 (#11104), part 2: the Google and Microsoft grants kept outside `integrations` (calendar, Meet, Teams, mailboxes,
 * fund sheets). While HQ has the provider switched off:
 *
 *  1. the stored token is not opened, and nothing leaves, a Gmail disconnect's revoke included;
 *  2. nothing is stored as the member's error, and a waiting calendar copy keeps its attempts;
 *  3. sign-in does not start, and a member can still disconnect.
 *
 * Each path is also run with the switch off, so a path that never reached the provider fails.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/provider_pause_grants_11104.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import calendar from '../src/routes/calendar.ts';
import mailAccounts from '../src/routes/mail_accounts.ts';
import { loadRefreshTokenExport } from '../src/services/calendar.ts';
import { onAxalSessionCancelled, onAxalSessionCreated, retryCalendarCopies } from '../src/services/calendar/sync.ts';
import { openCreds, saveAccount } from '../src/services/mail/accounts.ts';
import { accessToken as meetToken } from '../src/services/channels/googleMeet.ts';
import { createTeamsMeeting } from '../src/services/channels/teamsMeet.ts';
import { encryptString } from '../src/services/cryptoBox.ts';
import { emergencyKey } from '../src/services/emergencySwitches.ts';
import { ProviderPausedError, providerSwitchKey } from '../src/services/providerPause.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const MEMBER = 10;

function d1(db: DatabaseSync) {
  const stmt = (sql: string) => {
    let b: any[] = [];
    const api: any = {
      bind: (...x: unknown[]) => { b = x.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v)); return api; },
      first: async (col?: string) => { const r = db.prepare(sql).get(...b) as any; return r ? (col ? r[col] : r) : null; },
      all: async () => ({ results: db.prepare(sql).all(...b), success: true, meta: {} }),
      run: async () => { const r = db.prepare(sql).run(...b); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
    };
    return api;
  };
  return { prepare: stmt, exec: async (sql: string) => { db.exec(sql); return { count: 0, duration: 0 }; }, batch: async (l: any[]) => { const o = []; for (const s of l) o.push(await s.run()); return o; } };
}
function kv() {
  const m = new Map<string, string>();
  return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
}

async function world() {
  const db = migratedDatabase();
  const TOKENS = kv();
  const env: any = {
    DB: d1(db), TOKENS, RATE_LIMITS: kv(), JWT_SECRET, ENVIRONMENT: 'development', KEK_PII: 'fixture-cipher-key-'.repeat(4), APP_URL: 'https://app.example.test',
    GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_CALENDAR_CLIENT_ID: 'id', GOOGLE_CALENDAR_CLIENT_SECRET: 's',
    GOOGLE_CALENDAR_REDIRECT_URI: 'https://app.example.test/cb', MICROSOFT_REDIRECT_URI: 'https://app.example.test/cb',
    MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 's',
    MAIL_GMAIL_ENABLED: 'true', MAIL_GMAIL_CLIENT_ID: 'id', MAIL_GMAIL_CLIENT_SECRET: 's', MAIL_OUTLOOK_CLIENT_ID: 'id', MAIL_OUTLOOK_CLIENT_SECRET: 's',
  };
  db.prepare("INSERT INTO users (id, role, name, email, subscription_tier) VALUES (?, 'founder', 'Member', 'member@example.test', 'studio')").run(MEMBER);
  const enc = await encryptString(env, 'synthetic-refresh');
  for (const p of ['google', 'microsoft']) {
    db.prepare(`INSERT INTO ${p}_oauth_tokens (user_id, refresh_token, scope, ${p}_sub, ${p}_email) VALUES (?, ?, ?, 'sub', 'member@example.test')`)
      .run(MEMBER, enc, p === 'google' ? 'https://www.googleapis.com/auth/calendar.events' : 'Calendars.ReadWrite offline_access');
  }
  const mail = async (provider: 'gmail' | 'outlook') => {
    await saveAccount(env, { id: MEMBER } as any, {
      provider, address: `${provider}@example.test`, display_name: null, scopes: '', can_read: false, creds: { kind: 'oauth', refresh_token: 'synthetic-refresh' },
    } as any, '2030-01-01T00:00:00.000Z');
    return db.prepare('SELECT * FROM mail_accounts WHERE provider = ?').get(provider) as any;
  };
  /** A new handle, so the reading each binding keeps for thirty seconds is taken again. */
  const set = (key: string, thrown: boolean) => { TOKENS.m.set(emergencyKey(providerSwitchKey(key)), JSON.stringify({ thrown, revision: 1, set_at: '' })); env.DB = d1(db); };
  return { db, env, mail, off: (key: string) => set(key, true), on: (key: string) => set(key, false) };
}
type W = Awaited<ReturnType<typeof world>>;

/** What left. Token requests succeed and everything after them is answered 500, so a path that opens a grant is seen. */
async function sent(run: () => Promise<unknown>): Promise<string[]> {
  const real = globalThis.fetch; const calls: string[] = [];
  globalThis.fetch = (async (u: any) => {
    const url = String(u?.url ?? u); calls.push(url);
    return /token/.test(url) ? Response.json({ access_token: 'at', expires_in: 3600 }) : new Response('{}', { status: 500 });
  }) as any;
  try { await run(); } finally { globalThis.fetch = real; }
  return calls;
}
const quiet = async (f: () => Promise<unknown>) => { try { return await f(); } catch (e) { return e; } };

const app = new Hono<any>();
app.route('/api/calendar', calendar);
app.route('/api/mail', mailAccounts);
app.onError((e: any, c) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e.message] || 500));
async function call(w: W, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: MEMBER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    w.env, { waitUntil: () => {}, passThroughOnException: () => {} } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const SIDES = [['google', 'google_calendar', 'gmail'], ['microsoft', 'microsoft_365', 'outlook']] as const;
const syncError = (w: W, p: string) => (w.db.prepare(`SELECT last_sync_error e FROM ${p}_oauth_tokens WHERE user_id = ?`).get(MEMBER) as any)?.e;
const session = (id: number) => ({ kind: 'founder_checkin', source_id: id, source_uid: `s${id}`, title: 'Call', start_at: '2031-01-02T10:00:00.000Z', end_at: '2031-01-02T11:00:00.000Z', status: 'confirmed', location_kind: null, organizer_email: 'member@example.test', attendees: [] }) as any;

test('the stored token is refused before it is opened, for calendars and mailboxes', async () => {
  for (const [p, key, box] of SIDES) {
    const w = await world(); const row = await w.mail(box);
    assert.equal((await loadRefreshTokenExport(w.env, `${p}_oauth_tokens`, MEMBER))?.raw, 'synthetic-refresh');
    assert.equal((await openCreds(w.env, row) as any)?.refresh_token, 'synthetic-refresh');
    w.off(key);
    // Unreadable ciphertext: anything that tried to open it would answer null or the raw value, never the pause.
    w.db.prepare(`UPDATE ${p}_oauth_tokens SET refresh_token = 'not-ciphertext'`).run();
    await assert.rejects(loadRefreshTokenExport(w.env, `${p}_oauth_tokens`, MEMBER), ProviderPausedError);
    await assert.rejects(openCreds(w.env, { ...row, credentials: 'not-ciphertext' }), ProviderPausedError);
  }
});

test('one provider off leaves the other\'s grants open', async () => {
  const w = await world(); w.off('google_calendar');
  assert.equal((await loadRefreshTokenExport(w.env, 'microsoft_oauth_tokens', MEMBER))?.raw, 'synthetic-refresh');
  assert.equal((await openCreds(w.env, await w.mail('outlook')) as any)?.refresh_token, 'synthetic-refresh');
});

test('Meet and Teams say Axal paused it, not that the member must reconnect', async () => {
  const input = { subject: 'Call', topic: 'Call', startsAt: '2031-01-02T10:00:00.000Z', durationMin: 30 } as any;
  for (const [key, run, code] of [
    ['google_calendar', (w: W) => meetToken(w.env, MEMBER), 'meet_paused'],
    ['microsoft_365', (w: W) => createTeamsMeeting(w.env, MEMBER, input), 'teams_paused'],
  ] as const) {
    const w = await world();
    assert.ok((await sent(() => quiet(() => run(w)))).length > 0, `${code}: calls out while on`);
    w.off(key);
    let e: any;
    assert.deepEqual(await sent(async () => { e = await quiet(() => run(w)); }), []);
    assert.equal(e?.code, code);
  }
});

test('a calendar copy waits out the pause: no error on the connection, no attempt spent, and it is made afterwards', async () => {
  for (const [p, key] of SIDES) {
    const w = await world(); w.off(key);
    const other = p === 'google' ? 'microsoft_365' : 'google_calendar'; w.off(other);
    const job = () => w.db.prepare('SELECT state, attempts, outcome_code, next_attempt_at FROM calendar_copy_jobs WHERE provider = ?').get(p) as any;
    assert.deepEqual(await sent(() => onAxalSessionCreated(w.env, session(7))), []);
    assert.equal(syncError(w, p), null);
    assert.deepEqual({ state: job().state, attempts: job().attempts, outcome: job().outcome_code }, { state: 'pending', attempts: 0, outcome: 'provider_paused' });

    // Five of its six attempts already went on real failures, then ten looks during the pause.
    w.db.prepare('UPDATE calendar_copy_jobs SET attempts = 5').run();
    w.db.prepare("INSERT INTO founder_checkins (id, uid, title, start_at, duration_min, status, founder_user_id) VALUES (7, 's7', 'Call', '2031-01-02T10:00:00.000Z', 60, 'confirmed', ?)").run(MEMBER);
    for (let i = 0; i < 10; i += 1) {
      const due = job().next_attempt_at;
      assert.deepEqual(await sent(() => retryCalendarCopies(w.env, () => due)), []);
    }
    assert.equal(job().state, 'pending'); assert.equal(job().attempts, 5);
    w.on(key);
    const due = job().next_attempt_at;
    assert.ok((await sent(() => retryCalendarCopies(w.env, () => due))).length > 0, `${p}: the copy is tried once it is back on`);
    assert.equal(job().attempts, 6);
  }
});

test('a cancelled session keeps its mapping and stores no error on the connection', async () => {
  for (const [p, key] of SIDES) {
    const w = await world(); w.off(key);
    w.db.prepare("INSERT INTO calendar_sync_records (user_id, provider, source_kind, source_id, external_event_id, last_synced_at) VALUES (?, ?, 'manual', 7, 'ext', '2030-01-01')").run(MEMBER, p);
    assert.deepEqual(await sent(() => onAxalSessionCancelled(w.env, 'manual', 7)), []);
    assert.equal(syncError(w, p), null);
    assert.equal((w.db.prepare('SELECT last_error e FROM calendar_sync_records').get() as any).e, 'calendar_delete_failed');
  }
});

test('calendar routes: sign-in and sync are refused as paused, and disconnect works without opening the grant', async () => {
  for (const [p, key] of SIDES) {
    const w = await world();
    assert.equal((await call(w, 'POST', `/api/calendar/${p}/start`)).status, 200, `${p} starts while on`);
    w.off(key);
    const calls = await sent(async () => {
      for (const [method, path] of [['POST', 'start'], ['POST', 'connect'], ['GET', 'start'], ['POST', 'sync'], ['DELETE', '?remove_copies=1']] as const) {
        const r = await call(w, method, `/api/calendar/${p}${path.startsWith('?') ? path : `/${path}`}`);
        assert.equal(r.status, 503, `${p} ${path} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code ?? r.body.error, 'provider_paused', path);
      }
      assert.equal(syncError(w, p), null, 'nothing is stored as the member\'s error');
      assert.equal((await call(w, 'DELETE', `/api/calendar/${p}`)).status, 200);
    });
    assert.deepEqual(calls, []);
    assert.equal(w.db.prepare(`SELECT 1 FROM ${p}_oauth_tokens`).get(), undefined, 'the grant is deleted here');
  }
});

test('coming back from Google or Microsoft while it is off: the page is told, no code is exchanged and the grant stays', async () => {
  // Mutation checked: the pause left to the general failure word → the reason is `unknown:…`.
  for (const [p, key] of SIDES) {
    const w = await world();
    const begun = await call(w, 'POST', `/api/calendar/${p}/start`);
    const state = new URL(Object.values(begun.body).find((v) => /^https:/.test(String(v))) as string).searchParams.get('state')!;
    const grant = () => ({ ...(w.db.prepare(`SELECT * FROM ${p}_oauth_tokens`).get() as any) });
    const before = grant();
    w.off(key);
    let res!: Response;
    const calls = await sent(async () => { res = await app.request(`/api/calendar/${p}/callback?code=c&state=${encodeURIComponent(state)}`, {}, w.env, { waitUntil: () => {}, passThroughOnException: () => {} } as any); });
    const to = new URL(res.headers.get('location')!).searchParams;
    assert.deepEqual([to.get(p), to.get('reason'), calls], ['error', 'provider_paused', []]);
    assert.deepEqual(grant(), before);
  }
});

test('mailboxes: sign-in, check and send are refused as paused; a disconnect revokes nothing and says so', async () => {
  for (const [, key, box] of SIDES) {
    const control = await world(); const live = await control.mail(box);
    const left = await sent(() => call(control, 'DELETE', `/api/mail/accounts/${live.uid}`));
    assert.equal(left.some((u) => /revoke/.test(u)), box === 'gmail', 'Gmail is told while it is on; Microsoft has no revoke');

    const w = await world(); const row = await w.mail(box); w.off(key);
    const calls = await sent(async () => {
      for (const [path, body] of [
        [`accounts/start/${box}`, {}], [`accounts/${row.uid}/verify`, {}],
        ['send', { account_uid: row.uid, to: 'a@example.test', subject: 'Hello', body: 'Text', nonce: 'n', idempotency_key: 'k'.repeat(24) }],
      ] as const) {
        const r = await call(w, 'POST', `/api/mail/${path}`, body);
        assert.equal(r.status, 503, `${path} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code ?? r.body.error, 'provider_paused', path);
      }
      const kept = w.db.prepare('SELECT status, last_error, credentials FROM mail_accounts WHERE id = ?').get(row.id) as any;
      assert.deepEqual({ ...kept }, { status: 'active', last_error: null, credentials: row.credentials });
      const gone = await call(w, 'DELETE', `/api/mail/accounts/${row.uid}`);
      assert.equal(gone.status, 200); assert.equal(gone.body.ok, true); assert.equal(gone.body.provider_told, false);
    });
    assert.deepEqual(calls, []);
    assert.equal((w.db.prepare('SELECT credentials c FROM mail_accounts WHERE id = ?').get(row.id) as any).c, null);
  }
});
