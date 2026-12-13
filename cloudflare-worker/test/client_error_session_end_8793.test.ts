/**
 * D8793 part 4 (#8793, SXP-13) — `POST /api/client-error` carries a session-end beacon's structured fields
 * (outcome, build, route pattern, tab count, seconds open and idle) as `session_end`, each checked against its shape.
 * A field that fails is dropped, so a raw path, a name or free text never reaches the log through it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/client_error_session_end_8793.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { mount, sessionEndOf } from '../src/routes/client_error.ts';

test('the fields are kept when each has its shape', () => {
  assert.deepEqual(
    sessionEndOf({ outcome: 'idle', build: 'v8.3.26-alpha', route: '/research/companies/:id', tabs: 3, open_s: 1260, idle_s: 1200 }),
    { outcome: 'idle', build: 'v8.3.26-alpha', route: '/research/companies/:id', tabs: 3, open_s: 1260, idle_s: 1200 },
  );
  assert.equal(sessionEndOf({ outcome: 'returned', build: 'unreleased', route: '/' })?.route, '/');
  assert.equal(sessionEndOf({ outcome: 'ended', route: '/a/b/:id/:id/:id/:id/…' })?.route, '/a/b/:id/:id/:id/:id/…');
});

test('a field without its shape is dropped, and no outcome means no object', () => {
  const s = sessionEndOf({ outcome: 'ended', build: 'main; rm -rf', route: '/hq/people/jane.doe@example.invalid', tabs: -1, open_s: 1.5, idle_s: 'x', extra: 'secret' });
  assert.deepEqual(s, { outcome: 'ended', build: undefined, route: undefined, tabs: undefined, open_s: undefined, idle_s: undefined });
  assert.equal(sessionEndOf({ outcome: 'hacked' }), undefined);
  assert.equal(sessionEndOf('ended'), undefined);
  assert.equal(sessionEndOf(null), undefined);
  assert.equal(sessionEndOf([{ outcome: 'ended' }]), undefined);
  assert.equal(sessionEndOf({ outcome: 'ended', route: '/Acme_Corp' })?.route, undefined, 'an upper-case segment is not a pattern');
  assert.equal(sessionEndOf({ outcome: 'ended', route: '/hq?x=1' })?.route, undefined, 'no query');
  assert.equal(sessionEndOf({ outcome: 'ended', tabs: 101 })?.tabs, undefined);
});

test('the beacon is logged with `session_end`, and an error beacon carries none', async (t) => {
  const app = new Hono();
  app.route(mount.path, mount.router);
  const lines: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { lines.push(String(args[1])); });
  const post = (body: unknown) => app.request(mount.path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, {} as never);
  const res = await post({ scope: 'session-end', level: 'warn', name: 'SessionEnd', message: 'idle on /hq', path: '/hq', ts: 1, session: { outcome: 'idle', build: 'v1.0.1-alpha', route: '/hq', tabs: 2, open_s: 1300, idle_s: 1200 } });
  assert.equal(res.status, 204);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(entry.session_end, { outcome: 'idle', build: 'v1.0.1-alpha', route: '/hq', tabs: 2, open_s: 1300, idle_s: 1200 });
  assert.equal(entry.level, 'warn');
  await post({ scope: 'render', message: 'boom', path: '/x' });
  assert.equal('session_end' in JSON.parse(lines[1]), false, 'JSON drops an absent session');
});
