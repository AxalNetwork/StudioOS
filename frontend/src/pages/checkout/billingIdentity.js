// D10438 (#10438) — the company and VAT number a member types at checkout.
//
// They are recorded on the order and printed on its invoice. They change no
// figure, so they are not part of `quoteKey` and never re-quote the cart: the
// page sends the same intent again with these fields once typing pauses, and
// before it charges. Pure: no React, no fetch.

/** The Worker keeps no more than this (`BILLING_TEXT_MAX` in services/orders.ts), so the inputs stop here. */
export const BILLING_MAX = { company: 200, vatNumber: 40 };

/** How long typing rests before the fields are sent. */
export const IDENTITY_PAUSE_MS = 800;

export const IDENTITY_NOT_SAVED =
  'Your company and VAT number could not be saved for the invoice, so nothing was charged. Try again in a moment.';

const text = (v) => String(v ?? '').trim();

/** The intent's body fields. An empty field is left out, which clears it on the order. */
export function billingFields({ company, vatNumber } = {}) {
  return {
    ...(text(company) ? { billing_company: text(company) } : {}),
    ...(text(vatNumber) ? { billing_vat_number: text(vatNumber) } : {}),
  };
}

/** Whether two typed identities are the same request. */
export function identityKey(identity) {
  return JSON.stringify(billingFields(identity));
}
