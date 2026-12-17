// D10437 (#10437) — the checkout summary shows the Worker's quote, never browser arithmetic.
//
// `POST /api/orders/intent` answers `subtotal`, `discount_cents`, `vat_cents`,
// `total`, `currency` and `free` for the exact lines, promo code and billing
// country it was asked about. This module names that request (`quoteKey`),
// keeps the answer with the key it was for (`quoteFromIntent`), and says
// whether what is on screen belongs to the cart as it is now (`quoteView`).
// Payment is allowed only when it does (`canPay`). Pure: no React, no fetch.

/** The identity of a quote request: each line's price and quantity, the promo code and the billing country. */
export function quoteKey({ items = [], promoCode = '', billingCountry = '' } = {}) {
  const lines = items
    .map((l) => `${String(l?.price_id ?? '')}x${Math.max(0, Math.trunc(Number(l?.quantity) || 0))}`)
    .sort();
  const promo = String(promoCode || '').trim().toUpperCase();
  const country = String(billingCountry || '').trim().toUpperCase();
  return JSON.stringify([lines, promo, country]);
}

const cents = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

/** The Worker's answer, kept with the key of the request that produced it. Null when the answer has no total. */
export function quoteFromIntent(res, key) {
  const total = cents(res?.total);
  if (total === null || !key) return null;
  return {
    key,
    subtotal: cents(res?.subtotal) ?? 0,
    discount_cents: cents(res?.discount_cents) ?? 0,
    vat_cents: cents(res?.vat_cents) ?? 0,
    total,
    currency: String(res?.currency || ''),
    free: res?.free === true,
  };
}

/**
 * What the summary may show.
 *   current    — the quote is for the cart as it is now: draw its figures.
 *   updating   — a newer quote is being read: draw no figure.
 *   unreadable — the latest read failed: say so and offer a retry; draw no figure.
 */
export function quoteView({ quote, currentKey, reading = false, failed = false }) {
  if (failed) return { state: 'unreadable', figures: null };
  if (!reading && quote && quote.key === currentKey) {
    const { subtotal, discount_cents, vat_cents, total, currency, free } = quote;
    return { state: 'current', figures: { subtotal, discount: discount_cents, vat: vat_cents, total, currency, free } };
  }
  return { state: 'updating', figures: null };
}

/** Pay (or Complete free order) only when the figures on screen are the current quote's. */
export function canPay(view) {
  return view?.state === 'current';
}

/** The reason a quote read refused the promo code (`promo_invalid`), or null for any other failure. */
export function promoRefusalOf(error) {
  const body = error?.data;
  if (body && body.error === 'promo_invalid') return String(body.reason || 'invalid');
  return null;
}
