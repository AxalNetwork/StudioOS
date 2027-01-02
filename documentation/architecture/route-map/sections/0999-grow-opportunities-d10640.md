### Customer opportunities (D10640, #10640; part of #10610)

Canvas: `design/incoming/grow-customer-opportunities/`, boards COR-01 to COR-22. **Built: the founder's list (part 7) and an opportunity's detail (parts 8 and 9), and the operating partner's pages (part 11).**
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
**Part 7, the first page:** `/grow/customers` draws the list (COR-01, its phone cards COR-09 and the states COR-19) with Add and Import, in
`pages/founder/GrowOpportunities.jsx`, over the older customer records, which stay below it.
**Part 8, the detail:** `pages/founder/GrowOpportunityDetail.jsx` opens over the list with no new address (COR-02, and the dispute and recovery of COR-03).
**Part 9, the rest of the detail:** `pages/founder/GrowOpportunityMoney.jsx` adds collection and refunds (COR-04), the renewal decision (COR-05), the product review a dispute or a loss opens, and who does what (COR-20).
**Part 10, Worker only:** `partner_opportunities.ts` at `/api/partner/opportunities` (`GET /`, `GET /:need`, `PUT /:need`, `POST /:need/handoff`,
`GET /deliverables`, `POST /deliverables/:id/disputes`, `POST /deliverables/:id/disputes/:dispute/answer`), from `services/partnerOpportunities.ts`:
an operating partner's opportunities, the hand-off of a signed scope to Delivery, and a client's dispute (COR-06 to COR-08).
**Part 11, the partner's pages:** `/pipeline/leads` opens with the firm's opportunities (COR-06, `pages/partner/pipeline/PartnerOpportunities.jsx`), the shared
opportunity sheet starts with the owner, the five states and the hand-off (COR-07, `OpportunityWork.jsx`; `?opportunity=<need id>` opens it), and each row of
`/delivery/deliverables` shows who delivers it, its due date and the client's disputes (COR-08, `pages/partner/delivery/DeliveryFacts.jsx`).
**Part 12, Worker only:** `partner_firm_access.ts` at `/api/partner/firm` (`GET /people`, `PUT /people/:id`) and `/api/admin/partners/firms/:id/main-account` (`GET`, `PUT`),
from `services/partnerFirmAccess.ts`, which also limits every route of the firm's Pipeline, Delivery, Offers, opportunities, needs, quotes and engagements by function (COR-20).
**Part 13, the pages for part 12:** `/account/portfolio/settings` has "Who does what" for a partner firm (`pages/partner/FirmFunctions.jsx`), HQ's firm drawer has "Main account"
(`pages/admin/advisors/FirmMainAccount.jsx`), and every Pipeline, Delivery, Offers and Partner Studio read a function closes says Refused (`pages/partner/FirmLimits.jsx`, `lib/firmLimits.js`).
