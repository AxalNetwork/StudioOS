// D5585 part 25 (#5585, #8608): HQ › Platform › Releases › Outbox, board WG-24 of the "WorkGraph Release
// Administration and Review" canvas (D5580-p7), with Drain now.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/release_outbox_wg24_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  TABS, outboxFilters, sortOutbox, outboxCounts, outboxTruncated, OUTBOX_LIST_MAX, nextAttemptOf, drainSummary, isRetraction,
} from '../src/pages/hq/releases/releasesModel.js';
import { OutboxContent, DrainBar } from '../src/pages/hq/releases/OutboxView.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const SCOPE = { tenantId: 7, companyId: 70, companyName: 'Sample Co', companyArchived: false, lines: 1 };
const NOW = Date.parse('2026-11-29T14:31:00Z');
const eff = (over = {}) => ({
  effectId: 10, kind: 'release_website_cdn', state: 'applied', attempts: 1, maxAttempts: 5, lastErrorCode: null, nextAttemptMs: 0,
  createdAt: '2026-11-24T15:20:00Z', appliedAt: '2026-11-24T15:25:00Z', manifestUid: 'wgm_a', target: 'website_cdn', ref: 'site:main',
  lineAssetUid: 'wgl_a', delivery: null, ...over,
});
const LIST = [
  eff({ effectId: 10, delivery: { op: 'publish', outcome: 'confirmed', reasonCode: null, externalRef: 'r2:sites/main', reconciled: false, attempt: 1, d1Statements: 6, providerCalls: 1, createdAt: '2026-11-24T15:25:00Z' } }),
  eff({ effectId: 11, kind: 'release_github_pr', target: 'github_pr', ref: 'sample/site#1', delivery: { op: 'publish', outcome: 'confirmed', reasonCode: null, externalRef: 'sample/site#1', reconciled: true, attempt: 1, d1Statements: 4, providerCalls: 1, createdAt: '2026-11-24T15:26:00Z' } }),
  eff({ effectId: 12, kind: 'release_retract', state: 'applied', target: 'website_cdn', ref: 'site:press', delivery: { op: 'retract', outcome: 'nothing_to_retract', reasonCode: null, externalRef: null, reconciled: false, attempt: 1, d1Statements: 3, providerCalls: 0, createdAt: '2026-11-26T16:45:00Z' } }),
  eff({ effectId: 13, kind: 'release_stream', state: 'pending', target: 'stream', ref: 'stream:updates', attempts: 2, lastErrorCode: 'provider_unavailable', nextAttemptMs: NOW + 4 * 60_000, appliedAt: null }),
  eff({ effectId: 9, kind: 'release_external_distribution', state: 'dead', target: 'external_distribution', ref: 'webhook:t7.c70.wire', attempts: 5, lastErrorCode: 'provider_unauthorized', appliedAt: null, lineAssetUid: null }),
];
const READ = { ok: true, scope: SCOPE, deliveries: LIST, cost: { d1Statements: 1, d1Batches: 0 } };
const content = (state, opts = {}) => text(wrap(React.createElement(OutboxContent, { scope: SCOPE, state, onRetry: () => {}, now: NOW, ...opts })));

test('the outbox tab: its route, the tab built, the release page links to it, and the client calls the mounted routes', () => {
  assert.match(src('routes/hqReleases.jsx'), /path="\/admin\/platform\/releases\/outbox" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  assert.equal(TABS.find((t) => t.key === 'outbox').built, true);
  assert.match(src('pages/hq/releases/ReleasesPage.jsx'), /pathname === `\$\{BASE_PATH\}\/outbox`/);
  // A literal door, so the route-reachability walk finds the page.
  assert.match(src('pages/hq/releases/ReleaseView.jsx'), /to=\{`\/admin\/platform\/releases\/outbox\$\{scopeSearch\(scope\)\}/);
  const api = src('lib/api/releaseAdmin.js');
  assert.ok(api.includes('`${BASE}/deliveries?${q(scope, { manifest, limit })}`'));
  assert.ok(api.includes("request(`${BASE}/drain`, { method: 'POST'"));
});

test('filters, order and counts: dead first then newest; counts over the rows read; a full page says it is not all', () => {
  assert.deepEqual(outboxFilters('?tenant=7&company=70&state=dead&release=wgm_a'), { state: 'dead', release: 'wgm_a' });
  assert.deepEqual(outboxFilters('?state=bogus&release=bad%20uid'), { state: null, release: null });
  assert.deepEqual(sortOutbox(LIST).map((d) => d.effectId), [9, 13, 12, 11, 10]);
  assert.deepEqual(outboxCounts(LIST), { all: 5, pending: 1, claimed: 0, applied: 3, dead: 1 });
  assert.deepEqual(outboxCounts(null), { all: 0, pending: 0, claimed: 0, applied: 0, dead: 0 });
  assert.equal(outboxTruncated(LIST), false);
  assert.equal(outboxTruncated(Array.from({ length: OUTBOX_LIST_MAX }, (_, i) => eff({ effectId: i }))), true);
  assert.equal(isRetraction(LIST[2]), true);
  assert.equal(isRetraction(LIST[0]), false);
});

test('next attempt: only for a pending effect due later; never for a dead or applied one, or a time already passed', () => {
  assert.equal(nextAttemptOf(LIST[3], NOW), '29 Nov 14:35 UTC');
  assert.equal(nextAttemptOf({ ...LIST[3], nextAttemptMs: NOW - 1 }, NOW), '');
  assert.equal(nextAttemptOf({ ...LIST[3], state: 'dead' }, NOW), '');
  assert.equal(nextAttemptOf(LIST[0], NOW), '');
});

test('drain: its answer in words, counts only, across the deployment', () => {
  const s = drainSummary({ ok: true, limit: 25, deliveries: 3, byStatus: { applied: 1, retry: 1, not_due: 1, dead: 0 }, providerRequests: 2,
    providerRequestsByTarget: { stream: 1, website_cdn: 1, github_pr: 0 }, cost: { d1Statements: 21, d1Batches: 6 }, results: [] });
  assert.deepEqual(s, { deliveries: 3, limit: 25, byStatus: ['applied 1', 'retry 1', 'not due 1'], providerRequests: 2, byTarget: ['Stream 1', 'Website/CDN 1'], d1Statements: 21, d1Batches: 6 });
  assert.equal(drainSummary(null), null);
  const on = text(wrap(React.createElement(DrainBar, { switches: { delivery: true }, initialResult: { limit: 25, deliveries: 3, byStatus: { applied: 3 }, providerRequests: 3, providerRequestsByTarget: { website_cdn: 3 }, cost: { d1Statements: 9, d1Batches: 2 } } })));
  assert.match(on, /Delivery runs every 5 minutes while Delivery is On\./);
  assert.match(on, /across every company’s outbox on this deployment, not only this one/);
  assert.match(on, /Deliveries 3 of at most 25 · across this deployment/);
  assert.match(on, /Provider requests 3 · Website\/CDN 3/);
  assert.match(on, /9 statements · 2 batches/);
  assert.match(on, /the page does not store it/);
  // Off: closed, and says who turns it on; a refusal keeps the server's sentence and code.
  const offHtml = wrap(React.createElement(DrainBar, { switches: { delivery: false }, initialRefusal: { code: 'release_delivery_off', message: 'Release delivery is off on this deployment, so nothing was drained.' } }));
  assert.match(offHtml, /data-testid="outbox-drain-now"[^>]*disabled=""|disabled=""[^>]*data-testid="outbox-drain-now"/);
  assert.match(text(offHtml), /Release delivery is off on this deployment\. Nothing is delivered and Drain now is closed until the owner turns delivery on \(WORK_GRAPH_RELEASE_DELIVERY=preview\)/);
  assert.match(text(offHtml), /release_delivery_off/);
  assert.doesNotMatch(wrap(React.createElement(DrainBar, { switches: { delivery: true } })), /disabled=""/);
});

test('WG-24 renders each state: off, refused, unreadable, loading, empty, and a measured zero', () => {
  assert.match(content({ kind: 'off' }), /Release administration is off on this deployment/);
  assert.match(content({ kind: 'refused', message: 'Super Admins only.' }), /Refused Super Admins only\./);
  assert.match(content({ kind: 'unreadable' }), /This is not a claim that the outbox is empty\./);
  assert.match(wrap(React.createElement(OutboxContent, { scope: SCOPE, state: { kind: 'loading' }, onRetry: () => {} })), /aria-busy="true"/);
  const empty = { kind: 'read', read: { ...READ, deliveries: [] } };
  assert.match(content(empty), /Nothing has been queued for Sample Co yet\./);
  assert.match(content(empty, { release: 'wgm_a' }), /No effect was queued for this release\./);
  assert.match(content({ kind: 'read', read: READ }, { stateFilter: 'claimed' }), /No effect is claimed now\. This is a measured zero\./);
});

test('WG-24 lists each effect: target, release link, state and attempts, error and next attempt, and its delivery folded under it', () => {
  const html = wrap(React.createElement(OutboxContent, { scope: SCOPE, state: { kind: 'read', read: READ }, onRetry: () => {}, now: NOW }));
  const t = text(html);
  assert.match(t, /5 effects in Sample Co · dead first, then newest/);
  assert.match(t, /All 5 Pending 1 Claimed 0 Applied 3 Dead 1/);
  // Dead first: #9 comes before #13 in the table.
  assert.ok(t.indexOf('#9') < t.indexOf('#13') && t.indexOf('#13') < t.indexOf('#12'));
  assert.match(t, /#9 External distribution webhook:t7\.c70\.wire wgm_a ✕ Dead attempts 5 of 5 provider_unauthorized no more attempts/);
  assert.match(t, /#13 Stream stream:updates wgm_a ○ Pending attempts 2 of 5 provider_unavailable next attempt 29 Nov 14:35 UTC/);
  assert.match(t, /↶ Retraction · Website\/CDN site:press/);
  assert.match(t, /Delivery · retract – Nothing to retract reason none external ref/);
  assert.match(t, /⟲ Reconciled · found already delivered, not sent again/);
  assert.match(t, /attempt 1 · 6 D1 statements · 1 provider call/);
  // A row with its line links to its release; one without does not.
  assert.match(html, /href="\/admin\/platform\/releases\/lines\/wgl_a\/releases\/wgm_a\?tenant=7&amp;company=70"/);
  assert.equal((html.match(/aria-label="Open release wgm_a"/g) || []).length, 2 * 4, 'four rows with a line, in the table and the cards');
  // Filters keep the scope and the release.
  const one = wrap(React.createElement(OutboxContent, { scope: SCOPE, state: { kind: 'read', read: READ }, onRetry: () => {}, now: NOW, release: 'wgm_a' }));
  assert.match(one, /href="\/admin\/platform\/releases\/outbox\?tenant=7&amp;company=70&amp;release=wgm_a&amp;state=dead"/);
  assert.match(text(one), /Show every release/);
  // Filtered to dead: only #9.
  const dead = text(wrap(React.createElement(OutboxContent, { scope: SCOPE, state: { kind: 'read', read: READ }, onRetry: () => {}, now: NOW, stateFilter: 'dead' })));
  assert.ok(dead.includes('#9') && !dead.includes('#13'));
  // A full page says older effects are neither shown nor counted.
  const full = { kind: 'read', read: { ...READ, deliveries: Array.from({ length: OUTBOX_LIST_MAX }, (_, i) => eff({ effectId: i + 1 })) } };
  assert.match(content(full), /over the newest 100 effects: older ones are not shown or counted\./);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  const page = src('pages/hq/releases/OutboxView.jsx');
  for (const sample of ['Atlas Orchard', 'Iris Chen', 'press-wire', 'wgm_01J', '2291', 'atlas-orchard']) assert.ok(!page.includes(sample), sample);
  for (const m of page.matchAll(/className=(?:"|`|\{`)([^"`]*bg-(?:white|red-50|amber-50|emerald-50|gray-50)[^"`]*)/g)) assert.match(m[1], /dark:bg-/, m[1]);
});
