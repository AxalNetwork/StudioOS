/**
 * #10452 (D10452) — the pricing selection share among consented browsers: first view in the interval, a selection
 * at or after it within 24 hours, one count per anon_id, server time, and no answer while the window is open. Every
 * row is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/pricing_selection_cohort_10452.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PRICING_SELECTION_LABEL, PRICING_SELECTION_SQL, pricingSelection, readPricingSelection, sqlTime,
} from '../src/services/pricingSelectionCohort.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(() => removeMigratedDatabases());

const here = dirname(fileURLToPath(import.meta.url));
const H = 3_600_000;
const START = Date.parse('2026-12-01T00:00:00Z');
const END = Date.parse('2026-12-08T00:00:00Z');
const CUTOFF = Date.parse('2026-12-10T00:00:00Z');
const W = { start: START, end: END, cutoff: CUTOFF };
const at = (h: number) => sqlTime(START + h * H);
const row = (event: string, anon: string | null, hour: number, audience = 'founder') => ({ event, anon_id: anon, created_at: at(hour), audience });

/**
 * Five view rows and five selection rows with an anon_id, and one view with none:
 *   a — two views (a duplicate) and a selection 2 h after the first: selected.
 *   b — one view and two selections (a duplicate) inside 24 h: selected.
 *   c — one view and a selection 25 h later: enrolled, not selected.
 *   d — a selection an hour BEFORE its only view: no eligible earlier view, not selected.
 *   (none) — a view with no anon_id: unusable, not a browser.
 * 4 browsers enrolled, 2 selected. Counting rows would say 5 of 5.
 */
const FIXTURE = [
  row('pricing_view', 'a', 10), row('pricing_view', 'a', 11), row('pricing_plan_selected', 'a', 12),
  row('pricing_view', 'b', 20), row('pricing_plan_selected', 'b', 21), row('pricing_plan_selected', 'b', 23),
  row('pricing_view', 'c', 30), row('pricing_plan_selected', 'c', 55),
  row('pricing_plan_selected', 'd', 39), row('pricing_view', 'd', 40),
  row('pricing_view', null, 50),
];

test('the fixture: 2 of 4 browsers, the anon-less row reported apart', () => {
  const r: any = pricingSelection(FIXTURE, W);
  assert.equal(r.available, true);
  assert.deepEqual([r.selected, r.enrolled], [2, 4], 'not 2 of 4 (5 of 5 is the row count)');
  assert.equal(r.unusable_rows, 1, 'the row with no anon_id is not reported apart');
  assert.equal(r.label, PRICING_SELECTION_LABEL);
  assert.match(r.label, /consented browsers only/);
  assert.match(r.label, /Not sign-up, not payment, and not a share of all visitors/);
  assert.equal(r.window_hours, 24);
});

test('a selection before the first view, a duplicate, and the 24-hour edge', () => {
  const only = (rows: any[]) => pricingSelection(rows, W) as any;
  assert.equal(only([row('pricing_plan_selected', 'x', 9), row('pricing_view', 'x', 10)]).selected, 0, 'a selection before the view counted');
  assert.deepEqual(
    (({ selected, enrolled }) => [selected, enrolled])(only([row('pricing_view', 'x', 10), row('pricing_view', 'x', 10.5), row('pricing_plan_selected', 'x', 11), row('pricing_plan_selected', 'x', 11)])),
    [1, 1], 'a browser counted twice',
  );
  assert.equal(only([row('pricing_view', 'x', 10), row('pricing_plan_selected', 'x', 10)]).selected, 1, 'the same second is after the view');
  assert.equal(only([row('pricing_view', 'x', 10), row('pricing_plan_selected', 'x', 34 - 1 / 3600)]).selected, 1, '23:59:59 after');
  assert.equal(only([row('pricing_view', 'x', 10), row('pricing_plan_selected', 'x', 34)]).selected, 0, 'exactly 24 h after');
  // The 24 hours run from the FIRST view: a later view does not restart them.
  assert.equal(only([row('pricing_view', 'x', 10), row('pricing_view', 'x', 30), row('pricing_plan_selected', 'x', 40)]).selected, 0);
});

test('enrolment is by the first view in the interval, and the audience narrows both counts', () => {
  const r: any = pricingSelection([
    row('pricing_view', 'early', -2), row('pricing_plan_selected', 'early', -1),
    row('pricing_view', 'late', 7 * 24 + 1), row('pricing_plan_selected', 'late', 7 * 24 + 2),
    row('pricing_view', 'inv', 5, 'investor'), row('pricing_plan_selected', 'inv', 6, 'investor'),
    row('pricing_view', 'fdr', 5), row('pricing_plan_selected', 'fdr', 6, 'investor'),
  ], { ...W, audience: 'founder' });
  assert.deepEqual([r.enrolled, r.selected, r.audience], [1, 0, 'founder'], 'outside the interval, another tab, or a selection on another tab counted');
});

test('an open window answers no count at all; a purged interval and a bad one are refused', () => {
  const open: any = pricingSelection(FIXTURE, { ...W, cutoff: END + 23 * H });
  assert.deepEqual([open.available, open.reason], [false, 'window_open']);
  assert.ok(!('selected' in open) && !('enrolled' in open), 'an open window carried a partial count');
  assert.equal((pricingSelection(FIXTURE, { ...W, cutoff: END + 24 * H }) as any).available, true, 'at end + 24 h it is ready');
  const purged: any = pricingSelection(FIXTURE, { ...W, cutoff: START + 181 * 24 * H });
  assert.deepEqual([purged.available, purged.reason], [false, 'purged']);
  assert.equal((pricingSelection(FIXTURE, { start: END, end: START, cutoff: CUTOFF }) as any).reason, 'bad_interval');
});

test('the reader runs its SELECT on the migrated schema; a thrown read is unreadable, never zero', async () => {
  const db = migratedDatabase();
  const add = db.prepare('INSERT INTO funnel_events (event, anon_id, props, created_at) VALUES (?, ?, ?, ?)');
  for (const r of FIXTURE) add.run(r.event, r.anon_id, JSON.stringify({ audience: r.audience, plan: null, interval: 'monthly' }), r.created_at);
  add.run('pricing_view', 'z', 'not json', at(60));
  add.run('register_view', 'a', null, at(12));
  add.run('pricing_view', 'past', '{}', sqlTime(END + 25 * H));
  const r: any = await readPricingSelection({ DB: d1Over(db) } as any, W);
  assert.deepEqual([r.available, r.enrolled, r.selected, r.unusable_rows], [true, 5, 2, 1], 'z (bad props) is a browser; past and register_view are not read');
  const founders: any = await readPricingSelection({ DB: d1Over(db) } as any, { ...W, audience: 'founder' });
  assert.equal(founders.enrolled, 4, 'the audience from props');
  const broken: any = await readPricingSelection({ DB: { prepare() { throw new Error('D1_ERROR: no such table: funnel_events'); } } } as any, W);
  assert.deepEqual([broken.available, broken.unreadable], [false, true]);
  assert.match(broken.reason, /could not be read/);
  assert.ok(!('selected' in broken));
  const open: any = await readPricingSelection({ DB: { prepare() { throw new Error('must not be read'); } } } as any, { ...W, cutoff: END });
  assert.equal(open.reason, 'window_open', 'an open window is refused before any read');
});

test('ANALYTICS_FUNNEL.md prints the reader\'s SELECT verbatim and no longer estimates a consent rate from the two series', () => {
  const doc = readFileSync(resolve(here, '../../documentation/architecture/ANALYTICS_FUNNEL.md'), 'utf8');
  assert.ok(doc.includes(PRICING_SELECTION_SQL), 'the doc does not print PRICING_SELECTION_SQL verbatim');
  assert.doesNotMatch(doc, /estimate consent-rate/);
  assert.match(doc, /not a consent-rate\s+estimate/);
  assert.match(doc, /funnel_no_identity_join_10452\.test\.ts/);
});
