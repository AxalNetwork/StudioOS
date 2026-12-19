/**
 * D9857 (#9857) — which Stripe subscriptions have ended.
 *
 * `customer.subscription.deleted` clears the subscription id from the member's
 * row (founder, investor), so a late and older `customer.subscription.updated`
 * for the same subscription used to match the row by customer and write the
 * paid tier back. The deletion now records the id here first, and the
 * created/updated handler refuses an event whose subscription is listed. A
 * later, legitimate subscription has its own id, so it is never refused.
 *
 * The table is declared by migration `202612182126_9857_stripe_subscription_ends.sql`;
 * the `CREATE TABLE IF NOT EXISTS` below is its safety net (D235), run once
 * per binding.
 */
import type { Env } from '../types';
import { bindingKey } from '../util/schemaBootstrap';

const READY = new WeakMap<object, boolean>();

async function ensureSubscriptionEndsSchema(env: Env): Promise<void> {
  if (READY.get(bindingKey(env))) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS stripe_subscription_ends (
       subscription_id TEXT PRIMARY KEY,
       ended_at        TEXT NOT NULL DEFAULT (datetime('now')),
       event_id        TEXT
     )`,
  ).run();
  READY.set(bindingKey(env), true);
}

/** Record that a subscription ended. Idempotent: a redelivered deletion keeps the first row. */
export async function recordSubscriptionEnded(env: Env, subscriptionId: string, eventId: string | null): Promise<void> {
  await ensureSubscriptionEndsSchema(env);
  await env.DB.prepare('INSERT OR IGNORE INTO stripe_subscription_ends (subscription_id, event_id) VALUES (?, ?)')
    .bind(subscriptionId, eventId).run();
}

/** True when this subscription has ended; a read failure throws, so the webhook is retried rather than applied blind. */
export async function hasSubscriptionEnded(env: Env, subscriptionId: string): Promise<boolean> {
  await ensureSubscriptionEndsSchema(env);
  const row = await env.DB.prepare('SELECT 1 AS ended FROM stripe_subscription_ends WHERE subscription_id = ?')
    .bind(subscriptionId).first<{ ended: number }>();
  return !!row;
}
