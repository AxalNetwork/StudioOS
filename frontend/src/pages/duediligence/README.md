# Due diligence (D1244, #2385)

The tabs of the Due diligence desk under `/admin/due-diligence` and `/due-diligence`, from the owner's canvas "Due diligence" (DDL1–DDL19).

| File | What it is |
|---|---|
| `ddModel.js` | The two bases, the list's tabs and the case's nine tabs, `viewOf` for an address, the risk band's words with "Not scored yet", the decision's words, and the words of every block no read carries yet |
| `DdTabs.jsx` | The list's tabs (Cases, My reviews, Templates) and the case's tabs (all nine, or the four a reviewer's read passes) |
| `ddListModel.js` | D1250: the list tabs' pure rules — the tiles and charts from the overview, the stage strip, the filters, each row's cells, Open a case's payload and the template editor |
| `DdCasesTab.jsx` | D1250: Cases (DDL1, DDL19) — tiles, charts, the stage strip, the toolbar, the columns, paging and each row's menu, with the states of DDL16 and DDL17 |
| `DdCharts.jsx` | D1250: the two stacked-column charts, "Not recorded" as a dashed hairline, with View as table |
| `DdListDialogs.jsx` | D1250: Open a case (DDL2, DDL2b) and the row menu's Change lead, Set target IC date and Archive |
| `DdTemplates.jsx` | D1250: Templates (DDL13) — the Super Admin's editor, read only for everyone else |
| `DdUi.jsx` | D1250: the classes, the in-page dialog, the note and the refusal the list tabs share |
| `ddReviewModel.js` | D1252: the reviewer's and the subject's rules, pure — My reviews' rows, the reviewer's banner and steps from a scoped case read, a request's due date and lateness, the answer's body and the data-room file choices |
| `DdMyReviews.jsx` | D1252: My reviews (DDL12a) from `GET /api/dd/my-reviews`, a table from `md` up and cards on a phone |
| `DdReviewer.jsx` | D1252: the reviewer's banner and steps on a case (DDL12b, DDL18c), with the NDA and conflicts dialogs; nothing for the deal team |
| `ddCaseModel.js` | D1251: one case's rules, pure — who may do what from the read's `allowed` and the sentence drawn instead (`WHO`), the tabs a reader gets, the header, the tiles, the Proceed rule, the checklist, flags, requests, documents, cross-checks, team, sign-off and activity |
| `DdCaseWork.jsx` | D1251: the tabs a section reviewer sees too — Overview (DDL3), Checklist (DDL4), Flags (DDL5) and Activity (DDL11) — and the blocks the other tabs share. #6290: a checklist row expands to the item's note, severity, owner, due date and evidence, each file opening through the two-minute link (`OpenLink`) |
| `DdCaseDeal.jsx` | D1251: the deal team's tabs — Requests (DDL6), Documents (DDL7), Cross-checks (DDL8), Team (DDL9) and Sign-off with the memo, IC and the reports (DDL10) |
| `useDiligenceInvolvement.js` | D1252/D6292: eligible investors always get the door; partners/advisors need case involvement, for the sidebar's "Diligence" row (`withDiligenceRow` in `../../sidebarConfig.js`) |
| `DdCaseDialogs.jsx` | D1251: the case's dialogs — verdict, raise and update a flag, the decision, notify founder, report, widen (DDL14 A–H), compose, due date, withdraw, assign (DDL9b) and the checklist's bulk changes. #6290: Add evidence (a file or a link) and Edit item (note, severity, owner, due date), for who works the item's section. Evidence is never removed here: no Worker route does it (D1248 §8) |
| `DdEadwyn.jsx` | D6885: Eadwyn's proposals beside the record each is about — the case summary, request drafts, the memo's four drafts, and a reviewer's or observer's own section (DDL20 to DDL23) |
| `DdHelpAnswer.jsx` | D6885: Help me answer on the subject's own request (DDL24) |
| `DdEadwynCard.jsx` | D6885: the card they share, apart so the subject's page imports no rail |
| `ddEadwynModel.js` | D6885: their rules, pure — which run stands, where a summary line sits, sources in words, an out-of-date draft, the memo's limit, and what the rail lists |
| `useDdEadwyn.js` | D6885: one card's stored proposals, its run and each decision |
| `ddDealContextModel.js` | D6293: exact native-unit money, changed-field-only deal context patches and recorded prior-review count words |
| `DdDealContextDialog.jsx` | D6293: permitted in-page round, cheque and subject-linked deal edits through the existing case PATCH |

`../AdminDueDiligencePage.jsx` mounts the list tabs (and sends a founder to their requests), and `../AdminDueDiligenceCasePage.jsx` reads the case, mounts the reviewer's panel and the case tabs, draws the tab its address names, and holds the open dialog. `../DueDiligenceRequestsPage.jsx` is the subject's own page (DDL15): the requests addressed to them, never the case.

**Adding to it:** every tab is an address, never `?tab=`. A block with no read says "Not read here yet" with its reason from `WAITS`, never a zero. A case control is drawn only when the read's `allowed` says so, otherwise one sentence says who does it; every change is an in-page dialog, never a browser pop-up or a toast. A link stays on the caller's base, so a member never reaches an `/admin/…` address.

D6292 (#6292): Cases filters, stage, search, sort and paging live in the query string and survive reload/back; stale responses cannot replace the current address. Empty Cases links to Deals and names a deal’s Diligence tab. The unscoped Overview links recorded deal/project ids on member addresses; missing ids and scoped reads expose no context link. No permission or Worker read changed.
