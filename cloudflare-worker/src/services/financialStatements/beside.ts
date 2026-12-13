/**
 * D5836 part 5 (#5836, Raise v2 RA-42, RA-42 B case 3, RA-45 D): Beside Mercury and Stripe. One ledger total of one
 * exact revision set beside what the founder's own Mercury and Stripe record, through the contract's `sideBySide`:
 * never summed, never converted, and a difference only when currency, period and basis all match.
 *
 * The owner's answers of 2026-12-04 on #5836:
 *   Q1 A  Stripe beside revenue says Not recorded: no store holds Stripe revenue for a period (only MRR snapshots).
 *   Q2 A  Cash total → Mercury cash with its date (`mercury_raise_facts` `runway`), compared only on the same date.
 *         Revenue total → Mercury's bank credits for the same calendar month (`revenue:<YYYY-MM>`), compared only when
 *         the ledger period is that exact month and its basis is Cash. Net income → Not applicable.
 *   Q3 A  Only the founder, and only from their own connections (D840: "only the founder's own data").
 */
import type { Env, User } from '../../types';
import { sideBySide, supportedFigure, type Figure, type Period } from './contract';

type Revision = Parameters<typeof supportedFigure>[0] & { uid: string; report: string };
export type BesideState = 'value' | 'not_recorded' | 'not_applicable' | 'not_connected';
export type BesideRow = {
  source: 'mercury' | 'stripe'; label: string; state: BesideState; amount: string | null; amount_minor: string | null; currency: string | null;
  period: Period | null; comparable: boolean; difference: string | null; difference_minor: string | null; reason: string | null;
};

/** Cents as exact decimal text: 76218018 → "762180.18", -5 → "-0.05". */
export function centsText(minor: string | null): string | null {
  if (minor == null || !/^-?\d+$/.test(minor)) return null;
  const neg = minor.startsWith('-'), digits = (neg ? minor.slice(1) : minor).padStart(3, '0');
  return `${neg ? '-' : ''}${digits.slice(0, -2).replace(/^0+(?=\d)/, '')}.${digits.slice(-2)}`;
}

/** A whole calendar month ("2026-10"), or null for any other window. */
export function calendarMonth(p: Period | null): string | null {
  if (!p || 'as_of' in p) return null;
  const m = /^(\d{4})-(\d{2})-01$/.exec(p.start), e = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.end);
  if (!m || !e || m[1] !== e[1] || m[2] !== e[2]) return null;
  const last = new Date(Date.UTC(+e[1], +e[2], 0)).getUTCDate();
  return +e[3] === last ? `${m[1]}-${m[2]}` : null;
}
const monthPeriod = (month: string): Period => {
  const [y, m] = month.split('-').map(Number);
  return { start: `${month}-01`, end: `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` };
};

const row = (o: Partial<BesideRow> & Pick<BesideRow, 'source' | 'label' | 'state' | 'reason'>): BesideRow => ({
  amount: null, amount_minor: null, currency: null, period: null, comparable: false, difference: null, difference_minor: null, ...o,
});
const NA = (source: BesideRow['source'], label: string, what: string) => row({ source, label, state: 'not_applicable', reason: `${label} records no ${what} figure.` });

/** Compare one recorded other-source figure with the ledger's, by the contract; the basis is checked here. */
function compared(ledger: { label: string; amount_minor: string; currency: string; period: Period }, o: { source: BesideRow['source']; label: string; amount_minor: string; currency: string; period: Period }, basisOk: boolean): BesideRow {
  const [c] = sideBySide(ledger, [o]).others;
  const comparable = c.comparable && basisOk;
  const reason = !c.comparable ? c.reason : basisOk ? null : 'Different basis: the bank records cash, the ledger is not on a cash basis.';
  return row({ source: o.source, label: o.label, state: 'value', amount: centsText(o.amount_minor), amount_minor: o.amount_minor, currency: o.currency, period: o.period,
    comparable, difference_minor: comparable ? c.difference_minor : null, difference: comparable ? centsText(c.difference_minor) : null, reason });
}

/** What the founder's own active Mercury connection records for this venture, by fact key. */
async function mercuryFacts(env: Env, user: User, projectId: number) {
  const conn = await env.DB.prepare("SELECT id FROM integrations WHERE user_id = ? AND provider_key = 'mercury' AND status = 'active' ORDER BY id DESC LIMIT 1")
    .bind(user.id).first<{ id: number }>();
  if (!conn) return null;
  const rows = (await env.DB.prepare(`SELECT fact_key, amount_cents, as_of FROM mercury_raise_facts WHERE integration_id = ? AND project_id = ?
      AND (fact_key = 'runway' OR fact_key LIKE 'revenue:____-__')`).bind(conn.id, projectId).all<{ fact_key: string; amount_cents: number | null; as_of: string }>()).results ?? [];
  return new Map(rows.map(r => [r.fact_key, r]));
}

/**
 * The figure this line is, and the rows beside it. `null` when the line is not one of the revision's own recorded
 * totals: only a total is set beside another source.
 */
export async function besideLine(env: Env, user: User, projectId: number, revision: Revision, sourceKey: string) {
  const figure = (['cash_balance', 'revenue', 'profit'] as Figure[]).find(f => {
    const s = supportedFigure(revision, f);
    return s.state === 'recorded' && s.source_key === sourceKey;
  });
  if (!figure) return null;
  const s = supportedFigure(revision, figure) as Extract<ReturnType<typeof supportedFigure>, { state: 'recorded' }>;
  const ledger = { label: s.label, amount_minor: s.amount_minor, currency: s.currency, period: s.period as Period };
  const facts = await mercuryFacts(env, user, projectId);
  const MERCURY_OFF = (label: string) => row({ source: 'mercury', label, state: 'not_connected', reason: 'Your own Mercury is not connected, or has not read this venture yet.' });
  const rows: BesideRow[] = [];

  if (figure === 'cash_balance') {
    const label = 'Mercury · balance';
    const f = facts?.get('runway');
    if (!facts) rows.push(MERCURY_OFF(label));
    else if (!f || f.amount_cents == null) rows.push(row({ source: 'mercury', label, state: 'not_recorded', reason: 'Mercury has not recorded a cash balance for this venture.' }));
    else rows.push(compared(ledger, { source: 'mercury', label, amount_minor: String(f.amount_cents), currency: 'USD', period: { as_of: String(f.as_of).slice(0, 10) } }, true));
    rows.push(NA('stripe', 'Stripe', 'cash'));
  } else if (figure === 'revenue') {
    const label = 'Mercury · bank credits, cash basis';
    const month = calendarMonth(ledger.period);
    if (!facts) rows.push(MERCURY_OFF(label));
    else if (!month) rows.push(row({ source: 'mercury', label, state: 'not_recorded', reason: 'Different period: Mercury records bank credits by calendar month, and this ledger period is not one month.' }));
    else {
      const f = facts.get(`revenue:${month}`);
      if (!f || f.amount_cents == null) rows.push(row({ source: 'mercury', label, state: 'not_recorded', reason: 'Mercury has not recorded bank credits for this month.' }));
      else rows.push(compared(ledger, { source: 'mercury', label, amount_minor: String(f.amount_cents), currency: 'USD', period: monthPeriod(month) }, revision.basis === 'cash'));
    }
    rows.push(row({ source: 'stripe', label: 'Stripe · revenue', state: 'not_recorded', reason: 'Stripe revenue for a period is not stored; only MRR snapshots are.' }));
  } else {
    rows.push(NA('mercury', 'Mercury', 'net income'), NA('stripe', 'Stripe', 'net income'));
  }
  return { figure, ledger: { ...ledger, amount: s.amount, basis: s.basis }, rows };
}
