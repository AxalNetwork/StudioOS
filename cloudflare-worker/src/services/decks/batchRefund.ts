/**
 * D4373 (#4373) — HQ refunds a deck generation run: every settled charge of
 * one batch goes back to the founder's AI tokens, in one press.
 *
 * WHAT IS REFUNDED. A run holds once (D1502) and settles that hold once, at
 * the sum of its steps' charges. A "settled charge" is a step with
 * `charged_microusd > 0` on a run whose hold is `settled`. Nothing else is: a
 * hold still `pending` or in `review`, or one already `refunded`, charged the
 * member nothing yet (or the review queue owns it), so the press refunds 0 and
 * says why. The refunds never add up to more than the hold actually settled
 * (`actual_included_microusd + actual_topup_microusd`).
 *
 * HOW. Each charge is one `adjustment` row in `ai_credit_ledger`, its balance
 * change and one `admin_audit_log` row, in one D1 batch, as `recordAdjustment`
 * writes them. Its `source_ref` is `adj:deck-refund:<batch uid>:<seq>`, and
 * `UNIQUE(kind, source_ref)` makes the press idempotent: a second press (or a
 * concurrent twin) writes nothing and counts the charge `already_refunded`.
 * These are not goodwill adjustments, so `recordAdjustment`'s $100 and
 * $250-in-30-days bounds do not apply (the charge is the bound) and its window
 * leaves them out. The member gets one notice per press, with the amount and
 * never the reason.
 */
import type { Env } from '../../types';
import { AI_USD_SCALE } from '../aiBudget';

export const REFUND_REF_PREFIX = 'adj:deck-refund:';
export const refundRef = (batchUid: string, seq: number) => `${REFUND_REF_PREFIX}${batchUid}:${seq}`;
export const REASON_MIN = 10, REASON_MAX = 400;

export type RefundCharge = { seq: number; charged_microusd: number; refunded_microusd: number; outcome: 'refunded' | 'already_refunded' | 'over_settled' };
export type RefundOutcome =
  | { ok: false; error: 'batch_not_found' | 'reason_required' }
  | { ok: true; batch_uid: string; member_id: number; hold_status: string | null; refunded_count: number; refunded_microusd: number;
      already_refunded_count: number; already_refunded_microusd: number; charges: RefundCharge[]; nothing_settled: boolean; message: string };

const NOTHING: Record<string, string> = {
  none: 'Nothing to refund: this run took no hold.',
  pending: 'Nothing to refund: this run\'s hold has not settled, so it charged nothing yet.',
  review: 'Nothing to refund yet: this run\'s hold is in HQ\'s review queue. Decide it there.',
  refunded: 'Nothing to refund: this run\'s hold was released in full, so it charged nothing.',
  settled: 'Nothing to refund: this run settled without a charge.',
};

export async function refundBatch(env: Env, input: { batchUid: string; actorId: number; reason: string }): Promise<RefundOutcome> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return { ok: false, error: 'reason_required' };
  const b = await env.DB.prepare(`SELECT b.uid, b.created_by, b.reservation_uid, r.status, r.user_id,
      COALESCE(r.actual_included_microusd, 0) + COALESCE(r.actual_topup_microusd, 0) AS settled
      FROM deck_area_batches b LEFT JOIN ai_budget_reservations r ON r.uid = b.reservation_uid WHERE b.uid = ?1`)
    .bind(input.batchUid).first<{ uid: string; created_by: number; reservation_uid: string | null; status: string | null; user_id: number | null; settled: number }>();
  if (!b) return { ok: false, error: 'batch_not_found' };
  const member = Number(b.user_id ?? b.created_by);
  const base = { ok: true as const, batch_uid: b.uid, member_id: member, hold_status: b.status ?? null };
  const steps = b.status === 'settled'
    ? ((await env.DB.prepare('SELECT seq, charged_microusd FROM deck_area_batch_steps WHERE batch_uid = ?1 AND charged_microusd > 0 ORDER BY seq')
      .bind(b.uid).all<{ seq: number; charged_microusd: number }>()).results || [])
    : [];
  if (!steps.length) {
    return { ...base, refunded_count: 0, refunded_microusd: 0, already_refunded_count: 0, already_refunded_microusd: 0, charges: [],
      nothing_settled: true, message: NOTHING[b.status ?? 'none'] ?? NOTHING.none };
  }
  const { ensureAdminAuditLogTable } = await import('../../routes/admin');
  await ensureAdminAuditLogTable(env);
  const charges: RefundCharge[] = [];
  const out = { refunded_count: 0, refunded_microusd: 0, already_refunded_count: 0, already_refunded_microusd: 0 };
  for (const s of steps) {
    const ref = refundRef(b.uid, s.seq);
    const charged = Number(s.charged_microusd);
    const prior = await env.DB.prepare("SELECT delta_microusd FROM ai_credit_ledger WHERE kind = 'adjustment' AND source_ref = ?1").bind(ref).first<{ delta_microusd: number }>();
    if (prior) {
      out.already_refunded_count += 1; out.already_refunded_microusd += Number(prior.delta_microusd);
      charges.push({ seq: s.seq, charged_microusd: charged, refunded_microusd: 0, outcome: 'already_refunded' });
      continue;
    }
    // What is still refundable: what the hold settled, less every refund of this run so far.
    // An exact prefix, not LIKE: `adj:deck-refund:<uuid>:%` is 54 bytes, over D1's 50-byte LIKE limit (D9167).
    const done = await env.DB.prepare("SELECT COALESCE(SUM(delta_microusd), 0) AS n FROM ai_credit_ledger WHERE kind = 'adjustment' AND substr(source_ref, 1, length(?1)) = ?1")
      .bind(`${REFUND_REF_PREFIX}${b.uid}:`).first<{ n: number }>();
    const amount = Math.min(charged, Math.max(0, Number(b.settled) - Number(done?.n || 0)));
    if (amount <= 0) { charges.push({ seq: s.seq, charged_microusd: charged, refunded_microusd: 0, outcome: 'over_settled' }); continue; }
    const uid = crypto.randomUUID();
    const why = `Deck batch ${b.uid} step ${s.seq}: ${reason}`;
    const results = await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO ai_topup_accounts(user_id) VALUES(?)').bind(member),
      env.DB.prepare(`INSERT OR IGNORE INTO ai_credit_ledger(uid, user_id, kind, delta_microusd, source_ref, actor, reason, reservation_uid)
        VALUES (?, ?, 'adjustment', ?, ?, ?, ?, ?)`).bind(uid, member, amount, ref, String(input.actorId), why, b.reservation_uid),
      env.DB.prepare(`UPDATE ai_topup_accounts SET balance_microusd = balance_microusd + ?, updated_at = datetime('now')
        WHERE user_id = ? AND EXISTS(SELECT 1 FROM ai_credit_ledger WHERE uid = ?)`).bind(amount, member, uid),
      env.DB.prepare(`INSERT INTO admin_audit_log (admin_user_id, action, report_type, viewed_user_id, filters_json)
        SELECT ?, 'deck_batch_refund', 'billing', ?, ? WHERE EXISTS(SELECT 1 FROM ai_credit_ledger WHERE uid = ?)`)
        .bind(input.actorId, member, JSON.stringify({ member_id: member, batch_uid: b.uid, seq: s.seq, delta_microusd: amount, reason, source_ref: ref }), uid),
    ]);
    if (results.length !== 4 || results.some((x) => x.success !== true)) throw new Error('Deck batch refund unreadable');
    if (Number(results[1].meta.changes) === 1) {
      out.refunded_count += 1; out.refunded_microusd += amount;
      charges.push({ seq: s.seq, charged_microusd: charged, refunded_microusd: amount, outcome: 'refunded' });
    } else {
      // A concurrent press wrote this charge's row first.
      out.already_refunded_count += 1; out.already_refunded_microusd += amount;
      charges.push({ seq: s.seq, charged_microusd: charged, refunded_microusd: 0, outcome: 'already_refunded' });
    }
  }
  if (out.refunded_microusd > 0) {
    try {
      const { notify } = await import('../notify');
      const amount = `$${(out.refunded_microusd / AI_USD_SCALE).toFixed(2)}`;
      await notify(env, { userId: member, type: 'ai_balance_adjusted', category: 'billing', title: `${amount} added to your AI top-up balance`,
        body: 'Axal refunded a deck build. Your Usage page lists every change.', link: '/account/usage#top-ups',
        payload: { delta_microusd: out.refunded_microusd }, channels: ['in_app'] });
    } catch { /* best-effort */ }
  }
  const message = out.refunded_count
    ? `Refunded ${out.refunded_count} charge${out.refunded_count === 1 ? '' : 's'} to the member's AI tokens.`
    : 'Nothing new to refund: every charge of this run was refunded before.';
  return { ...base, ...out, charges, nothing_settled: false, message };
}

// ---------------------------------------------------------------------------
// D9828 (#9828) — HQ's reads beside the refund (D9098, U9 and U8): one run
// with its steps and hold, and a member's earlier refunds. Neither returns a
// balance or a refund's reason: the reason is HQ's note, kept in the ledger
// for the Super Admin's account read, and the founder never sees it.
// ---------------------------------------------------------------------------

/** One refunded charge as the ledger holds it, less its reason and the balance. */
export type DeckRefundLine = { uid: string; batch_uid: string; seq: number; refunded_microusd: number; actor_id: number | null; at: string };

/** `adj:deck-refund:<batch uid>:<seq>` → its batch and step; null for any other source. */
export function parseRefundRef(ref: string): { batch_uid: string; seq: number } | null {
  if (typeof ref !== 'string' || !ref.startsWith(REFUND_REF_PREFIX)) return null;
  const rest = ref.slice(REFUND_REF_PREFIX.length);
  const cut = rest.lastIndexOf(':');
  if (cut <= 0) return null;
  const seq = Number(rest.slice(cut + 1));
  return Number.isSafeInteger(seq) && seq >= 0 ? { batch_uid: rest.slice(0, cut), seq } : null;
}

const refundLine = (r: any): DeckRefundLine | null => {
  const at = parseRefundRef(r.source_ref);
  if (!at) return null;
  const actor = Number(r.actor);
  return { uid: r.uid, batch_uid: at.batch_uid, seq: at.seq, refunded_microusd: Number(r.delta_microusd),
    actor_id: Number.isSafeInteger(actor) && actor > 0 ? actor : null, at: r.created_at };
};

/**
 * One deck run as HQ reads it before pressing Refund (U9): the run, each step
 * (its state, quote and charge; never its input or result, which are the
 * founder's deck), the hold the run took, and what was refunded so far, per
 * step. Null when no run has that uid.
 */
export async function readDeckBatch(env: Env, batchUid: string) {
  const b = await env.DB.prepare(`SELECT b.uid, b.deck_id, b.project_id, b.class, b.state, b.stop_reason, b.quote_microusd, b.charged_microusd,
      b.reservation_uid, b.created_by, b.created_at, b.started_at, b.settled_at,
      r.user_id AS hold_user_id, r.status AS hold_status, r.included_microusd, r.topup_microusd, r.actual_included_microusd, r.actual_topup_microusd,
      r.created_at AS hold_created_at, r.updated_at AS hold_updated_at
      FROM deck_area_batches b LEFT JOIN ai_budget_reservations r ON r.uid = b.reservation_uid WHERE b.uid = ?1`)
    .bind(batchUid).first<any>();
  if (!b) return null;
  const member = Number(b.hold_user_id ?? b.created_by);
  const [steps, refunds] = await Promise.all([
    env.DB.prepare(`SELECT seq, card_uid, area_id, element, kind, task, model, state, quote_microusd, charged_microusd, model_used, fallback_used,
        error_code, started_at, ended_at FROM deck_area_batch_steps WHERE batch_uid = ?1 ORDER BY seq`).bind(b.uid).all<any>(),
    env.DB.prepare(`SELECT uid, source_ref, delta_microusd, actor, created_at FROM ai_credit_ledger
        WHERE kind = 'adjustment' AND user_id = ?1 AND substr(source_ref, 1, length(?2)) = ?2`)
      .bind(member, `${REFUND_REF_PREFIX}${b.uid}:`).all<any>(),
  ]);
  // By step: refunds of one press share a second, so their write order is not theirs to give.
  const lines = (refunds.results || []).map(refundLine).filter((x): x is DeckRefundLine => !!x).sort((x, y) => x.seq - y.seq || x.at.localeCompare(y.at));
  const settled = b.actual_included_microusd == null && b.actual_topup_microusd == null ? null
    : Number(b.actual_included_microusd ?? 0) + Number(b.actual_topup_microusd ?? 0);
  return {
    batch: { uid: b.uid, deck_id: Number(b.deck_id), project_id: Number(b.project_id), class: b.class, state: b.state, stop_reason: b.stop_reason ?? null,
      quote_microusd: Number(b.quote_microusd), charged_microusd: Number(b.charged_microusd),
      created_at: b.created_at, started_at: b.started_at ?? null, settled_at: b.settled_at ?? null },
    member_id: member,
    steps: (steps.results || []).map((s: any) => ({
      seq: Number(s.seq), card_uid: s.card_uid ?? null, area_id: s.area_id ?? null, element: s.element, kind: s.kind, task: s.task ?? null,
      model: s.model ?? null, model_used: s.model_used ?? null, fallback_used: Number(s.fallback_used) === 1, state: s.state,
      quote_microusd: Number(s.quote_microusd), charged_microusd: Number(s.charged_microusd), error_code: s.error_code ?? null,
      started_at: s.started_at ?? null, ended_at: s.ended_at ?? null,
    })),
    // The hold before the press: what it set aside and what it settled; null where the run took none.
    hold: b.reservation_uid && b.hold_status ? {
      uid: b.reservation_uid, status: b.hold_status, held_microusd: Number(b.included_microusd ?? 0) + Number(b.topup_microusd ?? 0),
      settled_microusd: settled, created_at: b.hold_created_at, updated_at: b.hold_updated_at,
    } : null,
    refunds: lines,
    refunded_microusd: lines.reduce((n, l) => n + l.refunded_microusd, 0),
  };
}

/** A page cursor this module gave: base64url of `<created_at>\n<uid>`. */
export function encodeCursor(at: string, uid: string): string {
  return btoa(`${at}\n${uid}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeCursor(raw: string | undefined): { at: string; uid: string } | null {
  if (raw === undefined || raw === '') return null;
  let s: string;
  try { s = atob(raw.replace(/-/g, '+').replace(/_/g, '/')); } catch { throw new RangeError('cursor'); }
  const [at, uid, extra] = s.split('\n');
  if (extra !== undefined || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/.test(at ?? '') || !/^[A-Za-z0-9-]{1,64}$/.test(uid ?? '')) throw new RangeError('cursor');
  return { at, uid };
}

export const DECK_PAGE_MAX = 100;

/**
 * A member's earlier deck-run refunds, newest first, for an HQ Admin (U8):
 * the amount, the run and step, when and by whom. Paged by (created_at, uid),
 * so a page boundary between two refunds written in the same second loses
 * and repeats nothing.
 */
export async function memberDeckRefunds(env: Env, memberId: number, opts: { before?: string; limit: number }) {
  const cur = decodeCursor(opts.before);
  const rows = await env.DB.prepare(`SELECT uid, source_ref, delta_microusd, actor, created_at FROM ai_credit_ledger
      WHERE user_id = ?1 AND kind = 'adjustment' AND substr(source_ref, 1, length(?2)) = ?2
        AND (?3 IS NULL OR created_at < ?3 OR (created_at = ?3 AND uid < ?4))
      ORDER BY created_at DESC, uid DESC LIMIT ?5`)
    .bind(memberId, REFUND_REF_PREFIX, cur?.at ?? null, cur?.uid ?? null, opts.limit + 1).all<any>();
  const all = rows.results || [];
  const page = all.slice(0, opts.limit);
  const last = page[page.length - 1];
  return {
    member_id: memberId,
    items: page.map(refundLine).filter((x): x is DeckRefundLine => !!x),
    next_before: all.length > opts.limit && last ? encodeCursor(last.created_at, last.uid) : null,
  };
}
