/**
 * D8794 part 4 (#8794) — `GET /api/public/status` returns each incident's
 * `resolved_at`, or null while it is open. The Trust center's day reader
 * (TRU25, TRU26B) names an incident on every day it covers, not only on the
 * day it began; without this field the page could only guess.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/public_status_resolved_8794.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './_d1_sqlite.mjs';
import publicRoutes, { STATUS_RECORDS_SINCE } from '../src/routes/public.ts';

const BOUND = {
  TOKENS: {}, RATE_LIMITS: {}, PIPELINE_ROOM: {}, ONBOARDING_CHAT: {}, AI: {}, FILES: {},
  VECTORIZE: {}, JOB_QUEUE: {}, PUBLICATIONS: {}, BACKUPS: {}, BROWSER: {},
};
const NOW = Date.parse(`${STATUS_RECORDS_SINCE}T12:00:00Z`) + 10 * 86400000;
const day = (offset: number) => new Date(Date.parse(`${STATUS_RECORDS_SINCE}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);

async function status(t: any, seed: string) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('no network in tests'); }) as typeof fetch;
  try {
    const env: any = { ...makeD1('SELECT 1;', ''), ...BOUND };
    await publicRoutes.request('/status', {}, env);
    env.db.exec(seed);
    const res = await publicRoutes.request('/status', {}, env);
    assert.equal(res.status, 200);
    return (await res.json()) as any;
  } finally {
    globalThis.fetch = realFetch;
    t.mock.timers.reset();
  }
}

test('a resolved incident carries the moment it was resolved; an open one carries null', async (t) => {
  const body = await status(t, `INSERT INTO status_incidents (title, status, severity, affected_services, created_at, resolved_at)
      VALUES ('Uploads slow', 'resolved', 'minor', '["R2"]', '${day(3)} 09:00:00', '${day(4)} 10:00:00'),
             ('Search down', 'investigating', 'critical', '["Search"]', '${day(9)} 08:00:00', NULL);`);
  const byTitle = Object.fromEntries(body.incidents.map((i: any) => [i.title, i]));
  assert.equal(byTitle['Uploads slow'].resolved_at, `${day(4)} 10:00:00`);
  assert.equal(byTitle['Uploads slow'].created_at, `${day(3)} 09:00:00`);
  assert.equal(byTitle['Search down'].resolved_at, null, 'an open incident is never given a made-up end');
  assert.ok('resolved_at' in byTitle['Search down'], 'the field is present, as null, while the incident is open');
});

test('the history the field explains is unchanged: the incident paints from its first day through its resolved day', async (t) => {
  const body = await status(t, `INSERT INTO status_incidents (title, status, severity, affected_services, created_at, resolved_at)
      VALUES ('Uploads slow', 'resolved', 'minor', '["R2"]', '${day(3)} 09:00:00', '${day(4)} 10:00:00');`);
  const files = body.services.find((s: any) => s.name === 'File storage');
  const at = (d: string) => files.history.find((c: any) => c.day === d).status;
  assert.deepEqual([at(day(2)), at(day(3)), at(day(4)), at(day(5))], ['no_incident', 'degraded', 'degraded', 'no_incident']);
  const inc = body.incidents.find((i: any) => i.title === 'Uploads slow');
  assert.equal(inc.resolved_at.slice(0, 10), day(4), 'the last painted day is the resolved_at day');
});
