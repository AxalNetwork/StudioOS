### Formation partner routes (D6711)

A partner firm's member works its formation cases at `/api/partner/formation` (`routes/partner_formation.ts`, rules in `services/formationPartnerActions.ts`). `GET /offers` lists the firm's open offers without names or documents. `POST /offers/:uid/accept` and `POST /offers/:uid/decline` answer one; a decline needs a reason. `GET /cases` lists the firm's accepted cases. `GET /cases/:uid` reads one case: the redacted shape while the offer is open, then stages and filings, with people and documents only under a consent naming the firm, each such read written to `formation_case_access_log`. Every route that names a case or offer calls `canAccessFormationCase`, so another firm's case is 404. All of it answers 404 `partner_formation_off` until `FORMATION_PARTNER_ACCESS_ENABLED` is `true`, which waits on #5511. No canvas yet: the screens are #6712. Client: `frontend/src/lib/api/partnerFormation.js`.

Part 2 (D6711-p2, rules in `services/formationPartnerWrites.ts`) adds the case writes on an accepted case:
- `POST /cases/:uid/people/:personUid/verification`, under the people consent;
- `POST /cases/:uid/requests`, to the founder only;
- `POST /cases/:uid/notes`, to HQ only;
- `POST /cases/:uid/fact-flags`, a case event;
- `POST /cases/:uid/filings`, `POST /cases/:uid/filings/:filingUid/pack` and `POST /cases/:uid/filings/:filingUid/events`, through the D6694 and D6706 gates. A partner's incorporation `accepted` waits for HQ's `confirm-registration`.

It also adds the firm's own records:
- `GET /firm`, the firm's coverage and licences;
- `GET /notices` and `POST /notices/:uid/acknowledge`, for deletion and return requests that have been sent.

Evidence upload is still to come.
