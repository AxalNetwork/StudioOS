### Billing branches (#9747)

No page or canvas. HQ's registry of which branch owns a Stripe customer, and the events forwarded to branches. Off until the owner switches it on. See D9747.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/billing-branches` | The customer links, newest first; Super Admin (`routes/admin_billing_branches.ts`) |
| `GET /api/admin/billing-branches/forwards` | Whether forwarding is on, counts by state, and events waiting on a fault |
| `POST /api/admin/billing-branches` | Propose a link; it routes nothing until verified |
| `POST /api/admin/billing-branches/:uid/verify`, `/reject`, `/transfer`, `/end` | A Super Admin's decision, with a TOTP session and a recent step-up |
