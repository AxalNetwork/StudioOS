/**
 * D10640 part 2 (#10640) — an opportunity's proposal versions, its deliverables, and whether the buyer accepted each
 * one. A signed proposal is scope: nothing here counts it as cash or recurring revenue. Nothing here sends a message.
 */
import type { Env, User } from '../types';
import { calendarDay } from './growKpis';
import { cents, channelOwner, oneOf, Refused } from './growWriters';
import { logCycleWriteStatement } from './cycleActivity';

type Body = Record<string, unknown>;
const DELIVERABLES_MAX = 50;
const newUid = () => crypto.randomUUID().replace(/-/g, '');
const isUnique = (e: unknown) => String((e as Error).message).toLowerCase().includes('unique');
const personName = (v: unknown) => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);
export const logOpportunity = (env: Env, pid: number, user: User, uid: string, action: string, summary: string) =>
  logCycleWriteStatement(env, { projectId: pid, userId: user.id, cycle: 'grow', module: 'product-improvement', entityId: uid, action, summary });

export function words(v: unknown, max: number, field: string, name: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Refused(400, `${name} is needed`, field);
  if (v.trim().length > max) throw new Refused(400, `${name} is at most ${max} characters`, field);
  return v.trim();
}
/** A day something happened: a real date, not after today anywhere in the world, and not before what it follows. */
export function happened(v: unknown, field: string, now: Date, after: string | null, follows: string): string {
  const d = calendarDay(v);
  if (!d) throw new Refused(400, 'Give a real date, written YYYY-MM-DD', field);
  if (d > new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10)) throw new Refused(400, 'This records something that happened, so the date cannot be in the future', field);
  if (after && d < after) throw new Refused(400, `The date cannot be before ${follows} (${after})`, field);
  return d;
}
const changed = (what: string) => new Refused(409, `Someone changed this ${what} after you opened it. Nothing was saved. Reload to see the current one.`, 'revision', { code: `${what}_changed` });

/** The person who delivers: a member of the venture, as an owner is, refused under this form's own field. */
async function deliverer(env: Env, pid: number, v: unknown): Promise<number | null> {
  try { return await channelOwner(env, pid, v); } catch (e) {
    if (e instanceof Refused) throw new Refused(e.status, e.sentence, 'delivers_user_id');
    throw e;
  }
}

export async function opportunityId(env: Env, pid: number, uid: string): Promise<number> {
  const row = await env.DB.prepare('SELECT id FROM grow_opportunities WHERE uid = ? AND project_id = ?').bind(uid, pid).first<{ id: number }>();
  if (!row) throw new Refused(404, 'No such opportunity');
  return row.id;
}

// ── Proposals ───────────────────────────────────────────────────────────────

type Proposal = { id: number; uid: string; version: number; price_cents: number; currency: string; scope: string; sent_on: string; state: 'sent' | 'signed' | 'superseded' | 'withdrawn'; signed_on: string | null; closed_on: string | null };

/** Records a version that was sent. It replaces an unsigned one at once; a signed one stands until the new one is signed. */
export async function addProposal(env: Env, pid: number, user: User, uid: string, b: Body, now = new Date()): Promise<{ uid: string; version: number }> {
  const opp = await opportunityId(env, pid, uid);
  const scope = words(b.scope, 1000, 'scope', 'What this version covers');
  if (b.price_cents == null) throw new Refused(400, 'Give the price in cents, 0 if it is free', 'price_cents');
  const price = cents(b.price_cents, 'price_cents');
  const currency = String(b.currency ?? '').trim().toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) throw new Refused(400, 'Give a three-letter currency code', 'currency');
  const last = await env.DB.prepare('SELECT version, sent_on FROM grow_opportunity_proposals WHERE opportunity_id = ? ORDER BY version DESC LIMIT 1').bind(opp).first<{ version: number; sent_on: string }>();
  if (b.after_version !== (last?.version ?? 0)) throw changed('proposal');
  const sent = happened(b.sent_on, 'sent_on', now, last?.sent_on ?? null, 'the last version was sent');
  const id = newUid(); const version = (last?.version ?? 0) + 1;
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO grow_opportunity_proposals (uid, opportunity_id, version, price_cents, currency, scope, sent_on, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, opp, version, price, currency, scope, sent, user.id, now.toISOString()),
      env.DB.prepare("UPDATE grow_opportunity_proposals SET state = 'superseded', closed_on = ? WHERE opportunity_id = ? AND version < ? AND state = 'sent'").bind(sent, opp, version),
      logOpportunity(env, pid, user, uid, 'grow_opportunity_proposal_sent', `Proposal version ${version} recorded as sent`),
    ]);
  } catch (e) { if (isUnique(e)) throw changed('proposal'); throw e; }
  return { uid: id, version };
}

/** Signs or withdraws a version that is still waiting. Signing replaces the signed one before it. */
export async function decideProposal(env: Env, pid: number, user: User, uid: string, proposalUid: string, b: Body, now = new Date()): Promise<{ uid: string; state: string }> {
  const opp = await opportunityId(env, pid, uid);
  const state = oneOf(b.state, ['signed', 'withdrawn'] as const, 'state', true)!;
  const p = await env.DB.prepare('SELECT id, version, sent_on, state FROM grow_opportunity_proposals WHERE uid = ? AND opportunity_id = ?').bind(proposalUid, opp).first<Proposal>();
  if (!p) throw new Refused(404, 'No such proposal');
  if (p.state !== 'sent') throw new Refused(409, `Version ${p.version} is already ${p.state}`, 'state', { code: 'proposal_settled' });
  const on = happened(b.on, 'on', now, p.sent_on, 'it was sent');
  const results = await env.DB.batch([
    ...(state === 'signed' ? [env.DB.prepare(`UPDATE grow_opportunity_proposals SET state = 'superseded', closed_on = ? WHERE opportunity_id = ? AND state = 'signed'
      AND EXISTS (SELECT 1 FROM grow_opportunity_proposals n WHERE n.id = ? AND n.state = 'sent')`).bind(on, opp, p.id)] : []),
    env.DB.prepare("UPDATE grow_opportunity_proposals SET state = ?, signed_on = ?, closed_on = ? WHERE id = ? AND state = 'sent'")
      .bind(state, state === 'signed' ? on : null, state === 'signed' ? null : on, p.id),
  ]);
  if (results.at(-1)!.meta.changes !== 1) throw changed('proposal');
  await env.DB.batch([logOpportunity(env, pid, user, uid, `grow_opportunity_proposal_${state}`, `Proposal version ${p.version} recorded as ${state}`)]);
  return { uid: proposalUid, state };
}

// ── Deliverables ────────────────────────────────────────────────────────────

type Deliverable = { id: number; uid: string; title: string; delivers_user_id: number | null; due_on: string | null; state: 'not_sent' | 'sent' | 'accepted' | 'disputed'; state_on: string | null; recovery: 0 | 1; revision: number };
type Change = { kind: 'changed' | 'sent' | 'accepted' | 'disputed' | 'recovery'; on: string | null; reason: string | null; details: Record<string, unknown>; next: Partial<Deliverable> };

const dueOf = (v: unknown, field: string): string | null => {
  if (v == null || v === '') return null;
  const d = calendarDay(v);
  if (!d) throw new Refused(400, 'Give a real date, written YYYY-MM-DD', field);
  return d;
};

export async function addDeliverable(env: Env, pid: number, user: User, uid: string, b: Body, now = new Date()): Promise<{ uid: string; revision: number }> {
  const opp = await opportunityId(env, pid, uid);
  const title = words(b.title, 200, 'title', 'A deliverable’s title');
  const delivers = await deliverer(env, pid, b.delivers_user_id);
  const due = dueOf(b.due_on, 'due_on');
  const signed = await env.DB.prepare("SELECT id FROM grow_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'").bind(opp).first<{ id: number }>();
  if (!signed) throw new Refused(409, 'Record a signed proposal first. A deliverable comes from what was signed.', null, { code: 'nothing_signed' });
  const id = newUid();
  const [made] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO grow_opportunity_deliverables (uid, opportunity_id, proposal_id, title, delivers_user_id, due_on, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM grow_opportunity_deliverables WHERE opportunity_id = ?) < ?`)
      .bind(id, opp, signed.id, title, delivers, due, now.toISOString(), now.toISOString(), opp, DELIVERABLES_MAX),
    env.DB.prepare("INSERT INTO grow_opportunity_delivery_events (deliverable_id, revision, kind, details_json, by_user_id, at) SELECT id, 1, 'added', ?, ?, ? FROM grow_opportunity_deliverables WHERE uid = ?")
      .bind(JSON.stringify({ title, delivers_user_id: delivers, due_on: due }), user.id, now.toISOString(), id),
  ]);
  if (made.meta.changes !== 1) throw new Refused(409, `An opportunity holds at most ${DELIVERABLES_MAX} deliverables`, null, { code: 'too_many' });
  await env.DB.batch([logOpportunity(env, pid, user, uid, 'grow_opportunity_deliverable_added', 'Deliverable added')]);
  return { uid: id, revision: 1 };
}

/** The one place a deliverable moves. Each move says what it needs, and why it cannot happen yet. */
async function moveOf(env: Env, pid: number, d: Deliverable, b: Body, now: Date): Promise<Change> {
  const kind = oneOf(b.kind, ['changed', 'sent', 'accepted', 'disputed', 'recovery'] as const, 'kind', true)!;
  const cannot = (sentence: string) => new Refused(409, sentence, 'kind', { code: 'not_yet' });
  if (d.state === 'accepted') throw cannot('The buyer accepted this. It cannot change after that.');
  if (kind === 'changed') {
    const next: Partial<Deliverable> = {};
    if (b.title !== undefined) {
      next.title = words(b.title, 200, 'title', 'A deliverable’s title');
      if (d.state !== 'not_sent' && next.title !== d.title) throw cannot('It was sent under this title, so the title stays.');
    }
    if (b.delivers_user_id !== undefined) next.delivers_user_id = await deliverer(env, pid, b.delivers_user_id);
    if (b.due_on !== undefined) next.due_on = dueOf(b.due_on, 'due_on');
    return { kind, on: null, reason: null, details: next, next };
  }
  if (kind === 'sent') {
    if (d.state === 'sent') throw cannot('This was already sent. Record what the buyer said.');
    if (d.state === 'disputed' && !d.recovery) throw cannot('Record how you will put the dispute right before sending it again.');
    const on = happened(b.on, 'on', now, d.state_on, 'the dispute');
    return { kind, on, reason: null, details: {}, next: { state: 'sent', state_on: on, recovery: 0 } };
  }
  if (kind === 'recovery') {
    if (d.state !== 'disputed') throw cannot('There is no dispute to put right.');
    const action = words(b.action, 1000, 'action', 'What you will do');
    const delivers = await deliverer(env, pid, b.delivers_user_id);
    if (delivers == null) throw new Refused(400, 'Say who delivers it', 'delivers_user_id');
    const resend = dueOf(b.resend_by, 'resend_by');
    if (!resend) throw new Refused(400, 'Say when it will be sent again', 'resend_by');
    return { kind, on: null, reason: words(b.support_reason, 1000, 'support_reason', 'The support problem’s reason'),
      details: { action, delivers_user_id: delivers, resend_by: resend }, next: { delivers_user_id: delivers, due_on: resend, recovery: 1 } };
  }
  // Accepted or disputed: only the buyer's answer to something that was sent.
  if (d.state === 'not_sent') throw cannot('This was not sent yet, so the buyer has nothing to answer.');
  if (d.state === 'disputed') throw cannot('Only the buyer’s answer after it is sent again can settle the dispute. A recovery plan cannot.');
  const on = happened(b.on, 'on', now, d.state_on, 'it was sent');
  return { kind, on, reason: kind === 'disputed' ? words(b.reason, 1000, 'reason', 'What the buyer disputes') : null, details: {}, next: { state: kind, state_on: on } };
}

export async function recordDelivery(env: Env, pid: number, user: User, uid: string, deliverableUid: string, b: Body, now = new Date()): Promise<{ uid: string; revision: number; state: string }> {
  const opp = await opportunityId(env, pid, uid);
  const d = await env.DB.prepare('SELECT * FROM grow_opportunity_deliverables WHERE uid = ? AND opportunity_id = ?').bind(deliverableUid, opp).first<Deliverable>();
  if (!d) throw new Refused(404, 'No such deliverable');
  if (!Number.isSafeInteger(b.revision)) throw new Refused(400, 'Send the revision you opened', 'revision');
  if (b.revision !== d.revision) throw changed('deliverable');
  const c = await moveOf(env, pid, d, b, now);
  if (c.kind === 'changed' && Object.entries(c.next).every(([k, v]) => d[k as keyof Deliverable] === v)) return { uid: deliverableUid, revision: d.revision, state: d.state };
  const n = { ...d, ...c.next }; const revision = d.revision + 1;
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO grow_opportunity_delivery_events (deliverable_id, revision, kind, on_date, reason, details_json, by_user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(d.id, revision, c.kind, c.on, c.reason, JSON.stringify(c.details), user.id, now.toISOString()),
      env.DB.prepare('UPDATE grow_opportunity_deliverables SET title = ?, delivers_user_id = ?, due_on = ?, state = ?, state_on = ?, recovery = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?')
        .bind(n.title, n.delivers_user_id, n.due_on, n.state, n.state_on, n.recovery, revision, now.toISOString(), d.id, d.revision),
      logOpportunity(env, pid, user, uid, `grow_opportunity_deliverable_${c.kind}`, `Deliverable: ${c.kind} recorded`),
    ]);
  } catch (e) { if (isUnique(e)) throw changed('deliverable'); throw e; }
  return { uid: deliverableUid, revision, state: n.state };
}

// ── Reads ───────────────────────────────────────────────────────────────────

const PRICE_REASON = 'Prices are shown only to people who can change this venture.';
const priceOf = (p: { price_cents: number; currency: string }, canWrite: boolean) =>
  (canWrite ? { price_cents: p.price_cents, currency: p.currency, price_reason: null } : { price_cents: null, currency: null, price_reason: PRICE_REASON });

type ScopeState = { state: 'none' | 'sent' | 'signed' | 'withdrawn'; version: number | null; on: string | null; waiting_version: number | null; price_cents: number | null; currency: string | null; price_reason: string | null };
type DeliveryState = { state: 'not_started' | 'not_sent' | 'in_progress' | 'disputed' | 'accepted'; total: number; sent: number; accepted: number; disputed: number; on: string | null };

const NO_SCOPE: ScopeState = { state: 'none', version: null, on: null, waiting_version: null, price_cents: null, currency: null, price_reason: null };
const NO_DELIVERY: DeliveryState = { state: 'not_started', total: 0, sent: 0, accepted: 0, disputed: 0, on: null };

/** The scope and deliverables states of each opportunity on a page, in two reads however many there are. */
export async function opportunityStates(env: Env, ids: number[], canWrite: boolean): Promise<Map<number, { scope: ScopeState; deliverables: DeliveryState }>> {
  const out = new Map(ids.map((id) => [id, { scope: NO_SCOPE, deliverables: NO_DELIVERY }]));
  if (!ids.length) return out;
  const list = JSON.stringify(ids);
  const [proposals, deliverables] = await Promise.all([
    env.DB.prepare(`SELECT opportunity_id, version, price_cents, currency, sent_on, state, signed_on, closed_on FROM grow_opportunity_proposals
      WHERE opportunity_id IN (SELECT value FROM json_each(?)) AND state <> 'superseded' ORDER BY opportunity_id, version`).bind(list).all<Proposal & { opportunity_id: number }>(),
    env.DB.prepare(`SELECT opportunity_id, COUNT(*) AS total, SUM(state <> 'not_sent') AS sent, SUM(state = 'accepted') AS accepted, SUM(state = 'disputed') AS disputed, MAX(state_on) AS on_date
      FROM grow_opportunity_deliverables WHERE opportunity_id IN (SELECT value FROM json_each(?)) GROUP BY opportunity_id`).bind(list)
      .all<{ opportunity_id: number; total: number; sent: number; accepted: number; disputed: number; on_date: string | null }>(),
  ]);
  for (const p of proposals.results ?? []) {
    const at = out.get(p.opportunity_id)!;
    // Oldest first: a signed version stands while a later one waits, and a withdrawn one shows only when it is the last word.
    if (at.scope.state === 'signed') { if (p.state === 'sent') at.scope = { ...at.scope, waiting_version: p.version }; continue; }
    at.scope = { state: p.state as ScopeState['state'], version: p.version, on: p.signed_on ?? p.closed_on ?? p.sent_on, waiting_version: null, ...priceOf(p, canWrite) };
  }
  for (const d of deliverables.results ?? []) {
    const state = d.disputed ? 'disputed' : d.accepted === d.total ? 'accepted' : d.sent ? 'in_progress' : 'not_sent';
    out.get(d.opportunity_id)!.deliverables = { state, total: d.total, sent: d.sent, accepted: d.accepted, disputed: d.disputed, on: d.on_date };
  }
  return out;
}

/** Every version and deliverable of one opportunity, each deliverable with its own history. */
export async function opportunityWork(env: Env, id: number, canWrite: boolean) {
  const [proposals, deliverables, events] = await Promise.all([
    env.DB.prepare('SELECT * FROM grow_opportunity_proposals WHERE opportunity_id = ? ORDER BY version').bind(id).all<Proposal>(),
    env.DB.prepare(`SELECT d.*, p.version, u.name AS delivers_name FROM grow_opportunity_deliverables d JOIN grow_opportunity_proposals p ON p.id = d.proposal_id
      LEFT JOIN users u ON u.id = d.delivers_user_id WHERE d.opportunity_id = ? ORDER BY d.id`).bind(id).all<Deliverable & { version: number; delivers_name: string | null }>(),
    env.DB.prepare(`SELECT e.deliverable_id, e.revision, e.kind, e.on_date, e.reason, e.details_json, e.at, u.name AS by_name FROM grow_opportunity_delivery_events e
      JOIN grow_opportunity_deliverables d ON d.id = e.deliverable_id LEFT JOIN users u ON u.id = e.by_user_id WHERE d.opportunity_id = ? ORDER BY e.deliverable_id, e.revision`)
      .bind(id).all<{ deliverable_id: number; revision: number; kind: string; on_date: string | null; reason: string | null; details_json: string; at: string; by_name: string | null }>(),
  ]);
  return {
    proposals: (proposals.results ?? []).map((p) => ({ uid: p.uid, version: p.version, scope: p.scope, sent_on: p.sent_on, state: p.state, signed_on: p.signed_on, closed_on: p.closed_on, ...priceOf(p, canWrite) })),
    deliverables: (deliverables.results ?? []).map((d) => ({
      uid: d.uid, title: d.title, from_version: d.version, delivers: d.delivers_user_id == null ? null : { user_id: d.delivers_user_id, name: personName(d.delivers_name) },
      due_on: d.due_on, state: d.state, state_on: d.state_on, recovery_recorded: d.recovery === 1, revision: d.revision,
      history: (events.results ?? []).filter((e) => e.deliverable_id === d.id)
        .map((e) => ({ revision: e.revision, kind: e.kind, on: e.on_date, reason: e.reason, details: JSON.parse(e.details_json), at: e.at, by: personName(e.by_name) })),
    })),
  };
}
