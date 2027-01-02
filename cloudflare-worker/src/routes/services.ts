/**
 * Task #1 (AG) — Service Offerings (founder-marketplace catalog).
 *
 * Mounted at /api/services. All endpoints authenticated.
 *
 *   GET    /offerings             — list (filter q, category)
 *   GET    /offerings/:id         — read one
 *   POST   /offerings             — create (provider/admin)
 *   PUT    /offerings/:id         — update (owner/admin)
 *   DELETE /offerings/:id         — delete (owner/admin)
 *   POST   /offerings/:id/engage  — founder requests this offering
 *   GET    /requests?side=        — the requests I sent, or the ones made to me (#11284)
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { activeCompanyFor } from '../middleware/activeCompany';
import { offeringOwned } from '../services/profileWriteGates';
import { canAccessProject } from '../services/projectAccess';
import { notify } from '../services/notify';
import { refuse } from '../util/refusal';
import { isAdmin, isPartner } from './_t13t14t15_helpers';
import {
  REQUEST_MEASURE_BASIS, REQUEST_MEASURE_NOTE, REQUEST_VALUE_NOTE,
  requestMeasures, sumRequestMeasures, sumQuotedValues, type RequestMeasures,
} from '../services/serviceMeasures';

const services = new Hono<{ Bindings: Env }>();

type Offering = {
  id: number;
  uid: string;
  owner_user_id: number;
  title: string;
  category: string | null;
  summary: string | null;
  price_usd: number | null;
  price_cents: number | null;
  engagement_model: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
  requested?: number;
  pending?: number;
  booked?: number;
  delivered?: number;
  invoiced?: number;
  paid?: number;
  cancelled?: number;
  quoted_total?: number | null;
  unquoted?: number;
};

/**
 * How a service is charged — the `po1` artboard's `Model` column.
 *
 * NOT `category`, WHICH IS ABOUT SOMETHING ELSE. `category` names the SUBJECT
 * of the work ("design", "revops"); this names the shape of the deal, and the
 * artboard's instNote turns on the difference: "Seat services price monthly and
 * carry a granted scope; fixed services price once."
 */
const MODELS = ['fixed', 'retainer', 'seat'];

type SerializedOffering = Omit<Offering, 'is_active' | 'requested' | 'pending' | 'booked' | 'delivered' | 'invoiced' | 'paid' | 'cancelled'>
  & { is_active: boolean; requests: RequestMeasures };
function serialize(o: Offering): SerializedOffering {
  return {
    id: o.id,
    uid: o.uid,
    owner_user_id: o.owner_user_id,
    title: o.title,
    category: o.category,
    summary: o.summary,
    // BOTH, AND THE INTEGER IS THE CANONICAL ONE. `price_usd` is a REAL read in
    // fifty-two places and stays for them; `price_cents` (migration 227) is what
    // the catalog reads and writes, because the artboard's own instMeta is
    // "Prices stored as integers, formatted once". Every write below sets the
    // two together, so a reader of either gets the same number.
    price_usd: o.price_usd,
    // RESOLVED HERE, WHICH IS WHY MIGRATION 227 CARRIES NO BACKFILL. A row
    // priced before that migration has `price_cents` null and `price_usd` set;
    // deriving it in SQL would have meant a migration READING a column only
    // some definitions of this multiply-defined table carry, which
    // `check-migration-column-shapes` refuses on the grounds that it cannot be
    // sure the shape carrying it won. One expression, one place — "formatted
    // once", as the artboard's instMeta puts it.
    price_cents: o.price_cents ?? (o.price_usd == null ? null : Math.round(o.price_usd * 100)),
    engagement_model: o.engagement_model ?? null,
    // Counted from `service_engagements` by status, joined rather than stored.
    // All zero on the single-row reads, which do not join (#4696). There is no
    // `sold`: a request is not a sale until it is booked.
    requests: requestMeasures(o as unknown as Record<string, unknown>),
    quoted_total: o.quoted_total ?? null,
    unquoted: o.unquoted ?? 0,
    is_active: !!o.is_active,
    created_at: o.created_at,
    updated_at: o.updated_at,
  };
}

/**
 * The two money columns, derived from one input, so a write cannot set one.
 *
 * `price_cents` is what a person typed, as an integer. `price_usd` follows from
 * it by division rather than being taken from the request separately — which is
 * the whole of what keeps the legacy readers agreeing with the catalog.
 */
function priceFrom(input: unknown): { cents: number | null; usd: number | null } {
  if (input == null || input === '') return { cents: null, usd: null };
  const n = Number(input);
  if (!Number.isFinite(n) || n < 0) return { cents: null, usd: null };
  const cents = Math.round(n * 100);
  return { cents, usd: cents / 100 };
}


services.get('/offerings', async (c) => {
  const user = await requireAuth(c);
  const q = (c.req.query('q') || '').trim().toLowerCase();
  const category = (c.req.query('category') || '').trim();
  // Wave 1a — `?mine=1` returns the caller's OWN catalog for the Operations →
  // Capabilities tab, including inactive drafts (an owner manages the whole
  // set; the marketplace listing below stays active-only for everyone else).
  const mine = c.req.query('mine') === '1';
  // Qualified, because the SELECT below aliases the table to join the sold
  // count. `id` is on both `service_offerings` and `service_engagements`, so an
  // unqualified predicate in a correlated query is a bug waiting for the day
  // someone filters on one.
  let where = mine ? 'o.owner_user_id = ?' : 'o.is_active = 1';
  const params: (string | number)[] = mine ? [user.id] : [];
  // Company scoping, stage 8. Only the `?mine=1` arm narrows: it answers "what
  // does MY agency offer", which is a claim about a firm. The marketplace arm
  // below it is the founder-facing catalog and must keep showing every active
  // offering — narrowing a catalog hides the providers a founder could hire
  // and makes the switcher look broken. Same rule as the deal list in stage 6.
  //
  // An offering with a NULL company_id belongs to an owner with no primary
  // company and stays visible under every one of theirs.
  if (mine) {
    const companyId = await activeCompanyFor(c, user);
    if (companyId !== null) {
      where += ' AND (o.company_id = ? OR o.company_id IS NULL)';
      params.push(companyId);
    }
  }
  if (category) { where += ' AND o.category = ?'; params.push(category); }
  if (q) {
    where += " AND (instr(lower(o.title), ?) > 0 OR instr(lower(COALESCE(o.summary, '')), ?) > 0)";
    params.push(q, q);
  }
  const rawPage = Number(c.req.query('page') ?? 1);
  const pageSize = 200;
  if (!Number.isSafeInteger(rawPage) || rawPage < 1 || rawPage > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
    return c.json({ detail: 'Invalid page' }, 400);
  }
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM service_offerings o WHERE ${where}`)
    .bind(...params).first<{ n: number }>();
  // `sold` COMES FROM THE ENGAGEMENT TABLE, NOT FROM A COUNTER ON THE ROW. A
  // stored count drifts the moment an engagement is deleted; a correlated count
  // cannot. `service_engagements` (migration 034) carries `offering_id` and has
  // a writer in this same file.
  // `requests` IS A SET OF COUNTS BY STATUS, never a price (#4696). This was
  // `sold`, a count of every non-cancelled request, which the catalogue page
  // multiplied by the entry's CURRENT price and labelled "Booked to date": a
  // pending request read as a sale and a reprice restated the history. The
  // definitions live in services/serviceMeasures.ts.
  const rows = await c.env.DB.prepare(
    `SELECT o.*,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id) AS requested,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status = 'pending') AS pending,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status IN ('accepted', 'in_progress', 'delivered', 'reviewed', 'invoiced', 'paid')) AS booked,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status IN ('delivered', 'reviewed', 'invoiced', 'paid')) AS delivered,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status IN ('invoiced', 'paid')) AS invoiced,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status = 'paid') AS paid,
            (SELECT COUNT(*) FROM service_engagements se WHERE se.offering_id = o.id
                AND se.status = 'cancelled') AS cancelled,
            (SELECT SUM(se.quoted_price_cents) FROM service_engagements se
                WHERE se.offering_id = o.id) AS quoted_total,
            (SELECT COUNT(*) FROM service_engagements se
                WHERE se.offering_id = o.id AND se.quoted_price_cents IS NULL) AS unquoted
       FROM service_offerings o WHERE ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`,
  ).bind(...params, pageSize, (rawPage - 1) * pageSize).all<Offering>();
  const items = (rows.results || []).map(serialize);
  return c.json({
    items,
    page: rawPage,
    page_size: pageSize,
    total: Number(total?.n ?? 0),
    has_more: rawPage * pageSize < Number(total?.n ?? 0),
    measures_scope: 'page',
    // This rollup covers only the offerings returned in this response.
    measures: sumRequestMeasures(items),
    measures_basis: REQUEST_MEASURE_BASIS,
    measures_note: REQUEST_MEASURE_NOTE,
    ...sumQuotedValues(items),
    booked_value_note: REQUEST_VALUE_NOTE,
  });
});

services.get('/offerings/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  const row = await c.env.DB.prepare('SELECT * FROM service_offerings WHERE id = ?')
    .bind(id).first<Offering>();
  if (!row) return c.json({ detail: 'Offering not found' }, 404);
  if (!row.is_active) {
    const companyId = await activeCompanyFor(c, user);
    const owned = await c.env.DB.prepare(
      `SELECT * FROM service_offerings WHERE id = ? AND owner_user_id = ?
        AND (? IS NULL OR company_id IS NULL OR company_id = ?)`,
    ).bind(id, user.id, companyId, companyId).first<Offering>();
    if (!owned) return c.json({ detail: 'Offering not found' }, 404);
    return c.json(serialize(owned));
  }
  return c.json(serialize(row));
});

services.post('/offerings', async (c) => {
  const user = await requireAuth(c);
  if (!isPartner(user) && !isAdmin(user)) return c.json({ detail: 'Forbidden' }, 403);
  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const title = String(body?.title || '').trim();
  if (!title) return c.json({ detail: 'title required' }, 400);
  const summary = body?.summary ? String(body.summary).slice(0, 4000) : null;
  const category = body?.category ? String(body.category).slice(0, 80) : null;
  // `price_usd` stays the request's field name — fifty-two callers send it —
  // and `priceFrom` turns it into the pair the row stores.
  const price = priceFrom(body?.price_usd);
  const model = MODELS.includes(String(body?.engagement_model || '')) ? String(body.engagement_model) : null;
  const uid = crypto.randomUUID();
  const now = new Date().toISOString();
  // The agency is recorded at creation, alongside the owner. A creator with no
  // company selected records NULL rather than a guess at their primary — the
  // honest answer when they never named a firm, and one that keeps the
  // offering visible under all of them.
  const companyId = await activeCompanyFor(c, user);
  const r = await c.env.DB.prepare(
    `INSERT INTO service_offerings (uid, owner_user_id, title, category, summary, price_usd, price_cents, engagement_model, is_active, created_at, updated_at, company_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(uid, user.id, title.slice(0, 200), category, summary,
         price.usd, price.cents, model, now, now, companyId).run();
  const fresh = await c.env.DB.prepare('SELECT * FROM service_offerings WHERE id = ?')
    .bind(r.meta.last_row_id).first<Offering>();
  return c.json(serialize(fresh as Offering));
});

/**
 * The write gate for PUT and DELETE, now also asking WHICH AGENCY.
 *
 * This is an authorisation check, not a filter — its answer becomes a 404 —
 * so the company test runs only AFTER ownership has been established, and an
 * admin is exempt from both. Ordering it the other way would let a company id
 * decide access on a row the caller does not own.
 *
 * A NULL company on the row means the owner recorded no agency for it, and it
 * stays editable under any of theirs.
 */
async function ensureOwnerOr404(
  env: Env, id: number, user: User, companyId: number | null,
): Promise<Offering | null> {
  // D1595 (#3868): the rule lives in services/profileWriteGates.ts, shared with Fill's scope for this table.
  return offeringOwned<Offering & { id: number; owner_user_id: number }>(env, id, user, companyId);
}

services.put('/offerings/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  const row = await ensureOwnerOr404(c.env, id, user, await activeCompanyFor(c, user));
  if (!row) return c.json({ detail: 'Offering not found' }, 404);
  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  const title = body?.title != null ? String(body.title).slice(0, 200) : row.title;
  const summary = body?.summary !== undefined ? (body.summary ? String(body.summary).slice(0, 4000) : null) : row.summary;
  const category = body?.category !== undefined ? (body.category ? String(body.category).slice(0, 80) : null) : row.category;
  const price = body?.price_usd !== undefined
    ? priceFrom(body.price_usd)
    : { cents: row.price_cents ?? null, usd: row.price_usd };
  const model = body?.engagement_model !== undefined
    ? (MODELS.includes(String(body.engagement_model || '')) ? String(body.engagement_model) : null)
    : (row.engagement_model ?? null);
  const isActive = body?.is_active !== undefined ? (body.is_active ? 1 : 0) : row.is_active;
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE service_offerings SET title = ?, summary = ?, category = ?, price_usd = ?, price_cents = ?, engagement_model = ?, is_active = ?, updated_at = ? WHERE id = ?`,
  ).bind(title, summary, category, price.usd, price.cents, model, isActive, now, id).run();
  const fresh = await c.env.DB.prepare('SELECT * FROM service_offerings WHERE id = ?')
    .bind(id).first<Offering>();
  return c.json(serialize(fresh as Offering));
});

services.delete('/offerings/:id', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  const row = await ensureOwnerOr404(c.env, id, user, await activeCompanyFor(c, user));
  if (!row) return c.json({ detail: 'Offering not found' }, 404);
  const [archived, deleted] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE service_offerings SET is_active = 0, updated_at = datetime('now')
        WHERE id = ? AND (EXISTS (SELECT 1 FROM service_engagements WHERE offering_id = ?)
          OR EXISTS (SELECT 1 FROM research_market_readings WHERE offering_id = ?))`,
    ).bind(id, id, id),
    c.env.DB.prepare(
      `DELETE FROM service_offerings WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM service_engagements WHERE offering_id = ?)
        AND NOT EXISTS (SELECT 1 FROM research_market_readings WHERE offering_id = ?)`,
    ).bind(id, id, id),
  ]);
  if (!archived.meta.changes && !deleted.meta.changes) return c.json({ detail: 'Offering not found' }, 404);
  return c.json({ ok: true, archived: Boolean(archived.meta.changes) });
});

services.post('/offerings/:id/engage', async (c) => {
  const user = await requireAuth(c);
  const id = Number(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ detail: 'Invalid id' }, 400);
  const offering = await c.env.DB.prepare('SELECT * FROM service_offerings WHERE id = ?')
    .bind(id).first<Offering>();
  if (!offering || !offering.is_active) return c.json({ detail: 'Offering not available' }, 404);
  if (offering.owner_user_id === user.id) return c.json({ detail: 'cannot engage own offering' }, 400);
  const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
  // The booking form sends `notes`; older callers send `note` (#11284).
  const given = body?.note ?? body?.notes;
  const note = given ? String(given).trim().slice(0, 2000) || null : null;
  // Somebody else's venture, one in Trash and one that does not exist answer alike. An advisor on a venture reads
  // it and does not book for it, so this asks for write access.
  let project: { id: number; founder_id: number | null; name: string | null } | null = null;
  if (body?.project_id != null && body.project_id !== '') {
    const projectId = Number(body.project_id);
    project = Number.isSafeInteger(projectId)
      ? await c.env.DB.prepare('SELECT id, founder_id, name FROM projects WHERE id = ? AND deleted_at IS NULL')
        .bind(projectId).first<{ id: number; founder_id: number | null; name: string | null }>()
      : null;
    if (!project || !(await canAccessProject(c.env, user, project, { write: true }))) {
      return refuse(c, 404, { code: 'project_not_found', message: 'That venture is not one you can book for. Choose another and try again.' });
    }
  }
  const uid = crypto.randomUUID();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO service_engagements (uid, offering_id, requester_user_id, owner_user_id, note, project_id, status, created_at, updated_at, quoted_price_cents, quoted_currency)
     SELECT ?, id, ?, owner_user_id, ?, ?, 'pending', datetime('now'), datetime('now'),
            COALESCE(price_cents, CAST(ROUND(price_usd * 100) AS INTEGER)),
            CASE WHEN price_cents IS NOT NULL OR price_usd IS NOT NULL THEN 'USD' END
       FROM service_offerings WHERE id = ? AND is_active = 1 AND owner_user_id <> ?`,
  ).bind(uid, user.id, note, project?.id ?? null, id, user.id).run();
  if (!inserted.meta.changes) return c.json({ detail: 'Offering not available' }, 404);
  await tellOwner(c.env, offering, user, project?.name ?? null, uid);
  return c.json({ ok: true, uid, status: 'pending', project_id: project?.id ?? null });
});

/** The firm hears of a request once it is stored. The note stays on the page; `notify` never throws. */
async function tellOwner(env: Env, offering: Offering, from: User, venture: string | null, uid: string): Promise<void> {
  const owner = await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(offering.owner_user_id)
    .first<{ role: string }>().catch(() => null);
  await notify(env, {
    userId: offering.owner_user_id, type: 'service_requested', category: 'deals', channels: ['in_app', 'email'],
    title: `New service request: ${offering.title}`,
    body: `${from.name || 'A founder'} asked for this service${venture ? ` for ${venture}` : ''}. Open your catalog to read the request.`,
    // The partner's own catalog, or the same list in the marketplace for an admin who publishes one.
    link: owner?.role === 'admin' ? '/build/marketplace?tab=offerings' : '/offers/catalog',
    payload: { request_uid: uid, offering_id: offering.id },
  });
}

/**
 * Both ends of a catalogue request (#11284). `side=sent` is what the caller asked for; `side=received` is what was
 * asked of them, narrowed to the agency they act for exactly as `?mine=1` narrows the catalog, so the two agree.
 * Each arm is keyed on the caller's own id, so nobody reads a request they are not part of, an admin included.
 */
services.get('/requests', async (c) => {
  const user = await requireAuth(c);
  const side = c.req.query('side');
  if (side !== 'sent' && side !== 'received') {
    return refuse(c, 400, { code: 'side_required', message: 'Ask for the requests you sent or the ones you received.' });
  }
  const page = Number(c.req.query('page') ?? 1);
  const pageSize = 50;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
    return refuse(c, 400, { code: 'invalid_page', message: 'That page does not exist.' });
  }
  const companyId = side === 'received' ? await activeCompanyFor(c, user) : null;
  const mine = [side, user.id, side, user.id, companyId, companyId];
  const total = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM service_engagements se JOIN service_offerings o ON o.id = se.offering_id
      WHERE ((? = 'sent' AND se.requester_user_id = ?) OR (? = 'received' AND se.owner_user_id = ?))
        AND (? IS NULL OR o.company_id IS NULL OR o.company_id = ?)`,
  ).bind(...mine).first<{ n: number }>();
  const rows = await c.env.DB.prepare(
    `SELECT se.uid, se.status, se.note, se.created_at, se.quoted_price_cents, se.quoted_currency,
            o.id AS offering_id, o.title AS offering_title, p.id AS project_id, p.name AS project_name,
            requester.name AS requester_name, owner.name AS owner_name
       FROM service_engagements se JOIN service_offerings o ON o.id = se.offering_id
       LEFT JOIN projects p ON p.id = se.project_id
       LEFT JOIN users requester ON requester.id = se.requester_user_id
       LEFT JOIN users owner ON owner.id = se.owner_user_id
      WHERE ((? = 'sent' AND se.requester_user_id = ?) OR (? = 'received' AND se.owner_user_id = ?))
        AND (? IS NULL OR o.company_id IS NULL OR o.company_id = ?)
      ORDER BY se.created_at DESC, se.id DESC LIMIT ? OFFSET ?`,
  ).bind(...mine, pageSize, (page - 1) * pageSize).all();
  const n = Number(total?.n ?? 0);
  return c.json({ items: rows.results ?? [], page, page_size: pageSize, total: n, has_more: page * pageSize < n });
});

export default services;
