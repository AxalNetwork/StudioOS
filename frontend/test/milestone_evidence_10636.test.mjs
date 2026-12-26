// D10636 part 3 (#10636): a milestone's words, the Settings form that refuses stale edits and keeps what was typed, and
// Build › KPI's milestones, evidence and revisions (BWR-03).
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import MilestoneSettings from '../src/pages/work/MilestoneSettings.jsx';
import BuildMilestones from '../src/pages/founder/BuildMilestones.jsx';
import { GONE, atWords, changeWords, dayWords, differences, evidenceWords, formOf, patchOf, personWords, revisionWords } from '../src/pages/work/milestoneModel.js';

const h = React.createElement;
const yes = (data) => Promise.resolve({ available: true, data });
const PAT = { kind: 'person', uid: 'u-10', name: 'Pat Owner' }, MAX = { kind: 'person', uid: 'u-11', name: 'Max Member' };
const M = { uid: 'm1', title: 'Ten teams', description: null, due_on: '2027-01-31', state: 'open', closed_at: null, owner: PAT, outcome_metric: 'Paid accounts', acceptance_condition: 'Ten sign-ups', revision: 2 };
const refusal = (status, error, extra = {}) => Object.assign(new Error(extra.message || 'Refused.'), { status, code: error, data: { error, ...extra } });
const RELEASE = { uid: 'e1', revision: 2, kind: 'release', ref: '4', detail: { repository: 'axal/app', tag: 'v1', name: null, published_at: '2026-12-01T10:00:00Z', url: 'https://example.test/v1', prerelease: false }, reviewed_by: null, recorded_by: PAT, recorded_at: '2026-12-03 10:00:00', withdrawn: null };
const WORK = { ref: 't-5', detail: { number: 5, title: 'Checkout', reviewed_at: '2026-12-02 09:00:00' }, reviewed_by: MAX };
const evidenceRead = (over = {}) => ({ can_edit: true, milestones: [{ ...M, revised_at: '2026-12-02 12:00:00', evidence: [RELEASE] }], sources: { releases: { state: 'connected', items: [{ ref: '4', detail: RELEASE.detail }], more: false }, reviewed_work: { items: [WORK], more: false } }, ...over });

/** A Settings adapter that records each write. */
function adapterOf(over = {}) {
  const calls = [];
  const write = (name, answer = () => yes({ milestone: { ...M, revision: 3 } })) => (...a) => { calls.push([name, ...a]); return answer(...a); };
  return { calls, milestones: () => yes({ milestones: [M] }), assignable: () => yes({ team: [{ kind: 'person', uid: 'u-10', name: 'Pat Owner' }, { kind: 'person', uid: 'u-11', name: 'Max Member' }, { kind: 'agent', uid: 'a', name: 'Bot' }] }),
    milestoneEvidence: () => yes(evidenceRead()), milestoneHistory: () => yes({ milestone: { ...M, revision: 5 }, more: false, revisions: [{ revision: 5, kind: 'changed', at: '2026-12-04 12:00:00', actor: MAX, reason: 'Keys arrive late', changes: [{ field: 'due_on', from: '2027-01-31', to: '2027-02-28' }], evidence: [] }] }),
    updateMilestone: write('update'), createMilestone: write('create'), deleteMilestone: write('delete'), recordEvidence: write('record', () => yes({ evidence: RELEASE })), withdrawEvidence: write('withdraw', () => yes({ evidence: RELEASE })), ...over, write };
}
async function settings(adapter, props = {}) {
  const m = await mountContracts(h(MilestoneSettings, { projectId: 7, canManage: true, adapter, ...props }));
  const by = (label) => m.nodes().find((n) => m.props(n)?.['aria-label'] === label);
  return { ...m, by, value: (l) => m.props(by(l)).value, press: async (label) => { await act(async () => { await m.props(by(label)).onClick({}); }); await m.flush(); },
    set: async (label, value) => { await act(async () => m.props(by(label)).onChange({ target: { value } })); },
    submit: async () => { await act(async () => { await m.props(m.nodes().find((n) => n.tagName === 'FORM')).onSubmit({ preventDefault() {} }); }); await m.flush(); },
    tap: async (label) => { await m.click(label); await m.flush(); } };
}
const run = async (m, fn) => { try { await fn(); } finally { await m.unmount(); } };

test('each change reads from its old value to its new one, and nobody named differs from somebody gone', () => {
  const gone = { kind: 'person', uid: null, name: null };
  for (const [change, words] of [
    [{ field: 'due_on', from: '2027-01-31', to: '2027-02-28' }, 'moved the deadline from 31 Jan 2027 to 28 Feb 2027'],
    [{ field: 'due_on', from: null, to: '2027-02-28' }, 'set the deadline to 28 Feb 2027'], [{ field: 'due_on', from: '2027-02-28', to: null }, 'removed the deadline, 28 Feb 2027'],
    [{ field: 'owner', from: PAT, to: MAX }, 'changed the owner from Pat Owner to Max Member'], [{ field: 'owner', from: null, to: gone }, `made ${GONE} the owner`], [{ field: 'owner', from: gone, to: null }, `removed the owner, ${GONE}`],
    [{ field: 'acceptance_condition', from: 'a', to: 'b' }, 'changed the acceptance condition from “a” to “b”'], [{ field: 'outcome_metric', from: null, to: 'b' }, 'set the outcome metric to “b”'], [{ field: 'description', from: 'a', to: null }, 'removed the description, “a”'],
    [{ field: 'title', from: 'a', to: 'b' }, 'renamed it from “a” to “b”'], [{ field: 'state', from: 'open', to: 'closed' }, 'closed it'], [{ field: 'state', from: 'closed', to: 'open' }, 'reopened it'],
  ]) assert.equal(changeWords(change), words);
  assert.deepEqual([personWords(null), personWords(gone), dayWords('soon'), atWords(null), atWords('nonsense')], ['No owner recorded', GONE, 'soon', '', '']);
  assert.equal(revisionWords({ kind: 'created', actor: PAT }), 'created by Pat Owner');
  assert.match(revisionWords({ kind: 'found', actor: null }), /Nobody recorded who set it/);
  assert.equal(revisionWords({ kind: 'deleted', actor: gone }), `${GONE} deleted it`);
  assert.match(revisionWords({ kind: 'changed', actor: PAT, changes: [] }), /older than this list/);
});

test('a form sends only what was changed in it; evidence links only to a web address', () => {
  const base = formOf(M);
  assert.deepEqual(base, { title: 'Ten teams', due_on: '2027-01-31', state: 'open', owner: 'u-10', outcome_metric: 'Paid accounts', acceptance_condition: 'Ten sign-ups' });
  assert.deepEqual(patchOf({ ...base, title: ' Ten teams ' }, base), {});
  assert.deepEqual(patchOf({ ...base, title: ' New ', due_on: '', owner: '', state: 'closed', outcome_metric: ' x ' }, base), { title: 'New', due_on: null, owner: null, state: 'closed', outcome_metric: 'x' });
  assert.deepEqual(differences({ ...base, owner: 'u-11' }, base, { 'u-10': 'Pat Owner', 'u-11': 'Max Member' }), ['changed the owner from Pat Owner to Max Member']);
  assert.equal(formOf({ ...M, owner: { uid: null, name: null } }).owner, 'gone', 'an owner whose account is gone is still an owner');
  const at = (url) => evidenceWords({ ...RELEASE, detail: { ...RELEASE.detail, url } }, 7).href;
  assert.deepEqual([at('https://example.test/v1'), at('javascript:alert(1)'), at('http://example.test'), at(null)], ['https://example.test/v1', null, null, null]);
  assert.deepEqual(evidenceWords({ kind: 'reviewed_work', ...WORK }, 7), { title: 'Reviewed work #5 Checkout', note: 'approved by Max Member · 2 Dec 2026', href: '/projects/7/work?item=t-5', external: false });
  assert.match(evidenceWords({ ...RELEASE, detail: { ...RELEASE.detail, prerelease: true, published_at: null } }, 7).title + evidenceWords({ ...RELEASE, detail: { ...RELEASE.detail, published_at: null } }, 7).note, /^Pre-release v1.*publish date not recorded$/);
});

test('a save names the revision it was read at, sends only the changed fields and the reason, and says what it became', async () => {
  const a = adapterOf(), m = await settings(a);
  await run(m, async () => {
    await m.press('Edit Ten teams');
    assert.deepEqual(['Milestone title', 'Milestone due date', 'Milestone owner', 'Milestone state', 'Outcome metric', 'Acceptance condition'].map(m.value), ['Ten teams', '2027-01-31', 'u-10', 'open', 'Paid accounts', 'Ten sign-ups']);
    assert.ok(!m.nodes().some((n) => n.tagName === 'OPTION' && m.props(n).value === 'a'), 'an agent is not offered as owner');
    await m.set('Acceptance condition', 'Ten paid'); await m.set('Milestone owner', 'u-11'); await m.set('Reason for the change', ' Board asked ');
    await m.submit();
    assert.deepEqual(a.calls, [['update', 7, 'm1', { expected_revision: 2, acceptance_condition: 'Ten paid', owner: 'u-11', reason: 'Board asked' }]]);
    assert.match(m.text(), /Saved as revision 3\./);
    assert.deepEqual([m.value('Milestone title'), m.by('Reason for the change')], ['', undefined]);
    // Nothing changed: nothing is sent.
    await m.press('Edit Ten teams'); await m.submit();
    assert.equal(a.calls.length, 1); assert.match(m.text(), /Nothing was changed, so nothing was saved\./);
  });
});

test('a stale save shows both changes and saves nothing until the person chooses; theirs is one press, mine keeps the rest of theirs', async () => {
  const now = { ...M, revision: 5, due_on: '2027-02-28', owner: { uid: 'u-9', name: 'New Person' } };
  let refuse = true;
  const a = adapterOf(); a.updateMilestone = a.write('update', () => (refuse ? Promise.reject(refusal(409, 'milestone_changed', { milestone: now })) : yes({ milestone: { ...now, revision: 6 } })));
  const m = await settings(a);
  await run(m, async () => {
    const stale = async () => { await m.press('Edit Ten teams'); await m.set('Milestone title', 'Twelve teams'); await m.set('Reason for the change', 'Bigger'); await m.submit(); };
    await stale();
    assert.match(m.text(), /Max Member changed this milestone while you were editingNothing is saved yet\./);
    assert.match(m.text(), /renamed it from “Ten teams” to “Twelve teams”/);
    assert.match(m.text(), /Their change · 4 Dec 2026moved the deadline from 31 Jan 2027 to 28 Feb 2027changed the owner from Pat Owner to New PersonReason: “Keys arrive late”/);
    // Closing the choice keeps what was typed, and saves nothing.
    await m.press('Close');
    assert.deepEqual([a.calls.length, m.value('Milestone title'), m.value('Reason for the change')], [1, 'Twelve teams', 'Bigger']);
    await m.submit(); assert.equal(a.calls[1][3].expected_revision, 2, 'still the revision that was read');
    refuse = false;
    await m.tap('Keep mine and their other changes');
    assert.deepEqual(a.calls[2], ['update', 7, 'm1', { expected_revision: 5, title: 'Twelve teams', reason: 'Bigger' }], 'their deadline and owner are not sent back');
    assert.match(m.text(), /Saved as revision 6/);
    refuse = true; await stale(); await m.tap('Keep theirs');
    assert.deepEqual([a.calls.length, m.value('Milestone title')], [4, '']); assert.match(m.text(), /Their change was kept\. Nothing of yours was saved\./);
  });
});

test('a third change while choosing is shown in turn, and an unread history does not hold the choice', async () => {
  let revision = 4;
  const a = adapterOf({ milestoneHistory: () => Promise.reject(new Error('off')) });
  a.updateMilestone = a.write('update', () => { revision += 1; return Promise.reject(refusal(409, 'milestone_changed', { milestone: { ...M, revision, title: `Theirs ${revision}` } })); });
  const m = await settings(a);
  await run(m, async () => {
    await m.press('Edit Ten teams'); await m.set('Outcome metric', 'Mine'); await m.submit();
    assert.match(m.text(), /Someone changed this milestone/); assert.match(m.text(), /“Theirs 5”/);
    await m.tap('Keep mine and their other changes');
    assert.equal(a.calls[1][3].expected_revision, 5); assert.match(m.text(), /“Theirs 6”/);
    assert.equal(m.value('Outcome metric'), 'Mine');
  });
});

test('a refused, failed or deleted-under-you save keeps every word that was typed', async () => {
  for (const [error, words] of [[refusal(422, 'owner_not_member', { message: 'Only a person on this team can own a milestone.' }), /Only a person on this team/], [new Error('Network down'), /Network down/], [refusal(404, 'not_found', { message: 'x' }), /Someone deleted this milestone, so nothing was saved/]]) {
    const a = adapterOf(); a.updateMilestone = a.write('update', () => Promise.reject(error));
    const m = await settings(a);
    await run(m, async () => {
      await m.press('Edit Ten teams'); await m.set('Milestone title', 'Typed'); await m.set('Acceptance condition', 'Typed too'); await m.submit();
      assert.match(m.text(), words);
      assert.deepEqual([m.value('Milestone title'), m.value('Acceptance condition')], ['Typed', 'Typed too']);
      if (error.status !== 404) return;
      await m.submit();
      assert.deepEqual(a.calls[1], ['create', 7, { title: 'Typed', due_on: '2027-01-31', state: 'open', owner: 'u-10', outcome_metric: 'Paid accounts', acceptance_condition: 'Typed too' }]);
    });
  }
});

test('a delete asks first, sends the revision and the reason, and a stale one asks again', async () => {
  let refuse = true;
  const a = adapterOf(); a.deleteMilestone = a.write('delete', () => (refuse ? Promise.reject(refusal(409, 'milestone_changed', { milestone: { ...M, revision: 5, title: 'Renamed' } })) : yes({ deleted: true })));
  const m = await settings(a);
  await run(m, async () => {
    await m.press('Delete Ten teams'); assert.equal(a.calls.length, 0);
    await m.tap('Cancel'); assert.doesNotMatch(m.text(), /Delete “Ten teams”\?/);
    await m.press('Delete Ten teams'); await m.set('Reason for deleting', 'Merged'); await m.tap('Delete milestone');
    assert.deepEqual(a.calls[0], ['delete', 7, 'm1', { expected_revision: 2, reason: 'Merged' }]);
    assert.match(m.text(), /Nothing is deleted yet/); assert.match(m.text(), /renamed it from “Ten teams” to “Renamed”/);
    refuse = false; await m.tap('Delete it anyway');
    assert.deepEqual(a.calls[1], ['delete', 7, 'm1', { expected_revision: 5, reason: 'Merged' }]);
    assert.match(m.text(), /“Renamed” was deleted\. Its history is kept\./);
  });
});

test('evidence is recorded against the revision on screen; a stale one is refused and read again; a withdrawal needs a reason', async () => {
  const a = adapterOf(), m = await settings(a);
  await run(m, async () => {
    await m.press('Edit Ten teams');
    assert.match(m.text(), /Evidence for revision 2/);
    const options = m.nodes().filter((n) => n.tagName === 'OPTION').map((n) => m.props(n).value);
    assert.ok(options.includes('reviewed_work:t-5') && !options.includes('release:4'), 'what is already recorded is not offered again');
    await m.set('Evidence to record', 'reviewed_work:t-5'); await m.tap('Record evidence');
    assert.deepEqual(a.calls[0], ['record', 7, 'm1', { expected_revision: 2, kind: 'reviewed_work', ref: 't-5' }]);
    assert.match(m.text(), /Recorded against revision 2\./);
    await m.press('Withdraw Release v1');
    await assert.rejects(() => m.click('Withdraw evidence'), /Disabled/);
    await m.set('Reason for withdrawing', ' Wrong one '); await m.tap('Withdraw evidence');
    assert.deepEqual(a.calls[1], ['withdraw', 7, 'm1', 'e1', { reason: 'Wrong one' }]);
  });
  const now = { ...M, revision: 5, acceptance_condition: 'Ten paid' }; let moved = false; // the reads follow the milestone once it has moved
  const b = adapterOf({ milestoneEvidence: () => yes(evidenceRead(moved ? { milestones: [{ ...now, revised_at: null, evidence: [] }] } : {})) });
  b.recordEvidence = b.write('record', () => { moved = true; return Promise.reject(refusal(409, 'milestone_changed', { milestone: now })); });
  const n = await settings(b);
  await run(n, async () => {
    await n.press('Edit Ten teams'); await n.set('Evidence to record', 'reviewed_work:t-5'); await n.tap('Record evidence');
    assert.match(n.text(), /now at revision 5, so nothing was recorded/); assert.equal(n.value('Acceptance condition'), 'Ten paid');
    await n.set('Milestone title', 'Typed'); await n.set('Evidence to record', 'reviewed_work:t-5'); await n.tap('Record evidence');
    assert.match(n.text(), /Nothing is saved yet/); assert.equal(n.value('Milestone title'), 'Typed');
  });
});

test('a newer revision’s evidence is never listed under the older one being edited', async () => {
  const now = { ...M, revision: 3, acceptance_condition: 'Ten paid' };
  const moved = { ...evidenceRead(), milestones: [{ ...now, revised_at: null, evidence: [{ ...RELEASE, revision: 3 }] }] };
  const m = await settings(adapterOf({ milestoneEvidence: () => yes(moved) }));
  await run(m, async () => {
    await m.press('Edit Ten teams');
    assert.match(m.text(), /now at revision 3\. You are editing revision 2, so its evidence is not shown/); assert.doesNotMatch(m.text(), /Release v1|Evidence for revision|None recorded/);
    await m.tap('Read revision 3');
    assert.equal(m.value('Acceptance condition'), 'Ten paid'); assert.match(m.text(), /Evidence for revision 3.*Release v1/); assert.doesNotMatch(m.text(), /nothing was recorded/);
  });
  const typed = await settings(adapterOf({ milestoneEvidence: () => yes(moved) }));
  await run(typed, async () => {
    await typed.press('Edit Ten teams'); await typed.set('Milestone title', 'Typed'); await typed.tap('Read revision 3');
    assert.match(typed.text(), /Nothing is saved yet/); assert.equal(typed.value('Milestone title'), 'Typed');
  });
  const gone = await settings(adapterOf({ milestoneEvidence: () => yes(evidenceRead({ milestones: [] })) }));
  await run(gone, async () => { await gone.press('Edit Ten teams'); assert.match(gone.text(), /no longer on the list/); assert.doesNotMatch(gone.text(), /None recorded/); });
});

test('a reader gets no controls; a failed read is not an empty list; an unread team leaves the owner as it is', async () => {
  const reader = await settings(adapterOf(), { canManage: false });
  await run(reader, async () => { assert.match(reader.text(), /Ten teams · 31 Jan 2027 · open · Pat Owner/); assert.equal(reader.nodes().filter((n) => ['BUTTON', 'FORM'].includes(n.tagName)).length, 0); });
  let fail = true;
  const broken = await settings(adapterOf({ milestones: () => (fail ? Promise.reject(new Error('x')) : yes({ milestones: [] })), assignable: () => Promise.reject(new Error('x')) }));
  await run(broken, async () => {
    assert.match(broken.text(), /not a sign that there are none/); assert.doesNotMatch(broken.text(), /No milestones yet/);
    fail = false; const again = broken.nodes().find((n) => n.tagName === 'BUTTON' && /again|retry/i.test(String(broken.props(n).children))); await act(async () => { await broken.props(again).onClick({}); }); await broken.flush();
    assert.match(broken.text(), /No milestones yet/); assert.match(broken.text(), /team could not be read, so nobody new can be chosen/);
  });
  const gone = await settings(adapterOf({ milestones: () => yes({ milestones: [{ ...M, owner: { uid: null, name: null } }] }) }));
  await run(gone, async () => { await gone.press('Edit Ten teams'); assert.equal(gone.value('Milestone owner'), 'gone'); await gone.set('Milestone title', 'New'); assert.match(gone.text(), new RegExp(GONE)); });
});

async function kpi(adapter) { const m = await mountContracts(h(BuildMilestones, { projectId: 7, adapter })); await m.flush(); return m; }
const HISTORY = { milestone: M, more: false, revisions: [
  { revision: 2, kind: 'changed', at: '2026-12-02 12:00:00', actor: PAT, reason: 'Billing keys arrive late', changes: [{ field: 'due_on', from: '2026-12-31', to: '2027-01-31' }], evidence: [RELEASE] },
  { revision: 1, kind: 'created', at: '2026-12-01 12:00:00', actor: PAT, reason: null, changes: [], evidence: [{ ...RELEASE, uid: 'e0', withdrawn: { at: '2026-12-02 12:00:00', reason: 'Wrong release', by: MAX } }] }] };

test('KPI: a milestone, its evidence, its verdict and its revisions with their reasons', async () => {
  const asked = [], m = await kpi({ milestoneEvidence: () => yes(evidenceRead()), milestoneHistory: (...a) => { asked.push(a); return yes(HISTORY); } });
  await run(m, async () => {
    const text = m.text();
    assert.match(text, /Ten teamsRevision 2 · 2 Dec 2026, show the revisions of Ten teamsPat OwnerDue 31 Jan 2027Paid accountsTen sign-upsRelease v1 · axal\/app · published 1 Dec 2026◌Not verified/);
    assert.match(text, /Revision 2 · 2 Dec 2026 · Pat Owner moved the deadline from 31 Dec 2026 to 31 Jan 2027\. Reason: “Billing keys arrive late”/);
    assert.match(text, /Revision 1 · 1 Dec 2026 · created by Pat Owner\./); assert.match(text, /Withdrawn 2 Dec 2026 by Max Member\. Reason: “Wrong release”/);
    assert.match(text, /Evidence stays bound to the revision it was recorded against\./); assert.doesNotMatch(text, /✓|Verified ·/);
    assert.deepEqual(asked, [[7, 'm1']]);
  });
});

test('KPI: absent, unavailable, refused, off and empty each say so', async () => {
  const none = (state) => evidenceRead({ can_edit: false, milestones: [{ ...M, owner: null, due_on: null, outcome_metric: null, evidence: [], revised_at: null }], sources: { releases: { state, items: [], more: false }, reviewed_work: { items: [], more: false } } });
  const history = () => yes({ milestone: M, more: false, revisions: [] });
  for (const [read, want, not] of [
    [() => yes(none('connected')), /Revision 2, show the revisions of Ten teamsNo owner recordedNo deadline recordedNot recorded.*None recorded for revision 2\.◌Not verified.*older than its history/, /Unavailable|Settings/],
    [() => yes(none('not_connected')), /▲Unavailable.*not connected\. No other project's build is shown in its place\./, /None recorded/],
    [() => yes(none('unreadable')), /▲Unavailable.*releases could not be read/, /not connected/], [() => yes(none('failing')), /None recorded.*last sync failed/, /Unavailable/],
    [() => yes(evidenceRead({ milestones: [] })), /Add a milestone.*No milestones yet\./, /Revisions of/], [() => Promise.resolve({ available: false, reason: 'x' }), /not switched on yet/, /No milestones/],
    [() => Promise.reject(refusal(404, 'not_found')), /Only this startup's team/, /No milestones/], [() => Promise.reject(refusal(403, 'x')), /Only this startup's team/, /No milestones/], [() => Promise.reject(refusal(500, 'x')), /not a sign that there are none/, /No milestones yet|Only this/],
  ]) {
    const m = await kpi({ milestoneEvidence: read, milestoneHistory: history });
    await run(m, async () => { assert.match(m.text(), want); assert.doesNotMatch(m.text(), not); });
  }
  const m = await kpi({ milestoneEvidence: () => yes(evidenceRead()), milestoneHistory: () => Promise.reject(new Error('x')) });
  await run(m, async () => { assert.match(m.text(), /not a sign that nothing changed/); assert.match(m.text(), /Paid accounts/, 'the table stays'); });
});
