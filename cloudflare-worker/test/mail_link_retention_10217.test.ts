/**
 * D10217 (#10217): the Mail link read log is deleted after 90 days; event
 * receipts are kept.
 *
 * Real SQLite (the migrated schema through `_schema_once.mjs`), fixed clock,
 * synthetic rows.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/mail_link_retention_10217.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';
import { purgeMailLinkReads, MAIL_LINK_READS_RETENTION_DAYS } from '../src/services/mailLinkRetention.ts';

const NOW = new Date('2026-12-23T04:20:00Z');
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString().replace('T', ' ').slice(0, 19);

function setup() {
  const d = freshSchema();
  const read = d.prepare('INSERT INTO mail_link_reads (audience, count, created_at) VALUES (?, 1, ?)');
  const left = () => (d.prepare('SELECT audience FROM mail_link_reads ORDER BY id').all() as any[]).map((r) => r.audience);
  return { d, env: { DB: d1Over(d) } as any, read, left };
}

test('the boundary is exactly 90 days: a second older goes, the edge and newer stay', async () => {
  const { env, read, left } = setup();
  assert.equal(MAIL_LINK_READS_RETENTION_DAYS, 90);
  read.run('one-second-past', ago(90 * DAY + 1000));
  read.run('at-the-edge', ago(90 * DAY));
  read.run('one-second-inside', ago(90 * DAY - 1000));
  read.run('today', ago(0));
  assert.deepEqual(await purgeMailLinkReads(env, NOW), { deleted: 1, capped: false });
  assert.deepEqual(left(), ['at-the-edge', 'one-second-inside', 'today']);
  assert.deepEqual(await purgeMailLinkReads(env, NOW), { deleted: 0, capped: false });
});

test('an event receipt older than the window is kept', async () => {
  const { d, env } = setup();
  d.prepare(`INSERT INTO mail_link_events (uid, type, occurred_at, claim_uid, created_at)
    VALUES ('synthetic-digest', 'unsubscribe', ?, 'claim-1', ?)`).run(ago(800 * DAY), ago(800 * DAY));
  await purgeMailLinkReads(env, NOW);
  assert.equal((d.prepare('SELECT COUNT(*) n FROM mail_link_events').get() as any).n, 1);
});

test('batches are bounded: a backlog past the cap says so and finishes on the next run', async () => {
  const { env, read, left } = setup();
  for (let i = 0; i < 7; i += 1) read.run(`old-${i}`, ago(100 * DAY));
  read.run('recent', ago(DAY));
  assert.deepEqual(await purgeMailLinkReads(env, NOW, { batchRows: 2, maxBatches: 2 }), { deleted: 4, capped: true });
  assert.deepEqual(await purgeMailLinkReads(env, NOW, { batchRows: 2, maxBatches: 2 }), { deleted: 3, capped: false });
  assert.deepEqual(left(), ['recent']);
});

test('a backlog that ends exactly at the cap is not capped', async () => {
  const { env, read } = setup();
  for (let i = 0; i < 4; i += 1) read.run(`old-${i}`, ago(100 * DAY));
  assert.deepEqual(await purgeMailLinkReads(env, NOW, { batchRows: 2, maxBatches: 2 }), { deleted: 4, capped: false });
});

test('the purge reads by the index, not a scan', () => {
  const { d } = setup();
  const plan = (d.prepare('EXPLAIN QUERY PLAN SELECT id FROM mail_link_reads WHERE created_at < ? ORDER BY created_at LIMIT ?')
    .all(ago(0), 1) as any[]).map((r) => r.detail).join('\n');
  assert.match(plan, /USING (COVERING )?INDEX idx_mail_link_reads_created_at/);
});

test('the scheduled handler runs it daily at 04:20 on the tick\'s clock and reports a failure', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const at = src.indexOf("await import('./services/mailLinkRetention')");
  assert.ok(at > 0, 'the purge is not wired into the cron');
  assert.match(src.slice(at, at + 420), /purgeMailLinkReads\(env, now\)[\s\S]*taskFailed\('mail_link_reads purge', e\)/);
  assert.match(src.slice(at - 200, at), /if \(now\.getUTCHours\(\) === 4 && now\.getUTCMinutes\(\) === 20\) \{/);
});
