/**
 * fund_distributions model layer (D1 helpers).
 * All money columns are integer cents.
 */
import type { Env } from '../types';
import { lpSelfScope, type Actor } from '../services/tenancyScope';

export interface FundDistribution {
  id: number;
  fund_id: number;
  lp_id: number;
  amount_cents: number;
  distribution_type: 'return_of_capital' | 'profit_share' | 'exit_proceeds';
  source_liquidity_event_id: number | null;
  status: 'pending' | 'paid' | 'failed';
  notes: string | null;
  distributed_at: string | null;
  created_at: string;
}

export const Distributions = {
  /** The guarded inserts, for a caller that commits them in its own batch (D10900). */
  insertStatements(env: Env, items: Array<Partial<FundDistribution>>) {
    // One line per (event, fund, LP), safe under a redelivered job and a second
    // job for the same event. D9854 (#9854): this said "OR IGNORE relies on the
    // unique (event, fund, lp) index", but no such index exists (the baseline
    // has only idx_dist_event), so a second job wrote every line again. The
    // guard is the NOT EXISTS below, and the batch is one transaction. A UNIQUE
    // index would need production checked for duplicates first, because a
    // failed migration stops the deploy.
    return items.map(d =>
      env.DB.prepare(
        `INSERT INTO fund_distributions
          (fund_id, lp_id, amount_cents, distribution_type, source_liquidity_event_id, status, notes)
         SELECT ?,?,?,?,?,?,?
          WHERE ?5 IS NULL OR NOT EXISTS (
            SELECT 1 FROM fund_distributions
             WHERE source_liquidity_event_id = ?5 AND fund_id = ?1 AND lp_id = ?2)`
      ).bind(d.fund_id, d.lp_id, d.amount_cents, d.distribution_type,
             d.source_liquidity_event_id ?? null, d.status ?? 'pending', d.notes ?? null)
    );
  },
  async listByFund(env: Env, fundId: number, limit = 100) {
    const r = await env.DB.prepare(
      `SELECT d.*, lp.user_id, COALESCE(u.email, lp.email) AS lp_email, COALESCE(u.name, lp.name) AS lp_name
         FROM fund_distributions d
         JOIN limited_partners lp ON lp.id = d.lp_id
         LEFT JOIN users u ON u.id = lp.user_id
        WHERE d.fund_id = ? ORDER BY d.created_at DESC LIMIT ?`
    ).bind(fundId, limit).all();
    return r.results || [];
  },
  /**
   * Distributions paid to the caller's own LP rows.
   *
   * Actor rather than user id, for the same reason as `LPs.listByUser`: the
   * bare id could only express `lp.user_id = ?`, which silently zeroed the
   * DPI/TVPI numerator for a legacy LP whose row was never backfilled — the
   * portal showed a real commitment returning nothing.
   */
  async listByUser(env: Env, actor: Actor, limit = 100) {
    const scope = lpSelfScope(actor);
    const r = await env.DB.prepare(
      `SELECT d.*, f.name AS fund_name
         FROM fund_distributions d
         JOIN limited_partners lp ON lp.id = d.lp_id
         JOIN vc_funds f ON f.id = d.fund_id
        WHERE ${scope.sql} ORDER BY d.created_at DESC LIMIT ?`
    ).bind(...scope.binds, limit).all();
    return r.results || [];
  },
  /**
   * D10454 (#10454): Σ paid cents per LP row over EVERY paid distribution of the
   * caller's own LP rows, through the same `lpSelfScope` as `listByUser`. The
   * portal's totals, DPI and TVPI read this, never the 200-row history window.
   * Pending rows are left out (D8534). A failed read throws; the caller says the
   * total is not recorded rather than reading an empty map as nothing paid.
   */
  async paidCentsByLp(env: Env, actor: Actor): Promise<Map<number, number>> {
    const scope = lpSelfScope(actor);
    const r = await env.DB.prepare(
      `SELECT d.lp_id AS lp_id, SUM(d.amount_cents) AS cents
         FROM fund_distributions d
         JOIN limited_partners lp ON lp.id = d.lp_id
        WHERE ${scope.sql} AND d.status = 'paid'
        GROUP BY d.lp_id`
    ).bind(...scope.binds).all<{ lp_id: number; cents: number }>();
    if (!r || (r as { success?: boolean }).success === false || !Array.isArray(r.results)) throw new Error('fund_distributions aggregate unreadable');
    return new Map(r.results.map(x => [Number(x.lp_id), Number(x.cents) || 0]));
  },
  /** D10454: Σ paid cents for one LP row, for the GP's LP detail. Throws on a failed read. */
  async paidCentsForLp(env: Env, lpId: number): Promise<number> {
    const r = await env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM fund_distributions WHERE lp_id = ? AND status = 'paid'`
    ).bind(lpId).all<{ cents: number }>();
    if (!r || (r as { success?: boolean }).success === false || !Array.isArray(r.results)) throw new Error('fund_distributions aggregate unreadable');
    return Number(r.results[0]?.cents) || 0;
  },
  async markPaid(env: Env, id: number) {
    return env.DB.prepare(
      `UPDATE fund_distributions SET status='paid', distributed_at=datetime('now')
        WHERE id = ? AND status = 'pending' RETURNING *`
    ).bind(id).first<FundDistribution>();
  },
};
