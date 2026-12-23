# The HQ licence page, by domain

#4707: `../AdminLicences.jsx` is the page at `/admin/licences`. It reads the
ledger a page at a time (#4700), keeps the selected licence, its tab and the
kind filter in the URL, and draws the list and the detail pane. Everything the
detail pane renders lives here, one file per domain, moved out of that page
unchanged when it was split.

- `PackageCatalogue.jsx` displays versioned package items and current grant eligibility.
  `PackageItemDeliveryEditor.jsx` lets HQ set or clear the service description on an HQ-delivered
  item in a draft. Saving checks the previously displayed description and refreshes that version.
- `LicenceDetail.jsx` — lifecycle: one licence, its actions (activate,
  suspend, reinstate, renew, terminate) and its sections. D4819 part 3: the
  canvas's six sections (Overview, Terms, Agreement, Access, Operations,
  History) as the first tab row, and each section's tabs as a second row.
- `LicenceIdentity.jsx` — D4819 part 3: the identity header (name, reference,
  territory, type, status, renewal, executed agreement, branch sync), each
  fact in its own state.
- `LicenceOverview.jsx` — D4819 part 3: the Overview section (L03, L04): seven
  separate facts and Sources, the Needs HQ strip, and `useOverviewReads`, the
  reads the header and the Overview share.
- `TerritoryEditor.jsx` — step 2, the countries a licence holds. D5929 (#5929): also `TerritoryStep`, New licence's
  step 2 (board L21): the EU chips plus any ISO code, a conflict with a held or suspended country shown at once with
  its holder and the rule, and the Worker's overlap refusal in its words.
- `IssueLicenceFlow.jsx` — D5929 (#5929): New licence as six steps (board L21's frame): the step list with
  `aria-current="step"`, `TerritoryStep` and #5931's `NewLicenceStep` in its card slot, and "Leave New licence?".
  New licence and Issue first licence open it in place of the ledger. Its rules are `issueLicenceFlowModel.js`.
- `issueLicenceFlowModel.js` — D5929: the frame's step marks and Leave, and the territory step's conflicts, rule
  sentence and refusal reading.
- `CommercialTerms.jsx` — step 3: `SeatEditor` (step 4 is `TermsWorkspace.jsx`), and `LicensedSeats`, board L11's
  seats by profile with In use Not recorded (D4819 part 11). The editor is not offered on a terminated licence.
- `ContractStep.jsx` — step 5, the contract instantiated from a template (D5051: block 1 of the Agreement
  section, with its record in Contracts and its version history).
- `LicenceAgreements.jsx` — D5051 (#5051): the Agreement section's other blocks (L33): the Axal VC package
  agreement, the licensed program agreements (each linking to its one record in Contracts), package readiness,
  Needs HQ · legal and the legal history. Reads the D5048 and D5052 licence reads, each its own block; creates
  nothing. Its `StatePill`, `ReadFailed` and `useBlockRead` are shared with `../grants/ProgramLegalAccess.jsx`.
- `DeployStep.jsx` — step 6, the branch deployment.
- `AdminsEditor.jsx` — the licence's administrators: appoint, demote, detach. D4819 part 11 (#5922) redrew it to
  board L11: account state per row, Add administrator and Remove… with their consequence, offered only where the
  licence's state allows (`../licenceAccessModel.js`).
- `DeployStep.jsx` — step 6, the branch deployment (D5924: its own Deployment card, with Reconcile on a failure).
- `AdminsEditor.jsx` — the licence's administrators: appoint, demote, detach.
- `NoticesEditor.jsx` — compliance notices and their review.
- `BrandKitEditor.jsx` — the brand kit, white-label licences only.
- `LicenceSyncStrip.jsx` — branch sync (HQ and branch revision, last sync, pending revision and why) and the
  unfinished-termination notice with its resume button (#4686). D4819 part 3 draws the strip on
  Operations › Branch and domain and the notice above the sections. D5924 (#5924) redrew the strip to boards
  L14 and L15: the two Sources, then Synced with HQ or Update pending with the failed attempt and Retry sync.
- `Coverage.jsx` — the EU coverage grid and the renewal pipeline above the list. Its cell tones (`COVERAGE_TONE`,
  `heldState`) also mark a held country on New licence's territory step (D5929).
- `licenceShared.jsx` — what the parts share: tones, seat types, step numbers,
  residency choices, `Chip` and `Field`.
- `LedgerZero.jsx` — D4819 (#4819): the ledger's true zero state ("No licences
  have been issued", Issue first licence, Why is this empty?), the one-line EU
  coverage that opens `Coverage.jsx`'s grid, and seat utilisation as Not recorded.
- `LedgerTable.jsx` — D4819: the populated ledger: the counts line, Needs HQ
  (each item a filter of the table) and the nine-column table, a stacked list
  on a phone. Its rows are the doors to one licence.
- `LicenceDeepLink.jsx` — D4819: `/admin/licences/:uid` and
  `/admin/licences/:uid/:section`, opened on that section's first tab.
- `TermsWorkspace.jsx` — D4819 part 2: the Terms section (L05 to L07): the
  schedule read-only by default, Amend terms as a reviewed session, and the
  conflict view when another admin wrote first. It replaced step 4's editor.
- `RegistryLedger.jsx` — D5060 (#5060, part 3): the registry by licence family (addendum board L36): the
  family chips, and the ten-column table across operator and user licences read from
  `/api/admin/licence-registry`. Operator / territory stays `LedgerTable.jsx`.
- `PricingShell.jsx`, `PricingCatalogue.jsx`, `PricingCountry.jsx`, `PricingModels.jsx`, `PricingReviews.jsx` — D5020
  part 2 (#5020): Country pricing at `/admin/licences/pricing` (addendum boards L23 to L25, L27): the catalogue, one
  market's inputs and calculation trace, the model versions and the annual review queue, each reading the D5020 routes
  through `../../../lib/api/licencePricingHq.js`. Their rules are `pricingHqModel.js` here.
- `CountryPricing.jsx` — D5017, headed Pricing & Market since D5020 part 2 (L26): the licence's recommendation,
  accepted terms and reviews on the Terms tab. Its rules are `countryPricingModel.js`.
- `UserLicenceDetail.jsx` — D5060 part 3: one user licence at `/admin/licences/registry/user/:uid` (L37, L37B):
  Overview, Programs, Agreement, Billing (only with commercial terms) and History. Its model is
  `../licenceRegistryModel.js`.
- `NewLicenceSteps.jsx` — D4819 part 5 (#5931): New licence steps 1 and 3 to 6 (boards L41 to L47), the cards
  L21's frame (`IssueLicenceFlow.jsx`, D5929) places in its card slot (`NewLicenceStep`). Its rules are
  `newLicenceModel.js`, in this folder.
- `newLicenceModel.js` — D4819 part 5: what each New licence step sends, where a refusal lands, the review's groups
  and the Issue step's four questions.

The models these read stay beside the page in `../`: `licenceNavModel.js`
(sections, tabs and selection), `licenceOverviewModel.js` (the header's and
the Overview's facts, D4819), `licenceLedgerModel.js` (the ledger's cells, Needs HQ and
the zero test, D4819), `licenceTermsAmendModel.js` (the Terms section's rows,
amendment, effects and conflict, D4819), `licenceReasonModel.js` and `LicenceReasonDialog.jsx`
(reasons), `licenceHistoryModel.js` and `LicenceHistory.jsx` (history).

**Rule for adding to it.** A new licence domain is a new file here, imported
by `LicenceDetail.jsx`. Tests that read the page as text read every file here
through `frontend/test/_licencePage.mjs`, so moving code between these files
does not break them.

- `AgreementReplacement.jsx` — D6562: L09 comparison and five-field readiness, L10 frozen text/hash preview, and the send-readiness predicate. ContractStep integration awaits #5920's ownership handoff.
- `LicencePackageOffers.jsx`, `packageOfferModel.js` — D5026: L31/L32 immutable offer review, explicit HQ decisions and retained exact-operation retries; the existing offer client and server write bar remain authoritative.
- `regionChangeModel.js` — D10092 (#10092): the rules for editing and retiring a named region (the displayed
  fingerprint on every change, a `409` as a kept change with the current record and an explicit reapply, the
  read-back after a save, and the recorder and date or Not recorded).
- `RegionChangeSheets.jsx` — D10092 part 2 (#10092): the Edit and Retire sheets, opened from a row of the Named regions
  picker (`ExclusivitySheets.jsx`), and the phone's read-only card of the regions an exclusivity names.
