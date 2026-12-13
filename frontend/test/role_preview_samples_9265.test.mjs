/**
 * D9265 (#9265) — each HQ-held Investor, Advisor and Operating Partner preview
 * opens on one read-only Sample that needs attention, before any customising
 * (`design/incoming/Studio Home Role Previews Page.dc.html`, SRP00 to SRPH).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/role_preview_samples_9265.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import ViewModeContext from '../src/contexts/ViewModeContext.js';
import { studioFromReads } from '../src/pages/studio/useStudioLayout.js';
import {
  ROLE_SAMPLES, SAMPLE_COPY, SAMPLE_ROLES, authorityLines, offReason, sampleFor, sheetController, shortLabel, verbLabel,
} from '../src/components/rolePreviewSamples.js';
import RolePreviewStudio, { SampleDetail } from '../src/components/RolePreviewSample.jsx';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const HQ = { isAdmin: true, isImpersonating: false, superAdmin: true, exitPreview: () => {} };
const ADMIN = { id: 9, role: 'admin', name: 'Test Operator' };
const render = (el, mode = HQ) => renderToStaticMarkup(h(MemoryRouter, null, h(ViewModeContext.Provider, { value: mode }, el)));
// The homes import Eadwyn's router, which reads a JSON manifest Node cannot load bare, so (as every other
// Studio home test does) the homes are read as source and the shared preview is rendered.
const HOME_FILE = { investor: 'pages/investor/InvestorStudioHome.jsx', advisor: 'pages/advisor/AdvisorStudioHome.jsx', partner: 'pages/partner/PartnerStudioHome.jsx' };
const ROOT_ID = { investor: 'investor-studio-home', advisor: 'advisor-studio-home', partner: 'partner-studio-home' };

const MODULES = (role) => ({ modules: ROLE_SAMPLES[role].modules.map((title, i) => ({ key: `m${i}`, title, sizes: ['full'] })) });
const LAYOUT = (role) => ({ profile: role, source: 'default', layout: MODULES(role).modules.map((m) => ({ key: m.key, size: 'full' })), revision: null, updated_at: null, dropped: [] });
const studio = (role, over = {}) => studioFromReads({ profile: role, viewer: ADMIN, modules: MODULES(role), layout: LAYOUT(role), ...over });
const preview = (role, over = {}, mode = HQ) => render(h(RolePreviewStudio, { role, studio: studio(role, over), user: ADMIN, testId: ROOT_ID[role] }), mode);
const count = (text, word) => text.toLowerCase().split(word.toLowerCase()).length - 1;

/* ───────────────────────── the sample ───────────────────────── */

test('the three roles each carry one bundled sample with the canvas\'s kind, title, reason and everyday verb', () => {
  assert.deepEqual(SAMPLE_ROLES, ['investor', 'advisor', 'partner']);
  const pick = (r) => [r.kind, r.title, r.reason, r.verb];
  assert.deepEqual(pick(ROLE_SAMPLES.investor), ['Deal awaiting review', '[Atlas Orchard] · Seed · ask [$1,500,000]', 'In Screening for 3 days. It matches your sector, stage and region.', 'Review deal']);
  assert.deepEqual(pick(ROLE_SAMPLES.advisor), ['Booked session', '[Maya Ruiz] · [Atlas Orchard] · Tue 1 Dec, 10:00–10:45', 'Confirmed. She wants help pricing her first enterprise pilot.', 'Open session']);
  assert.deepEqual(pick(ROLE_SAMPLES.partner), ['Delivery date at risk', '[Atlas Orchard] · [Pricing page live] due Thu 3 Dec', 'Due in 4 days, and the client has not signed off the pricing yet.', 'Open engagement']);
  assert.equal(shortLabel(ROLE_SAMPLES.partner), 'Partner', 'the notice says "Partner preview"');
  assert.equal(ROLE_SAMPLES.partner.label, 'Operating Partner');
  for (const role of ['founder', 'exploring', 'admin', '__proto__', undefined]) assert.equal(sampleFor(role), null, `${role} keeps D8730 or has no sample`);
  for (const role of SAMPLE_ROLES) {
    const s = sampleFor(role);
    // Invented content is bracketed; nothing in it is an id or a link a member could own.
    assert.match(s.title, /\[[^\]]+\]/, `${role}: the title is bracketed sample content`);
    assert.doesNotMatch(JSON.stringify(s), /https?:|\/deals\/\d|\/calendar\/item\/|engagement=\w/, `${role}: no link to a record`);
    assert.equal(s.next.length, 3, `${role}: three next steps, all drawn off`);
    assert.equal(verbLabel(s), `${s.verb}: sample, ${s.title.replace(/\[|\]/g, '')}`);
    assert.match(offReason(s), new RegExp(`^These buttons are off in a sample: there is no member to act for\\. In ${s.who}’s own Studio this card opens ${s.dest}\\.$`));
  }
});

test('"What can I do here?" explains preview and authority once, in four lines, naming the operator and never inventing one', () => {
  const lines = authorityLines(ROLE_SAMPLES.investor, { name: 'Test Operator', superAdmin: true });
  assert.deepEqual(lines.map((l) => l.term), ['What you see', 'What you can do', 'Your own authority', 'A real member’s Studio']);
  assert.equal(lines[0].text, 'An investor’s Studio with one sample item. It is invented. No member’s records are shown.');
  assert.equal(lines[2].text, 'Unchanged. You are signed in as Super Admin Test Operator. Here you can read deals and keep notes; investment decisions and closing actions stay in HQ.');
  assert.equal(authorityLines(ROLE_SAMPLES.advisor, { name: 'Test Operator', superAdmin: false })[2].text, 'Unchanged. You are signed in as an administrator, Test Operator. Outside the sample, anything you do goes out as you.');
  assert.doesNotMatch(JSON.stringify(authorityLines(ROLE_SAMPLES.partner, {})), /Iris Chen|undefined|null/, 'the canvas\'s operator is not drawn');
});

/* ───────────────────────── the first screen ───────────────────────── */

test('each preview home opens on the notice, the role, one labelled Sample with its verb, and the withheld parts named once', () => {
  for (const role of SAMPLE_ROLES) {
    const html = preview(role);
    assert.match(read(HOME_FILE[role]), new RegExp(`<RolePreviewStudio role="${role}"[^>]*testId="${ROOT_ID[role]}"`), `${role}: the home passes its own root test id`);
    const text = renderedText(html);
    const s = ROLE_SAMPLES[role];
    assert.match(html, new RegExp(`data-testid="${ROOT_ID[role]}"`), `${role}: the home keeps its root test id`);
    assert.match(html, new RegExp(`data-role-sample="${role}"`));
    assert.match(html, new RegExp(`<h1[^>]*data-testid="text-${role}-studio-title"[^>]*>Studio</h1>`), `${role}: the heading keeps the home's id`);
    assert.ok(text.includes(SAMPLE_COPY.noticeLine(s.label)), `${role}: the notice names the role, not a person`);
    assert.ok(text.includes(`${shortLabel(s)} preview`));
    assert.ok(text.includes('Needs attention') && text.includes('Sample') && text.includes(SAMPLE_COPY.invented), `${role}: the item is labelled Sample on the card`);
    for (const part of [s.kind, s.title, s.reason, s.meta, s.verb]) assert.ok(text.includes(part), `${role}: ${part}`);
    assert.ok(text.includes(`Also on ${s.who}’s Studio`), `${role}: one withheld section`);
    for (const m of [...s.modules, ...s.own]) assert.ok(text.includes(m), `${role}: names ${m} once`);
    assert.equal(count(text, 'withheld'), 1, `${role}: "withheld" is said once, not once per module (main: eight, five and three)`);
    assert.doesNotMatch(html, /data-testid="button-studio-customise"/, `${role}: Customise is not the page's primary`);
    assert.doesNotMatch(text, /Preview only|Investor-scoped assessment withheld|Practice data and actions are withheld|Private firm records and actions are withheld/, `${role}: main's repeated withheld lines are gone`);
    assert.doesNotMatch(html, /data-testid="studio-modules"/, `${role}: the withheld module grid is not drawn outside Arrange modules`);
  }
});

test('the preview renders the same with no request: nothing is fetched for the sample, and its files call no API', () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; return Promise.reject(new Error('no request expected')); };
  try {
    for (const role of SAMPLE_ROLES) render(h(RolePreviewStudio, { role, studio: studio(role), user: ADMIN }));
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls, 0);
  for (const file of ['components/rolePreviewSamples.js', 'components/RolePreviewSample.jsx']) {
    const src = read(file);
    assert.doesNotMatch(src, /from ['"][./]*lib\/api|fetch\(|apiFetch|\.post\(|\.put\(|\.patch\(|\.delete\(/, `${file} makes no request`);
  }
});

test('a layout still loading or unreadable never stands in for the sample, and never shows a member\'s empty, unavailable or loading state', () => {
  for (const role of SAMPLE_ROLES) {
    for (const over of [{ layout: undefined }, { layout: { failed: true, kind: 'unreadable' } }, { modules: { failed: true } }]) {
      const html = preview(role, over);
      const text = renderedText(html);
      assert.ok(text.includes(ROLE_SAMPLES[role].verb), `${role}: the sample is bundled, so it is always there`);
      assert.doesNotMatch(text, /could not be read|Nothing needs you|Reading…|Try again/, `${role}: no member state in a preview`);
      assert.doesNotMatch(html, /aria-busy="true"/);
      assert.doesNotMatch(html, /data-testid="button-studio-options"/, `${role}: options follow main's rule, hidden while the layout cannot be customised`);
    }
  }
});

/* ───────────────────────── the sheet ───────────────────────── */

test('the sheet is read only: every next step is off, described by its reason, and cannot submit', () => {
  for (const role of SAMPLE_ROLES) {
    const s = ROLE_SAMPLES[role];
    const html = render(h(SampleDetail, { sample: s }));
    const text = renderedText(html);
    assert.ok(text.includes(SAMPLE_COPY.inventedReadOnly), `${role}: the sheet says sample and read only`);
    for (const [term, value] of s.rows) assert.ok(text.includes(term) && text.includes(value), `${role}: ${term}`);
    const buttons = html.match(/<button[^>]*>/g) || [];
    assert.equal(buttons.length, s.next.length, `${role}: the only buttons are the next steps`);
    for (const b of buttons) {
      assert.match(b, /type="button"/);
      assert.match(b, /aria-disabled="true"/);
      assert.ok(b.includes(`aria-describedby="role-sample-off-${role}"`));
    }
    const reason = [...html.matchAll(/<[^<>]+\bid="([^"]+)"[^<>]*>([^<]*)/g)]
      .find(([, id]) => id === `role-sample-off-${role}`);
    assert.equal(reason?.[2], offReason(s));
    assert.doesNotMatch(html, /<a |<form|href=/, `${role}: no link or form out of the sample`);
  }
  assert.match(read('components/RolePreviewSample.jsx'), /onClick=\{\(e\) => e\.preventDefault\(\)\}/, 'an off button does nothing when pressed');
});

test('opening and closing: the verb opens the sheet, Back to Studio closes it, focus returns to the same verb and a polite status says so', () => {
  const log = [];
  let open = null;
  let status = 'x';
  const verb = { isConnected: true, focus() { log.push('focus'); } };
  const c = sheetController({ setOpen: (v) => { open = v; }, setStatus: (v) => { status = v; }, trigger: { current: verb } });
  c.open();
  assert.deepEqual([open, status], [true, ''], 'opening clears the last status');
  c.close();
  assert.deepEqual([open, status, log], [false, SAMPLE_COPY.closed, ['focus']]);
  assert.equal(SAMPLE_COPY.closed, 'Sample closed. You are back on Studio.');
  const gone = { isConnected: false, focus() { log.push('gone'); } };
  sheetController({ setOpen() {}, setStatus() {}, trigger: { current: gone } }).close();
  assert.deepEqual(log, ['focus'], 'a verb no longer on the page is not focused');

  const src = read('components/RolePreviewSample.jsx');
  assert.match(src, /returnFocusTo=\{verb\}/, 'the shared Sheet returns focus to the verb on Escape and the scrim too');
  assert.match(src, /role="status" aria-live="polite"/);
  assert.match(src, /onClose=\{sheet\.close\}/);
  assert.match(src, /Esc also closes\. Focus returns to \{sample\.verb\}\./);
});

/* ───────────────────────── options, keyboard, 390 ───────────────────────── */

test('layout settings are secondary and in previews only: Studio options holds Arrange modules and Reset; members keep main\'s Customise', () => {
  for (const role of SAMPLE_ROLES) {
    const html = preview(role);
    const options = html.match(/<button[^>]*data-testid="button-studio-options"[^>]*>/)?.[0] || '';
    assert.match(options, /aria-haspopup="menu"/);
    assert.match(options, /aria-expanded="false"/);
    assert.match(options, /aria-label="Studio options"/);
    assert.doesNotMatch(options, /sm-btn-p/, `${role}: options are not the primary`);
  }
  const src = read('components/RolePreviewSample.jsx');
  assert.match(src, /onClick=\{\(\) => choose\(studio\.customise\)\}/, 'Arrange modules opens main\'s editor unchanged');
  assert.match(src, /choose\(\(\) => studio\.setAskReset\(true\)\)/, 'Reset asks first, with main\'s dialog');
  assert.match(src, /if \(wasEditing\.current && !studio\.editing\) button\.current\?\.focus\?\.\(\)/, 'Done returns focus to Studio options');
  assert.match(src, /if \(e\.key === 'Escape'\) \{ setOpen\(false\); button\.current\?\.focus\?\.\(\); \}/, 'Escape closes the menu onto its button');

  for (const [role, file] of [['investor', 'pages/investor/InvestorStudioHome.jsx'], ['advisor', 'pages/advisor/AdvisorStudioHome.jsx'], ['partner', 'pages/partner/PartnerStudioHome.jsx']]) {
    const home = read(file);
    assert.match(home, new RegExp(`if \\(previewing\\) return <RolePreviewStudio role="${role}" studio=\\{studio\\}`), `${role}: only a preview takes the sample`);
    assert.match(home, /<CustomiseButton studio=\{studio\} primary \/>/, `${role}: a member keeps main's header (D6126's question stays open)`);
    assert.match(home, /<StudioModules studio=\{studio\} tiles=\{tiles\} withheld=\{previewing\} \/>/, `${role}: the member's modules are drawn as before`);
    assert.ok(home.indexOf('if (previewing) return <RolePreviewStudio') > home.indexOf('useStudioLayout('), `${role}: the early return comes after every hook`);
  }
});

test('Arrange modules: while editing, main\'s editor and its withheld grid replace the summary', () => {
  const html = preview('advisor', { editing: true });
  assert.match(html, /data-testid="studio-modules"/);
  assert.match(html, /data-editing="true"/);
  assert.doesNotMatch(html, /data-testid="role-sample-withheld"/);
  assert.doesNotMatch(html, /data-testid="button-studio-options"/, 'the editor has its own Done');
  assert.ok(renderedText(html).includes('Open session'), 'the sample stays above the editor');
});

test('on a 390 screen the role, the sample and its action come before the withheld summary; controls are 44px and keyboard reachable', () => {
  for (const role of SAMPLE_ROLES) {
    const html = preview(role);
    const at = (needle) => html.indexOf(needle);
    const order = ['data-testid="role-sample-notice', 'data-testid="badge-role-sample-role"', 'data-testid="role-sample-attention"', 'data-testid="button-role-sample-open"', 'data-testid="role-sample-withheld"'].map(at);
    assert.ok(order.every((i) => i >= 0), `${role}: every part is drawn`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, `${role}: notice, role, sample, its verb, then the withheld parts`);
    const verb = html.match(/<button[^>]*data-testid="button-role-sample-open"[^>]*>/)[0];
    assert.match(verb, /min-h-11/);
    assert.match(verb, /w-full/, `${role}: the verb is full width on a phone`);
    assert.match(verb, /aria-label="[^"]*: sample, /);
    const disc = html.match(/<button[^>]*data-testid="button-role-sample-authority"[^>]*>/)[0];
    assert.match(disc, /aria-expanded="false"/);
    assert.match(disc, new RegExp(`aria-controls="role-sample-authority-${role}"`));
    assert.match(html, /role="note"/);
  }
});

test('dark mode: every colour on the new parts has a dark variant', () => {
  const src = read('components/RolePreviewSample.jsx');
  const lines = src.split('\n').filter((l) => /className=/.test(l) && /(?:^|\s|")(?:bg|text|border)-(?:white|gray|violet|amber|emerald|axal)/.test(l));
  for (const l of lines) assert.match(l, /dark:/, `no dark variant: ${l.trim().slice(0, 120)}`);
});
