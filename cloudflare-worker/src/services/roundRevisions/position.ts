/**
 * D10647 part 2 (#10647): what one revision's round adds up to, from the stores that already hold each figure. Reads
 * only. Each block carries its own state, so one failed read leaves the others readable and never reads as empty.
 *
 *   uses         the Use of funds plan's Base (D1176), beside the revision's target
 *   cash         unrestricted cash from the runway bridge (D10639), dated, per ledger and currency
 *   commitments  `money.ts` over Capital relationships' commitments (D1190)
 */
import type { Env, User } from '../../types';
import { commitmentsRead, dollarsToCents, type CommitInvestor } from '../capRelReads';
import { entityId, staleBalance } from '../runwayBridge/bridge';
import { readBooks } from '../runwayBridge/store';
import { base, scenario, view, PlanError } from '../useOfFunds/store';
import { SECTION_LABELS } from '../useOfFunds/legacy';
import { cameIn, moneyIn, type WithdrawnRow } from './money';
import type { Terms } from './terms';

export type Scope = { user: User; projectId: number; founderId: number | null; owner: boolean };

const unreadable = (what: string, e: unknown) => {
  console.warn('[roundRevisions] unreadable:', what, (e as Error)?.name || 'error');
  return { state: 'unreadable' as const, reason: `${what} could not be read. Try again.` };
};
export async function block<T extends object>(what: string, read: () => Promise<T>): Promise<T | ReturnType<typeof unreadable>> {
  try { return await read(); } catch (e) { return unreadable(what, e); }
}

export type Uses = {
  state: 'recorded' | 'not_recorded' | 'other_currency'; reason: string | null; currency: string | null; as_of: string | null; horizon_months: number | null;
  lines: { key: string; label: string; minor: number }[]; total_minor: number | null; target_minor: number; difference_minor: number | null;
};
export async function usesOf(env: Env, s: Scope, t: Terms): Promise<Uses> {
  const empty = { currency: null, as_of: null, horizon_months: null, lines: [], total_minor: null, target_minor: t.target_minor, difference_minor: null };
  const scope = { projectId: s.projectId, user: s.user, founderUserId: 0, readOnly: true };
  let plan;
  try { plan = await view(env, scope, await scenario(env, scope, await base(env, scope))); }
  catch (e) {
    if (e instanceof PlanError && e.code === 'plan_not_initialized') return { ...empty, state: 'not_recorded', reason: 'No Use of funds plan has been started, so no planned costs are recorded.' };
    throw e;
  }
  const currency = String(plan.currency).toUpperCase();
  const found = { ...empty, currency, as_of: plan.updated_at ?? null, horizon_months: plan.target_runway_months ?? null };
  const lines: { key: string; label: string; minor: number | null }[] = plan.model.sections.map((x: any) => ({ key: x.key, label: SECTION_LABELS[x.key as keyof typeof SECTION_LABELS], minor: x.allocation.value }));
  if (lines.some((l) => l.minor === null)) return { ...found, state: 'not_recorded', reason: 'The plan’s amount or its split is not complete, so its costs are not recorded.' };
  const total = lines.reduce((n, l) => n + l.minor!, 0);
  const out = { ...found, lines: lines as Uses['lines'], total_minor: total };
  if (currency !== t.currency) return { ...out, state: 'other_currency', reason: `The plan is in ${currency} and the target in ${t.currency}, so they are not compared.` };
  return { ...out, state: 'recorded', reason: null, difference_minor: t.target_minor - total };
}

/** Every investor's lines, read once for the money lines and for what the opening cash may already hold. */
export type Lines = { investors: CommitInvestor[] };
export async function linesOf(env: Env, s: Scope): Promise<Lines> {
  // Settled bank credits are the founder's own connection; a co-founder is told so and reads no received total.
  const read = await commitmentsRead(env, s.projectId, s.owner ? Number(s.user.id) : null);
  if (read.totals.partial) throw new Error('partial');
  return { investors: read.investors };
}

/**
 * Why the round's target cannot be added to a balance of `asOf`: money that has arrived is in the balance already, and
 * in the target too. A wire somebody typed counts whatever its day, which may be the day it was typed.
 */
function alreadyIn(s: Scope, lines: Lines | { state: 'unreadable' }, asOf: string): string | null {
  if (!('investors' in lines)) return 'The receipts could not be read, so whether this balance already holds some of the round is not known. Try again.';
  if (!s.owner) return 'Only the founder reads the bank’s receipts, so whether this balance already holds some of the round is not known here.';
  return cameIn(lines.investors).some((l) => l.status === 'wired' || !l.on || l.on <= asOf)
    ? 'Money recorded as received may already be in this balance, so the whole target is not added to it.' : null;
}

export async function cashOf(env: Env, s: Scope, t: Terms, uses: Awaited<ReturnType<typeof block<Uses>>>, investors: Lines | { state: 'unreadable' }, today: string) {
  const ledgers = (await readBooks(env, { user: s.user, projectId: s.projectId }, today)).map((b) => {
    const last = b.periods.at(-1)!, stale = staleBalance(b, today);
    const state = last.unrestricted_minor !== null ? 'recorded' as const : last.closing.state === 'unreadable' ? 'unreadable' as const : 'not_recorded' as const;
    return { ledger: entityId(b), currency: b.currency, as_of: last.as_of, state, unrestricted_minor: last.unrestricted_minor, restricted_minor: last.restricted_minor, reason: last.closing.reason, stale: stale.stale, imported_at: last.closing.source?.imported_at ?? null };
  });
  const own = ledgers.filter((l) => l.currency === t.currency);
  const none = (state: 'not_recorded' | 'unreadable' | 'several_ledgers', reason: string) => ({ state, reason, ledgers, opening: null, after_plan_minor: null, after_plan_reason: reason });
  if (!own.length) return none('not_recorded', ledgers.length ? `No accounting balance is imported in ${t.currency}. Another currency’s cash is listed and not counted.` : 'No accounting balance is imported.');
  if (own.length > 1) return none('several_ledgers', 'More than one company’s cash is imported in this currency. Each is listed and none is added to another.');
  if (own[0].unrestricted_minor === null) return none(own[0].state === 'unreadable' ? 'unreadable' : 'not_recorded', own[0].reason ?? 'The latest closing balance is not recorded.');
  const cost = uses.state === 'recorded' ? (uses as Uses).total_minor : null;
  const why = uses.state === 'unreadable' ? 'The Use of funds plan could not be read, so what is left after the planned costs is not known.'
    : uses.state === 'other_currency' ? 'The planned costs are in another currency, so they are not taken from it.' : 'The planned costs are not recorded, so none are taken from it.';
  const reason = cost === null ? why : alreadyIn(s, investors, own[0].as_of);
  return {
    state: 'recorded' as const, reason: null, ledgers, opening: own[0],
    after_plan_minor: reason !== null ? null : own[0].unrestricted_minor + t.target_minor - cost!,
    after_plan_reason: reason,
  };
}

// The day comes from the withdrawal's own activity row (routes/deal_workroom.ts); an older one has none.
const WITHDRAWN = `SELECT d.currency, c.amount, (SELECT substr(MAX(a.created_at), 1, 10) FROM activity_logs a
      WHERE a.entity_type = 'deal' AND a.entity_id = CAST(c.deal_id AS TEXT) AND a.action = 'deal_commitment_withdrawn'
        AND CASE WHEN json_valid(a.details) THEN json_extract(a.details, '$.commitment_uid') END = c.uid) AS withdrawn_on
    FROM commitments c JOIN deals d ON d.id = c.deal_id WHERE d.project_id = ? AND c.status = 'withdrawn' ORDER BY c.id LIMIT 2000`;
export async function commitmentsOf(env: Env, s: Scope, read: Lines) {
  const gone = await block('Withdrawn commitments', async () => ({ rows: (await env.DB.prepare(WITHDRAWN).bind(s.projectId).all<{ currency: string | null; amount: number | null; withdrawn_on: string | null }>()).results ?? [] }));
  const withdrawn: WithdrawnRow[] | null = 'rows' in gone ? gone.rows.map((r) => {
    const currency = String(r.currency || 'USD').toUpperCase();
    return { currency, minor: dollarsToCents(r.amount, currency), on: r.withdrawn_on };
  }) : null;
  return {
    state: read.investors.length || withdrawn?.length ? 'recorded' as const : 'not_recorded' as const,
    reason: read.investors.length || withdrawn?.length ? null : 'No indication or commitment is recorded.',
    currencies: moneyIn(read.investors, withdrawn, s.owner),
    covers: 'Every commitment recorded for this venture, whichever round it was made in.',
    received_reason: s.owner ? null : 'Settled receipts are read from the founder’s own bank connection.',
    withdrawn_reason: withdrawn ? null : 'Withdrawn commitments could not be read. Try again.',
  };
}
