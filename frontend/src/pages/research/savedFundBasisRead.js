/**
 * D10614 part 7 (#10614) — the words for a saved fund's public facts: which of them moved since the save, and why. A
 * reading of the Worker's `saved_basis`, run in Node by its test. It never shows a value: none is stored.
 */
import { FIELD_LABELS } from './fundProfileRead.js';

const ROW_LABELS = { name: 'Name', website: 'Website', hq: 'Headquarters', sector_focus: 'Focus', fund_number: 'Fund number', fund_year: 'Fund year', fund_size: 'Fund size' };
const CHANGES = { amount: 'the amount', currency: 'the currency', period: 'the period it covers', wording: 'the wording' };
const VERDICTS = { 'republish allowed': 'republishing allowed', 'cite only': 'cite only', 'not allowed': 'not allowed' };
const day = (v) => String(v || '').slice(0, 10) || 'date not recorded';

export const factLabel = (fact) => ROW_LABELS[fact] || FIELD_LABELS[fact] || String(fact).replace(/_/g, ' ');

/** Why one fact is marked, in a sentence. */
export function factReason(f) {
  if (f.state === 'removed') return `${f.source} no longer states it.`;
  if (f.state === 'withheld') {
    return f.terms?.now && f.terms.now !== f.terms.then
      ? `Withheld. The terms of ${f.source} went from “${VERDICTS[f.terms.then]}” to “${VERDICTS[f.terms.now]}”.`
      : `Withheld. The terms of ${f.source} do not let it be shown.`;
  }
  const parts = (f.changes || []).map((c) => CHANGES[c]).filter(Boolean);
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'what it says';
  return `${f.source} changed ${what}${f.earlier_period ? ' for an earlier period' : ''}. Dated ${day(f.stated_then)} when saved, ${day(f.stated_now)} now.`;
}

/** What the card draws: nothing for a fund with no public record, one line when nothing moved, else the facts that did. */
export function basisReading(basis) {
  if (!basis || basis.state === 'not_linked') return null;
  if (basis.state === 'not_recorded') return { kind: 'not_recorded' };
  if (basis.state !== 'ok' || !Array.isArray(basis.facts)) return { kind: 'unreadable' };
  const moved = basis.facts.filter((f) => f.state !== 'same');
  const total = basis.facts.length;
  return {
    kind: moved.length ? 'moved' : 'same', on: day(basis.taken_at), total, intact: total - moved.length,
    moved: moved.map((f) => ({ label: factLabel(f.fact), independent: f.independent === true, reason: factReason(f) })),
  };
}
