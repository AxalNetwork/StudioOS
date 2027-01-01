/**
 * D601 (#998; the owner's answer 1A) — HQ moves a paid formation order on by
 * hand. Mounted at /api/admin/incorporations. Every endpoint gates on
 * requireAdmin, and every write is recorded through logAdminAction.
 *
 *   GET  /?scope=lab|all      → paid orders, each with its project's documents; lab keeps Lab ventures (D946)
 *   POST /:id/packet-ready    → { document_id } — the packet, a document of the order's project or company
 *   POST /:id/filed           → { filed_on: 'YYYY-MM-DD' } — the date it was filed with the state
 *
 * Nothing here assembles a packet or files with a state; it records what an
 * admin did (services/incorporationFiling.ts). D6686: each step is a
 * transition of the order's formation case, and a v2 case answers 409
 * `case_not_legacy`; URL, body and response are unchanged.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAdmin } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { listPaidOrders, markFiled, markPacketReady } from '../services/incorporationFiling';

const r = new Hono<{ Bindings: Env }>();

r.get('/', async (c) => {
  await requireAdmin(c);
  const scope = c.req.query('scope') || 'all';
  if (scope !== 'all' && scope !== 'lab') return c.json({ error: 'bad_scope', code: 'bad_scope', detail: 'scope is lab or all.' }, 400);
  return c.json({ orders: await listPaidOrders(c.env, { labOnly: scope === 'lab' }), scope });
});

r.post('/:id/packet-ready', async (c) => {
  const admin = await requireAdmin(c);
  const id = Number(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as { document_id?: unknown };
  // D6686 part 2: one log per step, this route's own (the owner's answer); the service is not handed the email.
  const out = await markPacketReady(c.env, id, body.document_id, admin.id);
  if (!out.ok) return c.json({ error: out.error }, out.status);
  await logAdminAction(c.env, admin.id, admin.email, 'incorporation_packet_ready', {
    incorporation_id: id, document_id: Number(body.document_id),
  });
  return c.json(out);
});

r.post('/:id/filed', async (c) => {
  const admin = await requireAdmin(c);
  const id = Number(c.req.param('id'));
  const body = (await c.req.json().catch(() => ({}))) as { filed_on?: unknown };
  const out = await markFiled(c.env, id, body.filed_on, admin.id);
  if (!out.ok) return c.json({ error: out.error }, out.status);
  // D1415 Part 3: the company's uid only; no name and no address in the log.
  await logAdminAction(c.env, admin.id, admin.email, 'incorporation_filed', {
    incorporation_id: id, filed_on: body.filed_on, company_uid: out.company && 'uid' in out.company ? out.company.uid : null,
  });
  return c.json(out);
});

export default r;
