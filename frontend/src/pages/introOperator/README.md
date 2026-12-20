# frontend/src/pages/introOperator — introductions through Axal, the operator and reviewer side

<!-- index: generated -->

An Axal operator works the introduction requests members submit (D7678's queue and case), and a Network reviewer
decides the readiness requirements members submit (D7677's NRD-08), on the Worker's `/api/intro-requests/operator/…`
(D7673) through `introOperatorApi` (`../../lib/api/introRequestsOperator.js`) (D9069, #9069). The routes are
`frontend/src/routes/networkIntroOperator.jsx`, under `/hq/network/`. The member side is `../introRequests/`, whose
kit and words these pages reuse.

The HQ-only `/hq/network/access` route (D10717) lets a Super Admin grant and revoke the two
kinds independently. The console uses the existing step-up prompt, the HQ Team roster and
the Worker's grant records. The grant and eligibility fields come from #10743.

<!-- files:begin -->
<!-- files:end -->

## The rules for adding here

- **Who may do what is the Worker's.** A Super Admin's named grant (D9067) opens the desks; a page reads none and
  guesses none. It shows the Worker's refusal, and after a write the Worker refused for a grant it offers no more writes.
- **The operator projection only.** The requester's private notes are never in what these pages read, and no page
  has a place to show one.
- **Contact is a person's recorded act.** Only Record contact, with its own confirmation, records contact with the
  person, and it sends nothing. No other action records or sends contact.
- **A conflicting save keeps what was typed.** Every request write sends the revision it read; a `revision_conflict`
  re-reads the case, says someone else saved first and keeps the typed text. A competing readiness decision is
  refused by the Worker and the reviewer's choice stays selected.
