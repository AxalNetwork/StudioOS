// D5585 part 26 (#5585, #8608): HQ › Platform › Releases › Authorities, board WG-25 of the "WorkGraph Release
// Administration and Review" canvas (D5580-p7), with Grant and Revoke.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/release_authorities_wg25_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  TABS, authoritiesView, holdersByAuthority, grantCounts, reasonProblem, expectedSeqFor, holdsAuthority, staleAuthority, refusalOf, isStale,
} from '../src/pages/hq/releases/releasesModel.js';
import { AuthoritiesContent, GrantForm } from '../src/pages/hq/releases/AuthoritiesView.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const SCOPE = { tenantId: 7, companyId: 70, companyName: 'Sample Co', companyArchived: false, lines: 1 };
const AUTH = ['authorized_signatory', 'brand_owner', 'counsel', 'founder', 'maintainer', 'marketing_lead', 'partner', 'security_officer'];
const HOLDERS = [
  { userId: 11, authority: 'maintainer', seq: 1, grantedAt: '2026-11-18T10:05:00Z', grantedByUserId: 1, reason: 'Keeps the site code' },
  { userId: 12, authority: 'founder', seq: 1, grantedAt: '2026-11-12T09:20:00Z', grantedByUserId: 1, reason: 'Founder of record' },
  { userId: 13, authority: 'founder', seq: 3, grantedAt: '2026-11-12T09:21:00Z', grantedByUserId: 1, reason: 'Co-founder' },
  { userId: 12, authority: 'partner', seq: 1, grantedAt: '2026-11-13T11:10:00Z', grantedByUserId: 1, reason: 'On the round' },
];
const EVENTS = [
  { id: 6, userId: 13, authority: 'marketing_lead', seq: 2, op: 'revoke', reason: 'Moved teams', actorUserId: 1, createdAt: '2026-11-20T09:28:00Z' },
  { id: 5, userId: 11, authority: 'maintainer', seq: 1, op: 'grant', reason: 'Keeps the site code', actorUserId: 1, createdAt: '2026-11-18T10:05:00Z' },
];
const PEOPLE = { 1: { name: 'Super One' }, 11: { name: 'Person Eleven' }, 12: { name: 'Person Twelve' }, 13: { name: 'Person Thirteen' } };
const READ = { ok: true, scope: SCOPE, authorities: AUTH, holders: HOLDERS, events: EVENTS, people: PEOPLE, cost: { d1Statements: 5, d1Batches: 0 } };
const CANDS = [
  { userId: 11, name: 'Person Eleven', active: true, held: ['maintainer'], seqs: { maintainer: 1 } },
  { userId: 13, name: 'Person Thirteen', active: false, held: ['founder'], seqs: { founder: 3, marketing_lead: 2 } },
  { userId: 14, name: null, active: true, held: [], seqs: {} },
];
const content = (state, view = 'holders') => text(wrap(React.createElement(AuthoritiesContent, { scope: SCOPE, state, onRetry: () => {}, view })));
const noop = () => {};
const form = (over = {}) => wrap(React.createElement(GrantForm, {
  authorities: AUTH, candidates: CANDS, authority: 'marketing_lead', setAuthority: noop, userId: 13, setUserId: noop, reason: '', setReason: noop, ...over,
}));

test('the authorities tab: its route, the tab built, a door from one release, and the client calls the mounted routes', () => {
  assert.match(src('routes/hqReleases.jsx'), /path="\/admin\/platform\/releases\/authorities" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  assert.equal(TABS.find((t) => t.key === 'authorities').built, true);
  assert.match(src('pages/hq/releases/ReleasesPage.jsx'), /pathname === `\$\{BASE_PATH\}\/authorities`/);
  assert.match(src('pages/hq/releases/ReleaseView.jsx'), /to=\{`\/admin\/platform\/releases\/authorities\$\{scopeSearch\(scope\)\}`\}/);
  const api = src('lib/api/releaseAdmin.js');
  for (const s of ['`${BASE}/authorities?${q(scope, { history: history ? 1 : null })}`', '`${BASE}/authorities/candidates?${q(scope)}`', '`${BASE}/authorities/grant`', '`${BASE}/authorities/revoke`']) assert.ok(api.includes(s), s);
  assert.equal((api.match(/user_id: userId, authority, reason, expected_seq: expectedSeq, idempotency_key: idempotencyKey/g) || []).length, 2, 'both writes name the seq seen');
});

test('holders by authority: every authority listed, held or not, in the vocabulary\'s order; counts of grants and people', () => {
  const groups = holdersByAuthority(AUTH, HOLDERS);
  assert.deepEqual(groups.map(([a, l]) => [a, l.map((h) => h.userId)]), [
    ['authorized_signatory', []], ['brand_owner', []], ['counsel', []], ['founder', [12, 13]], ['maintainer', [11]], ['marketing_lead', []], ['partner', [12]], ['security_officer', []],
  ]);
  // A holder of a name outside the vocabulary is still shown, after it.
  assert.deepEqual(holdersByAuthority(['maintainer'], [{ userId: 1, authority: 'legacy_role' }]).map(([a]) => a), ['maintainer', 'legacy_role']);
  assert.deepEqual(grantCounts(HOLDERS), { grants: 4, people: 3 });
  assert.deepEqual(grantCounts(null), { grants: 0, people: 0 });
  assert.equal(authoritiesView('?tenant=7&view=history'), 'history');
  assert.equal(authoritiesView('?view=other'), 'holders');
});

test('the write rules: a reason of 1 to 500 characters, the seq seen per key, already held, and the stale state carried back', () => {
  assert.equal(reasonProblem('Outside counsel'), null);
  assert.match(reasonProblem('   '), /Say why/);
  assert.match(reasonProblem('x'.repeat(501)), /at most 500/);
  assert.equal(reasonProblem('x'.repeat(500)), null);
  assert.equal(expectedSeqFor(CANDS[1], 'marketing_lead'), 2, 'a revoked key is at its even seq');
  assert.equal(expectedSeqFor(CANDS[1], 'counsel'), 0, 'a key never written is 0');
  assert.equal(expectedSeqFor(null, 'counsel'), 0);
  assert.equal(holdsAuthority(CANDS[0], 'maintainer'), true);
  assert.equal(holdsAuthority(CANDS[0], 'counsel'), false);
  const stale = refusalOf({ code: 'stale_revision', message: 'Someone granted or revoked this authority since you loaded it.', data: { current: { seq: 3, held: true } } });
  assert.equal(isStale(stale), true);
  assert.deepEqual(staleAuthority(stale), { seq: 3, held: true });
  assert.equal(staleAuthority(refusalOf({ code: 'not_member' })), null);
});

test('WG-25 renders each state: off, refused, unreadable, loading, and no history yet', () => {
  assert.match(content({ kind: 'off' }), /Release administration is off on this deployment/);
  assert.match(content({ kind: 'refused', message: 'Super Admins only.' }), /Refused Super Admins only\./);
  assert.match(content({ kind: 'unreadable' }), /This is not a claim that nobody holds one\./);
  assert.match(wrap(React.createElement(AuthoritiesContent, { scope: SCOPE, state: { kind: 'loading' }, onRetry: noop })), /aria-busy="true"/);
  assert.match(content({ kind: 'read', read: { ...READ, events: [] } }, 'history'), /No authority has been granted or revoked in Sample Co yet\./);
});

test('WG-25 holders: each authority with its holders, by name, who granted it and why; an authority nobody holds says so', () => {
  const html = wrap(React.createElement(AuthoritiesContent, { scope: SCOPE, state: { kind: 'read', read: READ }, onRetry: noop }));
  const t = text(html);
  assert.match(t, /Who holds what now 4 grants to 3 people in Sample Co · all 8 authorities shown/);
  assert.match(t, /Founder 2 holders Person Twelve granted 12 Nov 09:20 UTC by Super One “Founder of record” Revoke… Person Thirteen/);
  assert.match(t, /Counsel 0 holders ○ No holder · nobody can decide what this authority approves Grant…/);
  assert.equal((html.match(/aria-label="Grant [^"]+"/g) || []).length, 5, 'one Grant… per authority nobody holds');
  assert.equal((html.match(/aria-label="Revoke [^"]+"/g) || []).length, 4, 'one Revoke… per grant');
  assert.match(t, /Being a Super Admin grants nothing\. A person holds an authority only while linked to the company\./);
  assert.match(html, /href="\/admin\/platform\/releases\/authorities\?tenant=7&amp;company=70&amp;view=history"/);
});

test('WG-25 history: each grant and revoke, newest first, with the person, who did it and why', () => {
  const t = content({ kind: 'read', read: READ }, 'history');
  assert.match(t, /History · 2 events in Sample Co · newest first/);
  assert.match(t, /− Revoke Person Thirteen Marketing lead Super One Moved teams 20 Nov 09:28 UTC/);
  assert.ok(t.indexOf('Moved teams') < t.indexOf('Keeps the site code'), 'newest first');
});

test('the grant form: linked people only, those who hold it already cannot be chosen, and what the write is based on', () => {
  const html = form();
  const t = text(html);
  assert.match(t, /Person Thirteen · inactive Founder/);
  assert.match(t, /Person 14 holds none/);
  assert.match(t, /3 linked people\. Only people linked to the company may hold its release authorities\./);
  assert.match(t, /Based on what you saw Person Thirteen · Marketing lead · not held · seq 2/);
  // Whoever holds the chosen authority is shown and disabled.
  const held = form({ authority: 'maintainer', userId: null });
  assert.match(text(held), /holds Maintainer already/);
  assert.match(held, /<input type="radio" disabled="" name="grant-person" value="11"\/>/);
  assert.match(text(held), /Based on what you saw Choose a person/);
  assert.match(text(form({ reason: '   ' })), /Say why/);
  assert.match(text(form({ candidates: [] })), /Nobody is linked to this company, so no grant is possible here\./);
  assert.match(text(form({ truncated: true })), /3 linked people, the first ones only\./);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  const page = src('pages/hq/releases/AuthoritiesView.jsx');
  for (const sample of ['Atlas Orchard', 'Iris Chen', 'Sara Holm', 'Noah Brandt', 'Jonas Weber', 'Maya Ruiz', 'Tom Becker']) assert.ok(!page.includes(sample), sample);
  for (const m of page.matchAll(/className=(?:"|`|\{`)([^"`]*bg-(?:white|red-50|amber-50|emerald-50|gray-50)[^"`]*)/g)) assert.match(m[1], /dark:bg-/, m[1]);
});
