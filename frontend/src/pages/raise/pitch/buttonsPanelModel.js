/**
 * D9789 (#9789, canvas D4839-p2 boards PS-18 A and B, PS-19, PS-20 B, PS-21 D and G) — the Buttons panel's readings,
 * pure: the version's buttons from its cards, joined to `GET /api/decks/:id/button-clicks` (D1545, through
 * `deckV2Adapter.buttonClicks`), and which of five states the panel is in. A failed read is never 0; a version with no
 * buttons is never a row of zeros; a deleted button keeps its row and its count; presses may exceed visits and are
 * never clamped.
 */
import { EDIT_PATH } from './pitchStudioModel.js';
import { cardTitle } from './editorModel.js';

export const TITLE = 'Button presses';
/** Each failed read as `DataState` words it: "<what> could not be read. <claim>" (PS-20 B). */
export const CLICKS_UNREADABLE = { what: 'Button clicks', claim: 'Not zero: the read failed. The rest of analytics stays.' };
export const CARDS_UNREADABLE = { what: 'This version’s cards', claim: 'Its buttons cannot be named, so no count is shown. The rest of analytics stays.' };
export const NO_BUTTONS = 'No buttons in this version';
export const NO_BUTTONS_HOW = 'Add a button to a card in the editor (the card’s Add menu › Button, or Add a block › Button).';
export const GONE = 'A button no longer in this version';
export const CARD_NOT_RECORDED = 'Card not recorded';
export const COUNTING = 'Sorted by presses. A press counts once per visit per button. A press made without a visit id counts as a press but not as a visit. A deleted button keeps its count.';
export const NOT_YET = 'By investor and by period: not available yet.';

const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.trunc(Number(v)) : 0);

/** Every button block on the version's cards, in card order: `{ key, label, card }`, `key` as the Worker stores it. */
export function buttonsOf(slides) {
  const out = [];
  (Array.isArray(slides) ? slides : []).forEach((card, i) => {
    if (!card?.uid || !Array.isArray(card.blocks)) return;
    for (const b of card.blocks) {
      if (b?.kind !== 'button' || !b.id) continue;
      out.push({ key: `${card.uid}:${b.id}`, label: String(b.label || '').trim() || 'Open', card: `Card ${i + 1} · ${cardTitle(card, i)}` });
    }
  });
  return out;
}

/** The card a stored press names when its button is gone but its card is still in the version, else null. */
function cardOf(slides, cardUid) {
  const list = Array.isArray(slides) ? slides : [];
  const i = list.findIndex((c) => c?.uid && c.uid === cardUid);
  return i < 0 ? null : `Card ${i + 1} · ${cardTitle(list[i], i)}`;
}

/** `LIMIT 200` in `GET /api/decks/:id/button-clicks` (`routes/deck_media.ts`): the most buttons one answer lists. */
export const CLICKS_CAP = 200;

/**
 * The rows: each button of the version (0 where nothing was pressed, a measured zero) and each stored press whose
 * button is no longer on a card (`gone`), sorted by presses, then in card order. `clicks` is the Worker's
 * `{ buttons: [{ card_uid, block_id, clicks, viewers }] }`.
 */
export function buttonRows(slides, clicks) {
  const buttons = buttonsOf(slides);
  const seen = new Map();
  const answered = Array.isArray(clicks?.buttons) ? clicks.buttons : [];
  // The route answers at most CLICKS_CAP buttons, the most pressed first. A full answer may have left a pressed button
  // out, so a button missing from it is Not recorded (null), never a measured 0.
  const absent = answered.length >= CLICKS_CAP ? null : 0;
  for (const r of answered) {
    const key = `${r?.card_uid ?? ''}:${r?.block_id ?? ''}`;
    const prev = seen.get(key) || { presses: 0, visits: 0, cardUid: r?.card_uid ?? null };
    seen.set(key, { ...prev, presses: prev.presses + n(r?.clicks), visits: prev.visits + n(r?.viewers) });
  }
  const rows = buttons.map((b, order) => {
    const got = seen.get(b.key);
    seen.delete(b.key);
    return { key: b.key, label: b.label, card: b.card, presses: got?.presses ?? absent, visits: got?.visits ?? absent, gone: false, order };
  });
  let order = rows.length;
  for (const [key, got] of seen) {
    rows.push({ key, label: null, card: cardOf(slides, got.cardUid), presses: got.presses, visits: got.visits, gone: true, order: order++ });
  }
  return rows.sort((a, b) => (b.presses ?? -1) - (a.presses ?? -1) || a.order - b.order);
}

/** The Worker's answer inside the adapter's `{ available, value }`. */
export const clicksOf = (read) => (read?.data?.available ? read.data.value : null);

/**
 * Which state the panel draws. `clicks` and `deck` are reads: `{ status: 'loading'|'ok'|'error', data }`; `clicks.data`
 * is the adapter's answer, whose `unreadable` marks a failed read (a 503 `clicks_unreadable`).
 *   loading · clicks-unreadable · cards-unreadable · no-buttons · zero · rows
 */
export function panelState(clicks, deck) {
  if (clicks?.status === 'error' || clicks?.data?.unreadable || clicks?.data?.available === false) return 'clicks-unreadable';
  if (deck?.status === 'error') return 'cards-unreadable';
  if (clicks?.status !== 'ok' || deck?.status !== 'ok') return 'loading';
  const rows = buttonRows(deck.data?.slides, clicksOf(clicks));
  if (!rows.length) return 'no-buttons';
  return rows.every((r) => r.presses === 0) ? 'zero' : 'rows';
}

/** "v7 · all links · since first shared": what the counts cover. */
export function scopeLine(version) {
  return `${version != null ? `v${version}` : 'This version'} · all links · since first shared`;
}

/** The measured-zero line (PS-18 B): the version has buttons and nobody pressed one. */
export function zeroLine(count, version) {
  return {
    title: `${count} ${count === 1 ? 'button' : 'buttons'} in this version, no presses yet.`,
    body: `Measured: ${version != null ? `v${version}` : 'this version'} has ${count} ${count === 1 ? 'button' : 'buttons'} and no press is recorded on ${count === 1 ? 'it' : 'any of them'}.`,
  };
}

/** The editor on this venture's deck, where a button is added (PS-19). */
export function editorHref(projectId) {
  const q = new URLSearchParams();
  if (projectId != null) q.set('project_id', String(projectId));
  const s = q.toString();
  return s ? `${EDIT_PATH}?${s}` : EDIT_PATH;
}
