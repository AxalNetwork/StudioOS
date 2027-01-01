// D4537 part 2 (#4537; canvas D4956-p1, SK-26 to SK-33): restore a published version of a From Axal skill as its
// draft, and the lifecycle history. Nothing is decided in the browser: the Worker's answer is drawn.
//
// What is held:
//   - the client sends { from_version, reason } and adds discard_draft only when asked;
//   - every published version restores (the current one too), except the one the draft holds; a retired skill none;
//   - an unread pin count is never 0; an unread audit log is not "not recorded";
//   - the unpublished-edits line shows only when the current version's definition hash is recorded and differs;
//   - Restore stays disabled until the reason is 10 to 500 characters;
//   - 409 draft_has_changes opens the separate confirmation; "Keep my draft" sends nothing, and the destructive
//     button re-sends with discard_draft: true;
//   - each refusal code has its own card with the code; a failed request keeps the reason;
//   - the history says which kinds could not be read.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_skill_restore_4537.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { installDocument, mountContracts } from './_contracts_dom.mjs';
import { adminHqSkillsApi } from '../src/lib/api/adminHqSkills.js';
import { PublishedVersions, RestoreDialog, LifecycleHistory, Restored } from '../src/pages/hq/aiAgents/SkillRestore.jsx';
import {
  editedAt, lastEdit, reasonState, restoreRefusal, restoredFrom, timelineNotes, unpublishedEdits, versionRows,
} from '../src/pages/hq/aiAgents/restoreModel.js';

const h = React.createElement;
const H = (c) => c.repeat(64);
const SKILL = { uid: 'sk-1', name: 'Example skill', status: 'published', version: 3, draft_hash: H('d'), updated_by: { uid: 'u2', name: 'Editor A' }, updated_at: '2026-11-29 08:15:42' };
const VERSIONS = [
  { version: 1, published_at: '2026-10-12', by: { name: 'Admin A' }, evidence: null, publish_audited: false, release_note: null },
  { version: 2, published_at: '2026-10-28', by: { name: 'Admin B' }, evidence: { definition_hash: H('b'), bar: { pass: 10, total: 10 }, review: { reviewer: { name: 'Admin A' } } }, publish_audited: true, release_note: '' },
  { version: 3, published_at: '2026-11-16', by: { name: 'Editor A' }, evidence: { definition_hash: H('c'), bar: { pass: 9, total: 10 } }, publish_audited: null, release_note: 'Adds steps' },
];
const PINS = { versions: [{ version: 3, agents: 4 }, { version: 2, agents: 0 }, { version: 1, agents: 2 }], agents: [] };
const find = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);

const refused = (status, data) => Object.assign(new Error('refused'), { status, data });

test('the client sends from_version and reason, and discard_draft only when asked', async () => {
  const seen = [];
  const undo = installDocument();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push({ url: String(url), body: JSON.parse(init.body) }); return new Response('{"from_version":1}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  try {
    await adminHqSkillsApi.restore('sk 1', { fromVersion: 1, reason: 'Back to the earlier steps.' });
    await adminHqSkillsApi.restore('sk-1', { fromVersion: 2, reason: 'Back to the earlier steps.', discardDraft: true });
  } finally { globalThis.fetch = realFetch; undo(); }
  assert.match(seen[0].url, /\/admin\/ai-agents\/skills\/sk%201\/restore$/);
  assert.deepEqual(seen[0].body, { from_version: 1, reason: 'Back to the earlier steps.' });
  assert.deepEqual(seen[1].body, { from_version: 2, reason: 'Back to the earlier steps.', discard_draft: true });
});

test('every version restores except the one the draft holds; a retired skill restores none', () => {
  const rows = versionRows({ ...SKILL, draft_hash: H('b') }, VERSIONS, PINS);
  assert.deepEqual(rows.map((r) => r.version), [3, 2, 1], 'newest first');
  assert.deepEqual(rows.map((r) => [r.version, r.canRestore, r.holds]), [[3, true, false], [2, false, true], [1, true, false]]);
  assert.equal(rows[0].current, true);
  assert.deepEqual(rows.map((r) => r.runs), ['9 of 10', '10 of 10', null]);
  assert.deepEqual(rows.map((r) => r.note), ['Adds steps', null, null], 'an empty note is Not recorded');
  assert.equal(rows[1].approvedBy, 'Admin A');
  assert.ok(versionRows({ ...SKILL, status: 'retired' }, VERSIONS, PINS).every((r) => !r.canRestore));
});

test('an unread pin count is never 0, and an unread audit log is not "not recorded"', () => {
  assert.deepEqual(versionRows(SKILL, VERSIONS, PINS).map((r) => r.agents), [{ state: 'value', value: 4 }, { state: 'value', value: 0 }, { state: 'value', value: 2 }]);
  assert.ok(versionRows(SKILL, VERSIONS, 'error').every((r) => r.agents.state === 'unreadable'));
  assert.ok(versionRows(SKILL, VERSIONS, null).every((r) => r.agents.state === 'loading'));
  assert.deepEqual(versionRows(SKILL, VERSIONS, PINS).map((r) => r.record.kind), ['unreadable', 'ok', 'missing']);
});

test('the unpublished-edits line needs the current version’s recorded hash', () => {
  assert.equal(unpublishedEdits(SKILL, VERSIONS), true);
  assert.equal(unpublishedEdits({ ...SKILL, draft_hash: H('c') }, VERSIONS), false);
  assert.equal(unpublishedEdits({ ...SKILL, version: 1 }, VERSIONS), null, 'v1 has no recorded definition: only the server can tell');
});

test('the last edit names who and when, and says which half is missing', () => {
  assert.equal(editedAt(SKILL), '2026-11-29 08:15 UTC');
  assert.equal(editedAt({ updated_at: '2026-11-29T08:15:42Z' }), '2026-11-29 08:15 UTC');
  for (const bad of [undefined, null, '', 'yesterday', '2026-11-29']) assert.equal(editedAt({ updated_at: bad }), null, String(bad));
  assert.equal(lastEdit(SKILL), 'Editor A last edited it on 2026-11-29 08:15 UTC.');
  assert.equal(lastEdit({ updated_by: SKILL.updated_by }), 'Editor A last edited it. When is not recorded.');
  assert.equal(lastEdit({ updated_at: SKILL.updated_at }), 'It was last edited on 2026-11-29 08:15 UTC. Who edited it is not recorded.');
  assert.equal(lastEdit({}), 'Who last edited it, and when, is not recorded.');
});

test('the reason counts as the Worker does, 10 to 500 characters', () => {
  assert.deepEqual(reasonState(''), { length: 0, fits: false, hint: 'At least 10 characters' });
  assert.equal(reasonState('Go back').hint, '3 more to go');
  assert.equal(reasonState('  a   b  c d e f  ').length, 11);
  assert.equal(reasonState('x'.repeat(10)).fits, true);
  assert.equal(reasonState('x'.repeat(501)).fits, false);
});

test('each refusal has its own words; a checkDraft code names its tool', () => {
  assert.match(restoreRefusal('already_restored', null, 1).text, /already holds v1’s definition/);
  assert.equal(restoreRefusal('retired').next, 'reload');
  assert.equal(restoreRefusal('version_unknown').next, 'reload');
  assert.equal(restoreRefusal('reason_required').field, true);
  assert.match(restoreRefusal('tool_not_read_only', { tool: 'crm.write' }, 2).text, /^v2 cannot be the draft as it was: crm\.write can change records/);
  const tag = restoreRefusal('tag_unknown', { message: 'v1 cannot be the draft as it was: One of the tags is not a skill.' }, 1);
  assert.equal(tag.text, 'v1 cannot be the draft as it was: One of the tags is not a skill.');
  assert.equal(tag.next, 'edit');
});

test('the table draws every version, the edits line and Restore; a retired skill has no button', async () => {
  const opened = [];
  const ui = await mountContracts(h(PublishedVersions, { skill: SKILL, versions: VERSIONS, pins: PINS, onRestore: (v) => opened.push(v) }));
  try {
    assert.deepEqual(find(ui, 'restore-row').map((n) => ui.props(n)['data-version']), [3, 2, 1]);
    assert.match(ui.text(), /The draft has edits that were never published\. Editor A last edited it on 2026-11-29 08:15 UTC\./);
    assert.match(ui.text(), /It publishes nothing and moves no agent\./);
    assert.doesNotMatch(ui.text(), /rollback|revert/i);
    const buttons = find(ui, 'restore-open');
    assert.equal(buttons.length, 6, 'three rows, drawn as table and phone cards');
    const { act } = await import('react');
    await act(async () => { ui.props(buttons[0]).onClick(); });
    assert.deepEqual(opened, [3]);
  } finally { await ui.unmount(); }
  const retired = await mountContracts(h(PublishedVersions, { skill: { ...SKILL, status: 'retired' }, versions: VERSIONS, pins: PINS, onRestore: () => {} }));
  try { assert.equal(find(retired, 'restore-open').length, 0); } finally { await retired.unmount(); }
  const empty = await mountContracts(h(PublishedVersions, { skill: SKILL, versions: [], pins: PINS, onRestore: () => {} }));
  try { assert.match(empty.text(), /Nothing to restore until v1 is published\./); } finally { await empty.unmount(); }
});

async function dialog(restoreImpl, props = {}) {
  const calls = [];
  const done = [];
  const real = adminHqSkillsApi.diff;
  adminHqSkillsApi.diff = async () => ({ frontmatter: [], steps: [{ op: 'remove', text: 'Draft step' }] });
  const realRestore = adminHqSkillsApi.restore;
  adminHqSkillsApi.restore = async (uid, opts) => { calls.push({ uid, ...opts }); return restoreImpl(calls.length, opts); };
  const ui = await mountContracts(h(RestoreDialog, { skill: SKILL, versions: VERSIONS, initialVersion: 1, onClose: () => {}, onRestored: (a) => done.push(a), onReload: () => {}, ...props }));
  await ui.flush();
  return { ui, calls, done, restore() { adminHqSkillsApi.diff = real; adminHqSkillsApi.restore = realRestore; } };
}

test('Restore stays disabled until the reason fits', async () => {
  const d = await dialog(() => ({ from_version: 1 }));
  try {
    const go = () => find(d.ui, 'restore-go')[0];
    assert.equal(d.ui.props(go()).disabled, true);
    await d.ui.fill('Reason', 'Short');
    assert.equal(d.ui.props(go()).disabled, true);
    await d.ui.fill('Reason', 'Back to v1’s due-date checks.');
    assert.equal(d.ui.props(go()).disabled, false);
    assert.match(d.ui.text(), /What changes in the draft/);
    assert.match(d.ui.text(), /Draft step/);
  } finally { await d.ui.unmount(); d.restore(); }
});

test('draft_has_changes opens the confirmation; Keep my draft sends nothing; Discard re-sends with discard_draft', async () => {
  const d = await dialog((n, opts) => {
    if (!opts.discardDraft) throw refused(409, { error: 'draft_has_changes', message: 'The draft has changes…', draft_hash: H('d') });
    return { from_version: 1, next_version: 4, discarded: true, freshness: { ready: false, blocking: ['needs_approval'] } };
  });
  try {
    await d.ui.fill('Reason', 'Back to v1’s due-date checks.');
    await d.ui.click('Restore v1 as draft');
    assert.match(d.ui.text(), /Restoring v1 replaces them\. They are kept in the audit log, not in the draft\./);
    assert.match(d.ui.text(), /Last edited by.*Editor A.*Last edited at\s*2026-11-29 08:15 UTC/s);
    await d.ui.click('Keep my draft');
    assert.equal(d.calls.length, 1, 'Keep my draft sends nothing');
    await d.ui.click('Restore v1 as draft');
    await d.ui.click('Discard edits and restore v1');
    assert.deepEqual(d.calls.map((c) => c.discardDraft), [false, false, true]);
    assert.equal(d.calls[2].fromVersion, 1);
    assert.equal(d.done.length, 1);
  } finally { await d.ui.unmount(); d.restore(); }
});

test('a refusal is drawn by its code; a request that never got an answer keeps the reason', async () => {
  const d = await dialog((n) => {
    if (n === 1) throw refused(409, { error: 'already_restored', message: 'x' });
    throw new Error('network');
  });
  try {
    await d.ui.fill('Reason', 'Back to v1’s due-date checks.');
    await d.ui.click('Restore v1 as draft');
    const card = find(d.ui, 'restore-refusal')[0];
    assert.equal(d.ui.props(card)['data-code'], 'already_restored');
    assert.match(d.ui.text(), /409 already_restored/);
    await d.ui.click('Restore v1 as draft');
    assert.match(d.ui.text(), /The restore didn’t go through\. Nothing changed\. Your reason is kept\./);
    assert.equal(d.ui.props(find(d.ui, 'restore-reason')[0]).value, 'Back to v1’s due-date checks.');
  } finally { await d.ui.unmount(); d.restore(); }
});

test('the restored answer is drawn from its freshness, with the discarded line', async () => {
  const ui = await mountContracts(h(Restored, { answer: { from_version: 1, next_version: 4, discarded: true, freshness: { ready: false, blocking: ['needs_approval'], evaluation: { total: 10, reused: { version: 1, results: 10 } } } } }));
  try {
    assert.match(ui.text(), /Restored v1 as the draft\. It ships as v4 after review and evals\./);
    assert.match(ui.text(), /Not ready to publish/);
    assert.match(ui.text(), /Results reused from v1: 10 of 10/);
    assert.match(ui.text(), /Your unpublished edits were discarded and kept in the audit log\./);
  } finally { await ui.unmount(); }
});

test('the history is newest first, says what could not be read, and the restored-from line stops at a publish', async () => {
  const timeline = {
    rows: [
      { id: 'r2', kind: 'draft_restore', at: '2026-11-27', actor: { name: 'Admin A' }, version: null, source_version: 1, reason: 'Back to v1.', discarded_draft: true },
      { id: 'p3', kind: 'publish', at: '2026-11-16', actor: { name: 'Editor A' }, version: 3, release_note: null },
      { id: 'w', kind: 'review', at: '2026-11-15', actor: { name: 'Admin B' }, version: 3, decision: 'approved', reviewer: { name: 'Admin B' }, requested_by: { name: 'Editor A' }, comment: null },
    ],
    truncated: true, unreadable: ['retirement'],
  };
  assert.equal(restoredFrom(timeline), 'Restored from v1 by Admin A on 2026-11-27: “Back to v1.”');
  assert.equal(restoredFrom({ rows: [timeline.rows[1], timeline.rows[0]] }), null, 'a later publish shipped it');
  assert.deepEqual(timelineNotes(timeline).notes, ['Retirement couldn’t be read, so the history may be missing them.', 'Only the newest entries are shown.']);
  assert.equal(timelineNotes(null).unreadable, true);
  const ui = await mountContracts(h(LifecycleHistory, { timeline }));
  try {
    assert.deepEqual(find(ui, 'restore-history-row').map((n) => ui.props(n)['data-kind']), ['draft_restore', 'publish', 'review']);
    assert.match(ui.text(), /Draft restored from v1.*Unpublished edits were discarded/s);
    assert.match(ui.text(), /Review approved · v3/);
  } finally { await ui.unmount(); }
});
