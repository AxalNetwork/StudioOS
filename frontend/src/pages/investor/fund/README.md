# Axal VC Fund workspace

The route owns the existing reads and action handlers. These components render its sections.

| File | Purpose |
|---|---|
| `CloseStatements.jsx` | One LP's period close statements, provisional, issued and revised (D10653, FPC-05); the GP's preview draws the same component |
| `CloseTag.jsx` | A period close state as a glyph and a word (D10653) |
| `FundCallSheet.jsx` | The capital call sheet (D6130 part 3, VF-07): owed, received, dates, the existing wire panel and the notice PDF |
| `FundDocumentsShelf.jsx` | Documents and notices as one shelf with filters (D6130 part 3, VF-08, VF-17A/B) |
| `FundFirstScreen.jsx` | The first screen by standing (D6130 part 2): What is due, What to sign, What arrived for a committed LP |
| `FundHistorySection.jsx` | History: a dated list built only from records (D6130 part 3, VF-12, VF-17E) |
| `FundOnboardingSection.jsx` | Recorded onboarding status and compliance disclosures |
| `FundOverviewSection.jsx` | Fund figures, terms and participation tiers |
| `FundParticipationSection.jsx` | LP application, commitment, notices and proof of funds |
| `FundReportsSection.jsx` | Underwriting figures, report archive and investor relations |
| `FundWorkspaceNavigation.jsx` | Keyboard-accessible section links |
| `FundWorkspaceSupport.jsx` | Shared labels, access-state copy and display constants |
| `GpReportDesk.jsx` | Existing GP report generation controls |
| `LpApplicationForm.jsx` | Existing application form and submission |
| `LpSkeleton.jsx` | Workspace loading state |
| `useFirstScreenReads.js` | The booklet and notices reads the first screen adds, each failing on its own |
