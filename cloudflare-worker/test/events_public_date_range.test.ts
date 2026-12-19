/**
 * D10480 (#10480) — `GET /api/public/events` (routes/events_public.ts) reads
 * a date-only `from`/`to` as whole calendar days in zone `tz` (default UTC),
 * applies the Upcoming/Past boundary together with the range, and refuses a
 * bad zone or date, naming the field. A full ISO instant (Discover's month
 * windows) is still compared as that instant.
 *
 * Over an in-memory D1 built from the baseline and every migration; every
 * title is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/events_public_date_range.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import * as route from '../src/routes/events_public.ts';

const eventsPublic = route.default;
const dayStartUtc = (d: string, tz: string) => (route as any).dayStartUtc(d, tz);
const rangeBound = (v: string, side: 'from' | 'to', tz: string) => (route as any).rangeBound(v, side, tz);
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

type Row = { slug: string; starts_at: string; ends_at?: string | null; location_kind?: string };

function fixture(rows: Row[]) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const insert = db.prepare(`INSERT INTO events (slug, title, starts_at, ends_at, location_kind, visibility, status, admin_published)
                             VALUES (?, ?, ?, ?, ?, 'public', 'published', 1)`);
  for (const r of rows) insert.run(r.slug, `Invented ${r.slug}`, r.starts_at, r.ends_at ?? null, r.location_kind ?? 'virtual');
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'development' };
  return {
    async list(query: string) {
      const previous = console.error;
      console.error = () => {};
      try {
        const res = await eventsPublic.request(`/events?${/(^|&)limit=/.test(query) ? query : `limit=100&${query}`}`, {}, env);
        const body: any = await res.json();
        return { status: res.status, body, slugs: (body.events || []).map((e: any) => e.slug).sort() };
      } finally { console.error = previous; }
    },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const HOUR = 3_600_000;

test('from equal to to returns that whole day, including its last hour', async () => {
  const f = fixture([
    { slug: 'eve-before', starts_at: '2091-03-03T23:59:00Z' },
    { slug: 'day-start', starts_at: '2091-03-04T00:00:00Z' },
    { slug: 'last-hour', starts_at: '2091-03-04T23:30:00Z' },
    { slug: 'next-day', starts_at: '2091-03-05T00:00:00Z' },
  ]);
  const r = await f.list('from=2091-03-04&to=2091-03-04');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.slugs, ['day-start', 'last-hour']);
  assert.equal(r.body.total, 2, 'total uses the same predicates');
});

test('with a tz, an event at 00:30 local on the 1st is on the 1st, not the day before', async () => {
  // 2091-03-01 00:30 in Tokyo (UTC+9) is 2091-02-28 15:30 UTC.
  const f = fixture([{ slug: 'tokyo-early', starts_at: '2091-02-28T15:30:00Z' }]);
  assert.deepEqual((await f.list('from=2091-03-01&to=2091-03-01&tz=Asia/Tokyo')).slugs, ['tokyo-early']);
  assert.deepEqual((await f.list('from=2091-02-28&to=2091-02-28&tz=Asia/Tokyo')).slugs, []);
  assert.deepEqual((await f.list('from=2091-02-28&to=2091-02-28')).slugs, ['tokyo-early'], 'in UTC it is on the 28th');
});

test('a day starts at local midnight on both sides of a daylight-saving change', () => {
  assert.equal(dayStartUtc('2026-03-29', 'Europe/Paris'), '2026-03-28 23:00:00', 'the spring-forward day starts on CET');
  assert.equal(dayStartUtc('2026-03-30', 'Europe/Paris'), '2026-03-29 22:00:00', 'the day after starts on CEST');
  assert.equal(dayStartUtc('2026-10-25', 'Europe/Paris'), '2026-10-24 22:00:00', 'the fall-back day starts on CEST');
  assert.equal(dayStartUtc('2026-10-26', 'Europe/Paris'), '2026-10-25 23:00:00');
  assert.equal(dayStartUtc('2026-11-01', 'America/New_York'), '2026-11-01 04:00:00');
  // Auckland leaves daylight time (+13 to +12) at 03:00 local on 2026-04-05: at
  // midnight UTC that day it is already +12, at local midnight still +13.
  assert.equal(dayStartUtc('2026-04-05', 'Pacific/Auckland'), '2026-04-04 11:00:00', 'the offset at local midnight, not at UTC midnight');
  assert.equal(dayStartUtc('2026-02-30', 'UTC'), null, 'not a real day');
  assert.deepEqual(rangeBound('2026-12-15', 'to', 'UTC'), { op: '<', at: '2026-12-16 00:00:00' });
  assert.deepEqual(rangeBound('2026-12-31', 'to', 'UTC'), { op: '<', at: '2027-01-01 00:00:00' }, 'the year rolls over');
});

test('over a range spanning today, Upcoming and Past are disjoint and together are the range; a running event is Upcoming', async () => {
  const now = Date.now(); // clock-ok: relative
  const f = fixture([
    { slug: 'finished', starts_at: iso(now - 26 * HOUR), ends_at: iso(now - 25 * HOUR) },
    { slug: 'running', starts_at: iso(now - HOUR), ends_at: iso(now + HOUR) },
    { slug: 'no-end-started', starts_at: iso(now - 2 * HOUR) },
    { slug: 'tomorrow', starts_at: iso(now + 26 * HOUR) },
    { slug: 'out-of-range', starts_at: iso(now + 10 * 24 * HOUR) },
  ]);
  const range = `from=${day(now - 3 * 24 * HOUR)}&to=${day(now + 3 * 24 * HOUR)}`;
  const upcoming = (await f.list(range)).slugs;
  const past = (await f.list(`${range}&past=1`)).slugs;
  assert.deepEqual(upcoming, ['running', 'tomorrow'], 'a session still running stays Upcoming');
  assert.deepEqual(past, ['finished', 'no-end-started']);
  assert.equal(upcoming.filter((s: string) => past.includes(s)).length, 0, 'the tabs never share an event');
  assert.deepEqual([...upcoming, ...past].sort(), ['finished', 'no-end-started', 'running', 'tomorrow'], 'together they are the range');
  const pastPage = await f.list(`${range}&past=1`);
  assert.equal(pastPage.body.total, 2);
});

test('a full ISO instant is still compared as that instant (Discover’s month windows)', async () => {
  const f = fixture([
    { slug: 'inside', starts_at: '2091-04-10T12:00:00Z' },
    { slug: 'last-ms', starts_at: '2091-04-30T23:59:59Z' },
    { slug: 'next-month', starts_at: '2091-05-01T00:00:00Z' },
  ]);
  const r = await f.list('from=2091-04-01T00:00:00.000Z&to=2091-04-30T23:59:59.999Z');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.slugs, ['inside', 'last-ms']);
});

test('an unknown tz or a malformed date is a 400 naming the field', async () => {
  const f = fixture([]);
  const tz = await f.list('from=2091-03-01&tz=Mars/Olympus');
  assert.equal(tz.status, 400);
  assert.equal(tz.body.error, 'invalid_tz');
  assert.equal(tz.body.field, 'tz');
  for (const [field, value] of [['from', '2091-02-30'], ['to', 'tomorrow'], ['from', '2091-3-1'], ['to', '2091-03-01T25:00:00Z']]) {
    const r = await f.list(`${field}=${encodeURIComponent(value)}`);
    assert.equal(r.status, 400, `${field}=${value}`);
    assert.equal(r.body.error, 'invalid_date');
    assert.equal(r.body.field, field);
  }
});

test('format is filtered by the server with an exact total', async () => {
  const f = fixture([
    { slug: 'v1', starts_at: '2091-06-01T10:00:00Z', location_kind: 'virtual' },
    { slug: 'p1', starts_at: '2091-06-02T10:00:00Z', location_kind: 'in_person' },
    { slug: 'v2', starts_at: '2091-06-03T10:00:00Z', location_kind: 'virtual' },
  ]);
  const r = await f.list('format=virtual&limit=1');
  assert.equal(r.body.total, 2);
  assert.equal(r.body.events.length, 1);
});

test('In person includes the legacy stored value physical (D916)', async () => {
  const f = fixture([
    { slug: 'new-room', starts_at: '2091-06-01T10:00:00Z', location_kind: 'in_person' },
    { slug: 'legacy-room', starts_at: '2091-06-02T10:00:00Z', location_kind: 'physical' },
    { slug: 'stream', starts_at: '2091-06-03T10:00:00Z', location_kind: 'virtual' },
  ]);
  const r = await f.list('format=in_person');
  assert.deepEqual(r.slugs, ['legacy-room', 'new-room']);
  assert.equal(r.body.total, 2);
  assert.deepEqual((await f.list('format=hybrid')).slugs, []);
});
