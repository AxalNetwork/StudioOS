// D5585 part 23 (#5585, #8608): HQ › Platform › Releases, boards WG-21 (Lines) and WG-22 (one line) of the
// "WorkGraph Release Administration and Review" canvas (D5580-p7), at the owner's route A.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/releases_page_5585.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  BASE_PATH, TABS, scopeFrom, scopeSearch, scopeName, lineStateOf, summaryOf, servingOf, readState, refusalOf, isStale,
  nameProblem, shortDigest, stamp, personName, newKey,
} from '../src/pages/hq/releases/releasesModel.js';
import { LinesContent, LineContent } from '../src/pages/hq/releases/ReleasesPage.jsx';
import { CONSOLE_GROUPS } from '../src/pages/hq/platformOverviewModel.js';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const SCOPE = { tenantId: 7, companyId: 70, companyName: 'Sample Co', companyArchived: false, lines: 2 };
const LINES = {
  ok: true, scope: SCOPE,
  lines: [
    { lineAssetUid: 'wgl_a', projectId: 700, audience: 'public', createdByUserId: 11, createdAt: '2026-11-20T09:14:00Z', headManifestUid: 'wgm_x', headSeq: 2, manifests: 3, lineName: 'Launch site', lineNameReason: null, lineNameSeq: 1, projectName: 'Website' },
    { lineAssetUid: 'wgl_b', projectId: null, audience: 'internal', createdByUserId: 12, createdAt: '2026-11-21T08:45:00Z', headManifestUid: null, headSeq: 0, manifests: 0, lineName: null, lineNameReason: 'not_recorded', lineNameSeq: 0, projectName: null },
  ],
  people: { 11: { name: 'Person Eleven' }, 12: { name: null } },
  cost: { d1Statements: 3, d1Batches: 0 },
};
const NOW = '2026-11-29T14:31:00Z';
const lines = (state) => text(wrap(React.createElement(LinesContent, { scope: SCOPE, state, onRetry: () => {}, onRegister: () => {}, now: NOW })));
const LINE = (over = {}) => ({
  ok: true, scope: SCOPE, lineAssetUid: 'wgl_a', lineName: 'Launch site', lineNameSeq: 1, lineNameReason: null, lineNameSetBy: 11, lineNameSetAt: '2026-11-22T10:30:00Z',
  headSeq: 2, published: { manifestUid: 'wgm_x', audience: 'public' },
  served: { manifestUid: 'wgm_x', digest: 'a'.repeat(64), audience: 'public', components: [{}, {}] }, withheld: null,
  manifests: [
    { manifestUid: 'wgm_x', digest: 'b'.repeat(64), baseManifestUid: 'wgm_w', partial: false, componentCount: 2, repinOf: null, actorUserId: 11, createdAt: '2026-11-25T15:20:00Z' },
    { manifestUid: 'wgm_w', digest: 'c'.repeat(64), baseManifestUid: null, partial: true, componentCount: 1, repinOf: null, actorUserId: 11, createdAt: '2026-11-24T15:20:00Z' },
  ],
  people: { 11: { name: 'Person Eleven' } }, cost: { d1Statements: 9, d1Batches: 0 }, ...over,
});
const line = (state, error = null) => text(wrap(React.createElement(LineContent, { scope: SCOPE, state, error, onRetry: () => {} })));

test('the owner\'s route A: /admin/platform/releases and its line pages, HQ only, linked from Platform', () => {
  assert.equal(BASE_PATH, '/admin/platform/releases');
  const routes = src('routes/hqReleases.jsx');
  assert.match(routes, /path="\/admin\/platform\/releases" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  assert.match(routes, /path="\/admin\/platform\/releases\/lines\/:line" element=\{guard\(\['admin'\], hqOnly\(<ReleasesPage \/>\)\)\}/);
  const infra = CONSOLE_GROUPS.find(([g]) => g === 'Infrastructure')[1];
  assert.ok(infra.some(([label, to]) => label === 'Releases' && to === BASE_PATH), 'Detailed consoles › Infrastructure');
  assert.match(src('lib/hqStrips.js'), /\['Releases', '\/admin\/platform\/releases', 'Infrastructure'\]/);
  assert.match(src('lib/railPages.js'), /off\('\/admin\/platform\/releases', key\(SA, 'Platform', 'Releases'\)\)/);
  // Owner answer A of 2026-11-29: Distribution is a fourth tab. Lines is built, Outbox since part 25, Authorities
  // since part 26 and Distribution since part 27.
  assert.deepEqual(TABS.map((t) => [t.label, t.built]), [['Lines', true], ['Outbox', true], ['Authorities', true], ['Distribution', true]]);
});

test('the client calls only the mounted release routes, with the scope on every call', () => {
  const api = src('lib/api/releaseAdmin.js');
  for (const path of ['/status', '/scopes', '/lines?', '/lines/${enc(lineUid)}?', '/projects?', '/lines`', '/lines/${enc(lineUid)}/name', '/lines/${enc(lineUid)}/repin']) {
    assert.ok(api.includes(path), path);
  }
  assert.match(api, /const BASE = '\/admin\/work-graph\/releases'/);
  assert.match(api, /tenant_id: tenantId, company_id: companyId/);
  assert.match(api, /expected_seq: expectedSeq/, 'a rename names the seq it saw');
  assert.match(api, /expected_manifest_uid: expectedManifestUid/, 'a re-pin names the head it saw');
});

test('the scope: the address\'s company when listed, else the first; an unlisted one is kept and said so', () => {
  const scopes = [SCOPE, { tenantId: 9, companyId: 90, companyName: null, companyArchived: true, lines: 1 }];
  assert.equal(scopeFrom('?tenant=9&company=90', scopes), scopes[1]);
  assert.equal(scopeFrom('', scopes), SCOPE);
  assert.equal(scopeFrom('?tenant=x&company=90', scopes), SCOPE);
  assert.deepEqual(scopeFrom('?tenant=8&company=80', scopes), { tenantId: 8, companyId: 80, companyName: null, companyArchived: false, lines: null, unlisted: true });
  assert.equal(scopeFrom('', []), null);
  assert.equal(scopeSearch(SCOPE), '?tenant=7&company=70');
  assert.equal(scopeName(scopes[1]), 'Company 90', 'a company with no name is its id, never a made-up name');
});

test('line states and counts come from the read alone; Withheld is only claimed by the line\'s own read', () => {
  assert.equal(lineStateOf(LINES.lines[0]), 'published');
  assert.equal(lineStateOf(LINES.lines[1]), 'never');
  assert.deepEqual(summaryOf(LINES.lines), { all: 2, published: 1, never: 1 });
  assert.deepEqual(summaryOf(undefined), { all: 0, published: 0, never: 0 });
  assert.deepEqual(servingOf(LINE()), { kind: 'serving', manifestUid: 'wgm_x', digest: 'a'.repeat(64), pieces: 2 });
  assert.deepEqual(servingOf(LINE({ served: null, withheld: { manifestUid: 'wgm_x', takedowns: [{ id: 4 }], tombstoned: [] } })).kind, 'withheld');
  assert.deepEqual(servingOf(LINE({ served: null, withheld: null })), { kind: 'never' });
});

test('read states: Off is its own state, never an empty list; a 403 is Refused; any other failure Unreadable', () => {
  assert.deepEqual(readState(null, { status: 404, code: 'release_admin_off' }), { kind: 'off' });
  assert.equal(readState(null, { status: 404, code: 'not_found', message: 'x' }).kind, 'unreadable');
  assert.equal(readState(null, { status: 403 }).kind, 'refused');
  assert.equal(readState(null, { status: 401 }).kind, 'refused');
  assert.equal(readState(null, { status: 500 }).kind, 'unreadable');
  assert.equal(readState(null, null).kind, 'loading');
  assert.equal(readState(LINES, null).kind, 'read');
});

test('refusals keep the server\'s code and sentence; a stale view is told apart', () => {
  const r = refusalOf({ code: 'stale_line_name', message: 'The line’s name has changed since you loaded it.', status: 409, data: { current: { seq: 3 } } });
  assert.deepEqual([r.code, r.message, r.current], ['stale_line_name', 'The line’s name has changed since you loaded it.', { seq: 3 }]);
  assert.equal(isStale(r), true);
  assert.equal(isStale(refusalOf({ code: 'stale_revision' })), true);
  assert.equal(isStale(refusalOf({ code: 'unknown_project' })), false);
  assert.equal(refusalOf({}).code, 'unknown');
});

test('names, digests, times and keys', () => {
  assert.equal(nameProblem(''), null);
  assert.equal(nameProblem('  ok  name '), null);
  assert.match(nameProblem('   '), /at least one/);
  assert.match(nameProblem('x'.repeat(121)), /120/);
  assert.match(nameProblem('a\u0007b'), /control/);
  assert.match(nameProblem('a\u202Eb'), /text-direction/);
  assert.equal(shortDigest('abcdef0123456789'), 'abcdef01');
  assert.equal(shortDigest(null), '');
  assert.equal(stamp('2026-11-29T14:31:00Z'), '29 Nov 14:31 UTC');
  assert.equal(stamp('nonsense'), '');
  assert.equal(personName(LINES.people, 11), 'Person Eleven');
  assert.equal(personName(LINES.people, 12), null);
  const a = newKey('line-register'), b = newKey('line-register');
  assert.ok(a.startsWith('line-register:') && a !== b && a.length <= 160);
});

test('release keys keep their full random suffix even for long labels', () => {
  const prefix = 'r'.repeat(160);
  const first = newKey(prefix);
  assert.equal(first.length, 160);
  assert.match(first.split(':')[1], /^[a-f0-9-]{32,36}$/i);
  assert.notEqual(first, newKey(prefix));
});

test('release keys use secure random bytes when randomUUID is unavailable', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => Object.defineProperty(globalThis, 'crypto', original));
  const random = { getRandomValues(bytes) { return bytes.fill(10); } };
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: random });
  assert.equal(newKey('release'), `release:${'0a'.repeat(16)}`);
});

test('WG-21 renders each state: off, refused, unreadable, loading, empty, and the lines with their counts', () => {
  assert.match(lines({ kind: 'off' }), /Release administration is off on this deployment/);
  assert.match(lines({ kind: 'refused', message: null }), /Refused .*Super Admins on HQ/);
  const bad = lines({ kind: 'unreadable' });
  assert.match(bad, /the release lines of Sample Co/);
  assert.doesNotMatch(bad, /No release lines are recorded/, 'a failed read is never drawn as none');
  assert.match(wrap(React.createElement(LinesContent, { scope: SCOPE, state: { kind: 'loading' }, onRetry() {}, onRegister() {} })), /aria-busy="true"/);
  const empty = lines({ kind: 'read', read: { ...LINES, lines: [] } });
  assert.match(empty, /No release lines are recorded for Sample Co\. .*Register a line/);
  const t = lines({ kind: 'read', read: LINES });
  assert.match(t, /Published 1 ▶ Published line in Sample Co · the pointer names a release/);
  assert.match(t, /Never published 1 ○ Never published line in Sample Co · the pointer names no release yet/);
  assert.match(t, /All lines 2 lines in Sample Co · read 29 Nov 14:31 UTC/);
  assert.match(t, /Launch site .*wgl_a .*Public .*Website .*wgm_x .*Published/);
  assert.match(t, /Not recorded .*no name yet .*wgl_b .*Internal .*No project .*Never published/);
  assert.match(t, /Person Eleven/);
  assert.match(t, /Read cost: 3 D1 statements/);
  assert.doesNotMatch(t, /Withheld \d/, 'the list does not count withheld lines it cannot see');
});

test('WG-22 renders serving, withheld and never published, the releases newest first, and a missing line', () => {
  const served = line({ kind: 'read', read: LINE() });
  assert.equal((served.match(/wgm_x ▶ Published/g) || []).length, 2, 'the Published tag on the table row and on the phone card');
  assert.match(served, /Serving now ✓ Serving The line serves wgm_x aaaaaaaa… ⧉ Copy , 2 pieces\./);
  assert.match(served, /Releases on this line · 2 releases cut · newest first/);
  assert.match(served, /wgm_x ▶ Published bbbbbbbb…/);
  assert.match(served, /wgm_w cccccccc… .*Partial .*None · the first release/);
  assert.match(served, /Read cost: 9 D1 statements/);
  const withheld = line({ kind: 'read', read: LINE({ served: null, withheld: { manifestUid: 'wgm_x', takedowns: [{ id: 4, scope: 'component', revisionUid: 'wgr_9', reasonCode: 'rights_withdrawn', createdAt: '2026-11-26T16:40:00Z' }], tombstoned: [] } }) });
  assert.match(withheld, /Withheld\. The pointer names wgm_x , but a takedown covers it/);
  assert.match(withheld, /takedown 4 · one piece wgr_9 · rights withdrawn · 26 Nov 16:40 UTC/);
  assert.match(withheld, /there is no lift/);
  const never = line({ kind: 'read', read: LINE({ served: null, withheld: null, published: null, manifests: [] }) });
  assert.match(never, /The pointer names no release yet/);
  assert.match(never, /No release has been cut on this line yet/);
  assert.match(line({ kind: 'unreadable' }, { status: 404, code: 'not_found', message: 'Not found.' }), /No such release line\./);
  assert.match(line({ kind: 'unreadable' }, { status: 500 }), /this release line/);
});

test('every light surface carries its dark pair, and no sample name from the canvas is in the build', () => {
  const page = src('pages/hq/releases/ReleasesPage.jsx');
  for (const sample of ['Atlas Orchard', 'Iris Chen', 'Noah Brandt', 'Tom Becker', 'wgm_01J', 'wgl_01J']) assert.ok(!page.includes(sample), sample);
  for (const m of page.matchAll(/className=(?:"|`|\{`)([^"`]*bg-white[^"`]*)/g)) assert.match(m[1], /dark:bg-/, m[1]);
});
