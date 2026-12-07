/**
 * D9788 (#9788, PS-17): paste cards from another of the venture's decks.
 * Run: node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_paste_9788.test.mjs
 *
 * The editor is mounted on stubbed reads (`_pitch_editor_mount.mjs`), with
 * `POST /api/decks/:id/paste` answered as `deck_media.ts` answers it:
 * `{ cards, missing }`, the chosen cards without their uid, status, assignee
 * or notes, and nothing saved. Every venture, deck and card is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountEditor, DECK as BASE_DECK } from './_pitch_editor_mount.mjs';
import { deckMediaApi } from '../src/lib/api/deckMedia.js';
import {
  PASTE_MAX, chooseAll, chosenLine, pasteButton, pasteOps, pasteRefusal, pasteSources, pastedBanner, sourceCards, toggleChoice,
} from '../src/pages/raise/pitch/pasteModel.js';
import { MORE_MENU } from '../src/pages/raise/pitch/deckV2Model.js';

const card = (uid, title, extra = {}) => ({ uid, title, blocks: [], ...extra });
// The deck on screen: [Orchard deck] v3, three cards.
const DECK = { ...BASE_DECK, slides: [card('c1', 'Orchard problem'), card('c2', 'Orchard why now'), card('c3', 'Orchard ask')] };
// Another of this venture's decks, and one of another venture's, which by-project never lists.
const PILOT = { id: 40, project_id: 7, version: 4, title: '[Pilot deck]', created_at: '2026-10-12 09:00:00',
  slides: [card('c1', 'Pilot cover'), card('c2', 'Pilot sites', { status: 'done', notes: 'private' }), card('c3', 'Pilot results'), card('c4', 'Pilot team')] };
const ELSEWHERE = { id: 99, project_id: 8, version: 1, title: '[Elsewhere deck]', slides: [card('c1', 'Elsewhere cover')] };
const VERSIONS = { versions: [
  { id: 31, version: 3, is_current: true, title: 'Synthetic deck', created_at: '2026-10-24 10:00:00' },
  { id: 40, version: 4, title: '[Pilot deck]', created_at: '2026-10-12 09:00:00' },
] };
const DECKS = { 31: DECK, 40: PILOT, 99: ELSEWHERE };

/** The Worker's paste: the chosen cards found in the source, without their uid and working state. */
const workerPaste = (gone = []) => async (_deckId, fromId, uids) => {
  const src = DECKS[fromId];
  const found = src.slides.filter((s) => uids.includes(s.uid) && !gone.includes(s.uid));
  return { cards: found.map(({ uid, status, notes, ...rest }) => { void uid; void status; void notes; return rest; }), missing: uids.length - found.length };
};

/** by-project answers per venture, as the Worker does: venture 8's list holds only its own deck. */
const byProject = async (pid) => (Number(pid) === 7 ? VERSIONS : { versions: [{ id: 99, version: 1, title: '[Elsewhere deck]', created_at: '2026-10-01 09:00:00' }] });

async function editorWithPaste({ paste = workerPaste(), versions = byProject } = {}) {
  const before = deckMediaApi.paste;
  const pastes = [];
  deckMediaApi.paste = async (...a) => { pastes.push(a); return paste(...a); };
  const m = await mountEditor({ answers: { deckListVersions: versions, deckGet: async (id) => DECKS[id] ?? DECK } });
  const close = m.close;
  m.close = async () => { await close(); deckMediaApi.paste = before; };
  m.pastes = pastes;
  m.order = () => { const t = m.text(m.by('pitch-editor-cards')); return ['Orchard problem', 'Orchard why now', 'Orchard ask', 'Pilot cover', 'Pilot sites', 'Pilot results', 'Pilot team'].filter((x) => t.includes(x)).sort((a, b) => t.indexOf(a) - t.indexOf(b)); };
  m.openPaste = async () => { await m.press(m.by('deck-more-open')); await m.press(m.by('deck-more-paste')); };
  return m;
}

test('#9788 the words and rules: 60 at most, the source order kept, the Worker\'s two refusals in its own words', () => {
  assert.deepEqual(pasteSources(VERSIONS.versions, 31).map((v) => v.id), [40], 'the deck on screen is not offered');
  assert.equal(chosenLine(3), '3 of 60 chosen');
  assert.equal(pasteButton(4), 'Paste after card 5');
  const order = sourceCards(PILOT).map((c) => c.uid);
  assert.deepEqual(toggleChoice(toggleChoice([], 'c3', order), 'c1', order), ['c1', 'c3']);
  const sixty = Array.from({ length: 61 }, (_, i) => `x${i}`);
  assert.equal(chooseAll(sixty).length, PASTE_MAX);
  assert.equal(toggleChoice(sixty.slice(0, 60), 'x60', sixty).length, 60, 'a 61st card is refused');
  const { ops, uids } = pasteOps([{ title: 'a' }, { title: 'b' }], 4);
  assert.deepEqual(ops.map((o) => [o.type, o.index]), [['insertCard', 5], ['insertCard', 6]]);
  assert.equal(new Set(uids).size, 2);
  assert.match(pasteRefusal({ available: false, code: 'from_deck_required' }).text, /^Say which deck the cards come from\.$/);
  assert.match(pasteRefusal({ available: false, code: 'cards_required' }).text, /^Choose between 1 and 60 cards to paste\.$/);
  assert.equal(pasteRefusal({ available: false, status: 403 }).kind, 'refused');
  assert.deepEqual(pasteRefusal({ available: false, unreadable: true, status: 500 }, 3), { kind: 'unavailable', text: 'The cards were not pasted.', next: 'Your deck and 3 chosen cards are kept.' });
  assert.equal(pastedBanner({ asked: 3, placed: 1, missing: 2, source: PILOT, after: 4 }).lead, '2 of the cards you chose are no longer in [Pilot deck] · v4. 1 was pasted.');
  assert.equal(pastedBanner({ asked: 3, placed: 1, missing: 2, source: PILOT, after: 4 }).rest, 'It is card 6 in your draft, not saved yet.');
  assert.ok(MORE_MENU.find((s) => s.id === 'deck').items.some((i) => i.id === 'paste' && i.write), '⋯ › This deck carries the item, greyed for a reader');
});

test('#9788 only this venture\'s decks are listed, read through by-project for this venture', async () => {
  const m = await editorWithPaste();
  try {
    const before = m.calls.length;
    await m.openPaste();
    const reads = m.calls.slice(before).filter(([n]) => n === 'deckListVersions');
    assert.deepEqual(reads.map(([, pid]) => Number(pid)), [7], 'the sheet read GET /api/decks/by-project/7, and nothing else');
    const radios = m.walk(m.by('paste-picker')).filter((n) => m.pr(n).role === 'radio').map((n) => m.pr(n)['data-testid']);
    assert.deepEqual(radios, ['paste-deck-40'], 'the venture\'s other deck only: not the deck on screen, not another venture\'s');
    assert.doesNotMatch(m.text(m.by('pitch-sheet-paste')), /Elsewhere/);
  } finally { await m.close(); }
});

test('#9788 the chosen cards land after the chosen card as one step, marked Not saved, and Undo takes them out', async () => {
  const m = await editorWithPaste();
  try {
    const was = m.order();
    assert.deepEqual(was, ['Orchard problem', 'Orchard why now', 'Orchard ask']);
    await m.openPaste();
    await m.press(m.by('paste-deck-40'));
    await m.type(m.by('paste-card-2'), true);
    await m.type(m.by('paste-card-3'), true);
    assert.equal(m.text(m.by('paste-chosen')), '2 of 60 chosen');
    await m.type(m.by('paste-after'), 1);
    assert.equal(m.text(m.by('paste-go')), 'Paste after card 2');
    await m.press(m.by('paste-go'));
    assert.deepEqual(m.pastes, [[31, 40, ['c2', 'c3']]], 'one paste, from deck 40, the two chosen cards in the source order');
    assert.deepEqual(m.order(), ['Orchard problem', 'Orchard why now', 'Pilot sites', 'Pilot results', 'Orchard ask'], 'pasted after card 2, in order');
    assert.equal(m.by('pitch-sheet-paste'), undefined, 'the sheet closed');
    assert.match(m.text(m.by('pitch-paste-banner')), /2 cards pasted from \[Pilot deck\] · v4 after card 2\. Their status, assignee and notes were cleared\. Nothing is saved until Save version\./);
    assert.equal(m.text(m.by('pitch-pasted-line')), 'Pasted from [Pilot deck] · v4 · Not saved', 'the first pasted card is selected and marked');
    await m.press(m.by('pitch-paste-undo'));
    assert.deepEqual(m.order(), was, 'Undo took both pasted cards out');
    assert.equal(m.by('pitch-paste-banner'), undefined, 'and the message with them');
  } finally { await m.close(); }
});

test('#9788 fewer cards back than chosen: the some-missing message counts the Worker\'s missing and the found card is pasted', async () => {
  const m = await editorWithPaste({ paste: workerPaste(['c3', 'c4']) });
  try {
    await m.openPaste();
    await m.press(m.by('paste-deck-40'));
    for (const n of [2, 3, 4]) await m.type(m.by(`paste-card-${n}`), true);
    await m.press(m.by('paste-go'));
    assert.deepEqual(m.order(), ['Orchard problem', 'Pilot sites', 'Orchard why now', 'Orchard ask']);
    assert.equal(m.text(m.by('pitch-paste-banner')).replace(/ Undo$/, ''), '2 of the cards you chose are no longer in [Pilot deck] · v4. 1 was pasted. It is card 2 in your draft, not saved yet.');
  } finally { await m.close(); }
});

test('#9788 each refusal shows its words, keeps the choice and changes nothing', async () => {
  const refusing = (code, status) => async () => { throw Object.assign(new Error('refused'), { status, code }); };
  for (const [paste, testId, words] of [
    [refusing('cards_required', 400), 'paste-refused', 'Choose between 1 and 60 cards to paste.'],
    [refusing('from_deck_required', 400), 'paste-refused', 'Say which deck the cards come from.'],
    [refusing(null, 403), 'paste-refused', 'Only the venture’s founders can do this'],
    [refusing(null, 500), 'paste-unavailable', 'The cards were not pasted.'],
  ]) {
    const m = await editorWithPaste({ paste });
    try {
      await m.openPaste();
      await m.press(m.by('paste-deck-40'));
      await m.type(m.by('paste-card-1'), true);
      await m.press(m.by('paste-go'));
      assert.ok(m.text(m.by(testId)).includes(words), `${testId}: ${words}`);
      assert.deepEqual(m.order(), ['Orchard problem', 'Orchard why now', 'Orchard ask'], 'a refused paste changed the deck');
      assert.equal(m.text(m.by('paste-chosen')), '1 of 60 chosen', 'the choice is kept');
    } finally { await m.close(); }
  }
  // Nothing chosen: the sheet says so before asking the Worker.
  const m = await editorWithPaste();
  try {
    await m.openPaste();
    await m.press(m.by('paste-deck-40'));
    await m.press(m.by('paste-go'));
    assert.ok(m.text(m.by('paste-refused')).includes('Choose between 1 and 60 cards to paste.'));
    assert.deepEqual(m.pastes, []);
  } finally { await m.close(); }
  // The decks could not be read: Paste is closed, the editor still works.
  let reads = 0;
  const u = await editorWithPaste({ versions: async () => { reads += 1; if (reads > 1) throw Object.assign(new Error('down'), { status: 503 }); return VERSIONS; } });
  try {
    await u.openPaste();
    assert.match(u.text(u.by('paste-decks-unread')), /This venture’s decks could not be read\. Paste is closed\. The editor works\./);
    assert.ok(u.by('pitch-editor-cards'), 'the editor is still on screen');
  } finally { await u.close(); }
});
