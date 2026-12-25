/**
 * D10653: the words and figures of a fund period close, from the Worker's read.
 * Pure. An amount is shown in its own currency (`formatMinor`), and nothing
 * here adds two amounts: every total is the Worker's.
 */
import { NOT_RECORDED } from './absence.js';
import { bpsPercent } from './bps.js';
import { formatMinor } from './money.js';

export { NOT_RECORDED };
export const money = (minor, currency) => (minor === null || minor === undefined ? null : formatMinor(minor, currency, { locale: 'en-US' }));
export const signedMoney = (minor, currency) => (minor === 0 ? 'No change' : minor > 0 ? `+${money(minor, currency)}` : money(minor, currency)?.replace('-', '−') ?? null);
const units = (n) => (n === null || n === undefined ? null : n.toLocaleString('en-US'));
export const multiple = (bps) => (bps === null || bps === undefined ? null : `${(bps / 10000).toFixed(4)}×`);

const at = (value) => Date.parse(`${value}T00:00:00Z`);
export const day = (value) => (Number.isFinite(at(value)) ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(at(value)) : NOT_RECORDED);
/** `2026-08-06 09:00:00` and `2026-08-06T09:00:00Z` are both UTC. */
export function stamp(value) {
  const ms = Date.parse(String(value ?? '').includes('T') ? value : `${String(value ?? '').replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? `${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(ms)} UTC` : NOT_RECORDED;
}

export const ITEM_LABELS = { calls: 'Capital calls', receipts: 'Receipts', holdings: 'Holdings', custody: 'Custody', prices: 'Prices', fees: 'Fees', reserves: 'Reserves', distributions: 'Distributions', waterfall: 'Waterfall rule', ledger: 'Ledger totals', golden: 'Golden metrics', replay: 'Replay check' };
export const HOLD_LABELS = {
  unmatched_receipt: 'unmatched receipt', custody_difference: 'custody difference', custody_unrecorded: 'share count not recorded', missing_price: 'missing price',
  unknown_reserve: 'unknown reserve', rule_not_approved: 'rule not approved', no_independent: 'no independent total', difference: 'difference', not_recorded: 'not recorded',
  currency_mixed: 'another currency', undated_distribution: 'undated distribution', golden_difference: 'golden metric differs', replay_difference: 'earlier balance changed',
};
export const METRIC_LABELS = { dpi_bps: 'DPI', rvpi_bps: 'RVPI', tvpi_bps: 'TVPI · MOIC', xirr_bps: 'Gross XIRR', nav: 'Ending NAV' };
export const STOPS = {
  nav: 'NAV', rvpi: 'RVPI', tvpi: 'TVPI and MOIC', xirr: 'Gross XIRR', dpi: 'DPI', lp_nav_share: 'Each LP’s NAV share and TVPI', received: 'Capital received', units: 'Share counts',
  reserves: 'Reserves', carry_split: 'The carry split of that distribution', called: 'Capital called', cost: 'Holdings at cost', fees: 'Fees', distributed: 'Capital distributed', ledger: 'Ledger totals',
};
/** What a hold stops, once each, with the two acts every hold stops. */
export const stopsOf = (hold) => [...hold.holds.map((key) => STOPS[key] ?? key), 'Closing the period', 'Issuing LP statements'];

export const metricValue = (metric, value, currency) => (metric.unit === 'minor' ? money(value, currency) : metric.key === 'xirr_bps' ? bpsPercent(value) : multiple(value));

/** D10399 settled the carry rule on 2026-12-15 (cumulative, whole fund). These two terms still await confirmation, so a split stays held. */
export const CARRY_UNCONFIRMED = 'the fund’s hurdle and its treatment of executed events are not confirmed (D10399)';

/** One sentence for a held item: the subject, the amount in its own currency, and what is wrong. */
export function holdSentence(hold, end) {
  const amount = money(hold.amount_minor, hold.currency); const who = hold.subject;
  switch (hold.kind) {
    case 'missing_price': return `${who}: no price at ${day(end)}${amount ? ` · ${amount} at cost, outside NAV` : ''}`;
    case 'unmatched_receipt': return hold.key.includes(':bank:') ? `${amount} on bank line ${who} matches no recorded receipt` : `${amount} recorded from ${who ?? 'an LP'} matches no bank line`;
    case 'custody_difference': return `${who}: the recorded shares and the custodian’s count differ by ${units(hold.units)}`;
    case 'custody_unrecorded': return `${who}: a share count is not recorded on one side`;
    case 'unknown_reserve': return who ? `Follow-on reserve for ${who}: amount not recorded` : 'No reserve is recorded, and no reserve of zero either';
    case 'rule_not_approved': return `Carry split of ${amount} · ${CARRY_UNCONFIRMED}`;
    case 'no_independent': return `${METRIC_LABELS[who] ?? who}: no independent figure is recorded to compare`;
    case 'difference': return `${who}: the two figures differ by ${amount}`;
    case 'not_recorded': return `${who}: the platform has no figure for this period`;
    case 'currency_mixed': return `${who}: recorded in another currency than this entity’s, so it is not added`;
    case 'undated_distribution': return `A paid distribution line of ${amount} has no payment date`;
    case 'golden_difference': return `${METRIC_LABELS[who] ?? who} differs from the golden metric`;
    case 'replay_difference': return 'Replaying the events gives a different balance than one already reported';
    default: return who ?? HOLD_LABELS[hold.kind] ?? hold.kind;
  }
}

/** What an item compares, one line per entity, each in its own currency. */
export function itemSentences(item, checklist) {
  return checklist.entities.map((entity) => {
    const line = (key) => entity.lines.find((l) => l.key === key);
    const amount = (key) => money(line(key)?.platform, entity.currency) ?? NOT_RECORDED.toLowerCase();
    const n = (key, one, many) => `${line(key)?.count ?? 0} ${line(key)?.count === 1 ? one : many}`;
    const text = {
      calls: () => `${line('calls_issued')?.count ?? 0} issued ${amount('calls_issued')} · withdrawn ${amount('calls_withdrawn')} · settled ${amount('calls_settled')}`,
      receipts: () => `${n('receipts', 'receipt', 'receipts')} ${amount('receipts')}`,
      holdings: () => `${n('holdings', 'position', 'positions')} at cost ${amount('holdings')}`,
      custody: () => { const held = entity.lines.filter((l) => l.item === 'custody' && l.state === 'held').length; return `${entity.nav.positions - held} of ${entity.nav.positions} share counts agree with the custodian`; },
      prices: () => `${entity.nav.priced} of ${entity.nav.positions} priced · ${money(entity.nav.priced_minor, entity.currency) ?? NOT_RECORDED.toLowerCase()}`,
      fees: () => `Management fee ${amount('fees')}`,
      reserves: () => (line('reserves')?.platform === null ? 'Amount not recorded' : amount('reserves')),
      distributions: () => `${n('distributions', 'distribution', 'distributions')} ${amount('distributions')}`,
      waterfall: () => (line('waterfall')?.count ? 'A carry split is needed' : 'No carry split is needed'),
      ledger: () => `Debits and credits ${amount('ledger')}`,
    }[item];
    return { entity: entity.id, currency: entity.currency, text: text() };
  });
}

/** Why a close or an issue is not open, or null when it is. The Worker refuses on the same terms. */
export function closeBlocked(checklist) {
  const held = checklist.holds.length;
  if (checklist.frozen) return 'This period is issued and frozen.';
  if (held) return `${held} ${held === 1 ? 'item is' : 'items are'} held. A period closes only when every item is matched and the ledger balances in each currency.`;
  if (checklist.close && !checklist.records_changed) return `Closed ${stamp(checklist.close.closed_at)}${checklist.close.closed_by ? ` by ${checklist.close.closed_by}` : ''}.`;
  return null;
}
export function issueBlocked(checklist) {
  if (checklist.frozen) return `Issued ${stamp(checklist.close?.issued_at)}. A later change is a correcting period.`;
  if (checklist.holds.length || !checklist.close) return 'Statements are issued only from a closed period. Each LP then reads its own allocation only.';
  if (checklist.records_changed) return 'The records changed after the period was closed. Close it again first.';
  if (checklist.period.corrects_period_id !== null && !checklist.close.approved_at) return 'An Axal admin who did not prepare this correction has to approve it first.';
  return null;
}
export const STATEMENT_STATES = { provisional: 'Provisional', issued: 'Issued', current: 'Current', superseded: 'Superseded' };
export const TONE = { matched: 'ok', ready: 'ok', issued: 'ok', current: 'ok', held: 'hd', difference: 'hd', no_independent: 'hd', provisional: 'hd', superseded: 'sp', not_needed: 'sp', unavailable: 'sp', draft: 'hd' };
export const HISTORY_LABELS = { closed: 'Closed', approved: 'Approved by the reviewer', issued: 'Issued', draft_saved: 'Correction draft saved', price_recorded: 'Later price recorded' };

/** Pair a corrected statement with the one it replaced: the newest correction first, or null. */
export function versionPair(versions, periodId = null) {
  const revised = versions.find((v) => v.corrects_period_id !== null && (periodId === null || v.period_id === periodId || v.corrects_period_id === periodId));
  const original = revised && versions.find((v) => v.period_id === revised.corrects_period_id && v.statement.fund.id === revised.statement.fund.id);
  return original ? { original, revised } : null;
}
/** The lines of one LP statement that differ in meaning between versions, each with its change. */
export function statementChanges({ original, revised }) {
  const a = original.statement; const b = revised.statement; const cur = b.currency;
  const row = (label, x, y) => ({ label, original: x === null ? 'Held' : money(x, cur), revised: y === null ? 'Held' : money(y, cur), change: x === null || y === null ? 'Held' : signedMoney(y - x, cur) });
  return [
    row(`NAV share at ${day(b.period.end)}`, a.nav_share.cents, b.nav_share.cents), row(`Called to ${day(b.period.end)}`, a.called_cents, b.called_cents),
    row(`Distributed to ${day(b.period.end)}`, a.distributed_cents, b.distributed_cents),
  ];
}
