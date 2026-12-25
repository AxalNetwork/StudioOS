# frontend/src/pages/raise/useoffunds — the Use of funds tool

The founder's Use of funds tool at `/raise/use-of-funds` (D1173, #2455). It is built to the owner's "Use of funds" canvas: `design/incoming/Raise Use Of Funds Page.dc.html` and `design/incoming/Use of funds · Boards.dc.html` (UF1–UF22).

| File | What it is |
|---|---|
| `UseOfFundsTool.jsx` | The tool's tab bar (`UseOfFundsTabBar`), Home's tab bar and blocks (`UseOfFundsHomeNav`, `UseOfFundsHome`), and its tab pages (`UseOfFundsTabPage`). D1177: Home, Allocation, Milestones and hires, Runway, Plan vs actual and History draw D1176's reads; D1178: Scenarios and the two pages under a tab (`sub`: Runway › Forecast, Scenarios compared). |
| `UseOfFundsParts.jsx` | D1177: the plan read (`usePlan`), the cards, tiles and source pills, the admin's banner, three small charts each with a table view, and the dialogs: Edit split, Add milestone, Add a hire (D6083), Edit milestone (D6082), Edit hire (D5375), Where this plan is used and Choose the round size (all but Add milestone and Add a hire, creates that stay centred, are the shared `Sheet`, D1317). D6083: the section sheet (UF4, a bottom sheet on a phone, UF21c). |
| `ScenariosForecast.jsx` | D1178 (#3105): Runway › Forecast (UF8) with Edit drivers (the shared `Sheet`, D1317), Scenarios (UF9) with New, Edit, Make this the base and Delete, Scenarios compared (UF10, UF11). |
| `RunwayForecast.jsx` | D10639 part 2 (#10639): Runway › Forecast traced to unrestricted operating cash (RWR-01, RWR-03, RWR-06, RWR-07, phones P1, P3, P6), drawn above the ten-driver forecast: the tiles, the cash bridge, monthly commitments, revisions and the board export. |
| `RunwayCompared.jsx` | D10639 part 2: base, delayed collection, new hire and both against one revision (RWR-04, P4), drawn above the plan scenarios' comparison. |
| `RunwayBridgeParts.jsx` | D10639 part 2: what those two pages share: the reads, the entity and revision pickers (kept in the address), Save as rN, Choose for board pack with its reason, and the whole-read states. |
| `RunwayBridgeSheets.jsx` | D10639 part 2: the dated sources of a closed month (RWR-02, P2) and Choose the revision for the board pack (RWR-05, P5). |
| `runwayBridgeModel.js` | Pure: D10639 part 2's words, amounts and states; every figure is the Worker's. |
| `CapTableLink.jsx` | D6085 (#6085): "Paid for by" in the plan's header with Change, Founders after the round (Modelled), and the picker that links, changes and clears the cap-table scenario a plan scenario names (RA-32 to RA-34). |
| `UseOfFundsMovedRedirect.jsx` | D1178: lands the old financial model's addresses on Forecast with the venture and the moved notice. Its own file, so the redirect never loads the page. D1180: with `count`, it also counts a forward the address bar cannot (`/raise/capital?mode=workspace`, the retired Capital workspace's model tab). |
| `FromYourLedger.jsx`, `LedgerSyncSheet.jsx`, `LedgerReconcileSheet.jsx`, `LedgerAmount.jsx` | D5836 (#5836): From your ledger on Home, under From Mercury: the QuickBooks statements, the Sync sheet and Reconcile a line (part 2), the return from the connector's sign-in (part 3). |
| `LedgerBeside.jsx` | D5836 part 5: Beside Mercury and Stripe in Reconcile a line, the founder only (Q3 A): each source's own exact amount, its period and whether it is the same, never a difference or a total. |
| `LedgerEvidence.jsx` | D5836 part 4: Use as evidence… in Reconcile a line, on D5837's `/api/raise-ledger-evidence`: the claim picker (Pin, Private), the founder's refusals as a disabled button with the Worker's sentence, the team member's lock box, and re-review and withdraw of what is pinned from the line. |
| `scenariosForecastModel.js` | Pure: D1178's addresses and moved notice, the ten drivers and their sources, the forecast's tiles, series and sensitivity, each scenario's card and body, and the comparison table. |
| `capTableLinkModel.js` | Pure: D6085's "Paid for by" states, Founders after the round, the picker's rows and suggestion, Scenarios' and Compare's cap-table cells, and the link's body. |
| `ledgerBesideModel.js` | Pure: D5836 part 5's when the Beside block is drawn, what a failed read means, and each row's amount, chip and note. |
| `ledgerModel.js` | Pure: D5836's exact amounts, periods, statement words, the part's states, the Sync defaults and request, and the revision switcher. |
| `ledgerEvidenceModel.js` | Pure: D5836 part 4's evidence state (who reads it, each refusal in the Worker's sentence), the pin's and re-review's bodies from the Worker's option, the pins from a line and the claims to choose from. |
| `useOfFundsRead.js` | D5081: the plan read (`useRead`, `usePlan`) and Home's shared read and open dialog (`useUseOfFundsHome`), small enough for CycleRoute to hold without loading the tool's step, so the header's Set raise & allocation and Home draw from one read. |
| `useOfFundsModel.js` | Pure: the addresses, the canvas's seven tabs, `isUseOfFundsTab`, the venture-only query, the forecast's link with the venture kept, and D1177's derivations: tiles, section rows, the split check, runway today against its candidates and the forecast, the ties, Needs you, plan vs actual and History. |

## Where the tool lives

The tool is the Use of funds module, not a page beside it.
- Home is CycleRoute's module page, and the tool owns it (D5081, RA-14): the page draws only the tool's tab bar and Home, then the module's own parts (From Mercury, Evidence, Eadwyn). No generic "at a glance", forecast door or Categories table is drawn under it. Its header says "What does this round buy us?" and its primary action is Set raise & allocation.
- The tab words (`/allocation`, `/milestones`, `/runway`, `/scenarios`, `/actuals`, `/history`) arrive on the module's record route, `/raise/:slug/:id`. CycleRoute draws `UseOfFundsTabPage` for them instead of a record (`isUseOfFundsTab`).
- A section's own page is still its key (`/product`, `/go-to-market`, …), and `/new` is still Edit split. The tool itself no longer links it: a section opens its sheet at `?section=<key>` on the tab that holds it (D6083).
- Two pages sit under a tab and are routes of their own (D1178): `/runway/forecast` and `/scenarios/compare`. CycleRoute takes them as `uofSub`. No tab is a route.
- The old financial model's addresses, `/raise/capital/model` and `/build/financials`, land on Forecast with the venture and a moved notice.

## The rules for adding here

- **Every row comes from a mounted read.** A read that fails says so where its block would be. A value nobody recorded says "Not recorded", never 0.
- **Runway today is never the forecast.** The forecast is a model the founder sets. Runway today takes Mercury first, then a metrics snapshot.
- **Every forecast figure is Modelled.** No Capital score is drawn.
- **Eadwyn never fills an amount, a share, a runway or a driver.** It reads, explains and checks.
