### Customer opportunities (D10640, #10640; part of #10610)

Canvas: `design/incoming/grow-customer-opportunities/`, boards COR-01 to COR-22. **No page is built yet.**
The founder flow opens over `/grow/customers` and the partner flow over `/pipeline/leads`, with no new address.
**Part 1, Worker only:** `grow_opportunities.ts` at `/api/grow/opportunities` (`GET /`, `GET /:uid`, `POST /`,
`PATCH /:uid`, `POST /import`), from `services/growOpportunities.ts`: the record, its next action and an import that
merges a repeated row and sends nothing. **Part 2, Worker only:** `services/growOpportunityDelivery.ts` behind
`POST /:uid/proposals`, `PATCH /:uid/proposals/:proposal`, `POST /:uid/deliverables` and
`POST /:uid/deliverables/:deliverable/events`: proposal versions, deliverables, a disputed acceptance and its recovery.
**Part 3, Worker only:** `services/growOpportunityCollection.ts` behind `POST /:uid/invoices`,
`POST /:uid/invoices/:invoice/void`, `POST /:uid/invoices/:invoice/payments` and `POST /:uid/payments/:payment/refunds`.
**Part 4, Worker only:** `services/growOpportunityRenewals.ts` behind `POST /:uid/renewals`.
**Part 5, Worker only:** `services/growOpportunityAccess.ts` behind `POST /:uid/grants`, and applied to every read and write above.
**Part 6, Worker only:** `services/growOpportunityReviews.ts` behind `POST /:uid/reviews`, which opens a Grow › Feedback item.
Left: the partner hand-off, then the pages.
