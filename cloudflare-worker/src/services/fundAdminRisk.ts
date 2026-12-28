/**
 * D10720 (#10720) — `GET /api/fund-admin/funds/:id/risk`: the five risk views of one administered fund (ADPW-29), read
 * from the Fund admin records that exist. It writes nothing but its own audit row.
 *
 * EVERY VIEW SAYS WHAT IT RESTS ON. A view or an item with no record is `not_recorded` with its reason, a store that
 * failed is `unreadable`, and neither is ever an empty list or a zero (D5129). `gaps` names the parts of a view that no
 * record covers, so a view that has some records never reads as the whole answer.
 *
 * A LINKED DEAL IS ASKED FOR, NOT ASSUMED. A position recorded from a closing links to that closing's deal. When the
 * deal is held in private preparation (D5454) the item says `withheld` and carries no deal, project or company.
 */
import type { Env, User } from '../types';
import { auditRead } from './mercury/access';
import { isAdministered } from './fundReportBuild';
import { readFundCalls } from './fundCallLedger';
import { readFundPositions } from './fundPositionsHistory';
import { dealHiddenFrom } from './dealPreparation';

export const RISK_VIEWS = ['exposures', 'liquidity', 'leverage', 'valuation', 'conflicts'] as const;
export type RiskViewKey = typeof RISK_VIEWS[number];
export type RiskState = 'value' | 'not_recorded' | 'unreadable';

type LinkedDeal =
  | { state: 'ok'; deal: { uid: string }; project: { uid: string | null; name: string | null }; issuer: { uid: string; name: string } | null }
  | { state: 'withheld' | 'unreadable' };
type RiskItem = {
  record: { kind: 'portfolio_position' | 'fund_position_valuation' | 'fund_capital_call' | 'capital_call_line'; id: number; uid: string | null };
  label: string | null;
  state: RiskState;
  reason: string | null;
  as_of: string | null;
  figures: Record<string, number | null>;
  follow_up: { owner: string | null; due_on: string | null; href: string } | null;
  linked_deal?: LinkedDeal | null;
  [key: string]: unknown;
};
export type RiskView = { key: RiskViewKey; state: RiskState; reason: string | null; items: RiskItem[]; gaps: Array<{ key: string; reason: string }> };

const UNREADABLE = 'This view’s records could not be read. Try again.';
const NO_POSITION = 'No position is attributed to this fund.';
const NO_CALL = 'No capital call has been issued by this fund.';
const NO_LEVERAGE = 'No facility or covenant record is kept for a fund.';
const NO_CONFLICT = 'No conflict or breach register is kept for a fund.';
const SHARE_NEEDS_MARKS = 'A share of the fund needs a dated valuation on every position.';
const GAP = {
  look_through: { key: 'look_through', reason: 'No record says what an investment vehicle holds, so exposure is shown for direct positions only.' },
  cash_coverage: { key: 'cash_coverage', reason: 'No record of a fund’s cash obligations is kept, so calls are not compared with cash.' },
  review_due: { key: 'review_due', reason: 'A valuation records its date and source, not an uncertainty range or a review date.' },
} as const;

const view = (key: RiskViewKey, items: RiskItem[], none: string, gaps: RiskView['gaps'] = []): RiskView => (
  items.length ? { key, state: 'value', reason: null, items, gaps } : { key, state: 'not_recorded', reason: none, items, gaps }
);

/** One view from its own store: a failure is `unreadable` for that view alone. */
async function readView(key: RiskViewKey, read: () => Promise<RiskView>): Promise<RiskView> {
  try {
    return await read();
  } catch (e) {
    console.warn('[fundAdminRisk] view unreadable', key, (e as Error)?.message);
    return { key, state: 'unreadable', reason: UNREADABLE, items: [], gaps: [] };
  }
}

type DealRow = { position_id: number; deal_id: number; deal_uid: string; project_uid: string | null; project_name: string | null; issuer_uid: string | null; issuer_name: string | null };

/** The deal each position came from, through its closing line, as this read may name it. */
async function linkedDeals(env: Env, fundId: number): Promise<(positionId: number) => LinkedDeal | null> {
  let rows: DealRow[];
  try {
    rows = (await env.DB.prepare(
      `SELECT p.id AS position_id, d.id AS deal_id, d.uid AS deal_uid, pr.uid AS project_uid, pr.name AS project_name,
              co.uid AS issuer_uid, co.company_name AS issuer_name
         FROM portfolio_positions p
         JOIN closing_lines l ON l.uid = p.closing_line_uid
         JOIN closings c ON c.id = l.closing_id
         JOIN deals d ON d.id = c.deal_id
         LEFT JOIN projects pr ON pr.id = d.project_id
         LEFT JOIN company_profiles co ON co.id = pr.company_id
        WHERE p.fund_id = ?`,
    ).bind(fundId).all<DealRow>()).results || [];
  } catch (e) {
    console.warn('[fundAdminRisk] linked deals unreadable', (e as Error)?.message);
    return () => ({ state: 'unreadable' });
  }
  const links = new Map(await Promise.all(rows.map(async (r): Promise<[number, LinkedDeal]> => {
    try {
      if (await dealHiddenFrom(env, Number(r.deal_id), 'transactional')) return [Number(r.position_id), { state: 'withheld' }];
    } catch (e) {
      console.warn('[fundAdminRisk] a deal’s visibility could not be checked', (e as Error)?.message);
      return [Number(r.position_id), { state: 'unreadable' }];
    }
    return [Number(r.position_id), {
      state: 'ok', deal: { uid: r.deal_uid }, project: { uid: r.project_uid, name: r.project_name },
      issuer: r.issuer_uid && r.issuer_name ? { uid: r.issuer_uid, name: r.issuer_name } : null,
    }];
  })));
  return (positionId) => links.get(positionId) ?? null;
}

const positionsHref = (fundId: number) => `/admin/fund-admin/performance?fund=${fundId}`;
const callsHref = (fundId: number) => `/admin/fund-admin/calls?fund=${fundId}`;
/** Named only when nothing it links to is withheld or unchecked: the company would say which deal it is. */
const named = (company: string | null, link: LinkedDeal | null) => (link && link.state !== 'ok' ? null : company);

function liquidity(ledger: Awaited<ReturnType<typeof readFundCalls>>, fundId: number, today: string): RiskView {
  const calls = ledger.calls.filter((c: any) => !c.withdrawn).map((c: any): RiskItem => {
    const due = c.lines.filter((l: any) => l.outstanding_cents > 0).map((l: any) => l.due_date).filter(Boolean).sort()[0] ?? c.due_date ?? null;
    return {
      record: { kind: 'fund_capital_call', id: Number(c.id), uid: c.uid ?? null },
      label: `Capital call ${c.call_number}`, state: 'value', reason: null, as_of: today,
      figures: { called_cents: c.amount_cents, received_cents: c.received_cents, outstanding_cents: c.outstanding_cents, overdue_lines: c.lines.filter((l: any) => l.state === 'overdue').length },
      follow_up: c.outstanding_cents > 0 ? { owner: null, due_on: due, href: callsHref(fundId) } : null,
    };
  });
  // Lines from before calls had a header (D371). Each stands for itself, with no LP named here.
  const lines = ledger.unnumbered.filter((l: any) => l.state !== 'withdrawn').map((l: any): RiskItem => ({
    record: { kind: 'capital_call_line', id: Number(l.id), uid: null },
    label: 'Capital call line', state: 'value', reason: null, as_of: today,
    figures: { called_cents: l.owed_cents, received_cents: l.received_cents, outstanding_cents: l.outstanding_cents, overdue_lines: l.state === 'overdue' ? 1 : 0 },
    follow_up: l.outstanding_cents > 0 ? { owner: null, due_on: l.due_date, href: callsHref(fundId) } : null,
  }));
  const gaps: RiskView['gaps'] = [GAP.cash_coverage];
  if (ledger.truncated) gaps.push({ key: 'truncated', reason: 'This fund has more call lines than one read returns, so a call’s figures can be incomplete.' });
  return view('liquidity', [...calls, ...lines], NO_CALL, gaps);
}

/**
 * The five views, or null when the audit row could not be written, or `fund_not_administered`. The caller has passed
 * `requireFundAdminReader`.
 */
export async function fundAdminRisk(env: Env, user: User, fundId: number, today: string) {
  if (!await isAdministered(env, fundId)) return 'fund_not_administered' as const;
  if (!await auditRead(env, user, 'fund_risk_read', { surface: 'fund_admin.risk', fund_id: fundId })) return null;

  // One read of the positions feeds two views, so they can never disagree.
  const positions = Promise.all([readFundPositions(env, fundId, today), linkedDeals(env, fundId)]);
  positions.catch(() => { /* each view reports it */ });

  const views = await Promise.all([
    readView('exposures', async () => {
      const [{ items, unmarked }, linkOf] = await positions;
      const total = unmarked === 0 ? items.reduce((sum, p) => sum + Number(p.value_cents), 0) : null;
      return view('exposures', items.map((p): RiskItem => {
        const link = linkOf(Number(p.id));
        return {
          record: { kind: 'portfolio_position', id: Number(p.id), uid: p.uid },
          label: named(p.company_name, link), round: p.round_name,
          state: p.marked ? 'value' : 'not_recorded', reason: p.marked ? null : p.unavailable.value_cents ?? null,
          as_of: p.valuation_date,
          figures: { value_cents: p.value_cents, share: total && p.value_cents != null ? p.value_cents / total : null },
          follow_up: { owner: null, due_on: null, href: positionsHref(fundId) },
          linked_deal: link,
        };
      }), NO_POSITION, [GAP.look_through, ...(unmarked ? [{ key: 'share', reason: SHARE_NEEDS_MARKS }] : [])]);
    }),
    readView('liquidity', async () => liquidity(await readFundCalls(env, fundId, today), fundId, today)),
    readView('leverage', async () => view('leverage', [], NO_LEVERAGE)),
    readView('valuation', async () => {
      const [{ items }, linkOf] = await positions;
      return view('valuation', items.map((p): RiskItem => ({
        record: p.marked
          ? { kind: 'fund_position_valuation', id: Number(p.valuation_id), uid: p.valuation_uid }
          : { kind: 'portfolio_position', id: Number(p.id), uid: p.uid },
        label: named(p.company_name, linkOf(Number(p.id))), round: p.round_name,
        state: p.marked ? 'value' : 'not_recorded', reason: p.marked ? null : p.unavailable.value_cents ?? null,
        as_of: p.valuation_date, source: p.source,
        figures: { value_cents: p.value_cents },
        follow_up: { owner: null, due_on: null, href: positionsHref(fundId) },
      })), NO_POSITION, [GAP.review_due]);
    }),
    readView('conflicts', async () => view('conflicts', [], NO_CONFLICT)),
  ]);
  return { fund_id: fundId, as_of: today, views };
}
