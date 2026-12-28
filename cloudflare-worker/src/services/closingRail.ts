/**
 * D5918 (#5918, the Deals › Closing slice handed to S12) — Eadwyn's drafts on `/deals/closing` (canvas D6158,
 * DX17 and DX21), on the shared proposal-only rail (`railProposals.ts`, D9834).
 *
 *   closing:paper-summary  DX17. One draft per deal: what is still unsigned on the deal's envelopes and whose
 *                          signature it waits on. A proposal the member keeps, edits or discards on the rail. Where a
 *                          kept summary stays on the rail (owner, 10 Dec, D5918), so nothing else writes it.
 *   closing:condition-note A draft per IC condition on the deal: what the closing records show as evidence for it. It
 *                          stays on the rail like the summary (owner, 10 Dec): `ic_conditions` is never written, and
 *                          whether a condition is met or waived stays the member's own decision.
 *   closing:owner-due      DX21. One proposal per checklist item: an owner and a due date. Kept only by its own route
 *                          (`routes/closing_rail_run.ts`), which writes the item and its audit event in one batch,
 *                          and only while the item still holds the owner and due date the proposal was made from.
 *
 * Who runs and keeps them: the closing checklist's own writers, `requireRole('partner')` plus `canMoveRound` (an
 * admin, or the partner who leads the round), exactly as `PATCH /api/deals/:id/closing-checklist/items/:uid`.
 * Eadwyn proposes; it never decides the investment, signs, or moves money, and the prompts say so.
 */
import type { Env } from '../types';
import { dealHiddenFrom } from './dealPreparation';
import { UNTRUSTED_RULE, untrustedBlock } from './ai/untrusted';

export const CLOSING_PAGE = 'Investor · Deals · Closing';
export const PAPER_OPTION = 'closing:paper-summary';
export const OWNER_DUE_OPTION = 'closing:owner-due';
export const CONDITION_OPTION = 'closing:condition-note';
export const CLOSING_OPTIONS = [PAPER_OPTION, OWNER_DUE_OPTION, CONDITION_OPTION] as const;
export type ClosingOption = typeof CLOSING_OPTIONS[number];

const SUMMARY_MAX = 4000;
const CONDITION_NOTE_MAX = 2000;
const EVIDENCE_ITEMS_MAX = 50;
const ENVELOPES_MAX = 50;
const CANDIDATES_MAX = 25;
const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export class ClosingRunRefusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly sentence: string;
  constructor(status: number, code: string, sentence: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.sentence = sentence;
  }
}

export type ClosingInput = { option: ClosingOption; deal_id: number; item_uid: string | null; condition_uid?: string | null };

/** The run's own body: an option, a deal, for owner/due one checklist item, and for a condition note one condition. */
export function closingInput(body: any): ClosingInput {
  const option = body?.option;
  if (!(CLOSING_OPTIONS as readonly string[]).includes(option)) throw new ClosingRunRefusal(400, 'closing_input_invalid', 'Choose a supported Closing option.');
  const deal = Number(body?.deal_id);
  if (!Number.isSafeInteger(deal) || deal < 1) throw new ClosingRunRefusal(400, 'closing_input_invalid', 'Choose the deal to draft for.');
  let item: string | null = null;
  if (option === OWNER_DUE_OPTION) {
    if (typeof body?.item_uid !== 'string' || !UID_RE.test(body.item_uid)) throw new ClosingRunRefusal(400, 'closing_input_invalid', 'Choose one checklist item.');
    item = body.item_uid;
  }
  if (option === CONDITION_OPTION) {
    if (typeof body?.condition_uid !== 'string' || !UID_RE.test(body.condition_uid)) throw new ClosingRunRefusal(400, 'closing_input_invalid', 'Choose one condition.');
    return { option, deal_id: deal, item_uid: null, condition_uid: body.condition_uid };
  }
  return { option, deal_id: deal, item_uid: item };
}

export type OwnerDue = { owner_user_id: number | null; owner_label: string | null; due_date: string | null };
export type PaperContext = { kind: 'paper'; deal_id: number; envelopes: Array<{ uid: string; title: string; status: string; waiting_on: string[] }> };
export type ItemContext = {
  kind: 'item'; deal_id: number; item: { uid: string; label: string; state: string; note: string | null };
  basis: OwnerDue; candidates: Array<{ id: number; name: string }>;
};
export type ConditionContext = {
  kind: 'condition'; deal_id: number; condition: { uid: string; body: string; status: string };
  items: Array<{ label: string; state: string; note: string | null }>;
};
export type ClosingContext = PaperContext | ItemContext | ConditionContext;

/**
 * The deal's lead (or null), and whether the deal exists for this route. A deal a private preparation manages is
 * not found here, exactly as `routes/deals.ts` answers it on every `/:id/*` call (D5454, `transactional`).
 */
export async function dealLead(env: Env, dealId: number): Promise<{ exists: boolean; lead: number | null }> {
  const row = await env.DB.prepare('SELECT id, lead_partner_id FROM deals WHERE id = ?').bind(dealId).first<{ id: number; lead_partner_id: number | null }>();
  if (!row || await dealHiddenFrom(env, dealId, 'transactional')) return { exists: false, lead: null };
  return { exists: true, lead: row.lead_partner_id ?? null };
}

/** The item, scoped to this deal's checklist, or null. */
export async function readItem(env: Env, dealId: number, itemUid: string) {
  return env.DB.prepare(
    `SELECT i.id, i.uid, i.label, i.state, i.note, i.owner_user_id, i.owner_label, i.due_date
       FROM deal_closing_checklist_items i
       JOIN deal_closing_checklists l ON l.id = i.checklist_id
      WHERE i.uid = ? AND l.deal_id = ?`,
  ).bind(itemUid, dealId).first<any>();
}

export const basisOf = (row: any): OwnerDue => ({
  owner_user_id: row?.owner_user_id == null ? null : Number(row.owner_user_id),
  owner_label: row?.owner_label ?? null,
  due_date: row?.due_date ?? null,
});

/** What the model reads: only the deal's own records, never notes from another firm or money figures. */
export async function closingContext(env: Env, input: ClosingInput): Promise<ClosingContext> {
  if (input.option === PAPER_OPTION) {
    const { results } = await env.DB.prepare(
      `SELECT e.envelope_uuid AS uid, e.document_title AS title, e.status
         FROM esign_envelopes e WHERE e.deal_id = ? ORDER BY e.id LIMIT ?`,
    ).bind(input.deal_id, ENVELOPES_MAX).all<any>();
    const envelopes: PaperContext['envelopes'] = [];
    for (const e of results ?? []) {
      const { results: waiting } = await env.DB.prepare(
        `SELECT COALESCE(r.recipient_name, 'Not named') AS name FROM esign_recipients r
           JOIN esign_envelopes e ON e.id = r.envelope_id
          WHERE e.envelope_uuid = ? AND r.signed_at IS NULL ORDER BY r.id`,
      ).bind(e.uid).all<{ name: string }>();
      envelopes.push({ uid: String(e.uid), title: String(e.title), status: String(e.status), waiting_on: (waiting ?? []).map((w) => String(w.name)) });
    }
    return { kind: 'paper', deal_id: input.deal_id, envelopes };
  }
  if (input.option === CONDITION_OPTION) {
    // Scoped to this deal through its IC decision; a condition on another deal is not found.
    const cond = await env.DB.prepare(
      `SELECT c.uid, c.body, c.status FROM ic_conditions c JOIN ic_decisions d ON d.id = c.ic_decision_id
        WHERE c.uid = ? AND d.deal_id = ?`,
    ).bind(input.condition_uid, input.deal_id).first<any>();
    if (!cond) throw new ClosingRunRefusal(404, 'closing_condition_not_found', 'That condition is not on this deal.');
    const { results } = await env.DB.prepare(
      `SELECT i.label, i.state, i.note FROM deal_closing_checklist_items i
         JOIN deal_closing_checklists l ON l.id = i.checklist_id
        WHERE l.deal_id = ? ORDER BY l.id, i.sort, i.id LIMIT ?`,
    ).bind(input.deal_id, EVIDENCE_ITEMS_MAX).all<any>();
    return {
      kind: 'condition', deal_id: input.deal_id,
      condition: { uid: String(cond.uid), body: String(cond.body), status: String(cond.status) },
      items: (results ?? []).map((r) => ({ label: String(r.label), state: String(r.state), note: r.note ?? null })),
    };
  }
  const row = await readItem(env, input.deal_id, input.item_uid as string);
  if (!row) throw new ClosingRunRefusal(404, 'closing_item_not_found', 'That checklist item is not on this deal.');
  // Candidates: the round's lead and the active admins. Eadwyn may only name one of them, or write a label.
  const { results } = await env.DB.prepare(
    `SELECT u.id, COALESCE(u.name, 'Not named') AS name FROM users u
      WHERE COALESCE(u.is_active, 1) = 1
        AND (u.role = 'admin' OR u.id = (SELECT lead_partner_id FROM deals WHERE id = ?))
      ORDER BY u.id LIMIT ?`,
  ).bind(input.deal_id, CANDIDATES_MAX).all<{ id: number; name: string }>();
  return {
    kind: 'item', deal_id: input.deal_id,
    item: { uid: String(row.uid), label: String(row.label), state: String(row.state), note: row.note ?? null },
    basis: basisOf(row), candidates: (results ?? []).map((r) => ({ id: Number(r.id), name: String(r.name) })),
  };
}

/** A stable fingerprint of the records a run read; a run whose records moved proposes nothing. */
export const contextKey = (ctx: ClosingContext) => JSON.stringify(ctx);

export function closingMessages(ctx: ClosingContext) {
  const rules = 'You are Eadwyn, drafting for a venture studio closing room. You never decide an investment, sign anything, or move money. '
    + 'Use only the records given. These are proposals only. Return JSON only.';
  const ask = ctx.kind === 'paper'
    ? 'Summarise, in at most five short sentences, which envelopes are not fully signed and whose signature each waits on. Name an envelope by its title. Return {"text": string}.'
    : ctx.kind === 'condition'
    ? 'Draft a short evidence note, at most five sentences, for this investment-committee condition: which closing checklist items bear on it and their state. '
      + 'Do not say the condition is met or waived; that is the member\'s decision. Return {"text": string}.'
    : 'Propose one owner and one due date for this checklist item. The owner is one of the candidates by id, or null with a short owner_label when none fits. '
      + 'The due date is a calendar date YYYY-MM-DD, or null. Return {"owner_user_id": number|null, "owner_label": string|null, "due_date": string|null, "reason": string}.';
  const data = untrustedBlock('record_text', JSON.stringify(ctx.kind === 'paper' ? { envelopes: ctx.envelopes }
    : ctx.kind === 'condition' ? { condition: ctx.condition, checklist: ctx.items }
    : { item: ctx.item, current: ctx.basis, candidates: ctx.candidates }));
  return {
    messages: [{ role: 'system' as const, content: `${rules} ${ask} ${UNTRUSTED_RULE}` }, { role: 'user' as const, content: data }],
    guardText: data,
  };
}

export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * The proposal payload from the model's reply, or null when the reply is unusable. An owner must be a listed
 * candidate; a due date must be a calendar date not before `today`; a proposal that changes nothing is dropped.
 */
export function closingDraft(output: unknown, ctx: ClosingContext, today: string): Record<string, unknown> | null {
  let parsed: any;
  try { parsed = typeof output === 'string' ? JSON.parse(output) : output; } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  if (ctx.kind === 'paper') {
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    if (!text || text.length > SUMMARY_MAX) return null;
    return { deal_id: ctx.deal_id, text, envelopes: ctx.envelopes.map((e) => e.uid) };
  }
  if (ctx.kind === 'condition') {
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    if (!text || text.length > CONDITION_NOTE_MAX) return null;
    return { deal_id: ctx.deal_id, condition_uid: ctx.condition.uid, text };
  }
  const owner = parsed.owner_user_id == null ? null : Number(parsed.owner_user_id);
  if (owner != null && !ctx.candidates.some((c) => c.id === owner)) return null;
  const label = owner == null && typeof parsed.owner_label === 'string' ? parsed.owner_label.trim().slice(0, 120) || null : null;
  const due = parsed.due_date == null ? null : parsed.due_date;
  if (due != null && (!isCalendarDate(due) || due < today)) return null;
  const proposed: OwnerDue = { owner_user_id: owner, owner_label: label, due_date: due };
  if (JSON.stringify(proposed) === JSON.stringify(ctx.basis)) return null;
  const reason = typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 400) : '';
  // D6866-p4: the name beside the id, so the screen says who; a keep reads the id only.
  const owner_name = owner == null ? null : ctx.candidates.find((c) => c.id === owner)?.name ?? null;
  return { deal_id: ctx.deal_id, item_uid: ctx.item.uid, ...proposed, owner_name, reason, basis: ctx.basis };
}

/**
 * The values a keep writes: the proposal's own, or the member's edit of them, validated as the item PATCH validates
 * (`checklistOwnerDue` in routes/deals.ts): a named owner is an existing user, a due date is a calendar date.
 */
export async function keptOwnerDue(env: Env, proposal: Record<string, unknown>, edited: Record<string, unknown> | null): Promise<OwnerDue | { refuse: string }> {
  const from = edited ?? proposal;
  const owner = from.owner_user_id == null || from.owner_user_id === '' ? null : Number(from.owner_user_id);
  if (owner != null) {
    const found = Number.isSafeInteger(owner) && owner > 0 ? await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(owner).first() : null;
    if (!found) return { refuse: 'checklist_owner_unknown' };
  }
  const label = owner == null && typeof from.owner_label === 'string' ? from.owner_label.trim().slice(0, 120) || null : null;
  const due = from.due_date == null || from.due_date === '' ? null : from.due_date;
  if (due != null && !isCalendarDate(due)) return { refuse: 'checklist_due_date_invalid' };
  return { owner_user_id: owner, owner_label: label, due_date: due as string | null };
}
