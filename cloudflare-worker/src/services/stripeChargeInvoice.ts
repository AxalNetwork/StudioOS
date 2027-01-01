/**
 * D11193 (#11193): the invoice a charge paid. Basil (`2025-03-31.basil`) removed `invoice` from Charge and
 * PaymentIntent, and the account runs on `2026-04-22.dahlia` (D8510), so the link is now an InvoicePayment, listed by
 * the charge's PaymentIntent. A pre-Basil charge still names its invoice and costs no call.
 *
 * A Stripe failure throws: the webhook then answers non-2xx and Stripe retries, rather than a plan payment being
 * taken for a one-time one.
 */
import type { Env } from '../types';

const PI = /^pi_[A-Za-z0-9]+$/;
const idOf = (v: unknown): string | null => {
  const id = typeof v === 'string' ? v : (v && typeof v === 'object' ? (v as { id?: unknown }).id : null);
  return typeof id === 'string' && id ? id : null;
};

/** The invoice id, or null when the charge paid none (or, with no Stripe key, cannot be traced). */
export async function chargeInvoiceId(env: Env, charge: { invoice?: unknown; payment_intent?: unknown }): Promise<string | null> {
  if (charge.invoice !== undefined) return idOf(charge.invoice);
  const pi = idOf(charge.payment_intent);
  if (!pi || !PI.test(pi) || !env.STRIPE_SECRET_KEY) return null;
  const { stripeCall } = await import('../routes/billing');
  const list = await stripeCall<{ data?: Array<{ status?: unknown; invoice?: unknown }> }>(
    env, '/invoice_payments', { 'payment[type]': 'payment_intent', 'payment[payment_intent]': pi }, { method: 'GET' });
  const rows = Array.isArray(list.data) ? list.data : [];
  return idOf((rows.find((r) => r?.status === 'paid') ?? rows[0])?.invoice);
}
