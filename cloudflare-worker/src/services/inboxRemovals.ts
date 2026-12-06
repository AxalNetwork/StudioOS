/**
 * D9831 (#9831): a notification the member removed still counts as delivered
 * for the producers that use an inbox row as their duplicate guard.
 *
 * `DELETE /api/notifications/:id` keeps the row's id, owner, type and payload
 * in `notifications_inbox_removed` in the same batch as the delete. These
 * readers answer "was this already sent?" from that table after the inbox:
 *
 * - `removedRenewalNotice`: Stripe's redelivered `invoice.payment_failed`
 *   (`services/planSubscription.ts`, recordRenewalFailure).
 * - `removedDeliveryNotice`: an update delivery or an ask reminder whose send
 *   was ambiguous (`routes/portfolio_updates.ts`, each provider's `find`).
 *
 * A database without the table has never recorded a removal, so "no such
 * table" reads as "not removed". Any other failure is thrown, so the caller
 * keeps its own rule for an unreadable guard.
 */
import type { Env } from '../types';

const missingTable = (e: unknown) => /no such table/i.test(String((e as Error)?.message ?? e));

async function firstId(run: () => Promise<{ notification_id: number } | null>): Promise<string | null> {
  try {
    const row = await run();
    return row ? String(row.notification_id) : null;
  } catch (e) {
    if (missingTable(e)) return null;
    throw e;
  }
}

/** The removed renewal-failure notice for this invoice and attempt, or null. */
export function removedRenewalNotice(env: Env, userId: number, invoiceId: string, attempt: number) {
  return firstId(() => env.DB.prepare(
    `SELECT notification_id FROM notifications_inbox_removed
      WHERE user_id = ? AND type = 'billing.renewal_failed' AND json_valid(payload)
        AND json_extract(payload, '$.invoice') = ? AND json_extract(payload, '$.attempt') = ?
      ORDER BY notification_id LIMIT 1`,
  ).bind(userId, invoiceId, attempt).first<{ notification_id: number }>());
}

const DELIVERY_SQL = {
  delivery_uid: `SELECT notification_id FROM notifications_inbox_removed
      WHERE user_id = ? AND json_valid(payload) AND json_extract(payload, '$.delivery_uid') = ?
      ORDER BY notification_id LIMIT 1`,
  reminder_delivery_uid: `SELECT notification_id FROM notifications_inbox_removed
      WHERE user_id = ? AND json_valid(payload) AND json_extract(payload, '$.reminder_delivery_uid') = ?
      ORDER BY notification_id LIMIT 1`,
} as const;

/** The removed notice an update delivery or ask reminder wrote, by its delivery uid, or null. */
export function removedDeliveryNotice(env: Env, key: keyof typeof DELIVERY_SQL, userId: number, deliveryUid: string) {
  return firstId(() => env.DB.prepare(DELIVERY_SQL[key]).bind(userId, deliveryUid).first<{ notification_id: number }>());
}
