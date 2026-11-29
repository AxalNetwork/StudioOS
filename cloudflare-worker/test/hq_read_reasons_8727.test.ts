/**
 * D8727 part 3 — an unreadable HQ store is explained in a sentence a person
 * can read. The table and the migration go to the log, not to the reader.
 *
 * Before this part, HQ home, Support's queue, the approval-age figure and the
 * escalation lane sent reasons such as "The hq_escalations table could not be
 * read on this database (migration 259)". The approval-age reason also
 * appended the raw database error. These tests pin the five sentences, the
 * routes that send them, and the log line each failure now writes instead.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/hq_read_reasons_8727.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as reasons from '../src/services/hqReadReasons.ts';
import { ESCALATIONS_UNREADABLE } from '../src/routes/admin_hq_support.ts';

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const ROUTES = ['routes/admin_hq.ts', 'routes/admin_escalations.ts', 'routes/admin_hq_support.ts'];
// What a person cannot act on: a table, a migration, a snake_case store name.
const INTERNAL = /migration|\btable\b|\b[a-z]+_[a-z_]+\b|\(\d+\)/;

test('every reason says the read failed, and names no table, migration or store', () => {
  const all = Object.entries(reasons);
  assert.equal(all.length, 5);
  for (const [name, text] of all) {
    assert.equal(typeof text, 'string', name);
    assert.match(text as string, /could not be read/, `${name} does not say the read failed`);
    assert.doesNotMatch(text as string, INTERNAL, `${name} names something internal`);
  }
});

test('an unreadable count is unknown, not zero: the sentences that report a count say so', () => {
  assert.match(reasons.ESCALATIONS_UNREADABLE_LONG, /unknown — not nothing/);
  assert.match(reasons.TICKETS_UNREADABLE, /unknown — not zero/);
});

test('Support sends the long sentence, the one the page prints in its queue', () => {
  assert.equal(ESCALATIONS_UNREADABLE, reasons.ESCALATIONS_UNREADABLE_LONG);
});

test('the three routes send the shared sentences and keep no table-and-migration reason', () => {
  const hq = read('routes/admin_hq.ts');
  assert.match(hq, /queue = \{ available: false, reason: TICKETS_UNREADABLE \}/);
  assert.match(hq, /reason: ESCALATIONS_UNREADABLE_SHORT,/);
  assert.match(hq, /reason: ESCALATION_LOG_UNREADABLE,/);
  const lane = read('routes/admin_escalations.ts');
  assert.match(lane, /reason: ESCALATIONS_UNREADABLE_SHORT,/);
  assert.match(lane, /licence_kinds_reason: LICENCE_KINDS_UNREADABLE,/);
  for (const p of ROUTES) {
    const src = read(p);
    assert.doesNotMatch(src, /could not be read on this database \(migrations? \d/, `${p} still sends a migration number`);
    assert.doesNotMatch(src, /'The (hq_escalations|tickets) table could not be read/, `${p} still names a table`);
  }
});

test('the approval-age reason no longer carries the raw database error', () => {
  const hq = read('routes/admin_hq.ts');
  assert.doesNotMatch(hq, /could not be read \(migration 259\): \$\{/);
});

test('each failure the reader sees is written to the log with what failed', () => {
  const hq = read('routes/admin_hq.ts');
  for (const what of ['ticket backlog unreadable', 'open escalations unreadable', 'escalation log unreadable']) {
    assert.match(hq, new RegExp(`console\\.error\\('\\[admin_hq\\] ${what}', String\\(\\(e as Error\\)`), what);
  }
  const lane = read('routes/admin_escalations.ts');
  for (const what of ['escalation list unreadable', 'licence ledger unreadable']) {
    assert.match(lane, new RegExp(`console\\.error\\('\\[admin_escalations\\] ${what}'`), what);
  }
});
