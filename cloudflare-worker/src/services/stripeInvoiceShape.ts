/**
 * D8510 (#8510): the subscription an invoice belongs to, read from both Stripe
 * payload shapes. Before the Basil version (`2025-03-31.basil`) an invoice
 * carries `subscription`; from Basil on it moved to
 * `parent.subscription_details.subscription`. Either may be an id or an
 * expanded object. Pure: no Stripe call, no D1.
 */

/** An id, or an expanded object's id; null for anything else. */
function idOf(v: unknown): string | null {
  if (typeof v === 'string' && v) return v;
  if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' && (v as { id: string }).id) return (v as { id: string }).id;
  return null;
}

/** The invoice's subscription id, pre-Basil location first, then Basil's; null when it has none. */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as { subscription?: unknown; parent?: { subscription_details?: { subscription?: unknown } | null } | null };
  return idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
}

/** True when the invoice names its subscription in either location (an absent field means "not in this payload"). */
export function invoiceNamesSubscriptionField(invoice: unknown): boolean {
  if (!invoice || typeof invoice !== 'object') return false;
  const inv = invoice as { subscription?: unknown; parent?: unknown };
  return inv.subscription !== undefined || inv.parent !== undefined;
}

/**
 * D8510 part 2: the invoice's payment, read from both shapes. Basil (`2025-03-31.basil`) removed
 * `Invoice.payment_intent` and `Invoice.paid`, and added `Invoice.payments` (a list of InvoicePayment, each with
 * `is_default` and `payment.payment_intent`) and `Invoice.confirmation_secret` (the default PaymentIntent's
 * `client_secret`). The account runs on `2026-04-22.dahlia` (#8510), so a request asks for `payments` or
 * `confirmation_secret`; the pre-Basil fields are still read so an older payload is understood.
 */

/** The invoice's default PaymentIntent id: pre-Basil `payment_intent`, else the default InvoicePayment's. */
export function invoicePaymentIntentId(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as { payment_intent?: unknown; payments?: { data?: unknown } | null };
  const old = idOf(inv.payment_intent);
  if (old) return old;
  const rows = Array.isArray(inv.payments?.data) ? (inv.payments!.data as Array<{ is_default?: unknown; payment?: { type?: unknown; payment_intent?: unknown } | null }>) : [];
  const withPi = rows.filter((r) => r && idOf(r.payment?.payment_intent));
  const chosen = withPi.find((r) => r.is_default === true) ?? (withPi.length === 1 ? withPi[0] : undefined);
  return chosen ? idOf(chosen.payment!.payment_intent) : null;
}

/** The invoice's client secret: Basil's `confirmation_secret`, else an expanded pre-Basil `payment_intent`'s. */
export function invoiceClientSecret(invoice: unknown): string | null {
  if (!invoice || typeof invoice !== 'object') return null;
  const inv = invoice as { confirmation_secret?: { client_secret?: unknown } | null; payment_intent?: unknown };
  const secret = inv.confirmation_secret?.client_secret;
  if (typeof secret === 'string' && secret) return secret;
  const pi = inv.payment_intent;
  const old = pi && typeof pi === 'object' ? (pi as { client_secret?: unknown }).client_secret : null;
  return typeof old === 'string' && old ? old : null;
}

/** True when the invoice is paid: `status` 'paid' in either shape, or the pre-Basil `paid` flag. */
export function invoiceIsPaid(invoice: unknown): boolean {
  if (!invoice || typeof invoice !== 'object') return false;
  const inv = invoice as { status?: unknown; paid?: unknown };
  return inv.status === 'paid' || inv.paid === true;
}

/**
 * D11193 (#11193): a subscription's period end (unix seconds), read from both shapes. Basil moved
 * `current_period_end` from the subscription to its items; the platform's subscriptions have one item, so the first
 * item's is the subscription's. Null when neither names one.
 */
export function subscriptionPeriodEndUnix(sub: unknown): number | null {
  if (!sub || typeof sub !== 'object') return null;
  const s = sub as { current_period_end?: unknown; items?: { data?: unknown } | null };
  const item = Array.isArray(s.items?.data) ? (s.items!.data as Array<{ current_period_end?: unknown } | null>)[0] : null;
  const end = Number(s.current_period_end ?? item?.current_period_end);
  return Number.isFinite(end) && end > 0 ? end : null;
}

/** The same, as the ISO string the billing tables hold. */
export function subscriptionPeriodEnd(sub: unknown): string | null {
  const end = subscriptionPeriodEndUnix(sub);
  return end === null ? null : new Date(end * 1000).toISOString();
}

/** The metadata of the subscription an invoice bills: pre-Basil `subscription_details`, else Basil's under `parent`. */
export function invoiceSubscriptionMetadata(invoice: unknown): Record<string, unknown> | null {
  if (!invoice || typeof invoice !== 'object') return null;
  type Details = { metadata?: Record<string, unknown> | null } | null;
  const inv = invoice as { subscription_details?: Details; parent?: { subscription_details?: Details } | null };
  return inv.subscription_details?.metadata ?? inv.parent?.subscription_details?.metadata ?? null;
}
