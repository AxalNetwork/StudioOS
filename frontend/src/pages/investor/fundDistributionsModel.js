/**
 * D6239 (#6239) — Fund · Distributions, the words and checks (pure, no React).
 *
 * The GP of record's half of capital movement, on the routes D9757 left for
 * this screen (`GET /api/funds/distributions`, `POST …/distributions/preview`,
 * `POST /api/funds/distributions/execute`, `POST …/distributions/:id/mark-paid`).
 * Drawn to the Investor Fund v2 canvas, FV8 (IFD08, IFD08S, IFD08B).
 *
 * Three rules this file holds, so the page cannot get them wrong:
 *   · paid, pending and failed lines are counted apart; Distributed is paid
 *     lines only, as the Worker's own rollup counts it;
 *   · one confirmation has one key: `newConfirmation` mints it when the person
 *     confirms a preview, every retry of that confirmation sends it unchanged,
 *     and only a new confirmation (or an answer that says the key was used for
 *     another request) mints another (D9757);
 *   · a refusal is shown as the Worker's sentence, with what to do next; a
 *     timeout says the outcome is not known and offers the same request again.
 */
import { formatCents, parseDollarsToCents } from './fundCallsModel.js';

export { formatCents, parseDollarsToCents };

export const DISTRIBUTION_STATES = Object.freeze(['pending', 'paid', 'failed']);
const STATE_WORDS = Object.freeze({ pending: 'Pending', paid: 'Paid', failed: 'Failed' });
const TYPE_WORDS = Object.freeze({
  return_of_capital: 'Return of capital', profit_share: 'Profit share', exit_proceeds: 'Exit proceeds',
});

export const stateLabel = (status) => STATE_WORDS[status] || 'Not recorded';
export const typeLabel = (type) => TYPE_WORDS[type] || 'Not recorded';

/** One line as the page draws it. A missing figure stays null, never 0. */
export function distributionRow(d) {
  const amount = d?.amount_cents == null || d.amount_cents === '' ? NaN : Number(d.amount_cents);
  return {
    id: Number(d?.id),
    lp_id: d?.lp_id ?? null,
    lp_name: d?.lp_name || (d?.lp_id != null ? `LP #${d.lp_id}` : 'Not recorded'),
    amount_cents: Number.isSafeInteger(amount) ? amount : null,
    status: DISTRIBUTION_STATES.includes(d?.status) ? d.status : 'unknown',
    type: typeLabel(d?.distribution_type),
    event_id: d?.source_liquidity_event_id ?? null,
    paid_on: d?.status === 'paid' && d?.distributed_at ? String(d.distributed_at).slice(0, 10) : null,
    created_on: d?.created_at ? String(d.created_at).slice(0, 10) : null,
  };
}

/**
 * The fund's lines, split by state, with each state's total and count.
 * `null` when the read did not come back as a list: the page says Unavailable,
 * never an empty fund.
 */
export function distributionGroups(read) {
  const items = Array.isArray(read) ? read : read?.items;
  if (!Array.isArray(items)) return null;
  const rows = items.map(distributionRow);
  const groups = {};
  for (const s of [...DISTRIBUTION_STATES, 'unknown']) {
    const list = rows.filter((r) => r.status === s);
    groups[s] = { rows: list, count: list.length, total_cents: list.reduce((t, r) => t + (r.amount_cents ?? 0), 0) };
  }
  return { rows, ...groups, count: rows.length };
}

/** The proceeds field: whole cents above zero, or the sentence that says why not. */
export function proceedsInput(raw) {
  const cents = parseDollarsToCents(raw);
  if (cents == null) return { cents: null, error: String(raw ?? '').trim() ? 'Enter proceeds as dollars and cents above zero, such as 1200000.00.' : null };
  return { cents, error: null };
}

/** The preview as the Review step draws it; null when the answer cannot be read. */
export function previewView(p) {
  if (!p || !Number.isSafeInteger(Number(p.proceeds_cents)) || !Array.isArray(p.lines)) return null;
  const lines = p.lines.map((l) => ({
    lp_id: l.lp_id,
    lp_name: l.lp_name || `LP #${l.lp_id}`,
    amount_cents: Number(l.amount_cents),
  })).sort((a, b) => b.amount_cents - a.amount_cents);
  const toLps = lines.reduce((t, l) => t + l.amount_cents, 0);
  return {
    proceeds_cents: Number(p.proceeds_cents),
    basis_returned_cents: Number(p.basis_returned_cents),
    profit_cents: Number(p.profit_cents),
    carry_withheld_cents: Number(p.carry_withheld_cents),
    carry_rate: Number(p.carry_rate),
    carry_rate_defaulted: p.carry_rate_defaulted === true,
    distributable: p.distributable === true && lines.length > 0,
    type: typeLabel(p.distribution_type),
    lines,
    to_lps_cents: toLps,
    unallocated_cents: Number(p.unallocated_cents) || 0,
    dropped: Array.isArray(p.dropped_lp_ids) ? p.dropped_lp_ids.length : 0,
  };
}

/** A carry rate as a percentage, e.g. 0.2 → "20%". */
export function carryPercent(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return null;
  return `${Math.round(n * 1000) / 10}%`;
}

/** A fresh idempotency key: a UUID, as D9757 asks (16 to 128 of A-Z a-z 0-9 - _). */
export function newKey(cryptoImpl = globalThis.crypto) {
  if (cryptoImpl?.randomUUID) return cryptoImpl.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoImpl?.getRandomValues) cryptoImpl.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A confirmation of one previewed amount: its own key, kept until it is answered. */
export function newConfirmation(fundId, preview, mint = newKey) {
  return { fundId, proceedsCents: preview.proceeds_cents, key: mint(), attempts: 0 };
}

/**
 * What an Execute answer means for the page:
 *   · `receipt` — recorded (or a replay of the first recording);
 *   · `retry` — the outcome is not known (timeout, network, 5xx): offer the
 *     SAME request again, same key;
 *   · `authenticate` — the step-up was not completed: Execute again resends
 *     the same key after the prompt;
 *   · `new_confirmation` — the key was used for a different request: start a
 *     new confirmation, which mints a new key;
 *   · `refused` — a refusal the Worker named, with its sentence; nothing was
 *     written.
 */
export function executeOutcome(result, error) {
  if (!error) {
    const r = result?.receipt;
    if (!r || !r.uid) return { kind: 'retry', sentence: 'The answer could not be read, so whether this was recorded is not known. Execute again sends the same request and cannot record it twice.' };
    return {
      kind: 'receipt',
      replayed: result.replayed === true,
      receipt: {
        uid: r.uid, proceeds_cents: Number(r.proceeds_cents), liquidity_event_id: r.liquidity_event_id ?? result.liquidity_event_id ?? null,
        job_id: r.job_id ?? null, executed_at: r.executed_at || null,
        job_status: result?.enqueued_job?.status || null,
      },
    };
  }
  const code = error.code || null;
  const status = error.status ?? null;
  const sentence = error.message || 'The request was refused.';
  if (code === 'timeout' || status == null || status >= 500) {
    return { kind: 'retry', sentence: 'Whether this was recorded is not known. Execute again sends the same request with the same key, so it cannot pay twice.' };
  }
  if (code === 'step_up_required') return { kind: 'authenticate', sentence: 'Executing needs a fresh code from your authenticator. Execute again asks for it and sends the same request.' };
  if (code === 'idempotency_key_reused') return { kind: 'new_confirmation', sentence: 'This confirmation’s key was already used for a different request. Start a new confirmation; nothing was recorded by this one.' };
  if (code === 'support_session_refused') return { kind: 'refused', sentence: 'A support session cannot move money. Nothing was recorded.' };
  return { kind: 'refused', sentence: `${sentence} Nothing was recorded.` };
}

/** What a Mark paid answer means: paid, already settled (409), or refused with its sentence. */
export function markPaidOutcome(result, error) {
  if (!error) return result?.distribution?.status === 'paid' ? { kind: 'paid' } : { kind: 'unknown', sentence: 'The answer could not be read. Refresh to see whether the line is paid.' };
  if (error.status === 409) return { kind: 'settled', sentence: 'This line was already settled, so it was not marked again.' };
  if (error.code === 'timeout' || error.status == null || error.status >= 500) return { kind: 'unknown', sentence: 'Whether this was marked paid is not known. Refresh before trying again; a line is never marked twice.' };
  return { kind: 'refused', sentence: `${error.message || 'The request was refused.'} The line was not changed.` };
}
