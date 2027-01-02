/**
 * #11236: a notification digest goes out once per slot, late rather than never, and its rows are settled only when the
 * email went. The real flush on SQLite with the real tables; Gmail is a fake.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/digest_slot_11236.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { flushPendingDigests } from '../src/services/notify.ts';
import { digestTimeZone, openDigestSlot, waitedForSlot } from '../src/services/digestSlot.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const baseline = readFileSync('cloudflare-worker/sql/schema_baseline.sql', 'utf8');
const suppressions = /CREATE TABLE IF NOT EXISTS email_suppressions[\s\S]+?\);/.exec(readFileSync('cloudflare-worker/sql/migrations/515_newsletter_lists.sql', 'utf8'))![0];
// Monday 5 October 2026.
const at = (time: string, day = '05') => new Date(`2026-10-${day}T${time}:00Z`);
const SUNDAY = '2026-10-04 12:00:00';

type Settings = Partial<Record<'digest_frequency' | 'timezone' | 'quiet_hours_start' | 'quiet_hours_end' | 'quiet_hours_tz', string | null>>;

function world(t: any) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)');
  for (const name of ['user_settings', 'notification_outbox']) db.exec(tableFromBaseline(baseline, name));
  db.exec(suppressions);
  const env: any = { ENVIRONMENT: 'development', DB: d1Over(db), GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'x', GMAIL_REFRESH_TOKEN: 'x' };
  const mail = { to: [] as string[], fail: (_to: string): boolean => false, onSend: null as null | (() => Promise<void>) };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (url: any, init: any) => {
    const { hostname } = new URL(String(url));
    if (hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'fake' }));
    assert.equal(hostname, 'gmail.googleapis.com');
    const mime = Buffer.from(JSON.parse(init.body).raw, 'base64url').toString('utf8');
    const to = /^To: (.+?)\r?$/m.exec(mime)![1];
    if (mail.fail(to)) return new Response('{}', { status: 500 });
    mail.to.push(to);
    await mail.onSend?.();
    return new Response(JSON.stringify({ id: 'sent' }));
  }) as any;
  const row = (id: number, created = SUNDAY, reason = 'digest') =>
    db.prepare("INSERT INTO notification_outbox (user_id, type, title, reason, created_at) VALUES (?, 'score_generated', 'New score', ?, ?)").run(id, reason, created);
  const member = (id: number, settings: Settings | null = { digest_frequency: 'daily' }, email: string | null = `m${id}@example.test`) => {
    db.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(id, email);
    if (settings) {
      const keys = Object.keys(settings);
      db.prepare(`INSERT INTO user_settings (user_id, ${keys.join(', ')}) VALUES (?, ${keys.map(() => '?').join(', ')})`).run(id, ...Object.values(settings) as any[]);
    }
  };
  const outbox = (id: number) => db.prepare('SELECT flushed_at, flushed_digest_id AS digest FROM notification_outbox WHERE user_id = ? ORDER BY id').all(id) as Array<{ flushed_at: string | null; digest: string | null }>;
  const flush = (now: Date) => flushPendingDigests(env, now);
  return { db, env, mail, row, member, outbox, flush };
}

test('#11236 a tick that is late or skipped still sends the day\'s digest, once', async (t) => {
  for (const first of ['09:00', '09:01', '09:07', '23:59']) {
    const w = world(t);
    w.member(1); w.row(1);
    assert.equal((await w.flush(at('08:59'))).sent, 0, 'not before 09:00');
    assert.deepEqual(await w.flush(at(first)), { scanned: 1, sent: 1, rows: 1 }, first);
    w.row(1, '2026-10-05 09:30:00');
    assert.equal((await w.flush(at('23:59'))).sent, 0, 'nothing more that day');
    assert.equal((await w.flush(at('03:00', '06'))).sent, 0, 'nor in the night');
    assert.deepEqual(await w.flush(at('09:00', '06')), { scanned: 1, sent: 1, rows: 1 }, 'the next row goes the next day, alone');
    assert.deepEqual(w.mail.to, ['m1@example.test', 'm1@example.test']);
  }
});

test('#11236 a weekly digest skipped on Monday goes later that week; one not waiting on Monday waits for the next', async (t) => {
  const w = world(t);
  w.member(1, { digest_frequency: 'weekly' }); w.row(1);
  w.member(2, { digest_frequency: 'weekly' }); w.row(2, '2026-10-05 10:00:00');
  w.member(3, null); w.row(3, '2026-10-05 10:00:00');
  assert.equal((await w.flush(at('08:30', '06'))).sent, 0);
  await w.flush(at('15:00'));
  assert.deepEqual(w.mail.to, ['m1@example.test']);
  await w.flush(at('12:00', '11'));
  assert.equal(w.mail.to.length, 1, 'Sunday is still that Monday\'s week, and a member with no settings is weekly');
  await w.flush(at('09:00', '12'));
  assert.deepEqual(w.mail.to.slice(1).sort(), ['m2@example.test', 'm3@example.test']);
});

test('#11236 a failed send, and missing credentials, leave the rows waiting, and the next tick tries again', async (t) => {
  const w = world(t);
  w.member(1); w.row(1); w.row(1, '2026-10-05 09:00:30');
  w.mail.fail = () => true;
  assert.deepEqual(await w.flush(at('09:00')), { scanned: 1, sent: 0, rows: 0 });
  assert.deepEqual(w.outbox(1).map((r) => ({ ...r })), [{ flushed_at: null, digest: null }, { flushed_at: null, digest: null }]);
  w.mail.fail = () => false;
  const { GMAIL_REFRESH_TOKEN } = w.env;
  delete w.env.GMAIL_REFRESH_TOKEN;
  assert.equal((await w.flush(at('09:01'))).sent, 0);
  assert.equal(w.outbox(1)[0].flushed_at, null);
  w.env.GMAIL_REFRESH_TOKEN = GMAIL_REFRESH_TOKEN;
  assert.deepEqual(await w.flush(at('09:02')), { scanned: 1, sent: 1, rows: 2 });
  for (const r of w.outbox(1)) { assert.ok(r.flushed_at); assert.match(r.digest!, /^2026-10-05\//); }
});

test('#11236 two ticks at once, or a sent email that could not be recorded, never mail twice in one slot', async (t) => {
  const w = world(t);
  w.member(1); w.row(1);
  w.mail.onSend = async () => {
    w.mail.onSend = null;
    w.row(1); // one more arrives while the first tick is sending
    assert.equal((await w.flush(at('09:01'))).sent, 0);
  };
  assert.equal((await w.flush(at('09:00'))).sent, 1);
  assert.equal(w.mail.to.length, 1);
  assert.equal(w.outbox(1)[1].flushed_at, null, 'the late row waits for the next slot');

  const lost = world(t);
  lost.member(1); lost.row(1);
  lost.db.exec("CREATE TRIGGER no_record BEFORE UPDATE OF flushed_at ON notification_outbox BEGIN SELECT RAISE(ABORT, 'down'); END");
  await lost.flush(at('09:00'));
  lost.db.exec('DROP TRIGGER no_record');
  await lost.flush(at('09:01'));
  assert.equal(lost.mail.to.length, 1, 'not again in this slot');
  await lost.flush(at('09:00', '06'));
  assert.ok(lost.outbox(1)[0].flushed_at, 'and settled by the next one');
});

test('#11236 a member with no address, or a suppressed one, is settled without a send', async (t) => {
  const w = world(t);
  w.member(1, { digest_frequency: 'daily' }, null); w.row(1);
  w.member(2); w.row(2);
  w.row(3); // the account is gone
  w.db.exec("INSERT INTO email_suppressions (email, reason, source) VALUES ('m2@example.test', 'bounce', 'test')");
  assert.equal((await w.flush(at('09:00'))).sent, 0);
  assert.deepEqual(w.mail.to, []);
  assert.deepEqual([1, 2, 3].map((id) => [!!w.outbox(id)[0].flushed_at, w.outbox(id)[0].digest]), [[true, 'no_email'], [true, 'suppressed'], [true, 'no_email']]);
  assert.equal((await w.flush(at('09:01'))).scanned, 0, 'they no longer fill the scan');
});

test('#11236 600 members waiting: each is mailed once, over several ticks, and failing ones do not hold back the rest', async (t) => {
  const w = world(t);
  w.db.exec('BEGIN');
  for (let id = 1; id <= 600; id += 1) { w.member(id); w.row(id); }
  w.db.exec('COMMIT');
  w.mail.fail = (to) => Number(/\d+/.exec(to)![0]) <= 8;
  const first = await w.flush(at('09:00'));
  assert.deepEqual([first.scanned, first.sent <= 100], [600, true]);
  for (let m = 1; m < 40; m += 1) await w.flush(at(`09:${String(m).padStart(2, '0')}`));
  assert.equal(w.mail.to.length, 592);
  assert.equal(new Set(w.mail.to).size, 592);
  assert.ok(w.mail.to.includes('m600@example.test'));
  let tries = 0;
  w.mail.fail = () => { tries += 1; return true; };
  await w.flush(at('10:00'));
  assert.equal(tries, 5, 'a mailer that is down is asked five times, not once per member');
  const some = world(t);
  for (let id = 1; id <= 20; id += 1) { some.member(id); some.row(id); }
  some.mail.fail = (to) => Number(/\d+/.exec(to)![0]) % 2 === 0;
  assert.equal((await some.flush(at('09:00'))).sent, 10, 'ten failures, never five in a row, do not stop the tick');
});

test('#11236 quiet hours over 09:00 hold only the rows they held, until the window ends', async (t) => {
  const w = world(t);
  w.member(1, { digest_frequency: 'off', quiet_hours_start: '22:00', quiet_hours_end: '10:00' });
  w.row(1, '2026-10-04 23:00:00', 'quiet_hours');
  w.member(2, { digest_frequency: 'daily', quiet_hours_start: '22:00', quiet_hours_end: '10:00' });
  w.row(2);
  await w.flush(at('09:00'));
  assert.deepEqual(w.mail.to, ['m2@example.test']);
  await w.flush(at('10:00'));
  assert.deepEqual(w.mail.to, ['m2@example.test', 'm1@example.test']);
});

test('#11236 the slot is the member\'s own 09:00', async (t) => {
  const w = world(t);
  w.member(1, { digest_frequency: 'daily', timezone: 'America/New_York' }); w.row(1);
  assert.equal(w.db.prepare('SELECT quiet_hours_tz AS tz FROM user_settings').get()!.tz, 'UTC', 'untouched');
  assert.equal((await w.flush(at('12:59'))).sent, 0);
  assert.equal((await w.flush(at('13:00'))).sent, 1);

  const s = { quiet_hours_tz: 'UTC', quiet_hours_start: null, quiet_hours_end: null, timezone: 'Asia/Tokyo' } as any;
  assert.equal(digestTimeZone(s), 'Asia/Tokyo');
  assert.equal(digestTimeZone({ ...s, quiet_hours_tz: null }), 'Asia/Tokyo');
  assert.equal(digestTimeZone({ ...s, quiet_hours_tz: 'Europe/Paris' }), 'Europe/Paris');
  assert.equal(digestTimeZone({ ...s, quiet_hours_start: '22:00', quiet_hours_end: '07:00' }), 'UTC', 'chosen with the window');
  assert.equal(digestTimeZone({ ...s, quiet_hours_start: '22:00' }), 'Asia/Tokyo', 'half a window is none');
  assert.equal(digestTimeZone({ ...s, timezone: null }), 'UTC');

  assert.equal(openDigestSlot('UTC', 'daily', at('08:59')), null);
  assert.equal(openDigestSlot('Pacific/Kiritimati', 'daily', at('19:00', '04')), '2026-10-05');
  for (const [day, monday] of [['05', '2026-10-05'], ['10', '2026-10-05'], ['11', '2026-10-05'], ['12', '2026-10-12'], ['04', '2026-09-28']]) {
    assert.equal(openDigestSlot('UTC', 'weekly', at('09:00', day)), monday, day);
  }
  assert.equal(openDigestSlot('Nowhere/Land', 'daily', at('09:00')), '2026-10-05', 'an unknown zone reads as UTC');
  assert.equal(waitedForSlot('UTC', '2026-10-05', '2026-10-05 08:59:59'), true);
  assert.equal(waitedForSlot('UTC', '2026-10-05', '2026-10-05 09:00:00'), false);
  assert.equal(waitedForSlot('America/New_York', '2026-10-05', '2026-10-05 12:59:59'), true);
  assert.equal(waitedForSlot('UTC', '2026-10-05', 'not a time'), true, 'a row with an unreadable time is not kept for ever');
});

test('#11236 the cron passes the tick\'s scheduled time', () => {
  const index = readFileSync('cloudflare-worker/src/index.ts', 'utf8');
  assert.match(index, /const now = new Date\(Number\.isFinite\(event\.scheduledTime\)/);
  assert.match(index, /flushPendingDigests\(env, now\)/);
});
