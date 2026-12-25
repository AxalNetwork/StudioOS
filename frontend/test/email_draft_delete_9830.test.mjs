/**
 * D9830 (#9830, canvas Email Draft Delete EM11 to EM15) — deleting a saved
 * draft and every version of it. The readings (`draftDelete.js`) and the page,
 * mounted with a local mail stub: synthetic drafts only, nothing is sent and
 * no model runs.
 *
 * What it holds: one remove call per version; a 404 on a version counts as
 * gone; after a part failure the confirm gives the count and Try again calls
 * only the versions left; nothing is drawn as "not sent" while the sent read is
 * pending; an unknown or unconfirmed send status stays unknown; the composer
 * asks before deleting an unsaved edit and closes first; Eadwyn's proposal
 * deletes nothing.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import EmailPage from '../src/pages/email/EmailPage.jsx';
import { confirmOf, deleteOutcome, draftGroups, groupWith, removeVersions, sentOf, sentProposal, sentRowLine, tallyOf, wholeDraft } from '../src/pages/email/draftDelete.js';
import { readFileSync } from 'node:fs';

const h = React.createElement;
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };

async function mounted(element, entry) {
  const restore = installDocument();
  const previous = { matchMedia: globalThis.matchMedia };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const node = create(tag); node.querySelector = () => null; node.querySelectorAll = () => []; node.focus = () => {}; node.children = []; return node; };
  document.body.style = { overflow: 'auto', paddingRight: '' };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [entry] }, element)));
  await act(flush);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => walk(document.body).filter((n) => props(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  return {
    by, all, props,
    text: () => text(document.body),
    textOf: (id) => text(by(id)),
    textN: (n) => text(n),
    async press(node) { assert.ok(node, 'no such button'); await act(async () => { props(node).onClick?.({ preventDefault() {} }); }); await act(flush); },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

// Sample content only: a bracketed person and draft text.
const PERSON = 'interviewee:11';
const PACK = { person: { ref: PERSON, kind: 'interviewee', name: '[Sia Andersen]', relationship: 'customer' }, items: [] };
// The Worker records which draft a version belongs to on the version (part 2): here the first letter and 1.
const v = (uid, over = {}) => ({ uid, parent_uid: null, family_uid: `${uid[0]}1`, person: PERSON, intent: 'thank_follow_up', tone: 'warm', length: 'short', subject: '[Intro]', body: '[Hi, we met at Demo Day.]',
  sources: [{ ref: PERSON, label: 'Customer research · [Sia Andersen]' }], edit: null, cost: { charged_microusd: 140_000 }, created_at: '2026-10-10 09:00:00', ...over });
const INTRO = [v('a1'), v('a2', { parent_uid: 'a1', created_at: '2026-10-10 09:05:00' }), v('a3', { parent_uid: 'a2', created_at: '2026-10-11 10:00:00', edit: { to: '[sia@example.test]', subject: '[Intro]', body: '[My words]', revision: 1, at: '2026-10-11 10:30:00' } })];
const FUP = [v('b1', { subject: '[Follow-up]', created_at: '2026-11-20 08:00:00', cost: { charged_microusd: null } })];
const page = (items, total = items.length, n = 1) => ({ page: n, per_page: 20, total, items });
const sentRow = (uid, draft, over = {}) => ({ uid, to: '[sia@example.test]', subject: '[Intro]', sent_at: '2026-10-12T09:40:00Z', status: 'sent', error: null, draft_uid: draft, person: PERSON, quoted: [], ...over });

function stub({ drafts = [...INTRO, ...FUP], sent = page([sentRow('s1', 'a2')]), remove, family } = {}) {
  const calls = [];
  let store = [...drafts];
  const log = (name, fn) => (...args) => { calls.push([name, ...args]); return fn(...args); };
  const api = {
    calls,
    accounts: log('accounts', () => Promise.resolve({ accounts: [{ uid: 'acc-1', address: '[me@example.test]', provider: 'gmail', status: 'connected', can_send: true }], providers: {} })),
    // Newest first, as the Worker lists them.
    drafts: log('drafts', () => Promise.resolve({ drafts: [...store].sort((x, y) => y.created_at.localeCompare(x.created_at)), more: false })),
    draftFamily: log('draftFamily', family ?? ((uid) => familyOf(store, uid))),
    shares: () => Promise.resolve({ items: [] }),
    people: () => Promise.resolve({ profile: 'founder', groups: [] }),
    context: () => Promise.resolve(PACK),
    sent: log('sent', typeof sent === 'function' ? sent : () => Promise.resolve(sent)),
    estimate: () => Promise.resolve({ estimate: { hold_microusd: 1, model: 'm', quote: 'q', expires_at: '2099-01-01T00:00:00Z' } }),
    remove: log('remove', remove ?? ((uid) => { store = store.filter((d) => d.uid !== uid); return Promise.resolve({ ok: true }); })),
    add(d) { store = [...store, d]; },
    drop(uid) { store = store.filter((d) => d.uid !== uid); },
  };
  return api;
}
function familyOf(store, uid) {
  const one = store.find((d) => d.uid === uid);
  if (!one) return Promise.reject(Object.assign(new Error('Draft not found.'), { status: 404, code: 'not_found' }));
  const all = one.family_uid ? store.filter((d) => d.family_uid === one.family_uid) : [one];
  return Promise.resolve({ family_uid: one.family_uid ?? null, complete: true, versions: [...all].sort((x, y) => x.created_at.localeCompare(y.created_at))
    .map((d) => ({ uid: d.uid, created_at: d.created_at, edited: Boolean(d.edit), edit_revision: d.edit?.revision ?? 0, cost: d.cost, has_sources: d.sources.length > 0 })) });
}
const removes = (api) => api.calls.filter(([n]) => n === 'remove').map(([, uid]) => uid);
const notFound = () => Object.assign(new Error('Draft not found.'), { status: 404, code: 'not_found' });
const network = () => Object.assign(new Error('Network'), { status: 0 });
const open = (api) => mounted(h(EmailPage, { api, userId: 7 }), `/email?person=${encodeURIComponent(PERSON)}`);
// The rows are newest first: [Follow-up] (one version, never sent), then [Intro] (three versions, sent).
const deleteRow = async (ui, i = 1) => { await ui.press(ui.all('thread-draft-actions-button')[i]); await ui.press(ui.by('thread-draft-menu-delete')); };

test('the readings: whole drafts, their sent status and the confirm\'s words', () => {
  const groups = draftGroups([...FUP, ...INTRO].reverse());
  assert.deepEqual(groups.map((g) => g.uids), [['b1'], ['a1', 'a2', 'a3']], 'newest first, every version of one draft together');
  const [fup, intro] = groups;
  assert.equal(intro.count, 3); assert.equal(intro.tip.uid, 'a3'); assert.equal(intro.edited, true); assert.equal(intro.editedAt, '2026-10-11');
  assert.equal(intro.subject, '[Intro]'); assert.equal(intro.body, '[My words]', 'the row shows the member\'s own text');
  assert.deepEqual(intro.cost, { micro: 420_000, missing: 0 });
  assert.equal(fup.cost, null, 'no recorded cost is no cost line, never zero');
  assert.equal(groupWith(INTRO, 'a2').key, 'a1');
  assert.equal(groupWith(INTRO, 'gone'), null);

  const sent = page([sentRow('s1', 'a2')]);
  assert.deepEqual(sentOf(intro, 'ready', sent), { state: 'sent', at: '2026-10-12', version: 2 });
  assert.equal(sentRowLine(sentOf(intro, 'ready', sent)), 'Sent 2026-10-12');
  assert.equal(sentOf(fup, 'ready', sent).state, 'none');
  assert.equal(sentRowLine(sentOf(fup, 'ready', sent)), null, 'never sent: no line');
  for (const [read, data, state] of [['reading', null, 'reading'], ['reading', sent, 'reading'], ['unreadable', sent, 'unreadable']]) {
    assert.equal(sentOf(fup, read, data).state, state, `${read}: never "none"`);
  }
  assert.equal(sentOf(fup, 'ready', page([sentRow('s1', 'a2')], 41)).state, 'unknown', 'older pages not loaded: not known, never "not sent"');
  assert.equal(sentOf(intro, 'ready', page([sentRow('s1', 'a2', { status: 'uncertain' })])).state, 'unconfirmed', 'an unconfirmed send stays unknown');
  assert.equal(sentOf(intro, 'ready', page([sentRow('s1', 'a2', { status: 'pending' })])).state, 'unconfirmed');
  assert.equal(sentOf(intro, 'ready', page([sentRow('s1', 'a2', { status: 'failed' })])).state, 'none', 'a refused send is not a send');

  const words = confirmOf(intro, sentOf(intro, 'ready', sent));
  assert.equal(words.goes, 'All 3 versions, including your edits.');
  assert.deepEqual(words.stays, ['The email you sent on 2026-10-12 stays in your sent log.', 'The $0.4200 Eadwyn charged to write it is not returned.', 'The records it quoted are not touched.']);
  assert.equal(words.last, 'This cannot be undone.');
  assert.deepEqual(confirmOf(fup, { state: 'none' }).stays, ['The records it quoted are not touched.'], 'never sent and no cost: neither line');
  assert.equal(confirmOf(fup, { state: 'none' }).goes, 'Its one version.');
  assert.match(confirmOf(fup, { state: 'unreadable' }).stays[0], /^Whether it was sent could not be read\./);
  assert.match(confirmOf(fup, { state: 'unconfirmed' }).stays[0], /not confirmed yet/);
  assert.match(confirmOf(fup, { state: 'reading' }).stays[0], /^Still reading whether it was sent/);
  assert.doesNotMatch(JSON.stringify(['reading', 'unreadable', 'unknown', 'unconfirmed'].map((state) => confirmOf(fup, { state }))), /not sent|never sent/i);
});

test('one remove per version; a 404 is gone; the outcome counts both', async () => {
  const seen = [];
  const api = { remove: (uid) => { seen.push(uid); if (uid === 'a2') return Promise.reject(notFound()); if (uid === 'a3') return Promise.reject(network()); return Promise.resolve({ ok: true }); } };
  const r = await removeVersions(api, ['a1', 'a2', 'a3']);
  assert.deepEqual(seen, ['a1', 'a2', 'a3'], 'each version once, in order');
  assert.deepEqual(r, { deleted: ['a1'], gone: ['a2'], failed: ['a3'] });
  const t = tallyOf(null, 3, r);
  assert.deepEqual(deleteOutcome(t), { kind: 'partial', line: '2 of 3 versions deleted. 1 could not be deleted. The draft stays listed with the version left.' });
  assert.equal(deleteOutcome(tallyOf(t, 3, { deleted: ['a3'], gone: [], failed: [] })).kind, 'deleted');
  assert.equal(deleteOutcome(tallyOf(t, 3, { deleted: [], gone: ['a3'], failed: [] })).kind, 'deleted', 'the retry\'s version already gone completes it');
  assert.equal(deleteOutcome(tallyOf(null, 2, { deleted: [], gone: ['x', 'y'], failed: [] })).kind, 'already');
  assert.deepEqual(deleteOutcome(tallyOf(null, 2, { deleted: [], gone: [], failed: ['x', 'y'] })), { kind: 'failed', line: 'Nothing was deleted.' });
});

test('EM12: the row\'s ⋯ opens the confirm on Cancel; Delete removes each version once, the row leaves and the toast says so', async () => {
  const api = stub();
  const ui = await open(api);
  try {
    assert.equal(ui.all('thread-draft').length, 2, 'one row per draft, not per version');
    assert.equal(ui.textOf('thread-draft-sent'), '✓ Sent 2026-10-12', 'only the sent draft says so');
    assert.equal(ui.all('thread-draft-sent').length, 1);
    await ui.press(ui.all('thread-draft-actions-button')[1]);
    assert.ok(ui.by('thread-draft-actions-menu'), 'the menu opened');
    assert.ok(ui.by('thread-draft-menu-open') && ui.by('thread-draft-menu-delete'), 'Open and Delete draft');
    await ui.press(ui.by('thread-draft-menu-delete'));
    const dlg = ui.textOf('draft-delete-confirm');
    assert.match(dlg, /All 3 versions, including your edits\./);
    assert.match(dlg, /The email you sent on 2026-10-12 stays in your sent log\./);
    assert.match(dlg, /This cannot be undone\./);
    assert.equal(ui.textOf('draft-delete-cancel'), 'Cancel');
    await ui.press(ui.by('draft-delete-cancel'));
    assert.equal(ui.by('draft-delete-confirm'), undefined, 'Cancel closes');
    assert.deepEqual(removes(api), [], 'and deletes nothing');

    await deleteRow(ui);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3'], 'one call per version');
    assert.equal(ui.by('draft-delete-confirm'), undefined);
    assert.equal(ui.textOf('draft-toast'), 'Draft deleted.');
    assert.equal(ui.all('thread-draft').length, 1, 'the row left');
    assert.ok(api.calls.filter(([n]) => n === 'drafts').length >= 3, 'the page and the person both read the drafts again');
  } finally { await ui.close(); }
});

test('a part failure gives the count, and Try again calls only the versions left', async () => {
  let fail = true;
  const api = stub({ remove: (uid) => { if (uid === 'a3' && fail) return Promise.reject(network()); api.drop(uid); return Promise.resolve({ ok: true }); } });
  const ui = await open(api);
  try {
    await deleteRow(ui);
    await ui.press(ui.by('draft-delete-submit'));
    assert.equal(ui.textOf('draft-delete-result'), '◐2 of 3 versions deleted. 1 could not be deleted. The draft stays listed with the version left.');
    assert.equal(ui.props(ui.by('draft-delete-result')).role, 'alert');
    assert.equal(ui.by('draft-toast'), undefined, 'no "Draft deleted." for a part');
    fail = false;
    await ui.press(ui.by('draft-delete-retry'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3', 'a3'], 'the retry tried a3 alone');
    assert.equal(ui.textOf('draft-toast'), 'Draft deleted.');
  } finally { await ui.close(); }
});

test('a failure deletes nothing and says so; Close after a part reads the drafts again', async () => {
  const api = stub({ remove: () => Promise.reject(network()) });
  const ui = await open(api);
  try {
    await deleteRow(ui);
    await ui.press(ui.by('draft-delete-submit'));
    assert.match(ui.textOf('draft-delete-result'), /Nothing was deleted\./);
    assert.equal(ui.textOf('draft-delete-cancel'), 'Cancel');
    const before = api.calls.filter(([n]) => n === 'drafts').length;
    await ui.press(ui.by('draft-delete-cancel'));
    assert.equal(ui.by('draft-delete-confirm'), undefined);
    assert.equal(api.calls.filter(([n]) => n === 'drafts').length, before + 2, 'a failed answer reads the list again, so what is left is what shows');
    assert.equal(ui.all('thread-draft').length, 2);
  } finally { await ui.close(); }
});

test('a version already gone (404) is done; every version gone is "Already deleted"', async () => {
  const api = stub({ remove: (uid) => { if (uid === 'a2') return Promise.reject(notFound()); api.drop(uid); return Promise.resolve({ ok: true }); } });
  const ui = await open(api);
  try {
    await deleteRow(ui);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3']);
    assert.equal(ui.textOf('draft-toast'), 'Draft deleted.', 'a 404 counts as gone, so the draft is deleted');
  } finally { await ui.close(); }

  const gone = stub({ remove: () => Promise.reject(notFound()) });
  const ui2 = await open(gone);
  try {
    await deleteRow(ui2);
    await ui2.press(ui2.by('draft-delete-submit'));
    assert.match(ui2.textOf('draft-delete-confirm'), /Already deleted/);
    assert.match(ui2.textOf('draft-delete-result'), /already deleted, maybe in another tab/);
    assert.equal(ui2.by('draft-delete-retry'), undefined, 'nothing to try again');
    await ui2.press(ui2.by('draft-delete-close'));
    assert.equal(ui2.by('draft-delete-confirm'), undefined);
  } finally { await ui2.close(); }
});

test('EM13A: while the sent read is pending nothing reads "not sent"; a failed read is Unreadable and the confirm says so', async () => {
  let answer;
  const api = stub({ sent: () => new Promise((r) => { answer = r; }) });
  const ui = await open(api);
  try {
    assert.equal(ui.all('thread-draft').length, 2, 'the drafts are drawn on their own');
    assert.deepEqual(ui.all('thread-draft-sent').map((n) => ui.props(n)['data-state']), ['reading', 'reading']);
    assert.doesNotMatch(ui.text(), /not sent|never sent/i);
    await deleteRow(ui);
    assert.match(ui.textOf('draft-delete-confirm'), /Still reading whether it was sent/);
    assert.doesNotMatch(ui.textOf('draft-delete-confirm'), /you sent on/);
    await ui.press(ui.by('draft-delete-cancel'));
    await act(async () => { answer(page([sentRow('s1', 'a2')])); }); await act(flush);
    assert.equal(ui.textOf('thread-draft-sent'), '✓ Sent 2026-10-12');
  } finally { await ui.close(); }

  const bad = stub({ sent: () => Promise.reject(network()) });
  const ui2 = await open(bad);
  try {
    assert.deepEqual(ui2.all('thread-draft-sent').map((n) => ui2.textN(n)), ['Sent: unreadable', 'Sent: unreadable']);
    await deleteRow(ui2);
    assert.match(ui2.textOf('draft-delete-confirm'), /Whether it was sent could not be read\. Mail you sent stays in your sent log either way\./);
  } finally { await ui2.close(); }
});

test('an unconfirmed send keeps its status unknown: the row and confirm never call it sent or not sent', async () => {
  const api = stub({ sent: () => Promise.resolve(page([sentRow('s1', 'a2', { status: 'uncertain' })])) });
  const ui = await open(api);
  try {
    assert.equal(ui.textOf('thread-draft-sent'), 'Sent: unconfirmed');
    assert.equal(ui.by('draft-proposal'), undefined, 'Eadwyn proposes nothing over an unconfirmed send');
    await deleteRow(ui);
    assert.match(ui.textOf('draft-delete-confirm'), /not confirmed yet/);
    assert.doesNotMatch(ui.textOf('draft-delete-confirm'), /you sent on/);
  } finally { await ui.close(); }
});

test('the composer: Delete draft asks first when an edit is unsaved, and the sheet closes before the toast', async () => {
  const api = stub({ drafts: [...FUP] });
  api.saveEdit = () => new Promise(() => {});
  const ui = await open(api);
  try {
    await ui.press(ui.by('thread-draft-open'));
    assert.ok(ui.by('compose-sheet'), 'the draft opened in the composer');
    await act(async () => { ui.props(ui.by('compose-draft-view').childNodes[1]).onChange?.({ target: { value: '[A new subject]' } }); }); await act(flush);
    await ui.press(ui.by('compose-actions-button'));
    await ui.press(ui.by('compose-menu-delete'));
    assert.match(ui.textOf('draft-delete-confirm'), /Your latest edit is not saved\. Delete anyway\?/);
    assert.equal(ui.textOf('draft-delete-cancel'), 'Keep editing');
    assert.equal(ui.textOf('draft-delete-submit'), 'Delete anyway');
    await ui.press(ui.by('draft-delete-cancel'));
    assert.ok(ui.by('compose-sheet'), 'Keep editing keeps the composer and the edit');
    assert.deepEqual(removes(api), []);
    await ui.press(ui.by('compose-actions-button'));
    await ui.press(ui.by('compose-menu-delete'));
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['b1']);
    assert.equal(ui.by('compose-sheet'), undefined, 'the sheet closed');
    assert.equal(ui.textOf('draft-toast'), 'Draft deleted.');
    assert.equal(ui.by('thread-draft'), undefined, 'no draft left');
  } finally { await ui.close(); }
});

test('Eadwyn\'s proposal over a sent draft: Accept opens the confirm and deletes nothing itself; Discard hides it', async () => {
  const api = stub();
  const ui = await open(api);
  try {
    assert.match(ui.textOf('draft-proposal-q'), /You sent version 2 of “\[Intro\]” on 2026-10-12\. Delete the draft\?/);
    assert.match(ui.textOf('draft-proposal'), /Accept opens the confirm\. Eadwyn never deletes anything itself\./);
    await ui.press(ui.by('draft-proposal-accept'));
    assert.ok(ui.by('draft-delete-confirm'), 'Accept opens the confirm');
    assert.deepEqual(removes(api), [], 'and deletes nothing on its own');
    await ui.press(ui.by('draft-delete-cancel'));
    await ui.press(ui.by('draft-proposal-edit'));
    assert.match(ui.textOf('draft-proposal-list'), /\[Intro\]/);
    assert.doesNotMatch(ui.textOf('draft-proposal-list'), /\[Follow-up\]/, 'a draft never sent is not listed');
    await ui.press(ui.by('draft-proposal-review'));
    assert.ok(ui.by('draft-delete-confirm'));
    await ui.press(ui.by('draft-delete-cancel'));
    await ui.press(ui.by('draft-proposal-back'));
    await ui.press(ui.by('draft-proposal-discard'));
    assert.equal(ui.by('draft-proposal'), undefined);
    assert.deepEqual(removes(api), []);
  } finally { await ui.close(); }
  assert.equal(sentProposal(draftGroups(FUP), 'ready', page([])), null, 'no sent draft, no proposal');
  assert.equal(sentProposal(draftGroups(INTRO), 'reading', null), null, 'nothing proposed while the sent read is pending');
});

test('the Write with Eadwyn form says Close, not Discard', () => {
  const src = readFileSync(new URL('../src/pages/email/EmailDraftIntent.jsx', import.meta.url), 'utf8');
  assert.match(src, /data-testid="email-intent-discard">Close<\/button>/);
  assert.doesNotMatch(src, />Discard<\/button>/);
});

// ---- part 2: which draft a version belongs to is recorded, and never guessed ----

test('p2: versions left by a part-deleted draft stay one draft; one with no record stands alone, even when its parent is here', () => {
  // The first version is gone: b's parent and c's parent name nothing, and they are still one draft.
  const left = draftGroups([v('a3', { parent_uid: 'gone', created_at: '2026-10-12 09:00:00' }), v('a2', { parent_uid: 'a1', created_at: '2026-10-11 09:00:00' })]);
  assert.deepEqual(left.map((g) => [g.key, g.uids, g.known, g.numbered]), [['a1', ['a2', 'a3'], true, false]]);
  assert.deepEqual(sentOf(left[0], 'ready', page([sentRow('s1', 'a3')])), { state: 'sent', at: '2026-10-12', version: null }, 'which version it was is not known without the first');
  assert.match(sentProposal(left, 'ready', page([sentRow('s1', 'a3')])).q, /^You sent a version of/);
  // Not recorded: the same subject, the same day and a parent in the list join nothing.
  const none = draftGroups([v('c2', { parent_uid: 'c1', family_uid: null }), v('c1', { parent_uid: 'c0', family_uid: null }), v('d1', { parent_uid: 'd1', family_uid: undefined }),
    v('e1', { parent_uid: 'e0', family_uid: null }), v('e2', { parent_uid: 'e0', family_uid: null })]);
  assert.deepEqual(none.map((g) => g.uids.length), [1, 1, 1, 1, 1], 'nor does the same deleted parent');
  assert.ok(none.every((g) => g.known === false));
  assert.equal(sentProposal(none, 'ready', page([sentRow('s1', 'c1')])), null, 'the whole draft is not proposed for deletion');
  const words = confirmOf(none[0], { state: 'none' });
  assert.match(words.title, /^Delete this version of/);
  assert.equal(words.goes, 'This one version.');
  assert.match(words.stays[0], /not recorded, so any other version stays/);
  assert.match(confirmOf(left[0], { state: 'none' }, { loose: 2 }).stays[0], /^2 other versions to this person do not record which draft they belong to\. They stay/);
  // Two versions of one second keep the Worker's order (the list is newest first).
  assert.deepEqual(draftGroups([v('a2', { created_at: '2026-10-10 09:00:00' }), v('a1')])[0].uids, ['a1', 'a2']);
});

test('p2: the whole draft is what the Worker names now; anything else is refused', async () => {
  const [group] = draftGroups([...INTRO].reverse());
  const answer = (over) => ({ draftFamily: () => Promise.resolve({ family_uid: 'a1', complete: true, versions: [{ uid: 'a1' }, { uid: 'a9', edited: true, cost: { charged_microusd: 5 } }], ...over }) });
  const ok = await wholeDraft(answer(), group);
  assert.deepEqual([ok.state, ok.group.uids, ok.group.edited, ok.group.cost], ['ready', ['a1', 'a9'], true, { micro: 5, missing: 1 }], 'a version the list never held goes too');
  for (const over of [{ family_uid: 'b1' }, { family_uid: null }, { versions: [] }, { versions: null }, { complete: false }, { complete: undefined }]) {
    assert.equal((await wholeDraft(answer(over), group)).state, 'refused', JSON.stringify(over));
  }
  assert.equal((await wholeDraft({ draftFamily: () => Promise.reject(network()) }, group)).state, 'refused');
  const asked = [];
  const tipGone = await wholeDraft({ draftFamily: (uid) => { asked.push(uid); return uid === 'a3' ? Promise.reject(notFound()) : answer().draftFamily(); } }, group);
  assert.deepEqual([tipGone.state, asked], ['ready', ['a3', 'a2']], 'the newest gone in another tab: the next one is asked');
  assert.equal((await wholeDraft({ draftFamily: () => Promise.reject(notFound()) }, group)).state, 'gone');
});

test('p2: a versions read that fails, or is still out, deletes nothing; Try again reads again', async () => {
  let fail = true; let release;
  const api = stub({ family: (uid) => (fail ? Promise.reject(network()) : fail === null ? new Promise((r) => { release = r; }) : familyOf([...INTRO], uid)) });
  const ui = await open(api);
  try {
    await deleteRow(ui);
    assert.match(ui.textOf('draft-delete-result'), /Its versions could not be read, so nothing was deleted\./);
    assert.equal(ui.by('draft-delete-submit'), undefined);
    fail = null;
    await ui.press(ui.by('draft-delete-retry'));
    assert.match(ui.textOf('draft-delete-reading'), /Reading every version/);
    assert.equal(ui.props(ui.by('draft-delete-submit')).disabled, true);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), []);
    fail = false;
    await act(async () => { release(await familyOf([...INTRO], 'a3')); }); await act(flush);
    assert.match(ui.textOf('draft-delete-goes'), /All 3 versions/);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3']);
  } finally { await ui.close(); }
});

test('p2: a version added while the confirm is open is shown before anything is deleted', async () => {
  const api = stub(); const ui = await open(api);
  try {
    await deleteRow(ui);
    api.add(v('a4', { parent_uid: 'a3', created_at: '2026-10-12 10:00:00' }));
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), []);
    assert.match(ui.textOf('draft-delete-changed'), /Nothing was deleted/);
    assert.match(ui.textOf('draft-delete-goes'), /All 4 versions/);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3', 'a4']);
  } finally { await ui.close(); }
});

test('p2: a version with no record goes alone, says so, and leaves its neighbours', async () => {
  const api = stub({ drafts: [v('c1', { parent_uid: 'c0', family_uid: null }), v('c2', { parent_uid: 'c1', family_uid: null, created_at: '2026-10-11 09:00:00' })], sent: page([]) });
  const ui = await open(api);
  try {
    assert.equal(ui.all('thread-draft').length, 2);
    assert.equal(ui.all('thread-draft-unrecorded').length, 2);
    await ui.press(ui.all('thread-draft-actions-button')[0]);
    assert.equal(ui.textOf('thread-draft-menu-delete'), 'Delete this version');
    await ui.press(ui.by('thread-draft-menu-delete'));
    assert.equal(ui.textOf('draft-delete-submit'), 'Delete this version');
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['c2']);
    assert.equal(api.calls.some(([n]) => n === 'draftFamily'), false);
    assert.equal(ui.textOf('draft-toast'), 'Version deleted.');
    assert.equal(ui.all('thread-draft').length, 1);
  } finally { await ui.close(); }
});

test('p2: an edit saved again in another tab, on a version already edited, is shown before anything is deleted', async () => {
  const api = stub(); const ui = await open(api);
  try {
    await deleteRow(ui);
    api.drop('a3');
    api.add(v('a3', { parent_uid: 'a2', created_at: '2026-10-11 10:00:00', edit: { to: '[sia@example.test]', subject: '[Intro]', body: '[Later words]', revision: 2, at: '2026-10-13 10:30:00' } }));
    let focused = 0; ui.by('draft-delete-cancel').focus = () => { focused += 1; };
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), []);
    assert.equal(focused, 1, 'focus goes to Cancel, not to the page body');
    assert.match(ui.textOf('draft-delete-changed'), /Nothing was deleted/);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['a1', 'a2', 'a3']);
  } finally { await ui.close(); }
});

const walkAll = (n) => [n, ...(n.childNodes || []).flatMap(walkAll)];
/** The composer over [Follow-up], with one run that answers when `go()` is called. */
async function composing() {
  const api = stub({ drafts: [...FUP], sent: page([]) }); let release;
  const quote = { estimate: { hold_microusd: 1, model: 'm', quote: 'q', expires_at: '2099-01-01T00:00:00Z' } };
  const out = (made) => new Promise((r) => { release = () => { api.add(made); r({ draft: made }); }; });
  api.revise = (uid, b) => (b.estimate ? Promise.resolve(quote) : out(v('b2', { parent_uid: uid, created_at: '2026-11-21 08:00:00' })));
  api.draft = () => out(v('c1', { created_at: '2026-11-21 08:00:00' }));
  const ui = await open(api);
  // The composer asks for a price after a short pause; the pause runs on a fake clock.
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await ui.press(ui.by('thread-draft-open'));
    await act(async () => { mock.timers.tick(1000); }); await act(flush);
  } finally { mock.timers.reset(); }
  return { api, ui, go: async () => { await act(async () => { release(); }); await act(flush); } };
}

test('p2: while Eadwyn is still writing a version the composer does not delete, so none is left behind after "Draft deleted."', async () => {
  const { api, ui, go } = await composing();
  try {
    await ui.press(ui.by('compose-shorter'));
    await ui.press(ui.by('compose-actions-button'));
    assert.equal(ui.props(ui.by('compose-menu-delete'))['aria-disabled'], true);
    await ui.press(ui.by('compose-menu-delete'));
    assert.equal(ui.by('draft-delete-confirm'), undefined);
    await go();
    await ui.press(ui.by('compose-menu-delete') ?? ui.by('compose-actions-button'));
    if (!ui.by('draft-delete-confirm')) await ui.press(ui.by('compose-menu-delete'));
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['b1', 'b2']);
    assert.deepEqual((await api.drafts()).drafts, []);
  } finally { await ui.close(); }
});

test('p2: a regenerated draft is a separate draft, and the composer\'s confirm says the other version stays', async () => {
  const { api, ui, go } = await composing();
  try {
    await ui.press(walkAll(ui.by('compose-draft-view')).find((n) => ui.props(n).onClick && /^Regenerate/.test(ui.textN(n))));
    await go();
    assert.match(ui.textOf('compose-draft-view'), /version 2 of 2/);
    await ui.press(ui.by('compose-actions-button'));
    await ui.press(ui.by('compose-menu-delete'));
    assert.equal(ui.textOf('draft-delete-goes'), 'Its one version.');
    assert.match(ui.textOf('draft-delete-stays'), /The other version in this window is a separate draft and stays\./);
    await ui.press(ui.by('draft-delete-submit'));
    assert.deepEqual(removes(api), ['c1']);
  } finally { await ui.close(); }
});
