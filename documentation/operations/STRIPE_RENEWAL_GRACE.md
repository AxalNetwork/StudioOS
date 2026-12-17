# Stripe renewal retries and bounded access

D1100 (#2978) bounds a `past_due` plan's paid access to its stored period end
plus 21 days, inclusive. With no readable period end, grace is unavailable.
This is enforced by the Worker and does not rely on Stripe eventually changing
the status. Normal role bypasses and partner-grant expiry remain separate.

## Owner setup and live verification

In the Stripe Dashboard for the platform account:

1. Open **Billing → Subscriptions → Manage failed payments**.
2. Under **If all retries for a payment fail**, choose **Cancel the
   subscription** or **Mark the subscription as unpaid**. Do not leave the
   subscription indefinitely `past_due` after retries end.
3. Check the retry schedule against the 21-day application grace. A longer
   Stripe retry schedule does not extend application access.
4. In a Stripe test-mode renewal, verify access inside the window, at the
   inclusive cutoff, and after it; verify recovery to `active` restores the
   paid tier. Verify accepted investor seats carry the primary's period end.
5. Record the dashboard outcome on #1008. Do not paste customer records,
   tokens, card data or webhook payloads into the public issue.

The dashboard setting and live behavior remain **UNVERIFIED** until the owner
performs these steps. No production data or Stripe settings were accessed while
building this change.

## Webhook payload version

Two Stripe API versions decide whether renewals work (D8510, #8510). The owner
read both in Stripe Workbench on 2026-12-15 and recorded them on #8510:

- **The request version.** `stripeCall()` in `routes/billing.ts` sends
  `Stripe-Version` from the constant `STRIPE_API_VERSION`, which is
  **`2026-04-22.dahlia`**, the account's default version. A dashboard upgrade
  of the default no longer changes what the Worker receives.
- **The webhook destination's version.** It is configured in Stripe, not in
  the repository, and decides the shape of the events
  `/api/billing/stripe/webhook` receives. Destination version:
  **`2026-04-22.dahlia`**.

The renewal handlers (`invoice.paid`, `invoice.payment_failed`,
`invoice.payment_action_required`) read an invoice's subscription from both
shapes through `services/stripeInvoiceShape.ts`: `invoice.subscription`
(pre-Basil, for example `2024-06-20`) and
`invoice.parent.subscription_details.subscription` (Basil, `2025-03-31.basil`
and later). `test/stripe_api_version_8510.test.ts` runs each event in both
shapes through the real webhook.

Basil also removed `Invoice.payment_intent` and `Invoice.paid`, and Stripe
refuses to expand a removed field. Every Worker read of an invoice's payment
therefore asks for `confirmation_secret` and `payments` instead (D8510 part 2):
the plan purchases, an upgrade's proration invoice, the renewal **Pay** and
**Confirm** actions and the incorporation order. The same test fails if one of
them expands an invoice's `payment_intent` again.

A later version move is one reviewed change: the constant, the fixtures and
the destination's version together. Record the new strings on the issue that
makes it (version strings only, never an endpoint id or key), and never guess
either version from a fixture.
