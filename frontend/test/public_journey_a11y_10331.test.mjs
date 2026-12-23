/**
 * #10331 (D8537 G3): the public journey's accessibility findings fixed at their source, so the journey's axe check
 * (`tests/e2e/public_journey.spec.js`) runs with no known exception. These checks hold each fix without a browser;
 * the e2e journey at 1440 and 390 px is the end-to-end proof.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/public_journey_a11y_10331.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ActionSheet from '../src/ui/ActionSheet.jsx';
import { accountName, initialsOf } from '../src/ui/phone/AccountSheet.jsx';
import { publicJourneyExceptions } from '../tests/e2e/_axe-exceptions.js';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const SRC = 'frontend/src/';

/** WCAG 2.x contrast ratio of two #rrggbb colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const c = [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16) / 255)
      .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Tailwind's palette values for the classes these fixes use, and the app's own tokens from index.css. */
const TAILWIND = { 'red-50': '#fef2f2', 'red-600': '#dc2626', 'red-700': '#b91c1c', 'gray-400': '#9ca3af', 'gray-500': '#6b7280' };
const token = (name) => [...read(SRC + 'index.css').matchAll(/--color-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].find((m) => m[1] === name)[2];
const AA = 4.5;

test('Register: the refused field message is red-700 on red-50, at least 4.5:1, wherever it is drawn', () => {
  const src = read(SRC + 'pages/RegisterPage.jsx');
  const boxes = [...src.matchAll(/<div id="register-error"[^>]*className="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(boxes.length, 2, 'both register steps draw the message');
  for (const cls of boxes) {
    const fg = cls.match(/\btext-(red-\d+)\b/)[1];
    const bg = cls.match(/\bbg-(red-\d+)\b/)[1];
    assert.ok(contrast(TAILWIND[fg], TAILWIND[bg]) >= AA, `${fg} on ${bg} is ${contrast(TAILWIND[fg], TAILWIND[bg]).toFixed(2)}:1`);
  }
});

test('signed-in footer and sidebar group labels: gray-500 in light (4.8:1 on white), never gray-400 (2.5:1)', () => {
  assert.ok(contrast(TAILWIND['gray-500'], '#ffffff') >= AA);
  assert.ok(contrast(TAILWIND['gray-400'], '#ffffff') < AA, 'the palette value the defect used');
  const footer = read(SRC + 'App.jsx').match(/<div className="max-w-7xl mx-auto flex[^"]*"/)[0];
  assert.match(footer, /\btext-gray-500\b/);
  assert.doesNotMatch(footer, /(?<!dark:)\btext-gray-400\b/, 'the copyright, Terms and Privacy line');
  const groups = [...read(SRC + 'ui/SidebarNav.jsx').matchAll(/className="([^"]*uppercase tracking-wider[^"]*)"/g)].map((m) => m[1]);
  assert.equal(groups.length, 3, 'the collapsed and expanded group labels, and the sub-page headings');
  for (const cls of groups) {
    assert.match(cls, /(^|\s)text-gray-500(\s|$)/);
    assert.doesNotMatch(cls, /(^|\s)text-gray-400(\s|$)/);
  }
});

test('Share an update and the phone tab bar use axal-muted (at least 4.5:1), not axal-faint or #9a95a6', () => {
  assert.ok(contrast(token('axal-muted'), '#ffffff') >= AA, 'axal-muted on white');
  assert.ok(contrast(token('axal-faint'), '#ffffff') < AA, 'axal-faint is the colour the defect used');
  const sheet = read(SRC + 'pages/founder/ShareUpdateSheet.jsx');
  assert.doesNotMatch(sheet, /\btext-axal-faint\b/, 'no faint text on the sheet');
  assert.match(sheet, /tracking-wide text-axal-muted dark:text-gray-400">Period</);
  const bar = read(SRC + 'components/MobileTabBar.jsx');
  assert.match(bar, /const TAB_OFF = 'text-axal-muted dark:text-gray-400';/);
  assert.doesNotMatch(bar, /text-\[#9a95a6\]/);
});

test('phone account button: its name starts with the initials it shows', () => {
  const user = { name: 'Ada Quinn', email: 'ada@example.test' };
  assert.equal(accountName(user), 'AQ, Account');
  assert.ok(accountName(user).startsWith(initialsOf(user)));
  assert.equal(accountName({ email: 'zed@example.test' }), 'Z, Account');
  const header = read(SRC + 'ui/phone/PhoneHeader.jsx');
  assert.match(header, /aria-label=\{accountName\(user\)\}\s+aria-haspopup="dialog"/);
});

test('a sheet’s steps list, which scrolls sideways on a phone, is reachable by keyboard', () => {
  const html = renderToStaticMarkup(React.createElement(ActionSheet, { open: true, page: true, title: 'Synthetic', steps: ['One', 'Two', 'Three'], step: 1, testId: 'synthetic' }, 'Body'));
  const ol = html.match(/<ol[^>]*aria-label="Steps"[^>]*>/)?.[0];
  assert.ok(ol, html.slice(0, 400));
  assert.match(ol, /tabindex="0"/);
});

test('the public journey runs with no known axe exception', () => {
  for (const width of [1440, 390]) {
    for (const list of Object.values(publicJourneyExceptions[width])) assert.deepEqual(list, []);
  }
});
