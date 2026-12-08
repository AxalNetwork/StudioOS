// D9787 (#9787, PS-16) — New variant's words and rules: what Accept, Edit and
// Discard save, the order rows the sheet draws, the thesis chips, and the
// refusals. The order and match come from `variantRule.js`, the page's copy of
// the Worker's rule.
//
//   Accept    POST /api/decks/:id/variants with no `slide_order`: the Worker
//             works the order out itself and keeps the Lead marks.
//   Edit      the founder's order, sent as `slide_order`: the Lead marks drop.
//   Discard   the version's own order (0, 1, 2, …), sent as `slide_order`:
//             the Lead marks drop.
// Until one is chosen the suggestion is a proposal and nothing is sent.
import { isSentence } from '../../../lib/raiseErrors.js';
import { tailorPlan } from './variantRule.js';

export const ORDER_MODES = Object.freeze(['proposed', 'accepted', 'edited', 'discarded']);
export const NAME_MAX = 80;
export const CHIP_MAX = 20;
export const CHIP_CHARS = 60;

export const VARIANT_COPY = Object.freeze({
  intro: 'Make a version for one investor: same cards, their order.',
  footer: (v) => `A variant reorders ${v}’s own cards. It never adds, drops or changes one.`,
  leadRule: 'Accept keeps the Lead marks. After Edit or Discard they are dropped.',
  leadOnly: 'Lead marks are kept only with the suggested order.',
  chooseFirst: 'Accept, Edit or Discard the suggested order first.',
  nameMissing: 'Name the variant, for example the investor it is for.',
  notSaved: 'The variant was not saved.',
  notSavedNote: 'Your name, thesis and order are kept.',
  founders: 'Only the venture’s founders can do this.',
  prospectsUnread: 'Your prospects could not be read. Name the variant yourself.',
  prospectsUnreadNote: 'The Investor field is off; the name and thesis still work.',
  thesisHead: 'Their thesis · what they state, typed by you',
  draftLater: 'Eadwyn drafting the thesis is not built yet.',
  variantsUnread: 'Your variants could not be read.',
  variantsUnreadNote: 'This version can still be shared.',
  noCards: 'This version’s cards could not be read, so no order can be suggested.',
});

/** The match chip's glyph and word on every chip: ✓ in, ⊘ excludes, ↗ outside, – Not recorded. */
export const MATCH_GLYPH = Object.freeze({ match: '✓', conflict: '⊘', outside: '↗', not_recorded: '–' });

/** A typed thesis entry added to its list: trimmed, at most 60 characters, at most 20, no repeat. */
export function addChip(list, value) {
  const v = String(value ?? '').trim().slice(0, CHIP_CHARS);
  const have = Array.isArray(list) ? list : [];
  if (!v || have.length >= CHIP_MAX || have.some((x) => x.toLowerCase() === v.toLowerCase())) return have;
  return [...have, v];
}

/** The version's own order: 0, 1, 2, … */
export const masterOrder = (n) => Array.from({ length: Math.max(0, Number(n) || 0) }, (_, i) => i);

/** One card moved from position `from` to position `to`; the rest keep their order. */
export function moveCard(order, from, to) {
  const out = [...order];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

/** The order the sheet shows for a mode, and whether its Lead marks stand. */
export function orderFor(mode, master, thesis, edited) {
  const plan = tailorPlan(master, thesis);
  if (mode === 'discarded') return { order: masterOrder(master.length), emphasis: {}, lead: false };
  if (mode === 'edited') return { order: Array.isArray(edited) ? edited : plan.slide_order, emphasis: plan.emphasis, lead: false };
  return { order: plan.slide_order, emphasis: plan.emphasis, lead: true };
}

/**
 * The POST body for Save variant, or null while the suggestion waits for a
 * choice. Accept sends no `slide_order`; Edit and Discard send one.
 */
export function variantBody({ name, prospectId = null, thesis, mode, edited = null, count }) {
  if (!ORDER_MODES.includes(mode) || mode === 'proposed') return null;
  const body = { name: String(name ?? '').trim().slice(0, NAME_MAX), thesis };
  if (prospectId != null && prospectId !== '') body.prospect_id = Number(prospectId);
  if (mode === 'edited') body.slide_order = [...edited];
  if (mode === 'discarded') body.slide_order = masterOrder(count);
  return body;
}

const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const or = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`);

/** "Suggested by rule, no charge: title first, then cards that mention [Agtech] or [Seed] (Lead), then the rest." */
export function suggestedLine(thesis, version) {
  const words = [...thesis.sectors, ...thesis.stages].filter((w) => w.length > 2);
  if (!words.length) return `Suggested by rule, no charge: title first, then the rest in ${version}’s order. Type a sector or stage to find Lead cards.`;
  return `Suggested by rule, no charge: title first, then cards that mention ${or(words)} (Lead), then the rest.`;
}

/** "Lead marks kept on cards 4 and 12." */
export function leadLine(emphasis) {
  const cards = Object.keys(emphasis || {}).map((k) => Number(k) + 1).sort((a, b) => a - b);
  if (!cards.length) return 'No card mentions their thesis, so no card is marked Lead.';
  return `Lead marks kept on ${cards.length === 1 ? 'card' : 'cards'} ${and(cards.map(String))}.`;
}

/** The rows the order list draws: position, the card's number in the version, its title, Lead and "was n". */
export function orderRows(order, titles, emphasis, lead) {
  return order.map((i, pos) => {
    const isLead = Boolean(emphasis?.[String(i)]);
    return {
      key: i, pos: pos + 1, card: i + 1, title: titles[i] || `Card ${i + 1}`,
      lead: lead && isLead, dropped: !lead && isLead, moved: pos !== i ? `was ${i + 1}` : null,
    };
  });
}

/** "Every card of v7 is kept: 12 of 12." */
export const keptLine = (order, count, version) => `Every card of ${version} is kept: ${new Set(order).size} of ${count}.`;

/** What a refused or failed save says: the Worker's own sentence for its codes, else the failure. */
export function saveRefusal(e) {
  const status = e?.status ?? e?.response?.status ?? null;
  const code = e?.code || e?.data?.code || e?.data?.error || null;
  // The Worker's sentence, shown only once isSentence passes it (D5070): never a code or an internal.
  const said = [e?.data?.message, e?.data?.detail].find(isSentence)?.trim() ?? null;
  if (status === 401 || status === 403) return { kind: 'refused', title: VARIANT_COPY.founders, note: null };
  const next = {
    name_missing: null,
    prospect_not_found: 'Pick again from your prospects, or leave Investor empty.',
    order_invalid: 'Your order is kept; Reset to the version’s order.',
    figure_not_in_master: 'Your order is kept; Reset to the version’s order.',
  };
  if (code && Object.prototype.hasOwnProperty.call(next, code) && said) return { kind: 'refused', code, title: said, note: next[code] };
  return { kind: 'failed', title: VARIANT_COPY.notSaved, note: VARIANT_COPY.notSavedNote };
}

/** The toast after a save. */
export const savedLine = (name, version, count) => `Variant saved: ${name} · ${version} · ${count} cards. Share it from its card or from Share › Version or variant.`;
