/**
 * D10656 part 5 (#10656): a billing or access support request that carries a safe reference and no records (EAX-04).
 *
 * It files an ordinary Help ticket (the canvas's Q3, option A). The ticket says what the question is about, the reason
 * and the member's own words. It never holds an amount, an order, invoice or payment id, or another payer.
 *
 * THE PUBLIC COPY IS THE REFERENCE ALONE. A ticket is mirrored to a public tracker, so `mirrorIssueBody` leaves out the
 * description of a ticket that has a reference, on the first copy and on every later retry.
 *
 * SENT TWICE IS ONE TICKET. The reference is worked out from the member and the request's own key, and is unique.
 */
import type { Env } from '../types';
import { branchOf } from '../util/branch';
import { filingSnapshot } from './supportQueues';

export const SUPPORT_REASONS = {
  unrecognised_charge: "I don't recognise this charge",
  refund_or_credit: 'A refund or credit looks wrong',
  held_usage: "Held usage hasn't been confirmed",
  access: 'My access looks wrong',
  something_else: 'Something else',
} as const;
export type SupportReason = keyof typeof SUPPORT_REASONS;
export const DETAILS_MAX = 2000;

export interface SupportAsk { key: string; about: 'charge' | 'founder_lens' | 'billing'; orderRef: string | null; reason: SupportReason; details: string | null }
type Parsed = { ok: true; value: SupportAsk } | { ok: false; error: string };

export function parseSupportAsk(raw: any): Parsed {
  const bad = (error: string): Parsed => ({ ok: false, error });
  if (!raw || typeof raw !== 'object') return bad('The request could not be read.');
  if (typeof raw.request_key !== 'string' || !/^[0-9a-f-]{36}$/i.test(raw.request_key)) return bad('The request has no key.');
  if (!['charge', 'founder_lens', 'billing'].includes(raw.about)) return bad('Choose what it is about.');
  const orderRef = typeof raw.order_ref === 'string' && raw.order_ref ? raw.order_ref : null;
  if ((raw.about === 'charge') !== !!orderRef) return bad('A question about a charge names its order, and no other question does.');
  if (typeof raw.reason !== 'string' || !Object.hasOwn(SUPPORT_REASONS, raw.reason)) return bad('Choose what looks wrong.');
  if (raw.details != null && typeof raw.details !== 'string') return bad('The details could not be read.');
  const details = (raw.details ?? '').trim() || null;
  if (details && details.length > DETAILS_MAX) return bad(`Keep the details to ${DETAILS_MAX.toLocaleString('en-US')} characters.`);
  return { ok: true, value: { key: raw.request_key.toLowerCase(), about: raw.about, orderRef, reason: raw.reason, details } };
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export async function supportReference(userId: number, key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`support-request:${userId}:${key}`)));
  const chars = [...digest.slice(0, 8)].map((b) => ALPHABET[b % 32]).join('');
  return `SR-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** "Course, ordered 2026-11-14". Null when the member has no such order. */
async function chargeLabel(env: Env, userId: number, orderRef: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT items_json, created_at FROM orders WHERE order_ref = ? AND user_id = ?').bind(orderRef, userId).first<{ items_json: string | null; created_at: string | null }>();
  if (!row) return null;
  let name = '';
  try { name = String(JSON.parse(row.items_json || '[]')?.[0]?.name ?? '').trim().slice(0, 120); } catch { /* the date still says which */ }
  const day = /^\d{4}-\d{2}-\d{2}/.exec(row.created_at ?? '')?.[0];
  return `${name || 'An order'}, ordered ${day ?? 'on a date not recorded'}`;
}

export type Filed = { state: 'order_not_found' } | { state: 'filed' | 'already_filed'; reference: string; about: string; ticket: any };

export async function fileSupportRequest(env: Env, user: { id: number; name?: string | null; email?: string | null }, ask: SupportAsk): Promise<Filed> {
  const about = ask.about === 'charge' ? await chargeLabel(env, user.id, ask.orderRef!)
    : ask.about === 'founder_lens' ? 'Why I have access: Market Intelligence’s founder lens' : 'Something else in Billing and orders';
  if (!about) return { state: 'order_not_found' };
  const reference = await supportReference(user.id, ask.key);
  const filed = await filingSnapshot(env, user.id, branchOf(env));
  const description = [`Reference: ${reference}`, 'Section: Billing and orders', `About: ${about}`, `Reason: ${SUPPORT_REASONS[ask.reason]}`, ...(ask.details ? ['', ask.details] : [])].join('\n');
  const ticket = await env.DB.prepare(
    `INSERT INTO tickets (title, description, priority, type, category, submitted_by, user_id, support_reference, filed_persona, filed_role, filed_licence_uid, filed_branch_code)
     VALUES (?, ?, 'medium', 'task', 'billing', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
  ).bind(`Billing support request ${reference}`, description, user.name || user.email || null, user.id, reference,
    filed.filed_persona, filed.filed_role, filed.filed_licence_uid, filed.filed_branch_code).first<any>();
  if (ticket) return { state: 'filed', reference, about, ticket };
  const earlier = await env.DB.prepare('SELECT * FROM tickets WHERE support_reference = ? AND user_id = ?').bind(reference, user.id).first<any>();
  if (!earlier) throw new Error('support reference held by another ticket');
  // What was filed is what is answered, not what this repeat says.
  return { state: 'already_filed', reference, about: /^About: (.*)$/m.exec(earlier.description ?? '')?.[1] ?? about, ticket: earlier };
}
