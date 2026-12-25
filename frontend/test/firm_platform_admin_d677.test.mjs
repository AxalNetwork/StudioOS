/**
 * D677 (#1551) — the Firm, Platform and Administrators pages, built to the
 * owner's canvas `design/canvases/integrated/Axal VC Website.dc.html` (FIRM,
 * PLATFORM, ADMINISTRATORS).
 *
 * This pins:
 *   - each page's sections, in the canvas's order;
 *   - no Fund I figure ships (target, hard cap, check sizes, reserves). Since
 *     D7013 (#7013, the Public Site Firm, Team and Contact canvas, D6982) the
 *     Fund I band is gone too: the approved canvas draws none;
 *   - the Firm page links the team page, which moved to /team;
 *   - the Platform page is held by `platform_walkthrough_7010.test.mjs` (D7010);
 *   - the DNS table is the Worker's own records (`licenceDomain.ts`);
 *   - the three paths stay reachable logged out (`isPublicPath`).
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/firm_platform_admin_d677.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const ROOT = process.cwd();
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const APP = read('frontend/src/App.jsx');
const FIRM_SRC = read('frontend/src/pages/site/FirmPage.jsx');
const DATA_SRC = read('frontend/src/lib/siteFirm.js');

const { default: FirmPage } = await import('../src/pages/site/FirmPage.jsx');
const { default: AdministratorsPage } = await import('../src/pages/site/AdministratorsPage.jsx');
const site = await import('../src/lib/siteFirm.js');
const { isPublicPath } = await import('../src/lib/api.js');
const worker = await import('../../cloudflare-worker/src/services/licenceDomain.ts');

const render = (Page) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(Page)));
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&apos;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
// Whether App.jsx has a `<Route path="p"`: the text after each route's opening
// quote starts with the path, read by string search rather than a RegExp
// built from `p`.
const routed = (p) => APP.split(/<Route\s+path="/).slice(1).some((rest) => rest.startsWith(`${p}"`));

function assertOrder(html, ids, page) {
  let at = -1;
  for (const id of ids) {
    const i = html.indexOf(`id="${id}"`);
    assert.ok(i > at, `${page}: section ${id} is missing or out of order`);
    at = i;
  }
}

/* ------------------------------------------------------------------ FIRM -- */

test('Firm renders the canvas sections in order', () => {
  const html = render(FirmPage);
  // D7013: WEB-01's order. The hero, then Mission beside the philosophy, then
  // the criteria. The old headline opens the philosophy.
  assertOrder(html, ['fx-firm-h', 'fx-mission-h', 'fx-philosophy-h', 'fx-criteria-h'], 'Firm');
  assert.match(html, /<h1[^>]*id="fx-firm-h"[^>]*>Axal VC is a venture firm that invests at pre-seed and builds StudioOS for founders\.<\/h1>/);
  assert.match(html, /<p class="fx-phil-open">We are early because that is where the outcome is decided\.<\/p>/);
  assert.match(html, /Four things, weighted in this order\./);
});

test('Firm links the team page at /team and the investment risks', () => {
  const html = render(FirmPage);
  assert.match(html, /<a[^>]*href="\/team"[^>]*>Meet the team →<\/a>/, 'the Firm page links the team page');
  assert.match(html, /<a[^>]*href="\/risk-disclosures"[^>]*>Read investment risks →<\/a>/, 'the page closes on the risks');
  assert.ok(routed('/risk-disclosures'), 'App.jsx serves /risk-disclosures');
});

test('Fund I: no band and no figure ships', () => {
  const html = render(FirmPage);
  assert.doesNotMatch(text(html), /Fund I/, 'D7013: the approved canvas draws no Fund I band; its terms are #1551\'s');
  assert.doesNotMatch(html, /id="fx-fund-h"/);
  for (const src of [code(FIRM_SRC), code(DATA_SRC), text(html)]) {
    for (const figure of [/\$20M/, /\$25M/, /\$100–150K/, /\$250K/, /hard cap/i, /vintage 2026/, /Concentration with reserves/, /30–40%/]) {
      assert.doesNotMatch(src, figure, `${figure} stays out until the owner answers #1551`);
    }
  }
  // Item 04 is out, so the philosophy is numbered 01–04 with no gap.
  assert.deepEqual(site.PHILOSOPHY.map((p) => p.n), ['01', '02', '03', '04']);
  assert.equal(site.PHILOSOPHY[3].t, 'Access is not the moat — process is');
});

/* The Platform page moved to the Public Site Platform canvas: `platform_walkthrough_7010.test.mjs` (D7010). */

/* -------------------------------------------------------- ADMINISTRATORS -- */

test('Administrators renders the canvas sections in order', () => {
  const html = render(AdministratorsPage);
  assertOrder(html, ['fx-adm-h', 'admin-console', 'fx-console-h', 'fx-settings', 'fx-licence-h', 'fx-faq-h', 'fx-adm-close-h'], 'Administrators');
  const places = [...html.matchAll(/<div class="fx-place-n">(\d\d)<\/div>/g)].map((m) => m[1]);
  assert.deepEqual(places, ['01', '02', '03', '04', '05', '06', '07', '08'], 'the console\'s eight places, in order');
  assert.match(html, /<div class="fx-sketch" aria-hidden="true">/, 'the Studio sketch is decorative, as in the canvas');
  assert.equal((html.match(/class="fx-licence"/g) || []).length, 2, 'two kinds of licence');
  assert.equal((html.match(/class="fx-q"/g) || []).length, site.ADMIN_FAQ.length);
});

test('the licence buttons go to the contact topic and the console', () => {
  const html = render(AdministratorsPage);
  const requests = html.match(/<a[^>]*href="\/contact\?topic=licence"[^>]*>Request a licence<\/a>/g) || [];
  assert.equal(requests.length, 2, '"Request a licence" opens the contact page on the licence topic, twice');
  assert.match(html, /<a[^>]*href="#admin-console"[^>]*>See the console<\/a>/);
  assert.match(html, /<section id="admin-console"/, 'the console is the anchor\'s target');
});

test('the DNS table is the records the Worker asks for and checks', () => {
  const html = render(AdministratorsPage);
  const want = worker.recordsFor(site.DNS_EXAMPLE_HOST, 'TOKEN');
  assert.equal(site.DNS_EXAMPLE_HOST, 'app.yourterritory.com');
  assert.equal(site.DNS_RECORDS.length, want.length, 'two records');
  for (const rec of want) {
    const row = site.DNS_RECORDS.find((r) => r.type === rec.type);
    assert.ok(row, `the page draws the ${rec.type} record`);
    assert.equal(row.host, rec.name, `${rec.type} host is the Worker's`);
    if (rec.type === 'CNAME') {
      assert.equal(row.value, worker.CNAME_TARGET, 'the CNAME target is the Worker\'s');
    } else {
      assert.equal(`${row.value}TOKEN`, rec.value, 'the TXT value is the Worker\'s prefix with the licence\'s token');
      assert.ok(row.token, 'the token is named, not invented');
    }
    // A plain substring: the host is data, not a pattern.
    assert.ok(html.includes(`<td>${rec.type}</td><td>${row.host}</td><td>${row.value}`), `the ${rec.type} row is drawn`);
  }
  assert.match(html, /Two records\. Your nameservers stay where they are\./);
});

test('Settings and the questions claim only what the console does', () => {
  const html = text(render(AdministratorsPage));
  assert.doesNotMatch(html, /powered-by/i, 'no powered-by setting exists');
  assert.doesNotMatch(html, /sets its own mark/, 'Super Admin captures the mark and colours at issue');
  assert.doesNotMatch(html, /KYB, and conflicts/, 'the Contracts place holds no KYB or conflict record');
  assert.deepEqual(site.ADMIN_SETTINGS_CHIPS, ['Hostname']);
});

/* ------------------------------------------------------------ THE PATHS -- */

test('the Firm, team, Platform and Administrators paths stay reachable logged out', () => {
  for (const p of ['/about', '/team', '/platform', '/administrators']) {
    assert.equal(isPublicPath(p), true, `${p} must not bounce a logged-out visitor to /login`);
  }
});
