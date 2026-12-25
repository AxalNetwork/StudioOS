/**
 * D10640 part 5 (#10640) — who sees and changes each state of one opportunity, by function (COR-20): sales, delivery,
 * support and finance, granted per person. The Worker enforces it. With no grant, a person's access is the venture's.
 */
import type { Env, User } from '../types';
import { channelOwner, Refused } from './growWriters';
import { logOpportunity, opportunityId } from './growOpportunityDelivery';

export const FUNCTIONS = ['sales', 'delivery', 'support', 'finance'] as const;
export type OpportunityFunction = (typeof FUNCTIONS)[number];
/** What a write changes. */
export type Part = 'next_action' | 'scope' | 'deliverables' | 'recovery' | 'collection' | 'renewal' | 'review';
export type Sees = {
  next_action: 'denied' | 'read'; contact: 'denied' | 'read'; price: 'denied' | 'signed' | 'read'; deliverables: 'acceptance' | 'read';
  collection: 'denied' | 'totals' | 'read'; renewal: 'denied' | 'read';
};
/** COR-20, one row per function. `edits` is what it changes; the rest is what it sees. */
const MATRIX: Record<OpportunityFunction, Sees & { edits: Part[] }> = {
  sales: { edits: ['next_action', 'scope', 'renewal', 'review'], next_action: 'read', contact: 'read', price: 'read', deliverables: 'read', collection: 'totals', renewal: 'read' },
  delivery: { edits: ['deliverables', 'recovery', 'review'], next_action: 'read', contact: 'denied', price: 'denied', deliverables: 'read', collection: 'denied', renewal: 'denied' },
  support: { edits: ['recovery', 'review'], next_action: 'read', contact: 'denied', price: 'read', deliverables: 'read', collection: 'denied', renewal: 'read' },
  finance: { edits: ['collection'], next_action: 'denied', contact: 'denied', price: 'signed', deliverables: 'acceptance', collection: 'read', renewal: 'read' },
};
const ORDER = ['denied', 'acceptance', 'totals', 'signed', 'read'];
const EVERY: Part[] = ['next_action', 'scope', 'deliverables', 'recovery', 'collection', 'renewal', 'review'];

/** What a set of functions gives together: for each state, the most any one of them gives. */
export function limitsOf(held: OpportunityFunction[]): { sees: Sees; edits: Part[] } {
  const best = <K extends keyof Sees>(k: K) => held.map((f) => MATRIX[f][k]).sort((a, b) => ORDER.indexOf(b) - ORDER.indexOf(a))[0] as Sees[K];
  return {
    edits: EVERY.filter((p) => held.some((f) => MATRIX[f].edits.includes(p))),
    sees: { next_action: best('next_action'), contact: best('contact'), price: best('price'), deliverables: best('deliverables'), collection: best('collection'), renewal: best('renewal') },
  };
}

export type Access = {
  /** Set when a grant limits this person: they get exactly what their functions give. Null is the venture's own access. */
  sees: Sees | null; functions: OpportunityFunction[]; edits: Part[]; can_grant: boolean; owner_user_id: number | null;
};

type AccessRow = { id: number; owner_user_id: number | null; is_founder: 0 | 1; functions: string };
/** The venture's founder is never limited, nor is the opportunity's owner while they can change the venture. */
function accessOf(r: AccessRow, userId: number, canWrite: boolean): Access {
  const leads = canWrite && (r.is_founder === 1 || r.owner_user_id === userId);
  const held = leads ? [] : FUNCTIONS.filter((f) => (JSON.parse(r.functions) as string[]).includes(f));
  const base = { functions: held, can_grant: leads, owner_user_id: r.owner_user_id };
  if (!held.length) return { ...base, sees: null, edits: canWrite ? EVERY : [] };
  return { ...base, ...limitsOf(held) };
}

export async function accessToAll(env: Env, user: User, ids: number[], canWrite: boolean): Promise<Map<number, Access>> {
  if (!ids.length) return new Map();
  const rows = await env.DB.prepare(`SELECT o.id, o.owner_user_id, EXISTS (SELECT 1 FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE u.id = ?1 AND p.id = o.project_id) AS is_founder,
      (SELECT json_group_array(g.function) FROM grow_opportunity_grants g WHERE g.opportunity_id = o.id AND g.user_id = ?1 AND g.ended_at IS NULL) AS functions
    FROM grow_opportunities o WHERE o.id IN (SELECT value FROM json_each(?2))`).bind(user.id, JSON.stringify(ids)).all<AccessRow>();
  return new Map((rows.results ?? []).map((r) => [r.id, accessOf(r, user.id, canWrite)]));
}
export async function accessTo(env: Env, pid: number, user: User, uid: string, canWrite: boolean): Promise<Access> {
  const id = await opportunityId(env, pid, uid);
  return (await accessToAll(env, user, [id], canWrite)).get(id)!;
}

const NOT_YOURS = (a: Access) => `Not part of what you do on this opportunity (${a.functions.join(', ')}).`;
/** Refuses a write that is outside this person's functions, or outside the venture's own write access. */
export function mayChange(a: Access, part: Part, b: Record<string, unknown> = {}): void {
  if (!a.edits.includes(part)) throw a.sees ? new Refused(403, NOT_YOURS(a), null, { code: 'function_denied' }) : new Refused(403, 'You cannot change this venture');
  // Owning an opportunity lifts every limit, so a limited person cannot hand it to anyone, themselves included.
  if (a.sees && b.owner_user_id !== undefined && Number(b.owner_user_id ?? 0) !== (a.owner_user_id ?? 0)) {
    throw new Refused(403, 'Only someone without a set function on this opportunity can change its owner', 'owner_user_id', { code: 'function_denied' });
  }
}

// ── Grants ──────────────────────────────────────────────────────────────────

/** Sets exactly the functions one member holds. An empty list ends them all, and their venture access applies again. */
export async function setGrants(env: Env, pid: number, user: User, uid: string, canWrite: boolean, b: Record<string, unknown>, now = new Date()): Promise<{ user_id: number; functions: OpportunityFunction[] }> {
  const a = await accessTo(env, pid, user, uid, canWrite);
  if (!a.can_grant) throw new Refused(403, 'Only the founder or this opportunity’s owner sets who does what', null, { code: 'cannot_grant' });
  if (!Array.isArray(b.functions) || b.functions.some((f) => !FUNCTIONS.includes(f as OpportunityFunction))) throw new Refused(400, `Functions are ${FUNCTIONS.join(', ')}`, 'functions');
  const want = FUNCTIONS.filter((f) => (b.functions as string[]).includes(f));
  let member: number | null;
  try { member = await channelOwner(env, pid, b.user_id); } catch (e) {
    if (!(e instanceof Refused)) throw e;
    // Someone who left the venture can still have what they held ended.
    member = !want.length && Number.isSafeInteger(b.user_id) ? Number(b.user_id) : null;
  }
  if (member == null) throw new Refused(400, 'Choose a member of this venture', 'user_id');
  const founder = await env.DB.prepare('SELECT 1 AS ok FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE u.id = ? AND p.id = ?').bind(member, pid).first();
  if (founder) throw new Refused(400, 'The founder already does everything here', 'user_id');
  const at = now.toISOString(); const list = JSON.stringify(want);
  await env.DB.batch([
    env.DB.prepare(`UPDATE grow_opportunity_grants SET ended_at = ?, ended_by = ? WHERE opportunity_id = (SELECT id FROM grow_opportunities WHERE uid = ?) AND user_id = ? AND ended_at IS NULL
      AND function NOT IN (SELECT value FROM json_each(?))`).bind(at, user.id, uid, member, list),
    env.DB.prepare(`INSERT INTO grow_opportunity_grants (opportunity_id, user_id, function, granted_by, granted_at) SELECT o.id, ?, f.value, ?, ? FROM grow_opportunities o, json_each(?) f WHERE o.uid = ?
      ON CONFLICT DO NOTHING`).bind(member, user.id, at, list, uid),
    logOpportunity(env, pid, user, uid, 'grow_opportunity_functions_set', 'Who does what was changed'),
  ]);
  return { user_id: member, functions: want };
}

/** Who holds what, for the people who set it. */
export async function grantsOf(env: Env, opportunityId: number) {
  const rows = (await env.DB.prepare(`SELECT g.user_id, u.name, json_group_array(g.function) AS functions FROM grow_opportunity_grants g JOIN users u ON u.id = g.user_id
    WHERE g.opportunity_id = ? AND g.ended_at IS NULL GROUP BY g.user_id ORDER BY g.user_id`).bind(opportunityId).all<{ user_id: number; name: string | null; functions: string }>()).results ?? [];
  return rows.map((r) => ({ user_id: r.user_id, name: r.name && !r.name.includes('@') ? r.name : null, functions: FUNCTIONS.filter((f) => (JSON.parse(r.functions) as string[]).includes(f)) }));
}

/** The opportunities an import may not touch for this person: their functions there do not include sales. */
export async function closedToImport(env: Env, pid: number, user: User): Promise<Set<number>> {
  const ids = ((await env.DB.prepare('SELECT DISTINCT g.opportunity_id AS id FROM grow_opportunity_grants g JOIN grow_opportunities o ON o.id = g.opportunity_id WHERE o.project_id = ? AND g.user_id = ? AND g.ended_at IS NULL')
    .bind(pid, user.id).all<{ id: number }>()).results ?? []).map((r) => r.id);
  const access = await accessToAll(env, user, ids, true);
  return new Set(ids.filter((id) => !access.get(id)!.edits.includes('next_action')));
}

// ── What a limited person reads ─────────────────────────────────────────────

type Shape = Record<string, any>;
const NEXT = ['next_action', 'next_action_on'], LOST = ['lost_reason', 'lost_on'];

/** One opportunity as a limited person sees it. A denied state says so with its reason, never a blank or a 0. */
export function limitItem<T extends Shape>(item: T, a: Access): T {
  if (!a.sees) return item;
  const s = a.sees; const why = NOT_YOURS(a); const out: Shape = { ...item };
  if (s.contact === 'denied') Object.assign(out, { contact: null, contact_reason: why });
  if (s.next_action === 'denied') Object.assign(out, { next_action: null, next_action_on: null, next_action_reason: why, missing: item.missing.filter((k: string) => !NEXT.includes(k)) });
  // An unsigned price is part of the price history; finance sees only what was signed.
  if (s.price === 'denied' || (s.price === 'signed' && item.scope.state !== 'signed')) out.scope = { ...item.scope, price_cents: null, currency: null, price_reason: why };
  if (s.price === 'signed') out.scope = { ...out.scope ?? item.scope, waiting_version: null };
  if (s.collection === 'denied') out.collection = { ...Object.fromEntries(Object.keys(item.collection).map((k) => [k, null])), state: 'denied', reason: why };
  if (s.renewal === 'denied') {
    out.renewal = { ...Object.fromEntries(Object.keys(item.renewal).map((k) => [k, null])), state: 'denied', reason: why, recurring_reason: why };
    // The reason a customer was lost is the renewal decision's reason.
    out.lost_reason = null;
  }
  return out as T;
}

export function limitDetail<T extends Shape>(d: T, a: Access): T {
  if (!a.sees) return d;
  const s = a.sees; const why = NOT_YOURS(a); const out: Shape = { ...d, opportunity: limitItem(d.opportunity, a) };
  const unpriced = (p: Shape) => ({ ...p, price_cents: null, currency: null, price_reason: why });
  if (s.price === 'denied') out.proposals = d.proposals.map(unpriced);
  if (s.price === 'signed') out.proposals = d.proposals.filter((p: Shape) => p.state === 'signed').map((p: Shape) => ({ ...p, scope: null }));
  if (s.deliverables === 'acceptance') out.deliverables = d.deliverables.map((x: Shape) => ({ uid: x.uid, title: x.title, state: x.state, state_on: x.state_on }));
  if (s.collection !== 'read') Object.assign(out, { invoices: null, cash_events: null });
  if (!a.edits.includes('review')) out.reviews = null;
  if (s.renewal === 'denied') out.renewals = null;
  const hidden = [...(s.next_action === 'denied' ? NEXT : []), ...(s.renewal === 'denied' ? LOST : [])];
  out.history = d.history.map((e: Shape) => ({ ...e, changes: Object.fromEntries(Object.entries(e.changes).filter(([k]) => !hidden.includes(k))) }));
  return out as T;
}
