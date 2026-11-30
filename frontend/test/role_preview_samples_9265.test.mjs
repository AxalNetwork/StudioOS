// D9265 (#9265, canvas `Studio Home Role Previews`): an HQ operator's Investor, Advisor or Operating Partner
// Studio preview opens on the role and one invented sample that needs attention, whose verb opens a read-only
// sheet (Q1 A); Customise moves into Studio options in previews only (Q2 A); and what a preview withholds is named
// once, in one section (Q3 A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PREVIEW_SAMPLE_ROLES, authorityLines, previewSample, whoseStudio, withheldCount } from '../src/components/rolePreview/rolePreviewSamples.js';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const screen = src('components/rolePreview/RolePreviewFirstScreen.jsx');

test('each previewed role has one sample, with a kind, a reason and an everyday verb', () => {
  assert.deepEqual([...PREVIEW_SAMPLE_ROLES], ['investor', 'advisor', 'partner']);
  for (const role of PREVIEW_SAMPLE_ROLES) {
    const s = previewSample(role);
    assert.equal(s.role, role);
    for (const k of ['label', 'kind', 'title', 'reason', 'verb', 'sheetTitle', 'dest']) assert.ok(s[k], `${role} has ${k}`);
    assert.ok(s.next.actions.length >= 1, `${role} names what a member does next`);
  }
  assert.equal(previewSample('investor').verb, 'Review deal');
  assert.equal(previewSample('advisor').verb, 'Open session');
  assert.equal(previewSample('partner').verb, 'Open engagement');
  assert.equal(previewSample('partner').label, 'Operating Partner');
  // Founder and Exploring keep their own previews (D8730), and nothing on Object.prototype reads as a sample.
  assert.equal(previewSample('founder'), null);
  assert.equal(previewSample('toString'), null);
});

test('a sample never shows a calendar date that could pass: its times are relative', () => {
  for (const role of PREVIEW_SAMPLE_ROLES) {
    const text = JSON.stringify(previewSample(role));
    assert.doesNotMatch(text, /\b20\d\d\b/, `${role} names no year`);
    assert.doesNotMatch(text, /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b/, `${role} names no calendar day`);
  }
});

test('what a preview withholds is counted from the one list it names', () => {
  const inv = previewSample('investor');
  assert.equal(withheldCount(inv), inv.modules.length + inv.own.length);
  assert.equal(withheldCount(inv), 11);
  assert.equal(withheldCount(previewSample('advisor')), 7);
  assert.equal(withheldCount(previewSample('partner')), 6);
  assert.equal(whoseStudio(previewSample('partner')), 'an operating partner’s Studio');
});

test('What can I do here? names the viewer as they are, and never assumes a name', () => {
  const inv = previewSample('investor');
  const lines = authorityLines(inv, { name: 'Sam Lee', role: 'admin' });
  assert.deepEqual(lines.map(([k]) => k), ['What you see', 'What you can do', 'Your own authority', 'A real member’s Studio']);
  assert.equal(lines[0][1], 'An investor’s Studio with one sample item. It is invented. No member’s records are shown.');
  assert.equal(lines[2][1], 'Unchanged. You are signed in as Sam Lee, an administrator. Here you can read deals and keep notes; investment decisions and closing actions stay in HQ.');
  assert.match(authorityLines(inv, { name: '  ' })[2][1], /^Unchanged\. You are signed in as yourself\./);
  assert.match(authorityLines(previewSample('advisor'), { name: 'Sam Lee' })[2][1], /^Unchanged\. You are signed in as Sam Lee\. Outside the sample, anything you do goes out as you\.$/);
});

test('the sheet is read only: every action is off and says why, and closing returns to the verb', () => {
  const sheet = screen.slice(screen.indexOf('function SampleSheet'), screen.indexOf('export default function'));
  assert.match(sheet, /aria-disabled="true" aria-describedby=\{whyId\} onClick=\{\(e\) => e\.preventDefault\(\)\}/);
  assert.match(sheet, /These buttons are off in a sample: there is no member to act for\. In \{sample\.who\}’s own Studio this card opens \{sample\.dest\}\./);
  assert.match(sheet, /Invented for this preview · not a member’s record · read only/);
  assert.match(sheet, /returnFocusTo=\{returnFocusTo\}/);
  assert.match(screen, /<SampleSheet sample=\{sample\} onClose=\{close\} returnFocusTo=\{verbRef\} \/>/);
  assert.match(screen, /setStatus\('Sample closed\. You are back on Studio\.'\)/);
  assert.match(screen, /role="status" aria-live="polite" data-testid="role-preview-status"/);
  assert.doesNotMatch(screen, /\bapi\b|request\(|fetch\(/, 'a sample reads nothing');
});

test('Studio options holds Arrange modules and Reset, and Arrange returns focus to it on Done', () => {
  assert.match(screen, /if \(!studio\?\.canCustomise\) return null;/);
  assert.match(screen, /onClick=\{pick\(\(\) => \{ refocusOptions = true; studio\.customise\(\); \}\)\}/);
  assert.match(screen, /onClick=\{pick\(\(\) => studio\.setAskReset\(true\)\)\}/);
  assert.match(screen, /if \(!refocusOptions\) return;\s*refocusOptions = false;\s*optionsRef\.current\?\.focus\(\);/);
  assert.match(screen, /Arranging modules shows nothing more: they stay withheld in a preview\./);
  assert.match(screen, /\{studio && <ResetDialog studio=\{studio\} \/>\}/);
  assert.match(screen, /phone="sheet" testId="studio-options-sheet"/, 'a phone opens a bottom sheet');
});

test('withheld parts are named once, in one section, and never shown as 0', () => {
  assert.equal([...screen.matchAll(/<Withheld /g)].length, 1);
  assert.match(screen, /These hold a member’s own records, so a preview shows none of them, and none is shown as 0\./);
  assert.match(screen, /\{n\} parts hold a member’s own records/);
});

test('each home opens a preview on the first screen, and only a preview; editing keeps the withheld editor', () => {
  for (const [file, role] of [['pages/investor/InvestorStudioHome.jsx', 'investor'], ['pages/advisor/AdvisorStudioHome.jsx', 'advisor'], ['pages/partner/PartnerStudioHome.jsx', 'partner']]) {
    const home = src(file);
    const at = home.indexOf('if (previewing && !studio.editing) {');
    assert.ok(at > 0, `${file} branches on a preview that is not editing`);
    assert.match(home.slice(at, at + 400), new RegExp(`<RolePreviewFirstScreen role="${role}" studio=\\{studio\\} viewer=\\{user\\} embedded=\\{embedded\\} />`));
    // Every hook is called before the branch, so a preview and a member render the same hooks.
    assert.doesNotMatch(home.slice(at), /\buse[A-Z]\w*\(/, `${file} calls no hook after the preview branch`);
    // Members keep the primary Customise in the header (Q2 A).
    assert.match(home.slice(at), /<CustomiseButton studio=\{studio\} primary \/>/);
    assert.match(home.slice(at), /<StudioModules studio=\{studio\} tiles=\{tiles\} withheld=\{previewing\} \/>/);
  }
});
