/**
 * D10640 (#10640): the read of a venture's customer opportunities. One record, five separately dated states, each
 * worked out from its own rows and each served only as far as the reader's functions reach. A signed proposal is
 * scope: collected money comes only from payment events less refunds, and recurring revenue only from a recorded
 * renewal decision. A part whose store cannot be read says so and leaves the others standing.
 */
import type { Env, User } from '../types';
import { accessFor, DUTIES, grantsOf, PARTS, team, type Access, type Duty, type Mate, type Venture } from './customerOpportunityAccess';

export const LIST_MAX = 200;
export type Opp = { id: number; uid: string; project_id: number; contact_uid: string | null; account: string; title: string; source_ref: string | null;
  owner_user_id: number | null; next_action: string | null; next_action_on: string | null; buyer_criterion: string | null; qualified_on: string | null;
  renewal_due_on: string | null; closed_on: string | null; closed_reason: string | null; revision: number; updated_at: string };
type Proposal = { id: number; opportunity_id: number; version: number; price_cents: number; currency: string; terms: string; change_note: string | null; state: string; sent_on: string | null; signed_on: string | null };
type Deliverable = { id: number; uid: string; opportunity_id: number; version: number; currency: string; title: string; deliverer_user_id: number | null; due_on: string | null };
type Step = { id: number; deliverable_id: number; opportunity_id: number; step: number; kind: 'sent' | 'accepted' | 'disputed'; reason: string | null; buyer_source: string | null; occurred_on: string; recorded_by: number | null; recorded_at: string };
type Recovery = { id: number; dispute_id: number; opportunity_id: number; action: string; deliverer_user_id: number | null; resend_by: string; support_reason: string; remedy: string; remedy_cents: number | null; recorded_by: number | null; recorded_at: string };
type Invoice = { id: number; uid: string; opportunity_id: number; deliverable_id: number | null; reference: string; label: string; amount_cents: number; currency: string; issued_on: string; due_on: string };
type Money = { id: number; invoice_id: number; opportunity_id: number; kind: 'paid' | 'refunded' | 'voided'; amount_cents: number; recovery_id: number | null; occurred_on: string; recorded_by: number | null; recorded_at: string };
type Renewal = { id: number; opportunity_id: number; step: number; decision: 'renew' | 'not_renewing' | 'decide_later'; reason: string | null; note: string | null; term_months: number | null; amount_cents: number | null; currency: string | null; starts_on: string | null; next_decision_on: string | null; decided_on: string; recorded_by: number | null; recorded_at: string };
type Review = { opportunity_id: number; subject: string; feedback_uid: string | null; opened_at: string };

export const today = () => new Date().toISOString().slice(0, 10);
/** Each store is read once for the whole venture. `null` means it could not be read, never that it is empty. */
const STORES = {
  proposals: 'SELECT x.* FROM customer_opportunity_proposals x JOIN customer_opportunities o ON o.id = x.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.version',
  deliverables: `SELECT x.*, p.version, p.currency FROM customer_opportunity_deliverables x JOIN customer_opportunity_proposals p ON p.id = x.proposal_id
    JOIN customer_opportunities o ON o.id = x.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.id`,
  steps: `SELECT x.*, d.opportunity_id FROM customer_opportunity_acceptance x JOIN customer_opportunity_deliverables d ON d.id = x.deliverable_id
    JOIN customer_opportunities o ON o.id = d.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.deliverable_id, x.step`,
  recoveries: `SELECT x.*, d.opportunity_id FROM customer_opportunity_recoveries x JOIN customer_opportunity_acceptance a ON a.id = x.dispute_id
    JOIN customer_opportunity_deliverables d ON d.id = a.deliverable_id JOIN customer_opportunities o ON o.id = d.opportunity_id
    WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.id`,
  invoices: 'SELECT x.* FROM customer_opportunity_invoices x JOIN customer_opportunities o ON o.id = x.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.issued_on, x.id',
  money: `SELECT x.*, i.opportunity_id FROM customer_opportunity_invoice_events x JOIN customer_opportunity_invoices i ON i.id = x.invoice_id
    JOIN customer_opportunities o ON o.id = i.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.id`,
  renewals: 'SELECT x.* FROM customer_opportunity_renewals x JOIN customer_opportunities o ON o.id = x.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.step',
  reviews: 'SELECT x.* FROM customer_opportunity_reviews x JOIN customer_opportunities o ON o.id = x.opportunity_id WHERE o.project_id = ?1 AND (?2 IS NULL OR o.id = ?2) ORDER BY x.id',
} as const;
type Rows = { proposals: Proposal[] | null; deliverables: Deliverable[] | null; steps: Step[] | null; recoveries: Recovery[] | null; invoices: Invoice[] | null; money: Money[] | null; renewals: Renewal[] | null; reviews: Review[] | null };

async function stores(env: Env, projectId: number, id: number | null): Promise<Rows> {
  const names = Object.keys(STORES) as (keyof typeof STORES)[];
  const read = await Promise.all(names.map((n) => env.DB.prepare(STORES[n]).bind(projectId, id).all().then((r) => r.results ?? [], (e) => {
    console.error('[customer_opportunities] unreadable store:', n, (e as Error)?.name); return null;
  })));
  return Object.fromEntries(names.map((n, i) => [n, read[i]])) as unknown as Rows;
}
/** One opportunity's rows, with an unreadable store still null. */
const only = (rows: Rows, id: number) => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v && (v as { opportunity_id: number }[]).filter((r) => r.opportunity_id === id)])) as unknown as Rows;

export const addMonths = (day: string, months: number): string => {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
};

/** The scope: the signed version, else the newest one. */
export function scopeState(rows: Rows) {
  if (!rows.proposals) return { status: 'unreadable' as const };
  const signed = rows.proposals.find((p) => p.state === 'signed');
  const now = signed ?? rows.proposals.at(-1);
  if (!now) return { status: 'none' as const };
  return { status: now.state, version: now.version, price_cents: now.price_cents, currency: now.currency, on: signed ? now.signed_on : now.sent_on };
}
export type AcceptanceState = 'not_sent' | 'sent' | 'accepted' | 'disputed';
export const acceptanceOf = (steps: Step[]): AcceptanceState => steps.at(-1)?.kind ?? 'not_sent';
function deliverableState(rows: Rows) {
  if (!rows.deliverables || !rows.steps) return { status: 'unreadable' as const };
  const states = rows.deliverables.map((d) => acceptanceOf(rows.steps!.filter((s) => s.deliverable_id === d.id)));
  const n = (s: AcceptanceState) => states.filter((x) => x === s).length;
  const on = rows.steps.map((s) => s.occurred_on).sort().at(-1) ?? null;
  return { status: !states.length ? 'none' as const : n('disputed') ? 'disputed' as const : n('accepted') === states.length ? 'accepted' as const : n('not_sent') === states.length ? 'not_sent' as const : 'partial' as const,
    total: states.length, sent: states.length - n('not_sent'), accepted: n('accepted'), disputed: n('disputed'), on };
}
/** What one invoice stands at. A disputed deliverable holds its invoice: it stays issued and is not counted as late. */
export function invoiceState(invoice: Invoice, events: Money[], disputed: boolean, day: string) {
  const sum = (k: Money['kind']) => events.filter((e) => e.kind === k).reduce((n, e) => n + e.amount_cents, 0);
  const paid = sum('paid'); const refunded = sum('refunded');
  const open = invoice.amount_cents - paid;
  const status = events.some((e) => e.kind === 'voided') ? 'voided' as const : open <= 0 ? 'paid' as const : disputed ? 'held' as const
    : invoice.due_on < day ? 'late' as const : paid > 0 ? 'part_paid' as const : 'open' as const;
  return { status, paid_cents: paid, refunded_cents: refunded, net_cents: paid - refunded, open_cents: status === 'voided' ? 0 : open,
    days_late: status === 'late' ? Math.round((Date.parse(day) - Date.parse(invoice.due_on)) / 86_400_000) : 0 };
}
function invoicesOf(rows: Rows, day: string) {
  if (!rows.invoices || !rows.money || !rows.steps) return null;
  return rows.invoices.map((i) => ({ ...i, ...invoiceState(i, rows.money!.filter((e) => e.invoice_id === i.id),
    i.deliverable_id != null && acceptanceOf(rows.steps!.filter((s) => s.deliverable_id === i.deliverable_id)) === 'disputed', day) }));
}
/** Money is totalled per currency and never across two. */
type Totals = { currency: string; invoiced_cents: number; collected_cents: number; refunded_cents: number; late_cents: number; late: number };
export function moneyTotals(invoices: NonNullable<ReturnType<typeof invoicesOf>>): Totals[] {
  const by = new Map<string, Totals>();
  for (const i of invoices) {
    const t = by.get(i.currency) ?? { currency: i.currency, invoiced_cents: 0, collected_cents: 0, refunded_cents: 0, late_cents: 0, late: 0 };
    if (i.status !== 'voided') t.invoiced_cents += i.amount_cents;
    t.collected_cents += i.net_cents; t.refunded_cents += i.refunded_cents;
    if (i.status === 'late') { t.late_cents += i.open_cents; t.late += 1; }
    by.set(i.currency, t);
  }
  return [...by.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
function collectionState(rows: Rows, day: string) {
  const invoices = invoicesOf(rows, day);
  if (!invoices) return { status: 'unreadable' as const };
  const live = invoices.filter((i) => i.status !== 'voided');
  const has = (s: string) => live.some((i) => i.status === s);
  return { status: !live.length ? 'none' as const : has('late') ? 'late' as const : has('held') ? 'held' as const : live.every((i) => i.status === 'paid') ? 'paid' as const : 'open' as const,
    totals: moneyTotals(invoices), due_on: live.filter((i) => i.status === 'late' || i.status === 'open' || i.status === 'part_paid').map((i) => i.due_on).sort()[0] ?? null };
}
/** The newest decision. Only a renewal whose term covers today is recurring; anything else is a recorded zero. */
export function renewalState(opp: Opp, rows: Rows, day: string) {
  if (!rows.renewals) return { status: 'unreadable' as const };
  const last = rows.renewals.at(-1);
  const due = opp.renewal_due_on;
  if (!last) return { status: due ? 'not_recorded' as const : 'none' as const, due_on: due, on: null, recurring: null };
  const ends = last.decision === 'renew' ? addMonths(last.starts_on!, last.term_months!) : null;
  const running = !!ends && last.starts_on! <= day && day < ends;
  return { status: last.decision, due_on: due, on: last.decided_on, ends_on: ends,
    recurring: running ? { currency: last.currency!, term_cents: last.amount_cents!, term_months: last.term_months!, monthly_cents: Math.round(last.amount_cents! / last.term_months!) } : null };
}
export const stageOf = (opp: Opp, rows: Rows): 'lost' | 'customer' | 'qualified' | 'lead' | 'unreadable' => opp.closed_on ? 'lost'
  : !rows.proposals ? 'unreadable' : rows.proposals.some((p) => p.state === 'signed') ? 'customer' : opp.qualified_on ? 'qualified' : 'lead';

const DENIED = { status: 'denied' as const };
/** The five dated states as far as `access` reaches. A part it does not reach is `denied`: never blank and never zero. */
function states(opp: Opp, rows: Rows, access: Access, day: string) {
  const scope: Record<string, unknown> = access.scope ? { ...scopeState(rows) } : { ...DENIED };
  if (access.scope === 'no_price') { delete scope.price_cents; delete scope.currency; }
  // Finance reads what was signed, not what was offered.
  if ((access.scope === 'signed_price' || access.scope === 'terms_signed_price') && scope.status !== 'signed') { delete scope.price_cents; delete scope.currency; }
  return {
    next_action: access.next_action ? { status: opp.closed_on ? 'closed' : opp.next_action ? 'recorded' : 'not_recorded', text: opp.closed_on ? null : opp.next_action, on: opp.closed_on ? null : opp.next_action_on, buyer_criterion: opp.buyer_criterion, qualified_on: opp.qualified_on } : DENIED,
    scope, deliverables: access.deliverables ? deliverableState(rows) : DENIED,
    collection: access.collection ? collectionState(rows, day) : DENIED,
    renewal: access.renewal ? renewalState(opp, rows, day) : DENIED,
  };
}
export type Viewer = { user: User; venture: Venture; write: boolean; manager: boolean };
/** The functions one person holds here. Someone who may not write keeps their read and loses every edit. */
export function reach(viewer: Viewer, duties: Duty[]): Access {
  const access = accessFor(duties);
  if (!viewer.write) for (const p of PARTS) if (access[p] === 'edit') access[p] = p === 'review' ? null : 'read';
  return access;
}
const name = (mates: Mate[], names: Map<number, string | null>, id: number | null) => id == null ? null : { id, name: names.get(id) ?? null, on_team: mates.some((m) => m.id === id) };
async function namesOf(env: Env, projectId: number): Promise<Map<number, string | null>> {
  const rows = (await env.DB.prepare(`SELECT DISTINCT u.id, u.name FROM users u WHERE u.id IN (
      SELECT owner_user_id FROM customer_opportunities WHERE project_id = ?1
      UNION SELECT g.user_id FROM customer_opportunity_grants g JOIN customer_opportunities o ON o.id = g.opportunity_id WHERE o.project_id = ?1
      UNION SELECT d.deliverer_user_id FROM customer_opportunity_deliverables d JOIN customer_opportunities o ON o.id = d.opportunity_id WHERE o.project_id = ?1)`)
    .bind(projectId).all<{ id: number; name: string | null }>()).results ?? [];
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function listOpportunities(env: Env, viewer: Viewer) {
  const pid = viewer.venture.id; const day = today();
  const [all, rows, mates, imported, names] = await Promise.all([
    env.DB.prepare('SELECT * FROM customer_opportunities WHERE project_id = ? ORDER BY id').bind(pid).all<Opp>().then((r) => r.results ?? []),
    stores(env, pid, null), team(env, pid),
    env.DB.prepare('SELECT file_name, rows_read, rows_new, rows_merged, rows_refused, imported_at FROM customer_opportunity_imports WHERE project_id = ? ORDER BY id DESC LIMIT 1').bind(pid).first(),
    namesOf(env, pid)]);
  const grants = await grantsOf(env, pid, mates);
  const manages = (o: Opp) => viewer.write && (viewer.manager || o.owner_user_id === viewer.user.id);
  const seen = all.map((o) => ({ o, duties: grants.get(o.id)?.get(viewer.user.id) ?? [] })).filter(({ o, duties }) => duties.length || manages(o));
  const items = seen.map(({ o, duties }) => {
    const access = reach(viewer, duties); const mine = only(rows, o.id);
    return { uid: o.uid, account: o.account, title: o.title, stage: stageOf(o, mine), owner: name(mates, names, o.owner_user_id), duties, access, can_grant: manages(o), revision: o.revision, states: states(o, mine, access, day) };
  }).sort((a, b) => key(a).localeCompare(key(b)) || a.account.localeCompare(b.account));
  return { items: items.slice(0, LIST_MAX), total: items.length, not_shared: all.length - seen.length, totals: listTotals(items), last_import: imported ?? null,
    team: mates.map(({ id, name: n }) => ({ id, name: n })), can_add: viewer.write, read_at: new Date().toISOString() };
}
const key = (i: { states: { next_action: object } }) => String((i.states.next_action as { on?: string | null }).on ?? '9999-99-99');

/** The four figures over the list. Each says how many opportunities it covers, and one unreadable part makes it unreadable. */
type Item = { access: Access; states: ReturnType<typeof states> };
function listTotals(items: Item[]) {
  const part = <T,>(pick: (i: Item) => { status?: unknown }, can: (i: Item) => boolean, add: (covered: Item[]) => T) => {
    const covered = items.filter(can);
    return covered.some((i) => pick(i).status === 'unreadable') ? { status: 'unreadable' as const } : { status: 'recorded' as const, covers: covered.length, of: items.length, ...add(covered) };
  };
  const cents = (rows: { currency: string; cents: number }[]) => {
    const by = new Map<string, number>(); for (const r of rows) by.set(r.currency, (by.get(r.currency) ?? 0) + r.cents);
    return [...by].map(([currency, value]) => ({ currency, cents: value })).sort((a, b) => a.currency.localeCompare(b.currency));
  };
  const scope = (i: Item) => i.states.scope as { status?: string; price_cents?: number; currency?: string };
  const money = (i: Item) => (i.states.collection as { totals?: Totals[] }).totals ?? [];
  const seesMoney = (i: Item) => !!i.access.collection;
  return {
    signed_scope: part(scope, (i) => !!i.access.scope && i.access.scope !== 'no_price', (c) => { const signed = c.filter((i) => scope(i).status === 'signed'); return { count: signed.length, amounts: cents(signed.map((i) => ({ currency: scope(i).currency!, cents: scope(i).price_cents! }))) }; }),
    collected: part((i) => i.states.collection, seesMoney, (c) => ({ amounts: cents(c.flatMap(money).map((t) => ({ currency: t.currency, cents: t.collected_cents }))) })),
    late: part((i) => i.states.collection, seesMoney, (c) => ({ count: c.flatMap(money).reduce((n, t) => n + t.late, 0), amounts: cents(c.flatMap(money).filter((t) => t.late).map((t) => ({ currency: t.currency, cents: t.late_cents }))) })),
    recurring: part((i) => i.states.renewal, (i) => !!i.access.renewal, (c) => ({ amounts: cents(c.flatMap((i) => { const r = (i.states.renewal as { recurring?: { currency: string; monthly_cents: number } | null }).recurring; return r ? [{ currency: r.currency, cents: r.monthly_cents }] : []; })) })),
    renewals_due: part((i) => i.states.renewal, (i) => !!i.access.renewal, (c) => ({ count: c.filter((i) => { const r = i.states.renewal as { status?: string; due_on?: string | null }; return r.status !== 'not_renewing' && !!r.due_on; }).length })),
  };
}

export type Held = { opp: Opp; duties: Duty[]; access: Access; canGrant: boolean };
/** One opportunity for one person now; null when it is not shared with them, so its existence is not told. */
export async function holdOpportunity(env: Env, viewer: Viewer, uid: string): Promise<Held | null> {
  const opp = await env.DB.prepare('SELECT * FROM customer_opportunities WHERE uid = ? AND project_id = ?').bind(uid, viewer.venture.id).first<Opp>();
  if (!opp) return null;
  const mates = await team(env, viewer.venture.id);
  const duties = (await grantsOf(env, viewer.venture.id, mates)).get(opp.id)?.get(viewer.user.id) ?? [];
  const canGrant = viewer.write && (viewer.manager || opp.owner_user_id === viewer.user.id);
  return duties.length || canGrant ? { opp, duties, access: reach(viewer, duties), canGrant } : null;
}

export async function opportunityDetail(env: Env, viewer: Viewer, held: Held) {
  const { opp, access } = held; const pid = viewer.venture.id; const day = today();
  const [rows, mates, names] = await Promise.all([stores(env, pid, opp.id), team(env, pid), namesOf(env, pid)]);
  const grants = (await grantsOf(env, pid, mates)).get(opp.id) ?? new Map<number, Duty[]>();
  const who = (id: number | null) => name(mates, names, id);
  const price = access.scope === 'read' || access.scope === 'edit';
  const proposals = !access.scope || !rows.proposals ? null : rows.proposals.filter((p) => access.scope !== 'signed_price' || p.state === 'signed').map((p) => ({
    version: p.version, state: p.state, sent_on: p.sent_on, signed_on: p.signed_on,
    ...(access.scope === 'signed_price' ? {} : { terms: p.terms }),
    ...((access.scope === 'signed_price' || access.scope === 'terms_signed_price') && p.state === 'signed' ? { price_cents: p.price_cents, currency: p.currency } : {}),
    ...(price ? { price_cents: p.price_cents, currency: p.currency, change_note: p.change_note } : {}) }));
  const titles = new Map((rows.deliverables ?? []).map((d) => [d.id, d]));
  const deliverables = !access.deliverables || !rows.deliverables || !rows.steps ? null : rows.deliverables.map((d) => {
    const steps = rows.steps!.filter((s) => s.deliverable_id === d.id); const last = steps.at(-1);
    const base = { uid: d.uid, title: d.title, acceptance: acceptanceOf(steps), on: last?.occurred_on ?? null };
    if (access.deliverables === 'acceptance') return base;
    return { ...base, version: d.version, currency: d.currency, deliverer: who(d.deliverer_user_id), due_on: d.due_on, step: last?.step ?? 0,
      history: steps.map((s) => ({ kind: s.kind, on: s.occurred_on, reason: s.reason, buyer_source: s.buyer_source, recorded_at: s.recorded_at })) };
  });
  const disputes = new Map((rows.steps ?? []).map((s) => [s.id, s]));
  const recoveries = !access.recovery || !rows.recoveries || !rows.steps || !rows.deliverables ? null : rows.recoveries
    .filter((r) => access.recovery !== 'refund_line' || r.remedy === 'refund').map((r) => {
      const d = titles.get(disputes.get(r.dispute_id)?.deliverable_id ?? 0);
      const base = { id: r.id, deliverable_uid: d?.uid ?? null, deliverable: d?.title ?? null, remedy: r.remedy, remedy_cents: r.remedy_cents, remedy_currency: r.remedy === 'none' ? null : d?.currency ?? null };
      return access.recovery === 'refund_line' ? base : { ...base, action: r.action, deliverer: who(r.deliverer_user_id), resend_by: r.resend_by, support_reason: r.support_reason, recorded_at: r.recorded_at };
    });
  const full = access.collection === 'edit' || access.collection === 'read' ? invoicesOf(rows, day) : null;
  const invoices = full?.map((i) => ({ uid: i.uid, reference: i.reference, label: i.label, amount_cents: i.amount_cents, currency: i.currency, issued_on: i.issued_on, due_on: i.due_on,
    deliverable_uid: titles.get(i.deliverable_id ?? 0)?.uid ?? null, status: i.status, open_cents: i.open_cents, net_cents: i.net_cents, days_late: i.days_late,
    events: rows.money!.filter((e) => e.invoice_id === i.id).map((e) => ({ id: e.id, kind: e.kind, amount_cents: e.amount_cents, on: e.occurred_on, recovery_id: e.recovery_id })) })) ?? null;
  const decisions = !access.renewal || !rows.renewals ? null : rows.renewals.map((r) => ({ step: r.step, decision: r.decision, reason: r.reason, note: r.note, term_months: r.term_months, amount_cents: r.amount_cents, currency: r.currency, starts_on: r.starts_on, next_decision_on: r.next_decision_on, decided_on: r.decided_on, recorded_at: r.recorded_at }));
  // `parts` says why a list below is null: not this person's to read, or a store that could not be read.
  const why = (allowed: unknown, value: unknown) => !allowed ? 'denied' : value ? 'read' : 'unreadable';
  return {
    uid: opp.uid, account: opp.account, title: opp.title, contact_uid: opp.contact_uid, stage: stageOf(opp, rows), owner: who(opp.owner_user_id), revision: opp.revision,
    closed_on: opp.closed_on, closed_reason: access.renewal ? opp.closed_reason : null, duties: held.duties, access, can_grant: held.canGrant,
    states: states(opp, rows, access, day), proposals, deliverables, recoveries, invoices, decisions,
    reviews: access.review && rows.reviews ? rows.reviews.map((r) => ({ subject: r.subject, feedback_uid: r.feedback_uid, opened_at: r.opened_at })) : null,
    parts: { proposals: why(access.scope, proposals), deliverables: why(access.deliverables, deliverables), recoveries: why(access.recovery, recoveries),
      invoices: why(access.collection === 'edit' || access.collection === 'read', invoices), decisions: why(access.renewal, decisions), reviews: why(access.review, rows.reviews) },
    grants: held.canGrant ? mates.map((m) => ({ id: m.id, name: m.name, duties: DUTIES.filter((d) => grants.get(m.id)?.includes(d)) })) : null,
    team: mates.map(({ id, name: n }) => ({ id, name: n })), read_at: new Date().toISOString(),
  };
}
