/**
 * D10647 part 2 (#10647): money in by state, one line per currency. Pure.
 *
 * Reads the lines `commitmentsRead` (D1190, D6076) lists for each investor; it stores and changes none.
 *
 *   indicated   a call's answer, a Soft line or a deal-room commitment still pending: not a commitment yet
 *   signed      Signed, Confirmed or Wired, and anything received: one amount per investor, their strongest line
 *   received    settled bank credits, added across tranches; where the bank shows none, a typed Wired line. Always
 *               counted inside signed, never on top of it
 *   withdrawn   deal-room commitments their investor withdrew. Counted nowhere else
 *
 * An investor is counted once per currency and state. A currency is never added to another or converted (Q4 A).
 */
import type { CommitInvestor, CommitLine } from '../capRelReads';

export type Money = { minor: number; investors: number; amount_not_recorded: number; latest_on: string | null };
export type CurrencyLine = { currency: string; indicated: Money; signed: Money & { from_check_minor: number }; received: Money | null; status_not_recorded: Money; withdrawn: Money | null };
export type WithdrawnRow = { currency: string; minor: number | null; on: string | null };

const FIRM = new Set(['received', 'wired', 'confirmed', 'signed']);
const money = (): Money => ({ minor: 0, investors: 0, amount_not_recorded: 0, latest_on: null });
const put = (m: Money, minor: number | null, on: (string | null)[]) => {
  m.investors += 1;
  if (minor === null) m.amount_not_recorded += 1; else m.minor += minor;
  for (const d of on) if (d && (!m.latest_on || d > m.latest_on)) m.latest_on = d;
};
const strongest = (lines: CommitLine[], rank: string[]) => [...lines].sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || (b.cents ?? -1) - (a.cents ?? -1))[0];

/** The lines that say one investor's money arrived: the bank's credits or, where it shows none, the strongest typed wire. */
const arrived = (lines: CommitLine[]): CommitLine[] => {
  const settled = lines.filter((l) => l.status === 'received'), wired = lines.filter((l) => l.status === 'wired');
  return settled.length ? settled : wired.length ? [strongest(wired, ['wired'])] : [];
};
/** Every line that says money arrived, whatever its currency. */
export const cameIn = (investors: Pick<CommitInvestor, 'lines'>[]): CommitLine[] => investors.flatMap((i) => arrived(i.lines));

/**
 * `bank` is whether settled credits were read for this caller; when they were not, received is null, never 0.
 * `withdrawn` is null when it could not be read.
 */
export function moneyIn(investors: Pick<CommitInvestor, 'lines'>[], withdrawn: WithdrawnRow[] | null, bank: boolean): CurrencyLine[] {
  const by = new Map<string, CurrencyLine>();
  const of = (currency: string) => {
    if (!by.has(currency)) by.set(currency, { currency, indicated: money(), signed: { ...money(), from_check_minor: 0 }, received: bank ? money() : null, status_not_recorded: money(), withdrawn: withdrawn ? money() : null });
    return by.get(currency)!;
  };
  for (const inv of investors) {
    for (const currency of new Set(inv.lines.map((l) => l.currency))) {
      const line = of(currency), lines = inv.lines.filter((l) => l.currency === currency);
      const came = arrived(lines);
      const receivedMinor = came.some((l) => l.cents === null) ? null : came.reduce((n, l) => n + l.cents!, 0);
      if (came.length && line.received) put(line.received, receivedMinor, came.map((l) => l.on));
      const firm = lines.filter((l) => FIRM.has(l.status));
      if (firm.length) {
        const agreed = firm.filter((l) => l.status !== 'received');
        const top = agreed.length ? strongest(agreed, ['signed', 'confirmed', 'wired']) : null;
        // What arrived was agreed, so signed is never below received. With no amount on the commitment, what arrived is all that is known.
        const known = [top?.cents ?? null, receivedMinor].filter((n): n is number => n !== null);
        put(line.signed, known.length ? Math.max(...known) : null, firm.map((l) => l.on));
        if (top && top.cents === null && known.length) line.signed.amount_not_recorded += 1;
        if (top?.amount_basis === 'check' && top.cents !== null) line.signed.from_check_minor += top.cents;
        continue;
      }
      const soft = strongest(lines, ['pending', 'indicated', 'soft', 'not_recorded']);
      put(soft.status === 'not_recorded' ? line.status_not_recorded : line.indicated, soft.cents, [soft.on]);
    }
  }
  for (const w of withdrawn ?? []) put(of(w.currency).withdrawn!, w.minor, [w.on]);
  return [...by.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
