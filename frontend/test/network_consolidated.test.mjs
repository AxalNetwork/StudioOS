import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { duplicateApiMethods } from './_apiMethods.mjs';
import { SIDEBAR_GROUPS } from '../src/sidebarConfig.js';
import { WORKSPACES } from '../src/lib/adminPlacement.js';

const root = resolve(process.cwd());
const read = (p) => readFileSync(resolve(root, p), 'utf8');

// documentation/architecture/DECISIONS.md D10. Companion to research_market_funds_retired and the repo's
// other deletion guards.

test('D2319 retires the /advisor/network aliases and preserves the working surface', () => {
  const app = read('frontend/src/App.jsx');
  for (const from of [
    '/advisor/network',
    '/advisor/network/introductions',
    '/advisor/network/relationships',
    '/advisor/network/organizations',
  ]) {
    assert.equal(app.includes(`path="${from}"`), false, `${from} retired by D2319`);
  }
  assert.doesNotMatch(app, /AdvisorNetworkWorkspace/);
});

test('the dead network stack is gone but the shared kit survives', () => {
  const dir = 'frontend/src/pages/advisor/network';
  for (const dead of ['AdvisorNetworkWorkspace.jsx', 'IntroductionsPage.jsx',
                      'OrganizationsPage.jsx', 'RelationshipsPage.jsx']) {
    assert.equal(existsSync(resolve(root, `${dir}/${dead}`)), false, `${dead} should be deleted`);
  }
  assert.equal(existsSync(resolve(root, 'frontend/src/data/advisor/network.js')), false);
  // kit.jsx lives here for historical reasons but is imported by 8 unrelated
  // pages — deleting the folder wholesale breaks portfolio, pipeline, funds
  // and partner operations. It stays until it moves to ui/ deliberately.
  assert.ok(existsSync(resolve(root, `${dir}/kit.jsx`)), 'the shared kit must not be deleted with the stack');
});

test('every role links the working Network surface exactly once', () => {
  const sidebar = read('frontend/src/sidebarConfig.js');
  assert.doesNotMatch(sidebar, /'\/advisor\/network\//);
  // Re-aimed in D284 from "five `to: '/network'` literals" to the property
  // that count stood for. The four collapsed roles each keep exactly one
  // Network row; the admin's row left the sidebar with the other working
  // pages and the admin reaches /network from the Workspaces launcher, once.
  const rowsByRole = Object.entries(SIDEBAR_GROUPS)
    .map(([role, groups]) => [role, groups.flatMap((g) => (g.items || []).filter((it) => it.to === '/network')).length])
    .filter(([, n]) => n > 0);
  assert.deepEqual(rowsByRole.sort(), [['advisor', 1], ['founder', 1], ['investor', 1], ['partner', 1]],
    'expected one /network row for each of the four collapsed roles, and no other');
  assert.equal(WORKSPACES.filter((w) => w.route === '/network').length, 1,
    'the admin reaches /network from the launcher exactly once');
});

test('no api.js method is declared twice inside its object', () => {
  // Sits beside the other two api.js-wide integrity checks in this file.
  //
  // A later duplicate silently wins in an object literal, so the earlier body
  // becomes dead code that still reads like live code. Not theoretical:
  // `getCapTableByProject` was declared twice inside `api`, and the copy that
  // won was the one WITHOUT `encodeURIComponent`, so seven callers
  // interpolated a project id into the URL path raw while an encoded
  // definition sat eighty lines above looking correct. It had been that way
  // since f862ccb1.
  //
  // Nothing in the suite could see it: every existing consumer asks only "is
  // this name defined?", and `apiMethodNames` answers that from a Set — the
  // one structure guaranteed to discard the evidence.
  //
  // Checked per exported object, not per file. api.js exports twenty-three of
  // them and each one's properties sit at the same indent, so a whole-file
  // scan would read `news.list`, `events.list` and `jobs.list` as three
  // declarations of `list` and fail on code that is entirely correct.
  const src = read('frontend/src/lib/api.js');
  const exported = [...src.matchAll(/^export const (\w+) = \{/gm)].map((m) => m[1]);
  assert.ok(exported.length >= 20, `expected api.js's exported objects, found ${exported.length}`);
  const offenders = exported
    .map((name) => [name, duplicateApiMethods(src, name)])
    .filter(([, dupes]) => dupes.length);
  assert.deepEqual(offenders, [],
    offenders.map(([name, d]) => `${name} declares ${d.join(', ')} more than once`).join('; '));
});

test('no client method calls an unmounted network route', () => {
  const api = read('frontend/src/lib/api.js');
  assert.doesNotMatch(api, /networkIntros/);
  assert.doesNotMatch(api, /'\/network-introductions/);
  for (const gone of ['listOrganizations', 'getOrganizationFacets', 'getOrganization']) {
    assert.doesNotMatch(api, new RegExp(`\\b${gone}:`), `${gone} calls a route the worker never mounts`);
  }
});

test('the drift ledger shrank rather than growing', () => {
  const baseline = JSON.parse(read('scripts/api-drift-baseline.json'));
  const rows = baseline.missing_route.join('\n');
  assert.doesNotMatch(rows, /network-introductions/);
  assert.doesNotMatch(rows, /\/api\/organizations/);
  assert.ok(baseline.missing_route.length <= 41,
    `known-drift ledger should be at most 41 entries, found ${baseline.missing_route.length}`);
});

test('no page calls an api namespace that api.js does not export (D9195)', async () => {
  // D9195 (#9195): /network-intro/:token called `api.networkIntros.*` after the family was removed, so the
  // page always showed "Cannot read properties of undefined (reading 'invite')". Only files that import
  // `{ api }` from lib/api are read, so a prop or local named `api` is never mistaken for the client.
  // Mutation checked: NetworkIntroReviewPage.jsx restored from main → this names it.
  const { api: client } = await import('../src/lib/api.js');
  const { readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.(jsx?|mjs)$/.test(e.name) ? [join(d, e.name)] : []));
  const IMPORTS_API = /import\s*\{[^}]*\bapi\b(?!\s+as)[^}]*\}\s*from\s*['"](?:\.{1,2}\/)+(?:[\w-]+\/)*lib\/api(?:\.js)?['"]/;
  const root = new URL('../src/', import.meta.url).pathname;
  const missing = [];
  let files = 0;
  for (const f of walk(root)) {
    const src = readFileSync(f, 'utf8');
    if (!IMPORTS_API.test(src)) continue;
    files += 1;
    for (const m of src.matchAll(/\bapi\.([A-Za-z_$][\w$]*)\.[A-Za-z_$][\w$]*\s*\(/g)) {
      if (!(client[m[1]] && typeof client[m[1]] === 'object')) missing.push(`${f.slice(root.length)} calls api.${m[1]}`);
    }
  }
  assert.ok(files > 100, `the walk found the files that import the client (${files})`);
  assert.deepEqual([...new Set(missing)], []);
});
