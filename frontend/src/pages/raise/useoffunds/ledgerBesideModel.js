/**
 * D5836 part 5 (#5836, Raise v2 RA-42, RA-42 B case 3, RA-45 D): Beside Mercury and Stripe, from
 * `GET /api/financial-statements/:projectId/revisions/:uid/beside` (`services/financialStatements/beside.ts`). Pure, so
 * `frontend/test/ledger_beside_5836.test.mjs` holds each rule.
 *
 * Set beside, never subtracted or summed: the page shows each source's own exact amount and whether it is the same
 * period, and never a total or a difference. Who: the venture's founder only (owner's Q3 A); a refusal hides the block.
 */
import { exactAmount, periodLong } from './ledgerModel.js';

export const BESIDE_NOTE = 'set beside, never subtracted or summed';

/**
 * Whether the block is drawn at all: the founder's read, on the latest revision (RA-42 B case 1 draws none on an older
 * one), on a line that is one of the revision's own totals (case 2 draws none on another line).
 */
export function besideAsked({ founder, statement, line }) {
  if (!founder || !statement?.uid || statement.superseded_by || !line?.source_key) return false;
  return Object.values(statement.figures || {}).some((f) => f?.state === 'recorded' && f?.source_key === line.source_key);
}

/** What a 403 means here (not the founder: no block) and what any other failure means (Unreadable). */
export const besideFailure = (error) => ([403, 404].includes(Number(error?.status)) ? 'hidden' : 'unreadable');

const STATE_WORD = { not_recorded: 'Not recorded', not_applicable: 'Not applicable', not_connected: 'Not connected' };

/** One row as words: its amount (exact text) or its state, a chip, and the small line under it. */
export function besideRowView(row, ledger) {
  const value = row?.state === 'value' && typeof row.amount === 'string' ? exactAmount(row.amount) : null;
  const chip = value == null
    ? { tone: 'muted', word: STATE_WORD[row?.state] ?? 'Not recorded' }
    : row.comparable ? { tone: 'ok', word: 'Same period' }
      : { tone: 'warn', word: /^Different basis/.test(String(row.reason || '')) ? 'Different basis' : /^Different currency/.test(String(row.reason || '')) ? 'Different currency' : 'Different period' };
  const when = value != null ? periodLong(row.period) : null;
  const ledgerWhen = ledger ? periodLong(ledger.period) : null;
  let note = null;
  if (value != null && row.comparable) note = [when, BESIDE_NOTE].filter(Boolean).join(' · ');
  else if (value != null) note = [when, chip.word === 'Different period' && ledgerWhen ? `the ledger line is ${ledgerWhen}` : row.reason].filter(Boolean).join(' · ');
  else note = row?.reason || null;
  return { label: row?.label || 'Another source', value, currency: value != null ? row.currency : null, chip, note };
}
