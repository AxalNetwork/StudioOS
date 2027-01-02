/** #5582 part 8, WG-15A: the Super Admin's confirm strip on the deck editor, over the saved current version only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, DECK, FOUNDER, mountEditor } from './_pitch_editor_mount.mjs';
import { adminWorkgraphDraftingApi } from '../src/lib/api/adminWorkgraphDrafting.js';
import '../src/pages/hq/workgraph/drafting/DraftingPage.jsx';

const SUPER = { ...ADMIN, is_super_admin: 1 };
const READ = { asset: { assetUid: 'wga_deck', headRevisionUid: 'wgr_h5', headSeq: 5, digest: `sha256:${'a'.repeat(64)}` },
  saved: { publishedId: '31', digest: `sha256:${'0'.repeat(64)}` }, savedIsHead: false };
async function open({ user = SUPER, deck = {}, phone = false, answer = async () => READ } = {}, run) {
  const real = adminWorkgraphDraftingApi.domain; const reads = [];
  adminWorkgraphDraftingApi.domain = async (...a) => { reads.push(a); return answer(); };
  const before = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const m = await mountEditor({ user, answers: { deckGet: async () => ({ ...DECK, is_current: true, ...deck }) } });
  try { for (let i = 0; i < 3; i += 1) await m.settle(); await run(m, reads); }
  finally { await m.close(); globalThis.matchMedia = before; adminWorkgraphDraftingApi.domain = real; }
}

for (const phone of [false, true]) test(`a Super Admin sees the saved version to confirm, ${phone ? 'phone' : 'desktop'}`, async () => {
  await open({ phone }, (m, reads) => {
    assert.deepEqual(reads, [['pitch_deck', String(DECK.id)]]);
    assert.match(m.text(m.by('pitch-workgraph-strip')), /Saved version 31 is not yet the WorkGraph head/);
    assert.ok(m.by('pitch-workgraph-strip-confirm'));
  });
});

for (const [who, user] of [['a founder', FOUNDER], ['an admin who is not a Super Admin', ADMIN]]) {
  test(`${who} sees nothing new and asks for nothing`, async () => {
    await open({ user }, (m, reads) => { assert.equal(reads.length, 0); assert.ok(!m.by('pitch-workgraph-strip')); assert.ok(m.by('pitch-editor-save-state')); });
  });
}

test('an older version is not offered for confirmation', async () => {
  await open({ deck: { is_current: false } }, (m, reads) => { assert.equal(reads.length, 0); assert.ok(!m.by('pitch-workgraph-strip')); });
});

test('off the HQ preview the strip draws nothing', async () => {
  await open({ answer: async () => { throw Object.assign(new Error('off'), { status: 404, code: 'drafting_unavailable', data: { code: 'drafting_unavailable', error: 'drafting_unavailable' } }); } },
    (m) => assert.ok(!m.by('pitch-workgraph-strip')));
});

test('unsaved edits hide it: what is on the screen is then not the version it would confirm', async () => {
  await open({ user: { ...FOUNDER, is_super_admin: 1 } }, async (m) => {
    assert.ok(m.by('pitch-workgraph-strip'));
    await m.press(m.by('pitch-editor-block-b2')); await m.type(m.by('pitch-tools-text'), 'Synthetic words, edited');
    assert.ok(!m.by('pitch-workgraph-strip'));
  });
});
