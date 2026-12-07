/**
 * D9788 (#9788, PS-17): paste cards from another of this venture's decks, the
 * words and the rules, with no React. The venture's decks come from
 * `GET /api/decks/by-project/:pid` (Q2 A); the cards from
 * `POST /api/decks/:id/paste` (`deckV2Adapter.pasteCards`), which answers
 * `{ cards, missing }` and saves nothing. The editor places the cards after
 * the chosen card as one history step, so one Undo takes them back, and they
 * stay "Not saved" until Save version.
 */
import { cardTitle, cardUid, withNewUid } from './editorModel';

/** The Worker's cap on one paste (`deck_media.ts` PASTE_MAX). */
export const PASTE_MAX = 60;

export const PASTE_TITLE = 'Paste from another deck';
export const PASTE_SUB = 'Cards land in your draft. Nothing is saved until Save version.';
export const PASTE_PICKER = 'This venture’s saved versions';
export const NOT_SAVED = 'Not saved';
export const PASTED_CLEARED = 'Their status, assignee and notes were cleared. Nothing is saved until Save version.';
export const ONE_DECK = 'This venture has one deck.';
export const ONE_DECK_NEXT = 'Make another, or start from a template.';
export const DECKS_UNREAD = 'This venture’s decks could not be read.';
export const CARDS_UNREAD = 'This deck’s cards could not be read.';
export const STILL_WORKS = 'Paste is closed. The editor works.';
export const NOT_PASTED = 'The cards were not pasted.';
export const READ_ONLY = 'Only the venture’s founders can do this';

/** "3 of 60 chosen". */
export const chosenLine = (n) => `${n} of ${PASTE_MAX} chosen`;
/** "Paste after card 5"; with no card in the draft, the cards go first. */
export const pasteButton = (after) => (after >= 0 ? `Paste after card ${after + 1}` : 'Paste at the start');
/** "Pasting 3 cards…". */
export const pastingLine = (n) => `Pasting ${n} ${n === 1 ? 'card' : 'cards'}…`;
export const keptLine = (n) => `Your deck and ${n} chosen ${n === 1 ? 'card are' : 'cards are'} kept.`;

/** A version in the picker: "[Pilot deck] · v4", its saved date apart. */
export function sourceLabel(v) {
  const title = String(v?.title || '').trim() || 'Untitled deck';
  return v?.version != null ? `${title} · v${v.version}` : title;
}
export const fromLine = (source) => `Pasted from ${sourceLabel(source)}`;

/**
 * The venture's other decks to paste from: every saved version but the one on
 * screen, newest first as the Worker lists them. Q2 A: only what
 * `by-project` returns for this venture is offered.
 */
export function pasteSources(versions, currentId) {
  return (Array.isArray(versions) ? versions : []).filter((v) => v && Number.isSafeInteger(Number(v.id)) && Number(v.id) !== Number(currentId));
}

/** The source deck's cards as the picker shows them: uid, number and title. Cards without a uid cannot be chosen. */
export function sourceCards(deck) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  return slides.map((card, i) => ({ uid: cardUid(card), n: i + 1, title: cardTitle(card, i) })).filter((c) => c.uid);
}

/** A choice toggled, kept in the source deck's order and never over the cap. */
export function toggleChoice(chosen, uid, order) {
  const has = chosen.includes(uid);
  if (!has && chosen.length >= PASTE_MAX) return chosen;
  const next = has ? chosen.filter((u) => u !== uid) : [...chosen, uid];
  const at = new Map(order.map((u, i) => [u, i]));
  return next.sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0));
}
export const chooseAll = (order) => order.slice(0, PASTE_MAX);

/**
 * The edit that places the pasted cards right after card `after` (an index;
 * -1 puts them first): one `insertCard` op per card, so `perform` records them
 * as one step. Each card gets a new uid in this deck.
 */
export function pasteOps(cards, after) {
  const list = Array.isArray(cards) ? cards : [];
  const placed = list.map((c) => withNewUid(c));
  return { ops: placed.map((card, k) => ({ type: 'insertCard', index: after + 1 + k, card })), uids: placed.map((c) => c.uid) };
}

/**
 * The banner after a paste. `asked` cards were chosen; `placed` came back;
 * `missing` is the Worker's count of chosen cards no longer in the source.
 */
export function pastedBanner({ asked, placed, missing, source, after }) {
  const from = sourceLabel(source);
  const first = after + 2;
  if (missing > 0) {
    const gone = `${missing} of the cards you chose ${missing === 1 ? 'is' : 'are'} no longer in ${from}.`;
    if (!placed) return { tone: 'warn', lead: `${gone} Nothing was pasted.`, rest: null };
    const where = placed === 1 ? `It is card ${first} in your draft, not saved yet.` : `They are cards ${first} to ${first + placed - 1} in your draft, not saved yet.`;
    return { tone: 'warn', lead: `${gone} ${placed} ${placed === 1 ? 'was' : 'were'} pasted.`, rest: where };
  }
  void asked;
  return { tone: 'info', lead: `${placed} ${placed === 1 ? 'card' : 'cards'} pasted from ${from} ${after >= 0 ? `after card ${after + 1}` : 'at the start'}.`, rest: PASTED_CLEARED };
}

/**
 * A refused or failed paste, in words. The two request codes are the
 * Worker's own sentences; a refused deck is a founders-only line; anything
 * else is a failure that keeps the deck and the choice.
 */
export function pasteRefusal(r, chosen = 0) {
  if (!r || r.available) return null;
  if (r.code === 'from_deck_required') return { kind: 'refused', text: 'Say which deck the cards come from.', next: 'The chosen cards are kept; pick a deck.' };
  if (r.code === 'cards_required') return { kind: 'refused', text: `Choose between 1 and ${PASTE_MAX} cards to paste.`, next: 'The sheet keeps every choice.' };
  if (r.status === 401 || r.status === 403) return { kind: 'refused', text: READ_ONLY, next: null };
  return { kind: 'unavailable', text: NOT_PASTED, next: keptLine(chosen) };
}
