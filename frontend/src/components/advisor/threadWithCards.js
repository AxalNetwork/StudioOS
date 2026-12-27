/**
 * D9280 (#9280): where a recording's card sits in the Eadwyn thread, and the times it is placed by. Apart from
 * `sessionCardModel.js` so the chat, which draws on every Studio visit, does not carry the review and the registry.
 */

/** Worker time → ms; SQLite writes UTC with a space and no zone. */
export const utcMs = (t) => { const n = t ? Date.parse(`${String(t).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(String(t)) ? '' : 'Z'}`) : NaN; return Number.isFinite(n) ? n : null; };
/** A Worker time as the member's own HH:MM, or null. */
export function hhmm(t) {
  const n = typeof t === 'number' ? t : utcMs(t);
  if (n == null) return null;
  const d = new Date(n);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * The thread with its recordings in it. One started here sits where it was started (`after`, a message count);
 * one found by a read sits after the last message stored before it. The messages are never changed.
 */
export function threadWithCards(messages, cards) {
  if (!cards.length) return messages;
  const at = (c) => {
    if (Number.isInteger(c.after)) return Math.min(c.after, messages.length);
    const t = utcMs(c.item.session.created_at);
    let i = 0;
    messages.forEach((m, k) => { const mt = utcMs(m.created_at); if (mt != null && (t == null || mt <= t)) i = k + 1; });
    return i;
  };
  const placed = cards.map((c) => ({ c, i: at(c), t: Number(c.item.session.id) })).sort((a, b) => a.i - b.i || a.t - b.t);
  const out = [];
  messages.forEach((m, k) => { for (const p of placed) if (p.i === k) out.push(cardRow(p.c)); out.push(m); });
  for (const p of placed) if (p.i >= messages.length) out.push(cardRow(p.c));
  return out;
}
const cardRow = (c) => ({ role: 'system', recording: c.item });
