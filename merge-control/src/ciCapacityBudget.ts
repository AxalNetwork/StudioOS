/** #10267: one alarm's GitHub call budget, split so the tick cannot spend what publication needs. */
import type { CapacityApi } from './ciCapacityGithub.ts';

/** The message `capacityGithubClient` throws when its per-alarm call count or deadline is spent. */
export const CAPACITY_API_BUDGET = 'capacity_api_budget';
/** Calls one alarm's client allows (`ciCapacityGithub.ts`: 100 calls and 60 s). */
export const CAPACITY_ALARM_CALLS = 100;
/**
 * Calls kept for publication. One turn publishes at most four records, and one record costs at most nine calls:
 * the parent run (3) and its jobs (up to 3 pages) for a full-suite success, then, for a record whose earlier create
 * is unconfirmed, the check-run lookup (1), the create (1) and the update (1). D10267-p2: eight undercounted that
 * last case, so a fourth such record ran out of calls inside `publish()`.
 */
export const CAPACITY_PUBLICATION_RESERVE = 4 * 9;

/** A budget stop is raised before the call is sent, so it never leaves a remote effect in doubt. */
export const budgetSpent = (error: unknown): boolean => error instanceof Error && error.message === CAPACITY_API_BUDGET;

export type CapacityBudgetLane = 'tick' | 'publish';

/**
 * Counts every call of one alarm. The tick may use the budget less the publication reserve; publication may use
 * whatever is left, its reserve included. Neither lane ever lets the alarm pass the total, and the underlying client
 * keeps its own cap and deadline as well.
 */
export class CapacityCallBudget {
  readonly total: number;
  readonly reserve: number;
  tickCalls = 0;
  publishCalls = 0;
  constructor(total = CAPACITY_ALARM_CALLS, reserve = CAPACITY_PUBLICATION_RESERVE) {
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(reserve) || total < 1 || reserve < 0 || reserve >= total) {
      throw new Error('capacity_budget_invalid');
    }
    this.total = total; this.reserve = reserve;
  }
  get used(): number { return this.tickCalls + this.publishCalls; }
  get tickLeft(): number { return Math.max(0, Math.min(this.total - this.reserve - this.tickCalls, this.total - this.used)); }
  get publishLeft(): number { return Math.max(0, this.total - this.used); }
  /** Takes one call for a lane, or throws `capacity_api_budget` before anything is sent. */
  take(lane: CapacityBudgetLane): void {
    if ((lane === 'tick' ? this.tickLeft : this.publishLeft) <= 0) throw new Error(CAPACITY_API_BUDGET);
    if (lane === 'tick') this.tickCalls++; else this.publishCalls++;
  }
  lane(api: CapacityApi, lane: CapacityBudgetLane): CapacityApi {
    return async (method, path, body) => { this.take(lane); return api(method, path, body); };
  }
}
