# frontend/src/pages/partner/offers — the partner Offers bucket

The Offers zones, each the body of one `/offers/*` address on the Partner shell, and the pure rules they read.
`frontend/src/workspaces/partner/PartnerBucketRoutes.jsx` maps each address to its file. The canvas is Offers v2
(`design/incoming/Offers v2 Page.dc.html`, D4841 to D4843).

| File | What it is |
| --- | --- |
| `VisibilityZone.jsx` | `/offers/visibility` since D4843 (OF-05): "Where does our work come from?", one table of surfaces by engagements and won value, missing attribution as an action, and Views and Trend as Not measured with the reason one press away. |
| `visibilityModel.js` | D4843: the pure rules Visibility reads: row order, the caption, the missing-source notice and the reasons. |
| `catalogModel.js` | D4843 part 3 (OF-02): the pure rules the Catalog zone (`frontend/src/pages/ServiceCatalogPage.jsx`, `MineTab`) reads: the price with its basis, the requests line, and the listing switch's counts. |
| `ProofZone.jsx` | `/offers/proof` since D4842 (OF-03): the result cards, outcome first, each with one consent label. |
| `proofCards.js` | D4842: the pure rules a Proof card is drawn by. |
| `AudienceFitZone.jsx` | `/offers/audience-fit` since D4842 (OF-04): who we fit and who we refer elsewhere, in business language. |
| `fitRules.js` | D4842: the pure rules Audience fit reads from `partner_fit_rules`. |
| `TestingZone.jsx` | `/offers/testing` since D4843 part 2 (OF-06): one card per programme with its five-step lifecycle, places, dates and the one next action its state calls for. |
| `ProductTestingPage.jsx` | D10654: what `/offers/testing` mounts: the comparisons above `TestingZone.jsx`, or the one named by `?comparison=`. |
| `QualifySection.jsx` | D10654 (QV-01): the firm's service comparisons with ceiling, full cost and verdict. |
| `ComparisonView.jsx` | D10654 (QV-02, QV-06): one version of a comparison: inputs, other case counts, ceiling, cost, verdict, or the inputs at fault and no figure. |
| `ComparisonForm.jsx` | D10654 (QV-03): the form behind a new comparison, a revision and a fixed input. Each save is a new version. |
| `ComparisonDecision.jsx` | D10654 (QV-05): ask a colleague to approve a price, answer such a request, withdraw it, or decline. |
| `BuyerPreview.jsx` | D10654 (QV-04): the Worker's buyer preview, which carries no cost, margin or verdict. |
| `SaleForms.jsx` | D10654 (QV-07): record the pilot, a repeat purchase, and the cases delivered. |
| `qualifyModel.js` | D10654: the pure rules those screens read: verdict and fault wording, and the form's body. No price is worked out in the browser. |
| `qualifyParts.jsx` | D10654: the card, verdict chip, figure and line list those screens share. |
| `testingLifecycle.js` | D4843 part 2: the pure rules Product testing reads: the fold of seven statuses into five steps, the next action, the applicant line and the list order. |
| `useGuardedWrite.jsx` | #4688: one way to write a record and say whether the server accepted it. |

**Adding to Offers.** A zone reads only mounted Worker routes and draws loading, empty, "Not recorded" with its
reason and "Unreadable" with a retry. A figure the product cannot state is `NotMeasured` or `StatedLimit` from
`../kit.jsx`, never a zero. A rule a test should run alone goes in a pure module beside its zone.
