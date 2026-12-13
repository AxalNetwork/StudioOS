// D8772 (#8772) part 4: the save dialog's check (PTF06) and the investor links an older version still sends (PTF07).
//   - pure (`exportGateModel.js`): the draft check as the save dialog says it (passed, findings, out of date, running,
//     not checked); the repairs since the saved version's check, only when both checks are current; live links counted
//     from the investor-links read, a failed read never counted as none; which older versions Export reads; the lines;
//   - mounted: Save version after a repair says what the draft's check found and how many investor links stay on v3;
//     a failed links read is named; Export v3 (the newest) says how many links still send v2.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_save_links_8772_p4.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { SEVERITY } from '../src/pages/raise/pitch/preflightModel.js';
import {
  OLDER_LINK_READS, SAVE_RECHECK, linksStayLine, liveLinks, olderVersionsToRead, repairsLine, repairsSince, saveCheckSummary, stillSendLine,
} from '../src/pages/raise/pitch/exportGateModel.js';
import { deckInvestorLinksApi } from '../src/lib/api/deckInvestorLinks.js';
import { DECK, mountEditor } from './_pitch_editor_mount.mjs';

/** Synthetic only: no real company, person or figure. */
const g = (c1, c2, r1, r2) => ({ c1, c2, r1, r2 });
const OPENING = { uid: 'c1', title: 'Synthetic opening', blocks: [{ id: 't1', kind: 'text', style: 'heading', grid: g(1, 12, 1, 1), text: 'Synthetic seed deck' }] };
const TEAM = { uid: 'c2', title: 'Synthetic team', blocks: [] };
const mrr = { id: 'm1', kind: 'metric', grid: g(1, 3, 2, 3), label: 'MRR', value: '$34.2k', binding: { source_key: 'grow.mrr', snapshot_hash: 'h-mrr', grade: 'Measured', as_of: null } };
const paying = { id: 'm2', kind: 'metric', grid: g(5, 7, 2, 3), label: 'Paying customers', value: '38', binding: { source_key: 'grow.paying_customers', snapshot_hash: 'h-pay', grade: 'Measured', as_of: null } };
const TRACTION = { uid: 'c3', title: 'Synthetic traction', blocks: [mrr, paying] };
const SLIDES = [OPENING, TEAM, TRACTION];

const row = (over) => ({ id: 'sources:2:m1:0', check: 'sources', severity: SEVERITY.warning, card: 2, block: 'm1', slide: 3, where: 'Slide 3 · Metric · MRR $34.2k', headline: 'The source\'s date is not recorded.', ...over });
const MRR_ROW = row();
const PAY_ROW = row({ id: 'sources:2:m2:0', block: 'm2', where: 'Slide 3 · Metric · Paying customers 38' });
const TITLE_ROW = row({ id: 'clipped:1:t9:0', check: 'clipped', severity: SEVERITY.blocking, card: 1, block: 't9', slide: 2, where: 'Slide 2 · Title', headline: 'The text is cut off at export size.' });
const groups = (fix = [], look = [], unchecked = []) => ({ fix, look, unchecked, passed: [], dismissed: 0 });
const clock = () => '10:16';

test('PTF06: the draft check as the save dialog says it', () => {
  assert.deepEqual(saveCheckSummary({ groups: groups(), current: true, at: 1 }, clock), { tone: 'ok', title: 'Your draft passed every check at 10:16' });
  assert.deepEqual(saveCheckSummary({ groups: groups(), current: true, at: null }, () => null), { tone: 'ok', title: 'Your draft passed every check' }, 'no time, never 00:00');
  assert.deepEqual(saveCheckSummary({ groups: groups([TITLE_ROW], [MRR_ROW, PAY_ROW]), current: true }, clock), { tone: 'warn', title: 'Your draft’s check at 10:16: 1 to fix · 2 to look at' });
  assert.deepEqual(saveCheckSummary({ groups: groups([], [MRR_ROW], [{}]), current: true }, clock), { tone: 'muted', title: 'Your draft’s check at 10:16: 1 to look at · 1 couldn’t check' });
  // An out-of-date result is never a pass, however clean it was.
  assert.deepEqual(saveCheckSummary({ groups: groups(), current: false }, clock), { tone: 'muted', title: 'Your draft has not been checked since your last edit' });
  assert.deepEqual(saveCheckSummary({ groups: null }, clock), { tone: 'muted', title: 'Your draft has not been checked' });
  assert.deepEqual(saveCheckSummary({ groups: groups(), current: true, running: { done: 6, total: 12 } }, clock), { tone: 'muted', title: 'Your draft is being checked · slide 7 of 12' });
  assert.equal(SAVE_RECHECK, 'Export and Share check the new version again as saved, because a version is what they send.');
});

test('PTF06: repairs since the saved version\'s check, only when both checks are current', () => {
  const saved = { groups: groups([], [MRR_ROW, PAY_ROW]), current: true };
  const draft = { groups: groups([], [PAY_ROW]), current: true };
  assert.deepEqual(repairsSince({ saved, draft, savedSlides: SLIDES, draftSlides: SLIDES }), ['Slide 3 · Metric · MRR $34.2k']);
  // The same tile, numbered apart by a hidden card in the saved version, is still the same finding (by card uid).
  const savedHidden = { groups: groups([], [row({ card: 3, slide: 4, where: 'Slide 4 · Metric · MRR $34.2k' }), row({ id: 'sources:3:m2:0', card: 3, block: 'm2', where: 'Slide 4 · Metric · Paying customers 38' })]), current: true };
  assert.deepEqual(repairsSince({ saved: savedHidden, draft, savedSlides: [OPENING, { uid: 'cx', blocks: [] }, TEAM, TRACTION], draftSlides: SLIDES }), ['Slide 4 · Metric · MRR $34.2k']);
  for (const [why, s, d] of [['saved out of date', { ...saved, current: false }, draft], ['draft out of date', saved, { ...draft, current: false }],
    ['saved not checked', { groups: null, current: true }, draft], ['draft running', saved, { ...draft, running: { done: 1, total: 3 } }]]) {
    assert.equal(repairsSince({ saved: s, draft: d, savedSlides: SLIDES, draftSlides: SLIDES }), null, why);
  }
  assert.equal(repairsLine([]), 'None since the saved version’s check');
  assert.equal(repairsLine(['A', 'B', 'C', 'D']), 'A, B, C and 1 more');
});

test('live investor links are counted from the read; a failed read is never none', () => {
  const read = (links) => ({ available: true, value: { deck_id: 31, version: 3, links } });
  assert.deepEqual(liveLinks(read([{ status: 'live' }, { status: 'live' }, { status: 'withdrawn' }, { status: 'expired' }, { status: 'used_up' }])), { state: 'ok', live: 2 });
  assert.deepEqual(liveLinks(read([])), { state: 'ok', live: 0 });
  for (const bad of [null, { available: false, unreadable: true }, { available: true, value: {} }]) assert.deepEqual(liveLinks(bad), { state: 'unread' });
  assert.equal(linksStayLine(7, { state: 'ok', live: 2 }), '2 investor links stay on v7 until you move them.');
  assert.equal(linksStayLine(7, { state: 'ok', live: 1 }), '1 investor link stays on v7 until you move them.');
  assert.equal(linksStayLine(7, { state: 'ok', live: 0 }), null);
  assert.equal(linksStayLine(7, { state: 'unread' }), 'Investor links on v7 could not be read.');
  assert.equal(linksStayLine(7, null), null, 'still loading: nothing yet');
});

test('PTF07: Export reads the older versions\' links only with the newest picked, and names what it did not read', () => {
  const vs = Array.from({ length: 13 }, (_, i) => ({ id: 100 + i, version: i + 1 }));
  const newest = vs[12];
  const { read, unread } = olderVersionsToRead(vs, newest);
  assert.deepEqual(read.map((v) => v.version), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  assert.equal(read.length, OLDER_LINK_READS);
  assert.equal(unread, 2);
  assert.deepEqual(olderVersionsToRead(vs, vs[5]), { read: [], unread: 0 }, 'an older version picked: no line');
  assert.deepEqual(olderVersionsToRead([newest], newest), { read: [], unread: 0 });

  const ok = (live) => ({ state: 'ok', live });
  assert.equal(stillSendLine([{ version: 7, links: ok(2) }]), '2 investor links still send v7. Move them in Share › Investor links.');
  assert.equal(stillSendLine([{ version: 7, links: ok(1) }]), '1 investor link still sends v7. Move them in Share › Investor links.');
  assert.equal(stillSendLine([{ version: 7, links: ok(2) }, { version: 6, links: ok(0) }, { version: 5, links: ok(1) }]),
    '3 investor links still send older versions (2 on v7, 1 on v5). Move them in Share › Investor links.');
  assert.equal(stillSendLine([{ version: 7, links: ok(0) }]), null, 'none live: nothing said');
  assert.equal(stillSendLine([{ version: 7, links: ok(1) }, { version: 6, links: null }]), null, 'one still loading');
  assert.equal(stillSendLine([{ version: 7, links: ok(0) }, { version: 6, links: { state: 'unread' } }]), 'Investor links on v6 could not be read.');
  assert.equal(stillSendLine([{ version: 7, links: ok(0) }, { version: 3, links: ok(0) }], 2), 'Versions older than v3 were not read.', 'unread versions are named even when the read ones have none');
});

/* ------------------------------------------------------------------ *
 * Mounted
 * ------------------------------------------------------------------ */

const LIVE = { ...DECK, slides: SLIDES };
const ITEMS = [
  { source_key: 'grow.mrr', state: 'recorded', value: 34200, unit: 'usd', as_of: '2026-11-20', snapshot_hash: 'h-mrr', grade: 'Measured', record_ref: 'r1' },
  { source_key: 'grow.paying_customers', state: 'recorded', value: 38, unit: 'count', as_of: '2026-11-20', snapshot_hash: 'h-pay', grade: 'Measured', record_ref: 'r2' },
];
const SOURCES = { project_id: 7, items: ITEMS, coverage: { slots: 2, filled: 2, by_grade: {}, not_recorded: 0, unreadable: 0 } };

async function until(m, ready, what) {
  const deadline = performance.now() + 5000;
  while (!ready()) {
    if (performance.now() >= deadline) throw new Error(`never reached: ${what}`);
    await m.settle();
  }
}
async function repairMrr(m) {
  await m.press(m.by('deck-more-open'));
  await m.press(m.by('deck-more-preflight'));
  await until(m, () => m.by('pitch-preflight-row-sources:2:m1:0-show'), 'the draft check');
  await m.press(m.by('pitch-preflight-row-sources:2:m1:0-show'));
  await m.press(m.by('pitch-preflight-strip-repair-run'));
  await m.press(m.by('pitch-preflight-strip-back'));
  await until(m, () => m.by('pitch-preflight-fixed'), 'the re-check of the draft');
}
/** The links read, answered per version id; a function that throws stands for a refused read. */
function stubLinks(byId) {
  const before = deckInvestorLinksApi.investorLinks;
  const asked = [];
  deckInvestorLinksApi.investorLinks = async (id) => {
    asked.push(Number(id));
    const a = byId[Number(id)];
    if (a instanceof Error) throw a;
    return { deck_id: Number(id), version: null, links: a ?? [] };
  };
  return { asked, restore: () => { deckInvestorLinksApi.investorLinks = before; } };
}
const links = (...statuses) => statuses.map((status, i) => ({ id: i + 1, status }));

test('mounted: Save version after a repair says what the draft check found and how many links stay on v3', async () => {
  const s = stubLinks({ 31: links('live', 'live', 'withdrawn') });
  const m = await mountEditor({ answers: { deckGet: async () => LIVE, 'sources.list': async () => SOURCES } });
  try {
    await repairMrr(m);
    await m.press(m.by('pitch-editor-save'));
    await until(m, () => m.by('pitch-editor-save-links'), 'the links read');
    const check = m.text(m.by('pitch-editor-save-check'));
    assert.match(check, /^Your draft’s check at \d\d:\d\d: 1 to look at( · \d couldn’t check)? Export and Share check the new version again as saved/, 'the paying-customers tile is still undated');
    assert.equal(m.pr(m.by('pitch-editor-save-check')).role, 'status');
    assert.equal(m.text(m.by('pitch-editor-save-links')), '2 investor links stay on v3 until you move them.');
    assert.ok(s.asked.includes(31));
    assert.ok(m.by('pitch-editor-save-run'), 'the save is not held back by the check');
  } finally { await m.close(); s.restore(); }
});

test('mounted: a links read that fails is named in the save dialog, never as no links', async () => {
  const s = stubLinks({ 31: Object.assign(new Error('refused'), { status: 500 }) });
  const m = await mountEditor({ answers: { deckGet: async () => LIVE, 'sources.list': async () => SOURCES } });
  try {
    await repairMrr(m);
    await m.press(m.by('pitch-editor-save'));
    await until(m, () => m.by('pitch-editor-save-links'), 'the links read');
    assert.equal(m.text(m.by('pitch-editor-save-links')), 'Investor links on v3 could not be read.');
  } finally { await m.close(); s.restore(); }
});

test('mounted: Export of the newest version says how many investor links still send v2', async () => {
  const s = stubLinks({ 30: links('live', 'expired'), 31: links('live') });
  const m = await mountEditor({ answers: { deckGet: async () => LIVE, 'sources.list': async () => SOURCES } });
  try {
    await m.press(m.by('deck-toolbar-share'));
    await m.press(m.by('deck-toolbar-item-export'));
    await until(m, () => m.by('pitch-preflight-gate-anyway') || m.by('pitch-export-dialog'), 'the editor\'s gate');
    if (m.by('pitch-preflight-gate-anyway')) await m.press(m.by('pitch-preflight-gate-anyway'));
    await until(m, () => m.by('pitch-export-links-still-send'), 'the older versions\' links');
    assert.equal(m.text(m.by('pitch-export-links-still-send')), '1 investor link still sends v2. Move them in Share › Investor links.');
    // v2 picked: an older version, so no line; back to v3: the line again, from the first read (v2 is read once).
    await m.type(m.by('pitch-export-version'), '30');
    assert.equal(m.by('pitch-export-links-still-send'), undefined);
    await m.type(m.by('pitch-export-version'), '31');
    await until(m, () => m.by('pitch-export-links-still-send'), 'the line again');
    assert.equal(s.asked.filter((id) => id === 30).length, 1, 'v2 read once');
  } finally { await m.close(); s.restore(); }
});
