/**
 * D6076 (#6076): the one rule for what a committed investor committed.
 *
 * `raise_prospects.amount`, `amount_cents` and `currency` are the indicative CHECK (the owner, #10474 option A). The
 * commitment has its own columns (`commitment_minor`, `commitment_currency`, and `commitment_revision`, which is 0 until
 * a commitment is first saved). Every reader that needs "how much did they commit" asks here:
 *
 *   revision > 0   the saved commitment, and null when it was saved blank: "Amount not recorded", never 0 and never
 *                  the check
 *   revision 0     nobody has recorded a commitment on this row. The figure is the check, as every reader took it
 *                  before D6076, and `basis` says so, so no surface calls it a commitment the founder typed.
 *
 * The second rule keeps a founder's round total where it was; whether those rows should go on counting is an owner
 * question on #6076.
 */
import { exponentOf } from '../../../frontend/src/lib/money.js';

export type CommitmentBasis = 'commitment' | 'check';

export interface CommitmentColumns {
  amount?: number | null; amount_cents?: number | null; currency?: string | null;
  commitment_minor?: number | null; commitment_currency?: string | null; commitment_revision?: number | null;
}

/** The columns `commitmentMajor` reads, for a SELECT with or without a table alias. */
export const commitmentColumns = (alias = ''): string => {
  const a = alias ? `${alias}.` : '';
  return `${a}amount, ${a}commitment_minor, ${a}commitment_currency, ${a}commitment_revision`;
};

/** SQL: the figure that counts, in minor units. */
export const commitmentMinorSql = (alias = ''): string => {
  const a = alias ? `${alias}.` : '';
  return `CASE WHEN ${a}commitment_revision > 0 THEN ${a}commitment_minor ELSE ${a}amount_cents END`;
};

/** SQL: the currency of the figure that counts. */
export const commitmentCurrencySql = (alias = ''): string => {
  const a = alias ? `${alias}.` : '';
  return `CASE WHEN ${a}commitment_revision > 0 THEN COALESCE(${a}commitment_currency, ${a}currency) ELSE ${a}currency END`;
};

export const commitmentBasis = (p: CommitmentColumns): CommitmentBasis => (Number(p.commitment_revision ?? 0) > 0 ? 'commitment' : 'check');

/** True for a saved commitment in another currency than `currency`: listed where it can be, never added in. */
export const inOtherCurrency = (p: CommitmentColumns, currency: string): boolean =>
  commitmentBasis(p) === 'commitment' && p.commitment_minor != null && p.commitment_currency !== currency;

/**
 * The figure that counts in `currency`'s major units, for the readers of the REAL `amount`. The check is returned as it
 * is stored, whatever its currency, as those readers always took it; a saved commitment in another currency is null.
 */
export function commitmentMajor(p: CommitmentColumns, currency: string): number | null {
  if (commitmentBasis(p) === 'check') return p.amount == null ? null : Number(p.amount);
  const exp = exponentOf(currency);
  if (p.commitment_minor == null || exp == null || p.commitment_currency !== currency) return null;
  return Number(p.commitment_minor) / 10 ** exp;
}

/**
 * What a commitment dialog was opened on. A save sends it back and lands only while it still holds, so a status, stage,
 * check or commitment written meanwhile by anyone (Mercury, a call's response, another tab) is never overwritten
 * unseen. `COMMITMENT_TOKEN_SQL` is the same value in SQL, compared inside the UPDATE.
 */
export const commitmentToken = (p: { stage: string; commit_status?: string | null } & CommitmentColumns): string =>
  `${Number(p.commitment_revision ?? 0)}:${p.stage}:${p.commit_status ?? ''}:${p.amount_cents ?? ''}`;
export const COMMITMENT_TOKEN_SQL = "(commitment_revision || ':' || stage || ':' || COALESCE(commit_status, '') || ':' || COALESCE(amount_cents, ''))";
