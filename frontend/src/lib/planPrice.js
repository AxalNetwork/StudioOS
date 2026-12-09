/**
 * D6985 (#6985): one plan's price for one interval, in a module of its own. Pricing (`pricingModel.js`, which
 * re-exports it) and the audience pages (`pages/site/DoorPage.jsx`) price a card the same way; the audience pages
 * import it from here so they do not pull `pricingModel.js`, and with it the plan catalogue, into the entry chunk
 * every visitor loads (`check-bundle-budget.mjs`).
 */

/**
 * A plan's price for one interval (`month` | `year`), or null. D816 (#2262)
 * gives each plan `monthly` and `yearly` (null when the catalogue has none);
 * a read from before it is searched in `prices` for one charged every 1.
 */
export function priceOf(plan, interval) {
  const key = interval === 'month' ? 'monthly' : interval === 'year' ? 'yearly' : null;
  if (key && plan && key in plan) {
    const own = plan[key];
    return own && Number.isSafeInteger(own.unit_amount) ? { ...own, interval, interval_count: 1 } : null;
  }
  const prices = Array.isArray(plan?.prices) ? plan.prices : [];
  return prices.find((p) => p && p.interval === interval && (p.interval_count ?? 1) === 1 && Number.isSafeInteger(p.unit_amount)) ?? null;
}
