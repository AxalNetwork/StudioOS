// D5585 part 27 (#5585, #8608): HQ › Platform › Releases › Distribution, board WG-26 of the "WorkGraph Release
// Administration and Review" canvas (D5580-p7): signed webhooks with Register and Disable, and site origins with Add
// and Remove.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/release_distribution_wg26_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  TABS, webhookRefFor, webhookNameProblem, webhookUrlProblem, webhookSeqFor, activeWebhooks, originProblem, normalOrigin, isStale, refusalOf,
} from '../src/pages/hq/releases/releasesModel.js';
import { DistributionContent, RegisterWebhookForm } from '../src/pages/hq/releases/DistributionView.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const SCOPE = { tenantId: 7, companyId: 70, companyName: 'Sample Co', companyArchived: false, lines: 1 };
const HOOKS = [
  { name: 'lp-portal', url: 'https://portal.example.test/hooks', audiences: ['investors'], active: true, seq: 1, changedByUserId: 1, changedAt: '2026-11-28T11:40:00Z', ref: 'webhook:t7.c70.lp-portal' },
  { name: 'old-hook', url: 'https://old.example.test/in', audiences: ['internal'], active: false, seq: 2, changedByUserId: 1, changedAt: '2026-11-28T12:02:00Z', ref: 'webhook:t7.c70.old-hook' },
];
const HREAD = { ok: true, scope: SCOPE, signing: true, webhooks: HOOKS, people: { 1: { name: 'Super One' } }, cost: { d1Statements: 2, d1Batches: 0 } };
const OREAD = {
  ok: true, scope: SCOPE, seq: 3,
  origins: [{ origin: 'https://www.example.test', seq: 3, allowedByUserId: 1, allowedAt: '2026-11-28T09:10:00Z' }],
  history: [
    { seq: 3, op: 'allow', origin: 'https://www.example.test', actorUserId: 1, at: '2026-11-28T09:10:00Z' },
    { seq: 2, op: 'remove', origin: 'https://staging.example.test', actorUserId: 1, at: '2026-11-28T09:08:00Z' },
  ],
  people: { 1: { name: 'Super One' } }, cost: { d1Statements: 2, d1Batches: 0 },
};
const read = (r) => ({ kind: 'read', read: r });
const view = (hooks, origins) => wrap(React.createElement(DistributionContent, { scope: SCOPE, hooks, origins }));
const noop = () => {};
const form = (over = {}) => text(wrap(React.createElement(RegisterWebhookForm, {
  scope: SCOPE, webhooks: HOOKS, name: '', setName: noop, url: '', setUrl: noop, audiences: [], setAudiences: noop, ...over,
})));

test('the distribution tab: its route, the tab built, a door from Publish, and the client calls the mounted routes', () => {
  assert.match(src('routes/hqReleases.jsx'), /path="\/admin\/platform\/releases\/distribution" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  assert.equal(TABS.find((t) => t.key === 'distribution').built, true);
  assert.match(src('pages/hq/releases/ReleasesPage.jsx'), /pathname === `\$\{BASE_PATH\}\/distribution`/);
  assert.match(src('pages/hq/releases/ReleaseView.jsx'), /to=\{`\/admin\/platform\/releases\/distribution\$\{scopeSearch\(scope\)\}`\}/);
  const api = src('lib/api/releaseAdmin.js');
  assert.ok(api.includes("op: 'register', name, url, audiences, expected_seq: expectedSeq, idempotency_key: idempotencyKey"));
  assert.ok(api.includes("op: 'disable', name, expected_seq: expectedSeq, idempotency_key: idempotencyKey"));
  assert.ok(api.includes('`${BASE}/site-origins?${q(scope)}`'));
  assert.ok(api.includes('op, origin, expected_seq: expectedSeq, idempotency_key: idempotencyKey'));
});

test('webhook rules: the name, the URL, the reference, the seq for a name, and the active count', () => {
  assert.equal(webhookNameProblem('press-wire'), null);
  assert.equal(webhookNameProblem('a'), null);
  for (const bad of ['', 'Press', '-wire', 'wire-', 'has space', 'x'.repeat(41)]) assert.ok(webhookNameProblem(bad), bad);
  assert.equal(webhookUrlProblem('https://wire.example.test/in'), null);
  assert.match(webhookUrlProblem('http://wire.example.test/in'), /https/);
  assert.match(webhookUrlProblem('https://user:pw@wire.example.test/'), /no credentials/);
  assert.match(webhookUrlProblem('https://wire.example.test/#x'), /no credentials and no #fragment/);
  assert.match(webhookUrlProblem('https://10.0.0.1/hook'), /public host/);
  assert.match(webhookUrlProblem('https://localhost/hook'), /public host/);
  assert.match(webhookUrlProblem('not a url'), /not a URL/);
  assert.match(webhookUrlProblem(`https://a.example.test/${'x'.repeat(500)}`), /at most 500/);
  assert.equal(webhookRefFor(SCOPE, 'press-wire'), 'webhook:t7.c70.press-wire');
  assert.equal(webhookSeqFor(HOOKS, 'old-hook'), 2);
  assert.equal(webhookSeqFor(HOOKS, 'brand-new'), 0);
  assert.deepEqual(activeWebhooks(HOOKS).map((w) => w.name), ['lp-portal']);
});

test('origin rules: https and a host, an optional port but not 443, nothing after; kept trimmed and lower-case', () => {
  for (const ok of ['https://www.example.test', 'https://example.test:8443', 'HTTPS://WWW.Example.test/']) assert.equal(originProblem(ok), null, ok);
  for (const bad of ['', 'http://www.example.test', 'https://www.example.test/path', 'https://localhost', 'https://10.0.0.1', 'https://example.test:443', 'https://example.test:0080', 'https://example.test:70000']) {
    assert.ok(originProblem(bad), bad);
  }
  assert.equal(normalOrigin(' HTTPS://WWW.Example.test/ '), 'https://www.example.test');
  assert.equal(isStale(refusalOf({ code: 'stale_site_origins' })), true);
  assert.equal(isStale(refusalOf({ code: 'stale_webhook' })), true);
  assert.equal(isStale(refusalOf({ code: 'site_origin_limit' })), false);
});

test('WG-26 renders each state: off, refused, and each read unreadable or loading on its own', () => {
  assert.match(text(view({ kind: 'off' }, { kind: 'off' })), /Release administration is off on this deployment/);
  assert.match(text(view({ kind: 'refused', message: 'Super Admins only.' }, { kind: 'loading' })), /Refused Super Admins only\./);
  const one = text(view({ kind: 'unreadable' }, read(OREAD)));
  assert.match(one, /This is not a claim that it has none\./);
  assert.match(one, /Site origins · 1 of at most 20 · list seq 3/, 'the origins still show');
  assert.match(text(view(read(HREAD), { kind: 'unreadable' })), /This is not a claim that it allows none\./);
  assert.match(view({ kind: 'loading' }, { kind: 'loading' }), /aria-busy="true"/);
});

test('WG-26 webhooks: each with its URL, audiences, state, reference and change; signing said as yes or no, never the key', () => {
  const html = view(read(HREAD), read(OREAD));
  const t = text(html);
  assert.match(t, /Webhooks · 1 active of at most 10 · 1 disabled/);
  assert.match(t, /Signing key set on this deployment · never shown/);
  assert.match(t, /lp-portal https:\/\/portal\.example\.test\/hooks ◈ Investors ● Active webhook:t7\.c70\.lp-portal ⧉ Copy Super One · 28 Nov 11:40 UTC · seq 1/);
  assert.match(t, /old-hook .* ○ Disabled/);
  assert.equal((html.match(/aria-label="Disable lp-portal"/g) || []).length, 2, 'active: Disable… in the table and the card');
  assert.equal((html.match(/aria-label="Disable old-hook"/g) || []).length, 0, 'a disabled webhook offers no Disable');
  const off = text(view(read({ ...HREAD, signing: false }), read(OREAD)));
  assert.match(off, /Signing key not set on this deployment: webhooks are recorded, nothing is sent\./);
  assert.match(text(view(read({ ...HREAD, webhooks: [] }), read(OREAD))), /Sample Co has no webhook yet\./);
});

test('WG-26 origins: the list with who added each, Remove…, and the history; none allowed says what that means', () => {
  const html = view(read(HREAD), read(OREAD));
  const t = text(html);
  assert.match(t, /https:\/\/www\.example\.test · added by Super One · 28 Nov 09:10 UTC Remove…/);
  assert.match(t, /History · 2 changes \+ allowed https:\/\/www\.example\.test · Super One · 28 Nov 09:10 UTC − removed https:\/\/staging\.example\.test/);
  assert.match(text(view(read(HREAD), read({ ...OREAD, origins: [], history: [] }))), /No origin is allowed, so no browser may read Sample Co’s site records from another site\./);
  // At the limit, Add origin is closed.
  const full = { ...OREAD, origins: Array.from({ length: 20 }, (_, i) => ({ origin: `https://o${i}.example.test`, seq: i, allowedByUserId: 1, allowedAt: '2026-11-28T09:10:00Z' })) };
  assert.match(view(read(HREAD), read(full)), /disabled="" data-testid="distribution-add-origin"/);
});

test('the register form: the reference shown, the seq it opens on, re-registering a name, and the rules said before sending', () => {
  assert.match(form({ name: 'press-wire' }), /The reference becomes webhook:t7\.c70\.press-wire\./);
  assert.match(form({ name: 'press-wire' }), /Opened on seq 0 · a new name · 1 of 10 active/);
  assert.match(form({ name: 'lp-portal' }), /Opened on seq 1 · replaces the active webhook of this name/);
  assert.match(form({ name: 'old-hook' }), /Opened on seq 2 · registers this name again/);
  assert.match(form({ name: 'Bad Name' }), /1 to 40 lower-case letters/);
  assert.match(form({ url: 'http://x.example.test' }), /A webhook URL is https\./);
  assert.match(form(), /Choose at least one\./);
  assert.doesNotMatch(form({ audiences: ['public'] }), /Choose at least one\./);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  const page = src('pages/hq/releases/DistributionView.jsx');
  for (const sample of ['Atlas Orchard', 'Iris Chen', 'press-wire', 'investor-portal', 'atlas-orchard', 'lp-digest']) assert.ok(!page.includes(sample), sample);
  for (const m of page.matchAll(/className=(?:"|`|\{`)([^"`]*bg-(?:white|red-50|amber-50|emerald-50|gray-50)[^"`]*)/g)) assert.match(m[1], /dark:bg-/, m[1]);
});
