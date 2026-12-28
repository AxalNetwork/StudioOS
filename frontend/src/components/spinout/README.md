# components/spinout — Spin-Out Lab shared pieces

Pieces more than one Spin-Out Lab page renders. The Lab's pages live in
`frontend/src/pages/` (`SpinoutLab*Page.jsx`, `SpinoutLabWorkspace.jsx`); what
they share lives here, so a tool page and its admin preview draw the same thing.

| File | What it is |
| --- | --- |
| `LabPageShell.jsx` | The outer wrapper of every Lab tool page: gutters and per-tool max width. |
| `LabPageHeader.jsx` | The one tool-page header. |
| `LabPageIcon.jsx` | The violet icon tile in that header. |
| `RevenueLedger.jsx` | The Revenue page's per-customer entry ledger (D363): filters, investor view, manual entry, CSV import with column mapping, proof attachment, mix and confidence, over `/api/revenue`. Sums are integer cents via `../../lib/revenueLedger.js`. |
| `MercuryCreditImport.jsx` | The ledger's "Import from Mercury" (D713): the founder's own Mercury credits, each with its checkbox or the Worker's reason, imported as Supported with the label and type the founder gives. |
| `MercurySpend.jsx` | The revenue page's "Mercury" source card and its "Spending from Mercury" sheet (D752, #1988): the founder's own months, net burn, cash and runway, shown only to them, and the save into Grow after they confirm who reads it; plus `MercurySourceBadge`, the "From Mercury" badge on saved rows (delete only). Words in `../../lib/mercurySpend.js`. |
| `CapTableShareModal.jsx` | The Cap Table page's share sheet (D364) over `/api/captable/scenarios/:uid/share`: audience, what it sees and hides (before minting), days and opens, the named holders' consent for an investor or full link, the one-time link, and the issued links with their view counts and revoke. Rules in `../../lib/capTableShare.js`. |
| `EquityPlanCard.jsx` | The Cap Table page's option pools and vesting grants (D364) from `/api/captable/equity-plan` — the account's Carta sync, shown as Carta reported it; nothing recorded is Unrecorded with where the terms live instead. |
| `LabBackLink.jsx` | "← Back to Workspace", the Lab's return control. |
| `labStyles.js` | The shared status chip and quick-action button classes. |
| `LabIntro.jsx` | The programme introduction on the signed-in `/spinout-lab` overview. |
| `LabPublic.jsx` | The signed-out `/spinout-lab` page, built to the Public Site Spin-Out Lab canvas (D7009, #6979): hero and cohort card in every state, starting points, weeks, tools, the promise box, graduates and the apply band. |
| `labPublic.css` | That page's styles, on the site kit's tokens (`../site/site.css`), with its 1060px and 640px breakpoints. |
| `ApplyStageStrip.jsx` | The context line and five stages above the form on `/register` (a Lab sign-up only) and `/spinout-lab/apply` (D7009 part 2, #6979 boards WB-03 and WB-06), with the starting point the applicant can change. |
| `labIntroStyles.js` | The token pairs the introduction's two surfaces share, light and dark. |
| `ApplicationStatus.jsx` | The application status screen on `/spinout-lab/apply` and its short card on `/spinout-lab` (D384), both read from `/state`'s `applicant` block. |

## Rules

- **Every Lab tool page renders `LabPageShell`**; `spinout_lab_spacing.test.mjs`
  fails a page that owns its own gutters.
- **Application state comes from the page.** The page reads `/state` once
  and passes it down, so two pieces cannot disagree about the application.
  Domain tools such as `RevenueLedger` own their separate API reads.
  `MercuryCreditImport` reads the founder’s credits only while the ledger’s
  import modal is mounted, imports through `mercuryPersonalApi`, and asks
  the ledger to reload after an import (D713). It never reads `/state`.
  `MercurySpend`'s sheet reads the founder's spending only while it is open,
  and saves only after the confirmation is ticked (D752, #1988).
- **Absent is drawn as absent.** A date, name or count no row records is left
  out or said as not recorded — never filled from the canvas's sample.
