/**
 * D10640 part 10 (#10640) — an operating partner's opportunity: one founder need for one firm, with its owner, next action,
 * buyer criterion and date, and the dated state of its scope, deliverables, collection and renewal.
 *
 * Each state is READ from the record that owns it (quotes, engagement_deliverables, engagement_invoices,
 * partner_retainers), so a signed proposal can never count as collected or recurring. Nothing here sends a message.
 */
import type { Env, User } from '../types';
import { outsideCompany } from '../routes/_partner_workspace_helpers';
import { logActorAct } from './actorLog';
import { toCents } from './engagementInvoices';
import { calendarDay } from './growKpis';
import { happened, words } from './growOpportunityDelivery';
import { limitItem, type Access } from './growOpportunityAccess';
import { Refused } from './growWriters';
import { limitedOf, maySee, notYours } from './partnerFirmAccess';

type Body = Record<string, unknown>;
type Row = Record<string, any>;
/** Who is asking: the firm, and the company they are working in (null reads every company of the firm). */
export type Firm = { partnerId: number; companyId: number | null; access?: Access };

export const PAGE = 100;
export const HANDOFF_MAX = 50;
const newUid = () => crypto.randomUUID().replace(/-/g, '');
const day = (v: unknown): string | null => (v == null || v === '' ? null : String(v).slice(0, 10));
/** A person's name; an address is never shown as one. */
const personName = (v: unknown): string | null => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);
const isUnique = (e: unknown) => /unique/i.test(String((e as Error)?.message));
const changed = (what: string) => new Refused(409, `Someone changed this ${what} after you opened it. Nothing was saved. Reload to see the current one.`, 'revision', { code: `${what}_changed` });
/** A need still takes quotes in either of these (routes/needs.ts). */
const takesQuotes = (r: Row) => r.need_status === 'open' || r.need_status === 'in_review';
const noSuch = () => new Refused(404, 'No such opportunity');

/** Which opportunities reach this person: every one, those a client signed, or those Delivery already has (COR-20). */
const reach = (a?: Access) => (!a || maySee(a, 'unsigned') ? 'all' : maySee(a, 'signed') ? 'signed' : 'handed_off');

/**
 * Every fact the five states need: for one need, or for every live opportunity of the firm (a need it quoted on or keeps a
 * record for), soonest next action first and those with no date last.
 * A client may delete their need. The firm's record, quote and engagement outlive it, so the need is joined, never required.
 */
async function facts(env: Env, firm: Firm, needId: number | null, offset = 0): Promise<Row[]> {
  const rows = await env.DB.prepare(`SELECT k.need_id, n.id IS NOT NULL AS need_there, n.title, n.description, n.status AS need_status, n.timeline, f.name AS client,
    o.uid, o.owner_user_id, ou.name AS owner_name, o.buyer_criterion, o.next_action, o.next_action_on, o.qualified_on,
    o.handed_off_at, hu.name AS handed_off_by_name, o.delivery_starts_on, o.revision,
    q.id AS quote_id, q.status AS quote_status, q.price, q.deliverables AS quote_deliverables, q.created_at AS quote_sent_at, q.decided_at, q.company_id,
    (SELECT MAX(v.version) FROM quote_versions v WHERE v.quote_id = q.id) AS quote_version,
    (SELECT MAX(v.created_at) FROM quote_versions v WHERE v.quote_id = q.id) AS version_sent_at,
    e.id AS engagement_id, e.uid AS engagement_uid, e.status AS engagement_status, e.invoiced_at,
    (SELECT COUNT(*) FROM engagement_deliverables d WHERE d.engagement_id = e.id) AS d_total,
    (SELECT COUNT(*) FROM engagement_deliverables d WHERE d.engagement_id = e.id AND d.sent_at IS NOT NULL) AS d_sent,
    (SELECT COUNT(*) FROM engagement_deliverables d WHERE d.engagement_id = e.id AND d.signed_off_at IS NOT NULL) AS d_signed,
    (SELECT MAX(d.sent_at) FROM engagement_deliverables d WHERE d.engagement_id = e.id) AS d_sent_at,
    (SELECT COUNT(*) FROM engagement_deliverable_disputes x JOIN engagement_deliverables d ON d.id = x.deliverable_id WHERE d.engagement_id = e.id AND x.answered_on IS NULL AND d.signed_off_at IS NULL) AS d_disputed,
    (SELECT MAX(x.disputed_on) FROM engagement_deliverable_disputes x JOIN engagement_deliverables d ON d.id = x.deliverable_id WHERE d.engagement_id = e.id AND x.answered_on IS NULL AND d.signed_off_at IS NULL) AS d_disputed_on,
    i.invoice_number, i.status AS invoice_status, i.total_cents, i.currency, i.issued_at, i.due_at, i.paid_at, i.updated_at AS invoice_updated_at,
    r.id AS retainer_id, r.cadence, r.amount_cents AS retainer_cents, r.renews_at, r.ended_at,
    (SELECT lp.reason FROM partner_lead_passes lp WHERE lp.need_id = k.need_id AND lp.partner_id = ?1) AS passed_reason
  FROM (SELECT ?2 AS need_id WHERE ?2 IS NOT NULL UNION SELECT need_id FROM quotes WHERE ?2 IS NULL AND partner_id = ?1 UNION SELECT need_id FROM partner_opportunities WHERE ?2 IS NULL AND partner_id = ?1) k
  LEFT JOIN founder_needs n ON n.id = k.need_id
  LEFT JOIN quotes q ON q.need_id = k.need_id AND q.partner_id = ?1
  LEFT JOIN partner_opportunities o ON o.need_id = k.need_id AND o.partner_id = ?1
  LEFT JOIN users ou ON ou.id = o.owner_user_id
  LEFT JOIN users hu ON hu.id = o.handed_off_by
  LEFT JOIN engagements e ON e.quote_id = q.id AND e.partner_id = ?1
  LEFT JOIN founders f ON f.id = COALESCE(n.founder_id, e.founder_id)
  LEFT JOIN engagement_invoices i ON i.engagement_id = e.id
  LEFT JOIN partner_retainers r ON r.engagement_id = e.id
  WHERE (?2 IS NOT NULL OR ((?3 IS NULL OR q.company_id IS NULL OR q.company_id = ?3)
      AND (q.id IS NULL OR q.status = 'accepted' OR (q.status = 'submitted' AND n.id IS NOT NULL))
      AND (q.id IS NOT NULL OR (n.status IN ('open', 'in_review') AND NOT EXISTS (SELECT 1 FROM partner_lead_passes p WHERE p.need_id = k.need_id AND p.partner_id = ?1)))))
    AND (?6 = 'all' OR (q.status = 'accepted' AND (?6 = 'signed' OR o.handed_off_at IS NOT NULL OR EXISTS (SELECT 1 FROM engagement_deliverables d WHERE d.engagement_id = e.id))))
  ORDER BY o.next_action_on IS NULL, o.next_action_on, k.need_id DESC LIMIT ?4 OFFSET ?5`)
    .bind(firm.partnerId, needId, firm.companyId, PAGE + 1, offset, reach(firm.access)).all<Row>();
  return rows.results ?? [];
}

function scopeOf(r: Row) {
  if (r.quote_id == null) return { state: 'none', version: null, on: null, price_cents: null };
  const state = r.quote_status === 'accepted' ? 'signed' : r.quote_status === 'submitted' ? 'sent' : r.quote_status;
  return {
    state,
    // A quote with no version rows was sent once and never revised, as Proposals reads it.
    version: Number(r.quote_version ?? 1),
    on: day(state === 'sent' ? r.version_sent_at ?? r.quote_sent_at : r.decided_at),
    price_cents: toCents(r.price),
  };
}

function deliverablesOf(r: Row) {
  const n = { total: Number(r.d_total ?? 0), sent: Number(r.d_sent ?? 0), signed_off: Number(r.d_signed ?? 0), disputed: Number(r.d_disputed ?? 0) };
  const state = n.disputed ? 'disputed'
    : n.total && n.signed_off === n.total ? 'signed_off'
      : n.sent ? 'sent'
        : n.total ? 'not_sent'
          : r.engagement_id != null ? 'not_handed_off' : 'not_started';
  return { state, ...n, on: day(state === 'disputed' ? r.d_disputed_on : r.d_sent_at) };
}

/** One invoice per engagement. It is held while the client disputes a deliverable, so it is not called late then. */
function collectionOf(r: Row, today: string) {
  const none = { invoice_number: null, total_cents: null, currency: null, due_on: null };
  if (r.invoice_number == null) return { state: r.invoiced_at ? 'not_recorded' : 'not_invoiced', on: day(r.invoiced_at), ...none, collected_cents: r.invoiced_at ? null : 0 };
  const due = day(r.due_at);
  const state = r.invoice_status !== 'issued' ? r.invoice_status : Number(r.d_disputed) ? 'on_hold' : due && due < today ? 'late' : 'invoiced';
  return {
    state,
    on: day(state === 'paid' ? r.paid_at : state === 'void' ? r.invoice_updated_at : state === 'on_hold' ? r.d_disputed_on : r.issued_at),
    invoice_number: r.invoice_number, total_cents: Number(r.total_cents), currency: r.currency, due_on: due,
    collected_cents: state === 'paid' ? Number(r.total_cents) : 0,
  };
}

/** The retainer is the only thing that recurs. A signed or paid engagement without one renews nothing. */
function renewalOf(r: Row, today: string) {
  if (r.retainer_id == null) return { state: 'none', on: null };
  if (r.ended_at) return { state: 'ended', on: day(r.ended_at) };
  const on = day(r.renews_at);
  return { state: on == null ? 'no_date' : on < today ? 'date_passed' : 'renews', on };
}

function dto(r: Row, today: string) {
  return {
    need_id: Number(r.need_id), uid: r.uid ?? null, client: r.client ?? null, title: r.need_there ? r.title : 'A need the client deleted',
    need_open: takesQuotes(r), revision: Number(r.revision ?? 0),
    owner: r.owner_user_id == null ? null : { user_id: Number(r.owner_user_id), name: personName(r.owner_name) },
    buyer_criterion: r.buyer_criterion ?? null, next_action: r.next_action ?? null, next_action_on: r.next_action_on ?? null,
    qualified_on: r.qualified_on ?? null,
    scope: scopeOf(r), deliverables: deliverablesOf(r), collection: collectionOf(r, today), renewal: renewalOf(r, today),
    handed_off: r.handed_off_at ? { on: day(r.handed_off_at), by: personName(r.handed_off_by_name), starts_on: r.delivery_starts_on ?? null } : null,
    engagement_uid: r.engagement_uid ?? null,
  };
}

/** One opportunity as this person's functions show it. A denied state says why, and is never a 0. */
function shown(r: Row, today: string, a?: Access) {
  const o = dto(r, today);
  if (!a?.sees) return o;
  const { missing: _m, contact: _c, contact_reason: _r, lost_reason: _l, ...kept } = limitItem<Row>({ ...o, missing: [] }, a);
  return { ...kept, ...(a.sees.next_action === 'denied' ? { buyer_criterion: null } : {}) } as unknown as typeof o;
}

/** Why an opportunity is no longer worked here, or null. A lost bid is on Proposals and a pass is on Leads, each with its reason. */
function closedReason(r: Row): string | null {
  if (r.quote_status === 'rejected') return 'This proposal was lost. Its record is on Proposals.';
  if (r.quote_status === 'withdrawn') return 'This proposal was withdrawn. Its record is on Proposals.';
  if (r.quote_id == null && r.passed_reason) return 'You passed on this lead. Un-pass it on Leads first.';
  if (r.quote_status !== 'accepted' && !r.need_there) return 'The client deleted this need.';
  if (r.quote_id == null && !takesQuotes(r)) return 'The client closed this need.';
  return null;
}

/** `GET /`: the firm's live opportunities, soonest next action first, those with no date last. */
export async function partnerOpportunityList(env: Env, firm: Firm, q: { offset?: string }, now = new Date()) {
  const offset = q.offset == null || q.offset === '' ? 0 : Number(q.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Refused(400, 'That page link is no longer valid. Start again from the first page.', 'offset');
  const all = await facts(env, firm, null, offset);
  const today = now.toISOString().slice(0, 10);
  return { items: all.slice(0, PAGE).map((r) => shown(r, today, firm.access)), next_offset: all.length > PAGE ? offset + PAGE : null, read_at: now.toISOString(), people: await firmPeople(env, firm.partnerId) };
}

/** The one read of a single opportunity, and its access rule: the firm's own quote or record, or a need that still takes quotes. */
async function one(env: Env, firm: Firm, needId: number): Promise<Row> {
  const [r] = await facts(env, firm, needId);
  if (!r || (r.quote_id == null && r.uid == null && !takesQuotes(r)) || outsideCompany(r.company_id, firm.companyId)) throw noSuch();
  return r;
}

async function firmPeople(env: Env, partnerId: number) {
  const rows = await env.DB.prepare('SELECT id, name FROM users WHERE partner_id = ? AND is_active = 1 ORDER BY name, id').bind(partnerId).all<Row>();
  return (rows.results ?? []).map((u) => ({ user_id: Number(u.id), name: personName(u.name) }));
}

async function member(env: Env, partnerId: number, v: unknown, field: string): Promise<number> {
  const id = typeof v === 'number' ? v : NaN;
  const row = Number.isSafeInteger(id) && id > 0
    ? await env.DB.prepare('SELECT id FROM users WHERE id = ? AND partner_id = ? AND is_active = 1').bind(id, partnerId).first() : null;
  if (!row) throw new Refused(400, 'Choose someone in your firm', field);
  return id;
}

const disputeDto = (x: Row) => ({
  uid: x.uid, reason: x.reason, on: x.disputed_on, version: x.deliverable_version ?? null, recorded_by: personName(x.recorded_by_name),
  answer: x.answer ?? null, answered_on: x.answered_on ?? null, answered_by: personName(x.answered_by_name),
});

/** The firm's own deliverables: one engagement's, or the ones named. */
async function deliverableRows(env: Env, firm: Firm, by: { engagement: number } | { ids: number[] }): Promise<Row[]> {
  const rows = await env.DB.prepare(`SELECT d.id, d.title, d.version, d.sent_at, d.signed_off_at, d.due_on, d.delivers_user_id, u.name AS delivers_name, e.need_id, o.uid AS opportunity_uid
    FROM engagement_deliverables d JOIN engagements e ON e.id = d.engagement_id
    LEFT JOIN partner_opportunities o ON o.need_id = e.need_id AND o.partner_id = e.partner_id
    LEFT JOIN users u ON u.id = d.delivers_user_id
    WHERE e.partner_id = ?1 AND (d.engagement_id = ?2 OR d.id IN (SELECT value FROM json_each(?3))) ORDER BY d.id`)
    .bind(firm.partnerId, 'engagement' in by ? by.engagement : null, JSON.stringify('ids' in by ? by.ids : [])).all<Row>();
  return rows.results ?? [];
}

/** What the opportunity adds to each deliverable: when it is due, who delivers it, and what the client disputed. */
async function deliveryRows(env: Env, rows: Row[], a?: Access) {
  const found = rows.length ? await env.DB.prepare(`SELECT x.*, ru.name AS recorded_by_name, au.name AS answered_by_name FROM engagement_deliverable_disputes x
      LEFT JOIN users ru ON ru.id = x.recorded_by LEFT JOIN users au ON au.id = x.answered_by
      WHERE x.deliverable_id IN (SELECT value FROM json_each(?)) ORDER BY x.id`).bind(JSON.stringify(rows.map((d) => Number(d.id)))).all<Row>() : { results: [] as Row[] };
  // Finance reads whether the client accepted it, and nothing about the work.
  const acceptance = !!a && !maySee(a, 'work');
  return rows.map((d) => {
    const disputes = (found.results ?? []).filter((x) => Number(x.deliverable_id) === Number(d.id)).map(disputeDto);
    const open = disputes.some((x) => x.answered_on == null);
    return {
      deliverable_id: Number(d.id), need_id: Number(d.need_id), opportunity_uid: d.opportunity_uid ?? null,
      title: d.title, version: d.version ?? null, sent_on: day(d.sent_at), signed_off_on: day(d.signed_off_at),
      due_on: acceptance ? null : d.due_on ?? null, delivers: acceptance || d.delivers_user_id == null ? null : { user_id: Number(d.delivers_user_id), name: personName(d.delivers_name) },
      state: d.signed_off_at ? 'signed_off' : open ? 'disputed' : d.sent_at ? 'sent' : 'not_sent', disputes: acceptance ? [] : disputes,
    };
  });
}

/** `GET /:need`: one opportunity, its versions, its deliverables, who can own it, and the scope a hand-off starts from. */
export async function partnerOpportunityDetail(env: Env, firm: Firm, needId: number, now = new Date()) {
  const r = await one(env, firm, needId);
  const [versions, deliverables, people] = await Promise.all([
    env.DB.prepare('SELECT version, change_summary, price_cents, created_at FROM quote_versions WHERE quote_id = ? ORDER BY version').bind(r.quote_id ?? 0).all<Row>(),
    deliverableRows(env, firm, { engagement: Number(r.engagement_id ?? 0) }),
    firmPeople(env, firm.partnerId),
  ]);
  const closed = closedReason(r);
  const a = firm.access;
  // The price history is every version's price and what changed. Finance reads only the version that was signed, without its scope.
  const history = (versions.results ?? []).map((v) => ({ version: Number(v.version), change: v.change_summary, price_cents: v.price_cents == null ? null : Number(v.price_cents), on: day(v.created_at) }));
  const all = !a || maySee(a, 'unsigned'), work = !a || maySee(a, 'work');
  return {
    opportunity: shown(r, now.toISOString().slice(0, 10), a), read_at: now.toISOString(), people, closed,
    need: work ? r.description ?? null : null, scope_text: work ? r.quote_deliverables ?? null : null,
    versions: all ? history : maySee(a, 'signed') ? history.slice(-1).map((v) => ({ ...v, change: null })) : [],
    ...(a?.sees ? { limited: limitedOf(a) } : {}),
    deliverables: await deliveryRows(env, deliverables, a),
    handoff: a?.sees && !a.edits.includes('scope') ? notYours(a) : handoffBlock(r)?.sentence ?? null,
  };
}

/** `GET /deliverables?ids=`: the same facts for rows of the Deliverables log. Ids the firm does not own are left out. */
export async function partnerDeliveryFacts(env: Env, firm: Firm, raw: string | undefined) {
  const ids = String(raw ?? '').split(',').filter(Boolean).map(Number);
  if (!ids.length || ids.length > 300 || ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Refused(400, 'Name between 1 and 300 deliverables', 'ids');
  return { items: await deliveryRows(env, await deliverableRows(env, firm, { ids }), firm.access), ...(firm.access?.sees ? { limited: limitedOf(firm.access) } : {}) };
}

const optional = (v: unknown, max: number, field: string, name: string) => (v == null || v === '' ? null : words(v, max, field, name));
function date(v: unknown, field: string): string | null {
  if (v == null || v === '') return null;
  const d = calendarDay(v);
  if (!d) throw new Refused(400, 'Give a real date, written YYYY-MM-DD', field);
  return d;
}

/**
 * `PUT /:need`: who owns it, what happens next and when, and what the buyer judges it by. A field left out keeps its value.
 * It is qualified from the day all four are first there. The need and the firm are the key, so a repeat makes no second row.
 */
export async function saveOpportunity(env: Env, firm: Firm, user: User, needId: number, b: Body, now = new Date()) {
  const r = await one(env, firm, needId);
  const closed = closedReason(r);
  if (closed) throw new Refused(409, closed, null, { code: 'opportunity_closed' });
  const revision = Number(r.revision ?? 0);
  if (!Number.isSafeInteger(b.revision)) throw new Refused(400, 'Send the revision you opened', 'revision');
  if (b.revision !== revision) throw changed('opportunity');
  const has = (k: string) => b[k] !== undefined;
  const next = {
    owner_user_id: !has('owner_user_id') || b.owner_user_id === r.owner_user_id ? r.owner_user_id ?? null : b.owner_user_id == null ? null : await member(env, firm.partnerId, b.owner_user_id, 'owner_user_id'),
    buyer_criterion: has('buyer_criterion') ? optional(b.buyer_criterion, 500, 'buyer_criterion', 'The buyer criterion') : r.buyer_criterion ?? null,
    next_action: has('next_action') ? optional(b.next_action, 300, 'next_action', 'The next action') : r.next_action ?? null,
    next_action_on: has('next_action_on') ? date(b.next_action_on, 'next_action_on') : r.next_action_on ?? null,
  };
  const at = now.toISOString();
  const qualified = Object.values(next).every((v) => v != null) ? r.qualified_on ?? at.slice(0, 10) : null;
  const values = [next.owner_user_id, next.buyer_criterion, next.next_action, next.next_action_on, qualified];
  const res = r.uid == null
    ? await env.DB.prepare(`INSERT INTO partner_opportunities (uid, partner_id, need_id, owner_user_id, buyer_criterion, next_action, next_action_on, qualified_on, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (partner_id, need_id) DO NOTHING`).bind(newUid(), firm.partnerId, needId, ...values, user.id, at, at).run()
    : await env.DB.prepare(`UPDATE partner_opportunities SET owner_user_id = ?, buyer_criterion = ?, next_action = ?, next_action_on = ?, qualified_on = ?, updated_at = ?, revision = revision + 1
        WHERE partner_id = ? AND need_id = ? AND revision = ?`).bind(...values, at, firm.partnerId, needId, revision).run();
  if (res.meta.changes !== 1) throw changed('opportunity');
  await logActorAct(env, user, 'partner_opportunity_saved', { need_id: needId, partner_id: firm.partnerId, revision: revision + 1 });
  return partnerOpportunityDetail(env, firm, needId, now);
}

/** Why the signed scope cannot go to Delivery yet, or null when it can. */
function handoffBlock(r: Row): Refused | null {
  const no = (sentence: string, code: string) => new Refused(409, sentence, null, { code });
  if (r.handed_off_at) return no('This was already handed off. Add a deliverable in Delivery instead.', 'handed_off');
  if (r.quote_status !== 'accepted' || r.engagement_id == null) return no('The client has not signed a proposal yet, so there is nothing to hand off.', 'nothing_signed');
  if (!['accepted', 'in_progress'].includes(r.engagement_status)) return no(`This engagement is already ${r.engagement_status}, so nothing more is handed off.`, 'engagement_closed');
  if (!r.qualified_on) return no('Record the owner, the buyer criterion, the next action and its date first.', 'not_qualified');
  return null;
}

/** `POST /:need/handoff`: the signed scope becomes deliverable rows, all or none, once. The client is not told. */
export async function handOff(env: Env, firm: Firm, user: User, needId: number, b: Body, now = new Date()) {
  const r = await one(env, firm, needId);
  const block = handoffBlock(r);
  if (block) throw block;
  if (b.revision !== Number(r.revision)) throw changed('opportunity');
  const delivers = await member(env, firm.partnerId, b.delivers_user_id, 'delivers_user_id');
  const starts = date(b.starts_on, 'starts_on');
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > HANDOFF_MAX) throw new Refused(400, `List between 1 and ${HANDOFF_MAX} deliverables`, 'items');
  const there = await env.DB.prepare('SELECT title FROM engagement_deliverables WHERE engagement_id = ?').bind(r.engagement_id).all<{ title: string }>();
  const seen = new Set((there.results ?? []).map((d) => d.title.trim().toLowerCase()));
  const items = b.items.map((raw, i) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Body;
    const title = words(item.title, 200, `items.${i}.title`, 'A deliverable’s title');
    if (seen.has(title.toLowerCase())) throw new Refused(409, `“${title}” is already one of this client’s deliverables`, `items.${i}.title`, { code: 'deliverable_exists' });
    seen.add(title.toLowerCase());
    return { uid: newUid(), title, due_on: date(item.due_on, `items.${i}.due_on`) };
  });
  const at = now.toISOString(); const handoff = newUid();
  // The rows are written only if THIS hand-off claimed the opportunity, so two people pressing at once make one set.
  const [claim] = await env.DB.batch([
    env.DB.prepare(`UPDATE partner_opportunities SET handoff_uid = ?, handed_off_at = ?, handed_off_by = ?, delivery_starts_on = ?, updated_at = ?, revision = revision + 1
      WHERE partner_id = ? AND need_id = ? AND revision = ?
        AND EXISTS (SELECT 1 FROM engagements e WHERE e.id = ? AND e.status IN ('accepted', 'in_progress'))`)
      .bind(handoff, at, user.id, starts, at, firm.partnerId, needId, b.revision, r.engagement_id),
    ...items.map((d) => env.DB.prepare(`INSERT INTO engagement_deliverables (uid, engagement_id, title, version, due_on, delivers_user_id, created_at, updated_at)
      SELECT ?, ?, ?, 'v1', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM partner_opportunities WHERE handoff_uid = ?)`)
      .bind(d.uid, r.engagement_id, d.title, d.due_on, delivers, at, at, handoff)),
  ]);
  if (claim.meta.changes !== 1) throw changed('opportunity');
  await logActorAct(env, user, 'partner_opportunity_handed_off', { need_id: needId, partner_id: firm.partnerId, engagement_id: Number(r.engagement_id), deliverables: items.length });
  return { added: items.length, ...await partnerOpportunityDetail(env, firm, needId, now) };
}

async function ownDeliverable(env: Env, firm: Firm, id: number): Promise<Row> {
  const d = await env.DB.prepare(`SELECT d.*, e.partner_id FROM engagement_deliverables d JOIN engagements e ON e.id = d.engagement_id WHERE d.id = ? AND e.partner_id = ?`).bind(id, firm.partnerId).first<Row>();
  if (!d) throw new Refused(404, 'No such deliverable');
  return d;
}
const factsOf = async (env: Env, firm: Firm, id: number) => (await partnerDeliveryFacts(env, firm, String(id))).items[0];

/** `POST /deliverables/:id/disputes`: what the client disputes about something that was sent, in the firm's record of it. */
export async function recordDispute(env: Env, firm: Firm, user: User, id: number, b: Body, now = new Date()) {
  const d = await ownDeliverable(env, firm, id);
  if (!d.sent_at) throw new Refused(409, 'This was not sent yet, so the client has nothing to dispute.', null, { code: 'not_sent' });
  if (d.signed_off_at) throw new Refused(409, 'The client signed this off.', null, { code: 'signed_off' });
  const reason = words(b.reason, 1000, 'reason', 'What the client disputes');
  const last = await env.DB.prepare('SELECT MAX(answered_on) AS answered_on FROM engagement_deliverable_disputes WHERE deliverable_id = ?').bind(id).first<{ answered_on: string | null }>();
  const sent = day(d.sent_at)!;
  const [after, follows] = last?.answered_on && last.answered_on > sent ? [last.answered_on, 'the last answer'] : [sent, 'it was sent'];
  const on = happened(b.on, 'on', now, after, follows);
  let res;
  try {
    res = await env.DB.prepare(`INSERT INTO engagement_deliverable_disputes (uid, deliverable_id, deliverable_version, reason, disputed_on, recorded_by, recorded_at)
      SELECT ?, id, version, ?, ?, ?, ? FROM engagement_deliverables WHERE id = ? AND sent_at IS NOT NULL AND signed_off_at IS NULL`).bind(newUid(), reason, on, user.id, now.toISOString(), id).run();
  } catch (e) {
    if (isUnique(e)) throw new Refused(409, 'A dispute is already open on this deliverable. Answer it first.', null, { code: 'dispute_open' });
    throw e;
  }
  if (res.meta.changes !== 1) throw changed('deliverable');
  await logActorAct(env, user, 'delivery_deliverable_disputed', { deliverable_id: id, engagement_id: Number(d.engagement_id) });
  return factsOf(env, firm, id);
}

/** `POST /deliverables/:id/disputes/:dispute/answer`: how the firm put it right. It does not make the deliverable accepted. */
export async function answerDispute(env: Env, firm: Firm, user: User, id: number, dispute: string, b: Body, now = new Date()) {
  const d = await ownDeliverable(env, firm, id);
  const x = await env.DB.prepare('SELECT id, disputed_on FROM engagement_deliverable_disputes WHERE uid = ? AND deliverable_id = ?').bind(dispute, id).first<Row>();
  if (!x) throw new Refused(404, 'No such dispute');
  const answer = words(b.answer, 1000, 'answer', 'How you put it right');
  const on = happened(b.on, 'on', now, x.disputed_on, 'the dispute');
  const res = await env.DB.prepare('UPDATE engagement_deliverable_disputes SET answer = ?, answered_on = ?, answered_by = ?, answered_at = ? WHERE id = ? AND answered_on IS NULL')
    .bind(answer, on, user.id, now.toISOString(), x.id).run();
  if (res.meta.changes !== 1) throw new Refused(409, 'This dispute was already answered.', null, { code: 'dispute_answered' });
  await logActorAct(env, user, 'delivery_dispute_answered', { deliverable_id: id, engagement_id: Number(d.engagement_id) });
  return factsOf(env, firm, id);
}
