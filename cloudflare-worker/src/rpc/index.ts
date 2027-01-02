/**
 * The two RPC entrypoints, as thin as they can be (D.7, D108).
 *
 * WHY THESE CLASSES CONTAIN NO LOGIC. `WorkerEntrypoint` comes from
 * `cloudflare:workers`, which exists only inside the Workers runtime, so this
 * file cannot be imported by a `node --test` process at all. Anything written
 * here would be verifiable only by deploying — for calls that cross the tier
 * boundary, the worst possible place to learn something is wrong. The
 * behaviour lives in `branchOps.ts` and `hqOps.ts`, which are plain modules
 * with real tests; each method below is a delegation and nothing else.
 *
 * WHICH CLASS LIVES WHERE, because the names read backwards until you see it:
 *   - `HqEntrypoint` is exported by a BRANCH and is what HQ calls. It is named
 *     for its caller.
 *   - `BranchEntrypoint` is exported by HQ and is what a branch calls.
 * Both are exported by every deploy, because there is one codebase; each
 * method refuses on the wrong tier (the `requireBranch`/`requireHq` checks in
 * the ops modules), so an entrypoint bound to the wrong script fails loudly
 * instead of answering with the other tier's data.
 *
 * A BINDING DOES NOT IDENTIFY ITS CALLER. That is why every method on
 * `BranchEntrypoint` takes the caller's code as an argument and validates it
 * against `licence_deployments`. See the header of `hqOps.ts` for what that
 * does and does not establish.
 */
import { branchSegmentOverview } from '../services/personaSegmentScopes';
import { recordProgramUsage, type ProgramFigure } from '../services/programUsage';
import type { PromoIssuedReport } from '../services/promoIssuedReport';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { recordForwardedStripeEvent, type SignedEvent } from '../services/billingForward';
import { forwardedSales } from '../services/billingForwardGap';
import { promoCeilingReadback } from '../services/promoCeilingReadback';
import type { Env } from '../types';
import { moveInvitationStates, moveOutState, type MoveOutStateRequest } from './moveChecks';
import type { GameSet } from '../services/gameLibrary';
import {
  branchHealth, branchOverview, branchSearchAccounts, applyLicenceCopy,
  applyPromoCeiling, applyEscalationAnswer, applyTemplateCopy,
  applyBenchmarks, openSupportSession,
  moveAccountOut, inviteAccount, unbindAdmin, emergencySignOut, branchFundsRegistry, branchApprovalAges, branchOpenTickets, branchActivation,
  applyGames, branchGameHoldings, branchInsights, branchPrograms,
  type SupportSessionRequest, type MoveOutRequest, type InviteRequest, type UnbindRequest,
  type EmergencySignOutRequest,
} from './branchOps';
import {
  recordEscalation, licenceForBranch, reportUsage, reportPromoIssued,
  type EscalationInput, type UsageFigure, type AiUsageReport, type EscalationAnswer,
} from './hqOps';
import { loadInsightsForBranch } from '../routes/admin_insights';
import { loadProgramsForBranch } from '../services/programCatalogue';
import { applySegmentSuggestionAnswer, recordSegmentSuggestion } from './segmentSuggestionOps';

/** Exported by a branch Worker; called by HQ over `BRANCH_<CODE>`. */
export class HqEntrypoint extends WorkerEntrypoint<Env> {
  health() { return branchHealth(this.env); }

  overview() { return branchOverview(this.env); }

  searchAccounts(q: string, limit?: number) { return branchSearchAccounts(this.env, q, limit); }

  // D245 — the funds this branch runs, for HQ's Funds registry (H24). A read,
  // so no secret: the rule above for `overview` and `searchAccounts`.
  fundsRegistry() { return branchFundsRegistry(this.env); }

  // D483 — this branch's referral decision ages, for HQ's H15. A read of
  // anonymous durations, so no secret, on the rule above.
  approvalAges() { return branchApprovalAges(this.env); }

  // D485 — the tickets this branch's administrators filed on its host, for
  // HQ · Support. A read, so no secret, on the rule above.
  openTickets() { return branchOpenTickets(this.env); }

  // D486 — this branch's activation funnel by creation week, for HQ's H15.
  // Counts only, so no secret, on the rule above.
  activation() { return branchActivation(this.env); }

  // D893 — Admin › Insights over this branch's own database, for HQ's
  // Super Admin scope: #2660's read over this branch's database. Counts
  // only, so no secret, on the rule above.
  insights(params?: Record<string, string>) { return branchInsights(this.env, params, loadInsightsForBranch); }
  // D4438 — same local segment queries, aggregate-only HQ scope read.
  personaSegmentOverview(now?: number) { return branchSegmentOverview(this.env, now); }


  // D954 — Admin › Programs' catalogue over this branch's own database, for
  // HQ's Super Admin scope. Counts only, so no secret, on the rule above.
  programs(params?: Record<string, string>) { return branchPrograms(this.env, params, loadProgramsForBranch); }

  // D487 — the games this branch holds and their completed runs, for H18.
  // A read, so no secret, on the rule above.
  gameHoldings() { return branchGameHoldings(this.env); }

  applyLicence(record: Record<string, unknown>) { return applyLicenceCopy(this.env, record); }

  // D266 — NO `revenueSummary` HERE. It was declared, and nothing ever called
  // it: HQ learns a branch's figures when the BRANCH reports them
  // (`reportUsage` on the class below), never by asking, so a pull that
  // answered the same streams would be a second road to one fact.
  // `branchRevenueSummary` itself stays in branchOps.ts; the branch's own
  // insights route and its usage report both read it locally.

  applyPromoCeiling(c: { period: string; ceiling_cents: number; currency: string; pushed_at: string }) {
    return applyPromoCeiling(this.env, c);
  }

  promoCeilingReadback() { return promoCeilingReadback(this.env); }

  // D9747 — one Stripe event HQ signed for this branch. The signature is the check; it carries its own secret.
  recordForwardedStripeEvent(msg: SignedEvent) { return recordForwardedStripeEvent(this.env, msg); }

  applyEscalationAnswer(a: EscalationAnswer) { return applyEscalationAnswer(this.env, a); }

  // D1003 — HQ's decision on a segment suggestion this subsidiary's Admin
  // made. HQ-authored, no secret: the rule above for `applyEscalationAnswer`.
  applySegmentSuggestionAnswer(a: Record<string, unknown>) { return applySegmentSuggestionAnswer(this.env, a); }

  // D147 — HQ's master contract library, pushed whole. THE WHOLE LIBRARY AND
  // NOT ONE TEMPLATE, because a library is a set: a per-template push can add
  // and update but can never say "this one is gone", so a template HQ withdrew
  // would stay offerable on every branch forever. F.5 named this
  // `publishTemplate` and the name is kept; what travels is the set.
  //
  // No secret, for the reason the class header gives: this is an HQ-authored
  // push, where "callable by any Worker in the account" costs at most a stale
  // copy of documents HQ wrote.
  publishTemplate(p: { templates: Array<Record<string, unknown>>; pushed_at: string }) {
    return applyTemplateCopy(this.env, p);
  }

  // D487 — HQ's published games, pushed whole, as the template library is:
  // a set, so a game HQ stops publishing is archived on the branch. Same
  // category as `publishTemplate`: HQ-authored, no secret.
  publishGames(p: GameSet) { return applyGames(this.env, p); }

  // D148 — the anonymised platform median. Same category as the two pushes
  // above: HQ-authored, no secret. What travels is a SET of metrics, so a
  // metric HQ withheld below its k-threshold disappears from the branch rather
  // than lingering at its last value.
  applyBenchmarks(p: { rows: Array<Record<string, unknown>>; period: string; pushed_at: string }) {
    return applyBenchmarks(this.env, p);
  }

  // THE ONE METHOD ON THIS CLASS THAT TAKES A SECRET, and the header above says
  // why that is not an inconsistency: everything else here is a read or an
  // HQ-authored push, where "callable by any Worker in the account" costs at
  // most a stale licence copy. This one opens a session as an arbitrary user,
  // so it authenticates its caller (`authenticateHq`) instead of assuming it.
  // The secret is first so a call that forgets it cannot be a call that happens
  // to pass a target id into the secret's place.
  openSupportSession(secret: string, req: SupportSessionRequest) {
    return openSupportSession(this.env, secret, req);
  }

  // D.6 (D121) — the two halves of a cross-branch move. Both take the secret
  // for the same reason `openSupportSession` does: one closes an account and
  // the other creates an invitation to one, so neither can rely on "the
  // account is ours" the way a read or a licence push can.
  moveAccountOut(secret: string, req: MoveOutRequest) {
    return moveAccountOut(this.env, secret, req);
  }

  inviteAccount(secret: string, req: InviteRequest) {
    return inviteAccount(this.env, secret, req);
  }

  // D11265 — what became of a move: the source's side, and the destination's.
  // Reads, and secret first all the same: each names a person's account here.
  moveOutState(secret: string, req: MoveOutStateRequest) {
    return moveOutState(this.env, secret, req);
  }

  moveInvitationStates(secret: string, req: { move_refs: string[] }) {
    return moveInvitationStates(this.env, secret, req);
  }

  // D262 — HQ takes the admin role off an account on this branch, and licence
  // termination takes it off every one. Secret first, for the reason above: it
  // demotes and deactivates accounts, so it authenticates its caller.
  unbindAdmin(secret: string, req: UnbindRequest) {
    return unbindAdmin(this.env, secret, req);
  }

  // D4669 part 2 — HQ signs accounts out on THIS branch, on request (the
  // owner's option B). Secret first, for the reason above: it ends sessions,
  // so it authenticates its caller rather than assuming it.
  emergencySignOut(secret: string, req: EmergencySignOutRequest) {
    return emergencySignOut(this.env, secret, req);
  }
}

/** Exported by HQ; called by a branch over its `HQ` binding. */
export class BranchEntrypoint extends WorkerEntrypoint<Env> {
  escalate(callerCode: string, item: EscalationInput) {
    return recordEscalation(this.env, callerCode, item);
  }

  // D1003 — a subsidiary's Admin suggests a change to a segment, which HQ
  // decides. No secret, on `escalate`'s rule: the code is checked against
  // `licence_deployments`, and a forged call files a suggestion HQ declines.
  segmentSuggestion(callerCode: string, input: Record<string, unknown>) {
    return recordSegmentSuggestion(this.env, callerCode, input);
  }

  // MONEY-ADJACENT SINCE D244: the answer is a licence's fees, revenue share
  // and signatory, so the call carries the branch's own secret as well as its
  // code, verified by `authenticateBranch` before anything is read. The
  // branch's caller is `pullLicenceCopy` in routes/licence.ts.
  licence(callerCode: string, secret: string) {
    return licenceForBranch(this.env, callerCode, secret);
  }

  // MONEY-ADJACENT, so it carries the branch's own secret as well as its
  // code (D.7). See `authenticateBranch` in hqOps.ts for why a code alone is
  // attribution and not authentication. D9748: `ai` is the period's AI billed,
  // cost and margin, filed under the caller's own licence; an older branch
  // sends none.
  reportUsage(callerCode: string, secret: string, period: string, figures: UsageFigure[], ai?: AiUsageReport) {
    return reportUsage(this.env, callerCode, secret, period, figures, ai);
  }

  // D5949: what this branch has issued and spent against its promo ceiling.
  // Money-adjacent, so authenticated like `reportUsage`; a reported copy for
  // HQ's Revenue page, never read by a checkout.
  reportPromoIssued(callerCode: string, secret: string, report: PromoIssuedReport) {
    return reportPromoIssued(this.env, callerCode, secret, report);
  }

  // D1156: authenticated, aggregate-only program figures from this branch.
  reportProgramUsage(callerCode: string, secret: string, period: string, reportedAt: string, figures: ProgramFigure[]) {
    return recordProgramUsage(this.env, callerCode, secret, period, reportedAt, figures);
  }

  // D9747: whether HQ delivered every subscription invoice of a quarter to this branch. Counts, authenticated.
  forwardedSales(callerCode: string, secret: string, start: string, end: string) {
    return forwardedSales(this.env, callerCode, secret, start, end);
  }

  // D266 — NO `promoCeiling` HERE. The ceiling already travels the other way:
  // HQ pushes it after every save (`applyPromoCeiling` above), and a branch
  // holds it in `branch_promo_ceiling`. A pull that answered the same row was
  // declared, never called, and would have been a second copy of one fact.
}

// D5566 part 3 (#5566): the private coding host's broker, bound nowhere.
export { WorkspaceBrokerEntrypoint } from './workspaceBroker';
