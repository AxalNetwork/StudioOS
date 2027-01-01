/**
 * D9047 (#9047) — the owner's IP and browser-string retention (1A, 2A, 3A).
 *
 *   · a sign-in link is deleted 30 days after it expired or was used, and not
 *     a minute before;
 *   · a revoked or expired session keeps its row, and its `ip` and
 *     `user_agent` are cleared 90 days after it ended; a live session and a
 *     recently ended one keep theirs;
 *   · an activity row keeps its action, and its `ip_address` and `user_agent`
 *     are cleared 90 days after it was written;
 *   · a passkey challenge is deleted one day after it expired (D11192, #11192);
 *   · ISO-written stamps are compared by instant (datetime()), not as text;
 *   · batches are bounded, and a backlog past the cap reports `capped`;
 *   · the scheduled handler runs it daily at 04:05, not gated on hqCadences.
 *
 * Real SQLite (the migrated schema through `_schema_once.mjs`), fixed clock.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ip_ua_retention_9047.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';
import {
  sweepIpUaRetention, sweepMagicLinkTokens, sweepEndedSessionIpUa, sweepActivityLogIpUa, sweepPasskeyChallenges, ipUaRetentionLine,
  MAGIC_LINK_RETENTION_DAYS, SESSION_IP_UA_RETENTION_DAYS, ACTIVITY_IP_UA_RETENTION_DAYS,
} from '../src/services/ipUaRetention.ts';

const NOW = new Date('2026-11-29T04:05:00Z');
const MIN = 60_000;
const DAY = 86_400_000;
const sql = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (ms: number) => NOW.getTime() - ms;

function db() {
  const d = freshSchema();
  return { d, env: { DB: d1Over(d) } as any };
}

test('the windows are the owner\'s answers', () => {
  assert.equal(MAGIC_LINK_RETENTION_DAYS, 30);
  assert.equal(SESSION_IP_UA_RETENTION_DAYS, 90);
  assert.equal(ACTIVITY_IP_UA_RETENTION_DAYS, 90);
});

test('sign-in links: deleted 30 days after expiry or use, not before', async () => {
  const { d, env } = db();
  const ins = d.prepare(`INSERT INTO magic_link_tokens (email, token_hash, created_at, expires_at, used_at, ip, user_agent)
    VALUES (?, ?, ?, ?, ?, '192.0.2.1', 'TestAgent/1.0')`);
  const w = 30 * DAY;
  ins.run('a@example.test', 'h-expired-old', sql(ago(w + 2 * DAY)), sql(ago(w + MIN)), null);       // expired 30d+1m ago
  ins.run('b@example.test', 'h-expired-edge', sql(ago(w)), sql(ago(w - MIN)), null);               // expired 30d-1m ago
  ins.run('c@example.test', 'h-used-old', sql(ago(w + 5 * MIN)), sql(ago(-DAY)), sql(ago(w + MIN))); // used 30d+1m ago (expiry odd but later)
  ins.run('d@example.test', 'h-used-recent', sql(ago(DAY)), sql(ago(DAY - 15 * MIN)), sql(ago(DAY))); // used yesterday
  ins.run('e@example.test', 'h-iso-old', iso(ago(w + DAY)), iso(ago(w + MIN)), null);               // ISO, expired 30d+1m ago
  ins.run('f@example.test', 'h-iso-edge', iso(ago(w)), iso(ago(w - MIN)), null);                    // ISO, inside window
  const r = await sweepMagicLinkTokens(env, NOW);
  assert.deepEqual(r, { readable: true, changed: 3, batches: 1, capped: false });
  const left = (d.prepare('SELECT token_hash FROM magic_link_tokens ORDER BY id').all() as any[]).map((x) => x.token_hash);
  assert.deepEqual(left, ['h-expired-edge', 'h-used-recent', 'h-iso-edge']);
});

test('sessions: an ended session keeps its row and loses ip/user_agent after 90 days; others keep theirs', async () => {
  const { d, env } = db();
  const ins = d.prepare(`INSERT INTO user_sessions (user_id, jti, user_agent, ip, created_at, last_seen_at, revoked_at, factor)
    VALUES (1, ?, 'TestAgent/1.0', '192.0.2.7', ?, ?, ?, 'magic_link')`);
  const w = 90 * DAY;
  ins.run('j-revoked-old', sql(ago(w + 10 * DAY)), sql(ago(w + 10 * DAY)), sql(ago(w + MIN)));   // revoked 90d+1m ago
  ins.run('j-revoked-late', sql(ago(w + 10 * DAY)), sql(ago(w + 10 * DAY)), sql(ago(w - MIN)));  // revoked 90d-1m ago, but its token expired 100d ago
  ins.run('j-expired-old', sql(ago(w + 24 * 3_600_000 + MIN)), sql(ago(w)), null);              // token expired 90d+1m ago
  ins.run('j-expired-edge', sql(ago(w + 24 * 3_600_000 - MIN)), sql(ago(w)), null);             // token expired 90d-1m ago
  ins.run('j-live', sql(ago(MIN)), sql(ago(MIN)), null);                                        // active
  ins.run('j-revoked-iso', iso(ago(w + 2 * MIN)), iso(ago(w + 2 * MIN)), iso(ago(w + MIN))); // ISO, minted 90d+2m and revoked 90d+1m ago: only the revoke rule reaches it
  const r = await sweepEndedSessionIpUa(env, NOW);
  assert.equal(r.readable, true);
  const rows = Object.fromEntries((d.prepare('SELECT jti, ip, user_agent, revoked_at FROM user_sessions').all() as any[])
    .map((x) => [x.jti, [x.ip, x.user_agent]]));
  assert.equal(Object.keys(rows).length, 6, 'no session row is deleted');
  assert.deepEqual(rows['j-revoked-old'], [null, null]);
  assert.deepEqual(rows['j-expired-old'], [null, null]);
  assert.deepEqual(rows['j-revoked-iso'], [null, null]);
  // Created 100 days ago, so its token expired long ago: the lifetime clause clears it even though it was
  // revoked inside the window. A session that ENDED (by expiry) more than 90 days ago is cleared.
  assert.deepEqual(rows['j-revoked-late'], [null, null]);
  assert.deepEqual(rows['j-expired-edge'], ['192.0.2.7', 'TestAgent/1.0']);
  assert.deepEqual(rows['j-live'], ['192.0.2.7', 'TestAgent/1.0']);
  assert.equal(r.changed, 4);
  assert.deepEqual(await sweepEndedSessionIpUa(env, NOW), { readable: true, changed: 0, batches: 0, capped: false },
    'a cleared row is not selected again');
});

test('sessions: a session revoked inside the window and minted recently keeps ip/user_agent', async () => {
  const { d, env } = db();
  d.prepare(`INSERT INTO user_sessions (user_id, jti, user_agent, ip, created_at, revoked_at)
    VALUES (1, 'j', 'TestAgent/1.0', '192.0.2.7', ?, ?)`).run(sql(ago(89 * DAY)), sql(ago(89 * DAY - MIN)));
  const r = await sweepEndedSessionIpUa(env, NOW);
  assert.deepEqual(r, { readable: true, changed: 0, batches: 0, capped: false });
  assert.deepEqual({ ...(d.prepare('SELECT ip, user_agent FROM user_sessions').get() as any) }, { ip: '192.0.2.7', user_agent: 'TestAgent/1.0' });
});

test('activity_logs: ip_address/user_agent cleared after 90 days, the action and details kept', async () => {
  const { d, env } = db();
  const ins = d.prepare(`INSERT INTO activity_logs (action, details, created_at, ip_address, user_agent) VALUES (?, 'kept', ?, '192.0.2.9', 'TestAgent/1.0')`);
  const w = 90 * DAY;
  ins.run('old', sql(ago(w + MIN)));
  ins.run('edge', sql(ago(w - MIN)));
  ins.run('iso-old', iso(ago(w + MIN)));
  ins.run('recent', sql(ago(DAY)));
  const r = await sweepActivityLogIpUa(env, NOW);
  assert.deepEqual(r, { readable: true, changed: 2, batches: 1, capped: false });
  const rows = Object.fromEntries((d.prepare('SELECT action, details, ip_address, user_agent FROM activity_logs').all() as any[])
    .map((x) => [x.action, [x.details, x.ip_address, x.user_agent]]));
  assert.deepEqual(rows, {
    old: ['kept', null, null],
    edge: ['kept', '192.0.2.9', 'TestAgent/1.0'],
    'iso-old': ['kept', null, null],
    recent: ['kept', '192.0.2.9', 'TestAgent/1.0'],
  });
});

test('#11192: a passkey challenge is deleted one day after it expired, used or not, and a live one stays', async () => {
  const { d, env } = db();
  const ins = d.prepare(`INSERT INTO webauthn_challenges (challenge, user_id, kind, created_at, expires_at, used_at) VALUES (?, ?, 'authentication', ?, ?, ?)`);
  const add = (name: string, expired: number, used: number | null = null, fmt = iso) =>
    ins.run(name, null, sql(ago(expired + 5 * MIN)), fmt(ago(expired)), used === null ? null : sql(ago(used)));
  add('old', DAY + MIN);                       // expired 1d+1m ago, never used
  add('edge', DAY - MIN);                      // expired 1d-1m ago
  add('live', -4 * MIN);                       // four minutes left
  add('live-used', -4 * MIN, 0);
  add('old-sql', DAY + MIN, null, sql);        // written in SQL format
  add('old-used', DAY + MIN, DAY + 2 * MIN);   // last, so no other row's batch range covers it
  d.prepare(`INSERT INTO user_sessions (user_id, jti, created_at, revoked_at) VALUES (1, 'j-old', ?, ?)`).run(sql(ago(900 * DAY)), sql(ago(900 * DAY)));

  const r = await sweepIpUaRetention(env, NOW);
  assert.deepEqual(r.passkey_challenges_deleted, { readable: true, changed: 3, batches: 1, capped: false });
  const left = (d.prepare('SELECT challenge FROM webauthn_challenges ORDER BY id').all() as any[]).map((x) => x.challenge);
  assert.deepEqual(left, ['edge', 'live', 'live-used']);
  assert.equal((d.prepare('SELECT COUNT(*) n FROM user_sessions').get() as any).n, 1, 'an ended session keeps its row (the owner\'s answer 2A)');
  const line = ipUaRetentionLine(r);
  assert.equal(line.level, 'info');
  assert.match(line.line, /passkey_challenges_deleted=3$/);

  // The table's only bound is this sweep, so a backlog past the cap says so and carries on.
  for (let i = 0; i < 5; i++) add(`more-${i}`, 2 * DAY);
  assert.deepEqual(await sweepPasskeyChallenges(env, NOW, { batchRows: 2, maxBatches: 2 }), { readable: true, changed: 4, batches: 2, capped: true });
  assert.deepEqual(await sweepPasskeyChallenges(env, NOW, { batchRows: 2, maxBatches: 2 }), { readable: true, changed: 1, batches: 1, capped: false });

  d.exec('DROP TABLE webauthn_challenges');
  const failed = ipUaRetentionLine(await sweepIpUaRetention(env, NOW));
  assert.deepEqual([failed.level, /passkey_challenges_deleted=unreadable/.test(failed.line)], ['warn', true]);
});

test('batches are bounded; a backlog past the cap is capped and finishes on the next run', async () => {
  const { d, env } = db();
  const ins = d.prepare(`INSERT INTO activity_logs (action, created_at, ip_address, user_agent) VALUES ('a', ?, '192.0.2.9', NULL)`);
  for (let i = 0; i < 7; i++) ins.run(sql(ago(100 * DAY)));
  // An interleaved recent row must be left alone even though it sits inside a batch's id range.
  d.prepare(`INSERT INTO activity_logs (action, created_at, ip_address) VALUES ('recent', ?, '192.0.2.10')`).run(sql(ago(DAY)));
  for (let i = 0; i < 3; i++) ins.run(sql(ago(100 * DAY)));
  const first = await sweepActivityLogIpUa(env, NOW, { batchRows: 3, maxBatches: 2 });
  assert.deepEqual(first, { readable: true, changed: 6, batches: 2, capped: true });
  const second = await sweepActivityLogIpUa(env, NOW, { batchRows: 3, maxBatches: 2 });
  assert.deepEqual(second, { readable: true, changed: 4, batches: 2, capped: false });
  const left = d.prepare(`SELECT action, ip_address FROM activity_logs WHERE ip_address IS NOT NULL`).all() as any[];
  assert.deepEqual(left.map((x) => [x.action, x.ip_address]), [['recent', '192.0.2.10']]);
});

test('one unreadable store does not stop the others, and the line says so', async () => {
  const { d, env } = db();
  d.exec('DROP TABLE magic_link_tokens');
  d.prepare(`INSERT INTO activity_logs (action, created_at, ip_address) VALUES ('a', ?, '192.0.2.9')`).run(sql(ago(100 * DAY)));
  const r = await sweepIpUaRetention(env, NOW);
  assert.equal(r.magic_links_deleted.readable, false);
  assert.equal(r.activity_cleared.readable && r.activity_cleared.changed, 1);
  const line = ipUaRetentionLine(r);
  assert.equal(line.level, 'warn');
  assert.match(line.line, /magic_links_deleted=unreadable/);
  assert.match(line.line, /activity_cleared=1/);
  const quiet = ipUaRetentionLine(await sweepIpUaRetention(db().env, NOW));
  assert.equal(quiet.level, 'none');
});

test('the scheduled handler runs the sweep daily at 04:05 with the tick\'s clock, not gated on hqCadences', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const at = src.indexOf("await import('./services/ipUaRetention')");
  assert.ok(at > 0, 'the ip/ua retention sweep is not wired into the cron');
  assert.match(src.slice(at, at + 200), /sweepIpUaRetention\(env, now\)/, 'the sweep is imported but not called with env and the tick');
  const block = src.slice(Math.max(0, at - 400), at);
  assert.match(block, /if \(now\.getUTCHours\(\) === 4 && now\.getUTCMinutes\(\) === 5\) \{/, 'the sweep lost its daily 04:05 cadence');
  assert.ok(!/hqCadences\s*&&[^\n]*\n[\s\S]{0,200}$/.test(block), 'the sweep was gated on hqCadences — a branch would keep its rows forever');
});
