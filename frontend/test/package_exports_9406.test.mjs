/**
 * D9406 (#9406) — the package CSV exports' client methods and the catalogue's Export versions button.
 *
 *   · `packageOffersApi.exportCsv` and `licencePackagesApi.exportVersionsCsv` go through `api._downloadCsv`
 *     to the mounted Worker paths, with the id encoded;
 *   · Export versions (CSV) is a native button with a 44px target; a download announces itself in a
 *     status line, and a refusal is Unreadable with Try again, never a silent or empty result.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/package_exports_9406.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { readFileSync } from 'node:fs';
import { mountContracts } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { packageOffersApi } from '../src/lib/api/packageOffers.js';
import { licencePackagesApi } from '../src/lib/api/licencePackages.js';
import { ExportVersions } from '../src/pages/admin/licences/PackageCatalogue.jsx';

test('the client methods download through _downloadCsv from the mounted paths', async () => {
  // Mutation checked: the versions path missing its `/versions` segment → this fails.
  const calls = [];
  const saved = api._downloadCsv;
  api._downloadCsv = async (path, name) => { calls.push([path, name]); };
  try {
    await packageOffersApi.exportCsv('lic/north');
    await licencePackagesApi.exportVersionsCsv('core');
  } finally { api._downloadCsv = saved; }
  assert.deepEqual(calls, [
    ['/admin/licences/lic%2Fnorth/package-offers/export.csv', 'package-decisions.csv'],
    ['/admin/licence-packages/core/versions/export.csv', 'package-versions.csv'],
  ]);
});

const button = (m) => m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.['data-testid'] === 'package-versions-export');
const byTestId = (m, id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);

test('Export versions (CSV): a native 44px button that announces the download', async () => {
  const seen = [];
  const m = await mountContracts(React.createElement(ExportVersions, { packageKey: 'core', run: async (k) => { seen.push(k); } }), '/admin/licences/packages');
  try {
    const b = button(m);
    assert.equal(m.props(b).type, 'button');
    assert.match(m.props(b).className, /min-h-\[44px\]/);
    await m.click('Export versions (CSV)');
    await m.flush();
    assert.deepEqual(seen, ['core']);
    assert.equal(m.props(byTestId(m, 'package-versions-export-status')).role, 'status');
    assert.match(m.text(), /The versions CSV was downloaded\./);
    assert.equal(byTestId(m, 'package-versions-export-unreadable'), undefined);
  } finally { await m.unmount(); }
});

test('a refused export is Unreadable with Try again, and Try again runs it again', async () => {
  // Mutation checked: the catch announcing "downloaded" → the refusal reads as a success.
  let n = 0;
  const run = async () => { n += 1; if (n === 1) throw Object.assign(new Error('Only a Super Admin can export.'), { status: 403 }); };
  const m = await mountContracts(React.createElement(ExportVersions, { packageKey: 'core', run }), '/admin/licences/packages');
  try {
    await m.click('Export versions (CSV)');
    await m.flush();
    const alert = byTestId(m, 'package-versions-export-unreadable');
    assert.ok(alert, 'Unreadable is drawn');
    assert.equal(m.props(alert).role, 'alert');
    assert.match(m.text(), /The versions could not be exported\. Only a Super Admin can export\./);
    assert.doesNotMatch(m.text(), /was downloaded/);
    await m.click('Try again');
    await m.flush();
    assert.equal(n, 2);
    assert.match(m.text(), /The versions CSV was downloaded\./);
  } finally { await m.unmount(); }
});

// Part 2 (#9407 merged): Export decisions (CSV) on the licence's package offers page.
const { ExportDecisions } = await import('../src/pages/admin/licences/LicencePackageOffers.jsx');

test('Export decisions (CSV): a native 44px button for the licence, announcing the download', async () => {
  // Mutation checked: the button rendered without its licence uid → the run receives undefined.
  const seen = [];
  const m = await mountContracts(React.createElement(ExportDecisions, { licenceUid: 'lic_north', run: async (u) => { seen.push(u); } }), '/admin/licences/lic_north/packages/offers');
  try {
    const b = m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.['data-testid'] === 'package-decisions-export');
    assert.equal(m.props(b).type, 'button');
    assert.match(m.props(b).className, /min-h-\[44px\]/);
    await m.click('Export decisions (CSV)');
    await m.flush();
    assert.deepEqual(seen, ['lic_north']);
    assert.match(m.text(), /The decisions CSV was downloaded\./);
  } finally { await m.unmount(); }
});

test('a refused decisions export is Unreadable with Try again, never a download', async () => {
  // Mutation checked: the catch announcing "downloaded" → the refusal reads as a success.
  let n = 0;
  const run = async () => { n += 1; if (n === 1) throw new Error('No licence has that id.'); };
  const m = await mountContracts(React.createElement(ExportDecisions, { licenceUid: 'lic_nope', run }), '/admin/licences/lic_nope/packages/offers');
  try {
    await m.click('Export decisions (CSV)');
    await m.flush();
    const alert = m.nodes().find((x) => m.props(x)?.['data-testid'] === 'package-decisions-export-unreadable');
    assert.equal(m.props(alert).role, 'alert');
    assert.match(m.text(), /The decisions could not be exported\. No licence has that id\./);
    assert.doesNotMatch(m.text(), /was downloaded/);
    await m.click('Try again');
    await m.flush();
    assert.equal(n, 2);
  } finally { await m.unmount(); }
});

test('the offers page draws Export decisions beside Read offers again', () => {
  const src = readFileSync(new URL('../src/pages/admin/licences/LicencePackageOffers.jsx', import.meta.url), 'utf8');
  assert.match(src, /Read offers again<\/button>\n\s+<ExportDecisions licenceUid=\{licenceUid\} \/>/);
});
