/**
 * D10640 part 12 (#10640) — who sees and changes what inside an operating partner's firm, by function (COR-20): sales,
 * delivery, support and finance. A function covers every client of the firm. With no function, a person keeps full access.
 *
 * The account with the firm's own email sets the functions. When no active account has that email, Axal HQ chooses one.
 *
 * `firmLimits` holds one rule per route of the firm's routers. A person with a function is refused on a route with no rule,
 * so a new route is closed to them until someone decides what it shows (partner_firm_access_10640.test.ts lists them all).
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { Env, User } from '../types';
import { getCurrentUser } from '../auth';
import { isAdmin } from '../routes/_t13t14t15_helpers';
import { refuse } from '../util/refusal';
import { holdsLicence } from './accountLicences';
import { logActorAct } from './actorLog';
import { FUNCTIONS, limitsOf, type Access, type OpportunityFunction, type Part } from './growOpportunityAccess';
import { Refused } from './growWriters';

type C = Context<{ Bindings: Env }>;
type Row = Record<string, any>;
/** What a read shows. `unsigned`: leads, proposals and negotiations. `work`: the Delivery pages. `invoice`: the document. */
export type Area = 'unsigned' | 'signed' | 'renewal' | 'work' | 'invoice';

const personName = (v: unknown): string | null => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);
const FULL: Access = { sees: null, functions: [], edits: [], can_grant: false, owner_user_id: null };

/** The firm's main account: the active one with the firm's email, else the one HQ chose while it is active and still in the firm. */
async function mainOf(env: Env, partnerId: number) {
  const r = await env.DB.prepare(`SELECT p.id,
      (SELECT m.id FROM users m WHERE m.partner_id = p.id AND m.is_active = 1 AND lower(trim(m.email)) = lower(trim(p.email)) ORDER BY m.id LIMIT 1) AS by_email,
      (SELECT m.id FROM partner_firm_leads l JOIN users m ON m.id = l.user_id AND m.partner_id = p.id AND m.is_active = 1 WHERE l.partner_id = p.id AND l.ended_at IS NULL) AS by_hq
    FROM partners p WHERE p.id = ?`).bind(partnerId).first<{ id: number; by_email: number | null; by_hq: number | null }>();
  return r && { main_id: r.by_email ?? r.by_hq, by_email: r.by_email != null };
}

/** This person's limits in their own firm. `sees` is null when nothing limits them. */
export async function firmAccess(env: Env, user: User): Promise<Access> {
  const partnerId = (user as Row).partner_id;
  if (!partnerId || isAdmin(user)) return FULL;
  const [main, held] = await Promise.all([
    mainOf(env, Number(partnerId)),
    // `IN (?)`: the auth inventory reads an equality on this column as an ownership check of the route's record, and this is not one.
    env.DB.prepare('SELECT function FROM partner_firm_grants WHERE partner_id = ? AND user_id IN (?) AND ended_at IS NULL').bind(partnerId, user.id).all<{ function: string }>(),
  ]);
  if (Number(main?.main_id) === Number(user.id)) return { ...FULL, can_grant: true };
  const functions = FUNCTIONS.filter((f) => (held.results ?? []).some((g) => g.function === f));
  return functions.length ? { ...FULL, functions, ...limitsOf(functions) } : FULL;
}

export function maySee(a: Access, area: Area): boolean {
  if (!a.sees) return true;
  const s = a.sees;
  return area === 'unsigned' ? s.price === 'read' : area === 'signed' ? s.price !== 'denied'
    : area === 'renewal' ? s.renewal === 'read' : area === 'work' ? s.deliverables === 'read' : s.collection === 'read';
}
/** The same answer for a reader outside the firm's own routers: mail, calendar, a proposal picker, a bank match. */
export const firmMaySee = async (env: Env, user: User, area: Area): Promise<boolean> => maySee(await firmAccess(env, user), area);

/** What a page says to a limited person: why, which parts they can change, and which values are hidden. */
export const limitedOf = (a: Access) => ({
  functions: a.functions, reason: notYours(a), can: a.edits,
  hidden: [a.sees?.price === 'denied' ? 'prices' : a.sees?.price === 'signed' ? 'unsigned prices' : null, a.sees?.renewal === 'denied' && 'renewals',
    a.sees?.collection === 'denied' && 'invoices', a.sees?.contact === 'denied' && 'client contacts'].filter(Boolean) as string[],
});
export const notYours = (a: Access) => `Not part of what you do in this firm (${a.functions.join(', ')}).`;

/** Which area an Eadwyn draft reads. A page of the firm that is not listed is closed to a limited person. */
export async function draftClosed(env: Env, user: User, key: string): Promise<string | null> {
  if (key !== 'home/brief' && !/^(pipeline|delivery|offers)\//.test(key)) return null;
  const a = await firmAccess(env, user);
  if (!a.sees) return null;
  // These two name renewal dates beside the state of the work, so they need both.
  const both = key === 'delivery/health' || key === 'home/brief';
  const area: Area | 'any' | null = key === 'pipeline/retainers' || both ? 'renewal'
    : key.startsWith('delivery/') ? 'work'
      : ['offers/catalog', 'offers/proof', 'offers/perk-deals', 'offers/visibility'].includes(key) ? 'any'
        : key.startsWith('pipeline/') || key === 'offers/audience-fit' ? 'unsigned' : null;
  const open = area === 'any' || (area != null && maySee(a, area) && (!both || maySee(a, 'work')));
  return open ? null : notYours(a);
}

// ── Routes ──────────────────────────────────────────────────────────────────

/** `see` for a read, `change` for a write. `any`: open to every function. `client`: not the firm's side, so not limited here. */
export type Rule = { see: Area | 'any' } | { change: Part } | 'client';
export type Rules = Record<string, Rule>;
const see = (area: Area | 'any'): Rule => ({ see: area });
const change = (part: Part): Rule => ({ change: part });

export const PIPELINE: Rules = {
  'GET /activity': see('unsigned'), 'GET /leads': see('unsigned'), 'POST /leads/rank': change('next_action'),
  'POST /leads/:needId/pass': change('next_action'), 'DELETE /leads/:needId/pass': change('next_action'),
  'GET /leads/:needId/draft': change('scope'), 'PUT /leads/:needId/draft': change('scope'), 'DELETE /leads/:needId/draft': change('scope'),
  'GET /proposals': see('unsigned'), 'POST /proposals/:quoteId/versions': change('scope'), 'PUT /proposals/:quoteId/outcome': change('scope'),
  'GET /negotiations': see('unsigned'), 'PUT /negotiations/wip-limits/:stage': change('scope'), 'PUT /negotiations/:quoteId': change('scope'),
  'POST /negotiations/:quoteId/terms': change('scope'), 'PATCH /negotiation-terms/:id': change('scope'), 'DELETE /negotiation-terms/:id': change('scope'),
  'GET /retainers': see('renewal'), 'PUT /retainers/:engagementId': change('renewal'), 'DELETE /retainers/:engagementId': change('renewal'),
  'PUT /retainers/:engagementId/usage/:period': change('renewal'), 'DELETE /retainers/:engagementId/usage/:period': change('renewal'),
};
export const DELIVERY: Rules = {
  'GET /board': see('work'), 'GET /health': see('work'), 'PUT /engagements/:engagementId/health': change('deliverables'),
  'GET /engagements/:engagementId/reviews': see('work'), 'GET /engagements/:engagementId/milestones': see('work'),
  'POST /engagements/:engagementId/milestones': change('deliverables'), 'PATCH /milestones/:id': change('deliverables'), 'DELETE /milestones/:id': change('deliverables'),
  'GET /engagements/:engagementId/blockers': see('work'), 'POST /engagements/:engagementId/blockers': change('deliverables'),
  'PATCH /blockers/:id': change('deliverables'), 'DELETE /blockers/:id': change('deliverables'),
  'GET /deliverables': see('work'), 'POST /engagements/:engagementId/deliverables': change('deliverables'),
  'PATCH /deliverables/:id': change('deliverables'), 'DELETE /deliverables/:id': change('deliverables'),
  'GET /capacity': see('work'), 'PUT /capacity/cap': change('deliverables'), 'PUT /capacity/internal-hours': change('deliverables'),
  'POST /engagements/:engagementId/seats': change('deliverables'), 'POST /seats/:id/revoke': change('deliverables'), 'PATCH /seats/:id': change('deliverables'),
  'GET /capacity/hours': see('work'), 'PUT /engagements/:engagementId/hours/:personId/:period': change('deliverables'),
  'DELETE /engagements/:engagementId/hours/:personId/:period': change('deliverables'), 'GET /people': see('work'),
  'GET /status-reports': see('work'), 'GET /engagements/:engagementId/report-draft/:period': change('deliverables'),
  'PUT /engagements/:engagementId/status-reports/:period': change('deliverables'), 'POST /status-reports/:id/send': change('deliverables'),
  'POST /status-reports/:id/amendments': change('deliverables'), 'DELETE /status-reports/:id': change('deliverables'),
};
export const OFFERS: Rules = {
  'GET /visibility': see('unsigned'), 'POST /surfaces': change('scope'), 'PATCH /surfaces/:id': change('scope'), 'DELETE /surfaces/:id': change('scope'),
  'PUT /engagements/:engagementId/source': change('scope'), 'DELETE /engagements/:engagementId/source': change('scope'), 'GET /attribution': see('unsigned'),
  'GET /proof': see('any'), 'POST /proof': change('scope'), 'PATCH /proof/:id': change('scope'), 'DELETE /proof/:id': change('scope'),
  'POST /proof/:id/consent-request': change('scope'), 'POST /proof/:id/consents/:consentId/withdraw': change('scope'),
  // The client's own answer, by its link.
  'GET /proof-consents/:token/claim': 'client', 'POST /proof-consents/:token/code': 'client', 'POST /proof-consents/:token/respond': 'client',
  'GET /fit-rules': see('unsigned'), 'POST /fit-rules': change('scope'), 'PATCH /fit-rules/:id': change('scope'), 'DELETE /fit-rules/:id': change('scope'),
};
/** The rows themselves are narrowed in partnerOpportunities.ts, by the same access. */
export const OPPORTUNITIES: Rules = {
  'GET /': see('any'), 'GET /deliverables': see('any'), 'POST /deliverables/:id/disputes': change('recovery'),
  'POST /deliverables/:id/disputes/:dispute/answer': change('recovery'), 'GET /:need': see('any'),
  'PUT /:need': change('next_action'), 'POST /:need/handoff': change('scope'),
};
export const NEEDS: Rules = {
  'GET /': see('unsigned'), 'GET /:id': see('unsigned'), 'GET /:id/quotes': see('unsigned'), 'POST /:id/quotes': change('scope'),
  'POST /': 'client', 'PATCH /:id': 'client', 'DELETE /:id': 'client', 'POST /:id/rfp': 'client', 'POST /inquiries': 'client',
  'GET /categories': 'client', 'GET /inquiries': see('unsigned'), 'GET /providers': 'client',
  'GET /providers/me/stripe': see('invoice'), 'POST /providers/me/stripe/onboard': change('collection'),
};
export const QUOTES: Rules = {
  'GET /me': see('unsigned'), 'GET /analytics': see('unsigned'), 'POST /:id/accept': 'client', 'POST /:id/reject': 'client', 'POST /:id/withdraw': change('scope'),
};
export const ENGAGEMENTS: Rules = {
  'GET /': see('any'), 'GET /:id': see('any'), 'POST /:id/start': change('deliverables'), 'POST /:id/deliver': change('deliverables'),
  'POST /:id/cancel': change('scope'), 'POST /:id/invoice': change('collection'), 'GET /:id/invoice': see('invoice'),
  'POST /:id/invoice/paid': change('collection'), 'GET /:id/reviews': see('work'), 'POST /:id/reviews': change('review'),
};

/** Keys a denied state is known by, matched by shape so a new `_cents` column starts hidden. */
const PRICE = /(_cents|_dollars|_usd|_value|_monthly)$|(^|_)(price|amount|budget|mrr)(_|$)/;
const RENEWAL = /(^|_)(renews?|renewal|retainers?)(_|$)/;
const COLLECTION = /(^|_)(invoice|invoiced|paid)(_|$)/;
const CONTACT = /^(client|founder|consenter)_(email|phone)$/;
const WORK = /^(delivery_notes|cancel_reason)$/;

/** The answer with every denied value null and one sentence saying why. A denied value is never a 0. */
export function maskFor(a: Access, body: unknown): unknown {
  if (!a.sees || body == null || typeof body !== 'object') return body;
  const s = a.sees;
  const hidden = [s.price === 'denied' && PRICE, s.renewal === 'denied' && RENEWAL, s.collection === 'denied' && COLLECTION,
    s.contact === 'denied' && CONTACT, s.deliverables !== 'read' && WORK].filter((x): x is RegExp => x instanceof RegExp);
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v == null || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hidden.some((re) => re.test(k)) ? null : walk(x)]));
  };
  const out = walk(body);
  return Array.isArray(out) ? out : { ...out as object, limited: limitedOf(a) };
}

/** The client's own acts on an engagement. Every other write on these routers is the firm's. No other router here has these two paths. */
const CLIENT_ACTS = ['POST /:id/cancel', 'POST /:id/reviews'];
/**
 * Someone who is also the founder on this record reads their own side of it, and does what a client does there. The firm's
 * functions limit neither. Being the founder takes the licence as well as the id, as the routes themselves ask.
 */
async function onClientSide(c: C, user: User, base: string, method: string, path: string, id: string | undefined): Promise<boolean> {
  const founder = (user as Row).founder_id;
  if (!founder || !holdsLicence(user, 'founder')) return false;
  if (method !== 'GET' && !CLIENT_ACTS.includes(`${method} ${path}`)) return false;
  if (base === '/api/needs' && path === '/') return true;
  const table = base === '/api/needs' ? 'founder_needs' : base === '/api/engagements' ? 'engagements' : null;
  if (!table || !path.startsWith('/:id') || !/^[0-9]+$/.test(id ?? '')) return false;
  const sql = table === 'engagements' ? 'SELECT founder_id FROM engagements WHERE id = ?' : 'SELECT founder_id FROM founder_needs WHERE id = ?';
  const row = await c.env.DB.prepare(sql).bind(Number(id)).first<{ founder_id: number }>();
  return row != null && Number(row.founder_id) === Number(founder);
}

/** Goes on a router before its routes. `mask` is off only where the handler narrows its own rows. */
export function firmLimits(base: string, rules: Rules, mask = true): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    // The first handler that matches is the one that answers.
    const hit = c.req.matchedRoutes.find((r) => r.method !== 'ALL');
    if (!hit) return next();
    const path = (hit.path.startsWith(base) ? hit.path.slice(base.length) : hit.path).replace(/\/$/, '') || '/';
    const rule = Object.hasOwn(rules, `${hit.method} ${path}`) ? rules[`${hit.method} ${path}`] : null;
    if (rule === 'client') return next();
    const user = await getCurrentUser(c);
    // No one signed in, or someone with no firm: the route's own gate answers.
    if (!user || !(user as Row).partner_id) return next();
    let a: Access;
    try {
      a = await firmAccess(c.env, user);
      if (!a.sees || await onClientSide(c, user, base, hit.method, path, c.req.path.slice(base.length).split('/')[1])) return next();
    } catch (e) {
      return refuse(c, 503, { code: 'access_unread', message: 'What you may see in this firm could not be read. Try again.', raw: e });
    }
    const open = rule != null && ('see' in rule ? rule.see === 'any' || maySee(a, rule.see) : a.edits.includes(rule.change));
    if (!open) return refuse(c, 403, { code: 'function_denied', message: notYours(a) });
    await next();
    if (!mask || !(c.res.headers.get('Content-Type') ?? '').includes('json')) return;
    const { status, headers } = c.res;
    const body = JSON.stringify(maskFor(a, await c.res.json()));
    const kept = new Headers(headers); kept.delete('Content-Length');
    c.res = undefined;
    c.res = new Response(body, { status, headers: kept });
  };
}

// ── Who holds what ──────────────────────────────────────────────────────────

/** The firm's people and what each holds. Anyone but the main account reads only their own functions and who sets them. */
export async function firmPeople(env: Env, partnerId: number, user: User) {
  const main = await mainOf(env, partnerId);
  const rows = (await env.DB.prepare(`SELECT u.id, u.name, (u.partner_id = ?1 AND u.is_active = 1) AS here,
      (SELECT json_group_array(g.function) FROM partner_firm_grants g WHERE g.partner_id = ?1 AND g.user_id = u.id AND g.ended_at IS NULL) AS functions
    FROM users u WHERE (u.partner_id = ?1 AND u.is_active = 1) OR u.id IN (SELECT g.user_id FROM partner_firm_grants g WHERE g.partner_id = ?1 AND g.ended_at IS NULL)
    ORDER BY u.name, u.id`).bind(partnerId).all<Row>()).results ?? [];
  const canSet = main?.main_id != null && Number(main.main_id) === Number(user.id);
  const people = rows.map((r) => ({
    user_id: Number(r.id), name: personName(r.name), main: Number(r.id) === Number(main?.main_id), in_firm: !!r.here,
    functions: Number(r.id) === Number(main?.main_id) ? [] : FUNCTIONS.filter((f) => (JSON.parse(r.functions) as string[]).includes(f)),
  }));
  return {
    can_set: canSet, functions: FUNCTIONS, set_by: main?.main_id == null ? null : people.find((p) => p.main) ?? null,
    note: main?.main_id == null ? 'No account in your firm has the firm’s own email, so nobody can set functions yet. Ask Axal HQ to choose an account.' : null,
    people: canSet ? people : people.filter((p) => p.user_id === Number(user.id)),
  };
}

/** Sets exactly the functions one colleague holds. An empty list ends them all, and full access applies again. */
export async function setFunctions(env: Env, partnerId: number, user: User, memberId: number, b: Record<string, unknown>, now = new Date()) {
  const main = await mainOf(env, partnerId);
  if (main?.main_id == null || Number(main.main_id) !== Number(user.id)) throw new Refused(403, 'Only your firm’s main account sets who does what', null, { code: 'cannot_grant' });
  if (!Array.isArray(b.functions) || b.functions.some((f) => !FUNCTIONS.includes(f as OpportunityFunction))) throw new Refused(400, `Functions are ${FUNCTIONS.join(', ')}`, 'functions');
  if (memberId === Number(user.id)) throw new Refused(400, 'The main account always does everything here', 'user_id');
  const want = FUNCTIONS.filter((f) => (b.functions as string[]).includes(f));
  const there = await env.DB.prepare(`SELECT (partner_id = ?1 AND is_active = 1) AS here, EXISTS (SELECT 1 FROM partner_firm_grants g WHERE g.partner_id = ?1 AND g.user_id = users.id AND g.ended_at IS NULL) AS held
    FROM users WHERE id = ?2`).bind(partnerId, memberId).first<{ here: number | null; held: number }>();
  // Someone who left can still have what they held ended.
  if (!there?.here && !(there?.held && !want.length)) throw new Refused(404, 'Choose someone in your firm', 'user_id');
  const at = now.toISOString(); const list = JSON.stringify(want);
  await env.DB.batch([
    env.DB.prepare(`UPDATE partner_firm_grants SET ended_at = ?, ended_by = ? WHERE partner_id = ? AND user_id = ? AND ended_at IS NULL AND function NOT IN (SELECT value FROM json_each(?))`)
      .bind(at, user.id, partnerId, memberId, list),
    env.DB.prepare('INSERT INTO partner_firm_grants (partner_id, user_id, function, granted_by, granted_at) SELECT ?, ?, value, ?, ? FROM json_each(?) WHERE true ON CONFLICT DO NOTHING')
      .bind(partnerId, memberId, user.id, at, list),
  ]);
  await logActorAct(env, user, 'partner_firm_functions_set', { partner_id: partnerId, target_user_id: memberId, functions: want });
  return firmPeople(env, partnerId, user);
}

/** HQ's read: the firm's main account, how it was settled, and who could be chosen. */
export async function mainAccount(env: Env, partnerId: number) {
  const main = await mainOf(env, partnerId);
  if (!main) throw new Refused(404, 'This firm no longer exists');
  const rows = (await env.DB.prepare('SELECT id, name FROM users WHERE partner_id = ? AND is_active = 1 ORDER BY name, id').bind(partnerId).all<Row>()).results ?? [];
  return {
    partner_id: partnerId, main_user_id: main.main_id == null ? null : Number(main.main_id),
    settled_by: main.main_id == null ? null : main.by_email ? 'firm_email' : 'hq',
    accounts: rows.map((r) => ({ user_id: Number(r.id), name: personName(r.name) })),
  };
}

/** HQ chooses, or clears, the main account of a firm whose email no active account has. Returns the choice it replaced. */
export async function chooseMain(env: Env, partnerId: number, admin: User, userId: unknown, now = new Date()) {
  const main = await mainOf(env, partnerId);
  if (!main) throw new Refused(404, 'This firm no longer exists');
  if (main.by_email) throw new Refused(409, 'The account with the firm’s own email is its main account', null, { code: 'main_by_email' });
  if (userId !== null) {
    const ok = Number.isSafeInteger(userId) && await env.DB.prepare('SELECT 1 AS ok FROM users WHERE id = ? AND partner_id = ? AND is_active = 1').bind(userId, partnerId).first();
    if (!ok) throw new Refused(400, 'Choose an active account of this firm', 'user_id');
  }
  const at = now.toISOString();
  await env.DB.batch([
    env.DB.prepare('UPDATE partner_firm_leads SET ended_at = ?, ended_by = ? WHERE partner_id = ? AND ended_at IS NULL').bind(at, admin.id, partnerId),
    ...(userId === null ? [] : [env.DB.prepare('INSERT INTO partner_firm_leads (partner_id, user_id, chosen_by, chosen_at) VALUES (?, ?, ?, ?)').bind(partnerId, userId, admin.id, at)]),
  ]);
  return { from: main.main_id == null ? null : Number(main.main_id), ...await mainAccount(env, partnerId) };
}
