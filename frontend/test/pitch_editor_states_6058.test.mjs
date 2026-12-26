// #6058 (PS-04): the editor's six states, each with its own words and one clear action: saved, unsaved, saving,
// offline, card changed elsewhere, read only; and beside them the failed save and the recovery question.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_editor_states_6058.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { ALL_SAVED, CONFLICT_CHIP, SAVED, SAVING, UNSAVED, saveChip } from '../src/pages/raise/pitch/deckV2Model.js';
import { IDLE_MS, failedLine, keyOf } from '../src/pages/raise/pitch/deckAutosave.js';
import { draftCompare } from '../src/pages/raise/pitch/compareModel.js';
import { deckDraftApi } from '../src/lib/api/deckDraft.js';
import { ADMIN, DECK, mountEditor } from './_pitch_editor_mount.mjs';

const UID_DECK = { ...DECK, slides: DECK.slides.map((c, i) => ({ ...c, uid: `c${i + 1}` })) };
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

/** The Worker's draft routes. `fail` is the status every save answers, or null. */
function stubDraft({ draft = { deck_id: 31, cards: [] }, fail = null } = {}) {
  const real = { ...deckDraftApi }; const w = { fail, calls: [], reads: 0 };
  const say = (value) => { if (w.fail) throw Object.assign(new Error('Synthetic refusal.'), w.fail === 'network' ? {} : { status: w.fail, data: { error: 'synthetic' } }); return value; };
  deckDraftApi.draft = async () => { w.reads += 1; return draft; };
  deckDraftApi.saveCard = async (_d, uid, _c, rev) => { w.calls.push(uid); return say({ ok: true, card: { uid, rev: Number(rev) + 1 } }); };
  deckDraftApi.saveDoc = async (_d, _b, rev) => { w.calls.push('doc'); return say({ ok: true, doc: { rev: Number(rev) + 1 } }); };
  deckDraftApi.discard = async () => ({ ok: true });
  w.restore = () => Object.assign(deckDraftApi, real);
  return w;
}
/** A browser database of one store. `refuse` fails every write, as a full or private one does. */
function fakeIndexedDB({ refuse = false, rows = new Map() } = {}) {
  const ask = (run) => { const r = {}; queueMicrotask(() => { try { r.result = run(); r.onsuccess?.({ target: r }); } catch (e) { r.error = e; r.onerror?.({ target: r, preventDefault() {} }); } }); return r; };
  const objectStore = () => ({ get: (k) => ask(() => rows.get(k)), delete: (k) => ask(() => { rows.delete(k); }),
    put: (v, k) => ask(() => { if (refuse) throw new Error('QuotaExceededError'); rows.set(k ?? v.key, v); }) });
  const transaction = () => { const t = { objectStore }; setTimeout(() => t.oncomplete?.(), 0); return t; };
  return { rows, open: () => ask(() => ({ transaction, objectStoreNames: { contains: () => true }, createObjectStore() {}, close() {} })) };
}
async function editor({ user, idb = fakeIndexedDB(), phone = false } = {}, run) {
  const before = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const m = await mountEditor({ ...(user ? { user } : {}), answers: { deckGet: async () => UID_DECK }, onDocument: () => { globalThis.indexedDB = idb; } });
  const node = (id) => { const n = m.by(id); assert.ok(n, `no ${id}`); return n; };
  const say = (id) => m.text(node(id));
  const type = async (words) => { if (phone) await m.type(node('pitch-editor-phone-notes'), words); else { await m.press(node('pitch-editor-block-b2')); await m.type(node('pitch-tools-text'), words); } };
  try { await run({ m, node, say, type, sent: async () => { await wait(IDLE_MS + 300); await m.settle(); } }); }
  finally { await m.close(); globalThis.matchMedia = before; delete globalThis.indexedDB; }
}

test('each state has its own words, and only a confirmed save reads as saved', () => {
  const at = (sync, dirty = true) => saveChip({ dirty, when: 'Saved · 2 min ago', sync: { queued: 2, device: 'saved', ...sync } });
  assert.equal(at({ state: 'idle', queued: 0 }, false).text, SAVED);
  assert.equal(at({ state: 'idle' }).text, UNSAVED);
  assert.equal(at({ state: 'pending' }).text, SAVING);
  assert.equal(at({ state: 'saving' }).text, SAVING);
  assert.equal(at({ state: 'synced', queued: 0 }).text, ALL_SAVED);
  assert.equal(at({ state: 'offline' }).text, 'Offline · 2 changes saved on this device');
  assert.equal(at({ state: 'conflict' }).text, CONFLICT_CHIP);
  assert.equal(at({ state: 'error', reason: 'The server answered 500.' }).text, "● Couldn't save 2 changes");
  assert.equal(at({ state: 'error', reason: 'The server answered 500.' }).title, 'The server answered 500.');
  assert.equal(at({ state: 'off' }).text, UNSAVED);
  // A write the browser refused is never "saved on this device".
  for (const device of ['failed', 'none', undefined]) assert.equal(at({ state: 'offline', device }).text, 'Offline · 2 changes NOT saved');
  // An Undo back to the version whose save failed is still a failed save.
  for (const state of ['offline', 'error', 'conflict']) {
    const c = at({ state }, false);
    assert.doesNotMatch(c.text, /✓/, state); assert.equal(c.warn, true, state); assert.equal(c.save, false, `${state}: nothing differs from the version, so no Save version`);
  }
});

test('the failed line says where the changes are, from the device write alone', () => {
  assert.equal(failedLine(1, 'saved'), "1 change wasn't saved. It is kept on this device.");
  assert.equal(failedLine(2, 'saved'), "2 changes weren't saved. They are kept on this device.");
  for (const device of ['failed', 'none']) assert.equal(failedLine(2, device), "2 changes weren't saved. This browser kept no copy of them. Keep this tab open.");
});

for (const phone of [false, true]) for (const refuse of [false, true]) {
  test(`${phone ? 'phone' : 'desktop'}: a refused save says so, ${refuse ? 'claims no device copy' : 'names the device copy'}, and Try again sends it`, async () => {
    const w = stubDraft({ fail: 500 });
    try {
      await editor({ idb: fakeIndexedDB({ refuse }), phone }, async ({ m, node, say, type, sent }) => {
        await type('Synthetic words, edited'); await sent();
        assert.match(say('pitch-sync-error'), refuse ? /This browser kept no copy of it/ : /It is kept on this device/);
        assert.equal(m.pr(node('pitch-sync-error')).role, 'alert');
        assert.match(say('pitch-sync-error'), /The server answered with an error\./, 'a refused save is never called a failed read');
        assert.match(say('pitch-editor-save-state'), /Couldn't save 1 change/);
        const n = w.calls.length; w.fail = null;
        await m.press(node('pitch-sync-retry')); await m.settle();
        assert.ok(w.calls.length > n, 'the press sent it again');
        assert.ok(!m.by('pitch-sync-error'));
        assert.equal(say('pitch-editor-save-state'), ALL_SAVED);
      });
    } finally { w.restore(); }
  });
}

test('offline with a refused device write: neither the header nor the line says "saved on this device"', async () => {
  const w = stubDraft({ fail: 'network' });
  try {
    await editor({ idb: fakeIndexedDB({ refuse: true }) }, async ({ say, type, sent }) => {
      await type('Synthetic words, offline'); await sent();
      assert.match(say('pitch-sync-offline'), /NOT saved on this device/);
      assert.equal(say('pitch-editor-save-state'), 'Offline · 1 change NOT saved');
    });
  } finally { w.restore(); }
});

test('draftCompare: cards matched by uid, order, theme and audience; the same document says nothing', () => {
  const card = (uid, title) => ({ uid, title, blocks: [] });
  const v = { cards: [card('a', 'A'), card('b', 'B'), card('c', 'C'), card('d', 'D')], theme: null, audience: 'angel' };
  assert.deepEqual(draftCompare(v, structuredClone(v)), { cards: [], moved: false, line: '' });
  const d = { cards: [card('c', 'C2'), card('a', 'A2'), card('n', 'New'), card('b', 'B')], theme: { kind: 'brand' }, audience: 'seed_fund' };
  const r = draftCompare(v, d);
  assert.equal(r.line, 'Cards 1 and 3, 1 card added, 1 card removed, the order of cards, the theme and the audience');
  assert.deepEqual(r.cards.map((c) => [c.kind, c.saved?.title ?? null, c.draft?.title ?? null]), [['changed', 'C', 'C2'], ['changed', 'A', 'A2'], ['added', null, 'New'], ['removed', 'D', null]]);
  // A card added in front moves nothing by itself.
  assert.equal(draftCompare(v, { ...v, cards: [card('n', 'New'), ...v.cards] }).line, '1 card added');
});

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desktop'}: recovery names what would come back, and Compare shows both sides without choosing`, async () => {
    const w = stubDraft();
    const changed = { ...UID_DECK.slides[0], title: 'Synthetic traction, redrafted' };
    const rows = new Map();
    const idb = fakeIndexedDB({ rows });
    rows.set(keyOf(31), { deck_id: 31, at: Date.UTC(2026, 10, 2, 14, 32), doc: { cards: [changed, UID_DECK.slides[1]], theme: { kind: 'neutral_dark' }, audience: 'seed_fund' }, revs: {}, doc_rev: 0 });
    try {
      await editor({ idb, phone }, async ({ m, node, say, sent }) => {
        assert.match(say('pitch-restore-what'), /^On this device\s?: Card 1 and the theme\s?\. Restoring makes them your draft again/);
        assert.ok(!m.by('pitch-restore-both'), 'closed until asked');
        await m.press(node('pitch-restore-compare'));
        assert.equal(m.pr(node('pitch-restore-compare'))['aria-expanded'], true);
        const both = say('pitch-restore-both');
        assert.match(both, /Saved version Synthetic traction /); assert.match(both, /Unsaved changes Synthetic traction, redrafted/);
        await sent();
        assert.deepEqual(w.calls, [], 'comparing sends nothing');
        assert.ok(rows.get(keyOf(31)), 'and the device copy stays');
        assert.ok(m.by('pitch-restore-discard') && m.by('pitch-restore-run'), 'the choice still waits');
      });
    } finally { w.restore(); }
  });

  test(`${phone ? 'phone' : 'desktop'}: a viewer is told they cannot edit, and no save, restore or write control is drawn`, async () => {
    const w = stubDraft({ draft: { deck_id: 31, cards: [], updated_at: '2026-11-07 10:00:00', doc: { rev: 2, order: ['c1'], theme: null, audience: null } } });
    try {
      await editor({ user: ADMIN, phone }, async ({ m, say, sent }) => {
        assert.match(say('pitch-read-only'), /You can view this deck\. Only the venture’s founders can change it\./);
        assert.equal(say('pitch-editor-save-state'), 'Read only · v3');
        for (const id of ['pitch-restore', 'pitch-restore-run', 'pitch-sync-retry', 'pitch-conflict', 'pitch-editor-undo', 'pitch-editor-redo', 'pitch-editor-save', 'pitch-tools-text']) assert.ok(!m.by(id), id);
        const text = m.walk(m.container).filter((n) => n.tagName === 'BUTTON').map((n) => m.text(n));
        for (const word of ['Save version', 'Undo', 'Redo', 'Restore', 'Add card', 'Remove card']) assert.ok(!text.includes(word), word);
        for (const n of m.walk(m.container).filter((x) => x.tagName === 'TEXTAREA')) assert.ok(m.pr(n).readOnly || m.pr(n).disabled, 'a field that is drawn is read-only');
        await sent(); assert.deepEqual(w.calls, []);
        assert.equal(w.reads, 0, 'a viewer’s page never opens the working draft');
      });
    } finally { w.restore(); }
  });
}
