### Partner pilots (D10644, #10644; part of #10610)

Canvas: `design/incoming/grow-partner-pilot/`, boards PPD-01 to PPD-08. **No board is built.**
**Part 2, Worker only:** `grow_partner_pilots.ts` at `/api/grow/partner-pilots` (`GET /:partner`, `POST /:partner`,
`PATCH /:partner`, `POST /:partner/activate`), from `services/growPartnerPilots.ts`: one draft pilot per Grow partner.
Activating always refuses, because nothing records the partner's confirmation yet.
Left: the confirmation, the partner's view, the comparison and the day-30 decision (PPD-03 to PPD-05).
