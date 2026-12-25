# frontend/src/pages/raise/caprel — the Capital relationships tool

The founder's Capital relationships tool at `/raise/capital-relationships` (D1188, #2457), built to the owner's canvas: `design/incoming/Capital Relationships Page.dc.html` and `design/incoming/Capital relationships · Boards.dc.html` (CRL1–CRL19).

| File | What it is |
|---|---|
| `CapRelTool.jsx` | The tool's tab bar (`CapRelTabBar`), Overview's tab bar (`CapRelHomeNav`), and its tab pages (`CapRelTabPage`). Calls draws the module read; every other tab draws its own file below. |
| `capRelModel.js` | Pure: the addresses, the canvas's seven tabs, `isCapRelTab`, and the venture-only query. D1192: the board's columns and moves, the status rule, Overview's figures and Needs you, the import's rows, chunks and merged answer, and the moved notices. |
| `CapRelPipeline.jsx` | D1192 (CRL2–CRL6): Pipeline's board and list, the investor sheet (the shared `Sheet`, D1317), Add investor and Import, and the move, status, next step, step and feedback dialogs. Every write goes through `cloudflare-worker/src/services/raiseWriters.ts`. |
| `CapRelCommitment.jsx` | D6076 (#6076, CRL6): how sure a commitment is and what backs it: the amount and currency, Soft, Signed outside Axal with a data-room file, Received outside Axal with its date. Status opens it, and a move of one card onto Committed draws the same fields. |
| `CapRelOverview.jsx` | D1192 (CRL1, CRL13): Overview's blocks and the moved notice. D5081 part 2: the blocks are the page (no generic layer under them), and first use is the start card and its set-up actions. |
| `capRelHomeRead.js` | D5081 part 2 (#5081): Overview's two reads, the prospects (`useProspects`) and the commitments, and `useCapRelHome`, which CycleRoute holds for the header's action and Overview. |
| `CapRelMatch.jsx` | D1193 (CRL7): Match, D1190's match read: each fund's Fit and why, warm paths from your own network, verified investors as a count only, and Add to pipeline with the fund filled in. |
| `CapRelShortlist.jsx` | D10481 part 2 (#10481, RKS-01 to RKS-15): Match's shortlist review sheet and the ranked shortlist. |
| `capRelShortlist.js` | D10481 part 2: pure rules for the ticks (kept while the tab is open, up to 25, never saved), the scope, and the words of the count. |
| `CapRelOutreach.jsx` | D1193 (CRL8): follow-ups (Done, Snooze, Draft a message), Eadwyn's drafts for the founder to send from their own email, materials sent per investor, and updates through Grow's share sheet. |
| `CapRelCommitments.jsx` | D1193 (CRL9, CRL10): committed against the target with what is not counted, every commitment with its status and source, closes, Mercury's matched credits, pro-rata, and the Round settings and New close dialogs. |
| `CapRelActivity.jsx` | D1193 (CRL12): every logged change across investors, the round and its closes, with who, when and its source; Export saves the rows on screen. |
| `CapRelProposals.jsx` | D1193 (CRL11): Eadwyn's proposals from a note, each beside its words, accepted, edited or dismissed by a person. |
| `capRelTabsModel.js` | D1193: pure rules for Match, Outreach, Commitments, the proposals and Activity. |
| `capRelUrlFilters.js` | D5377 (#5377): each tab's filters, sort and page in the address — the allowed values, defaults kept out, the page reset on a filter change, cleared on a venture switch — and `useTabFilters`, which Match, Activity, Commitments and Pipeline's Passed column read through. |
| `CapRelExportMenu.jsx` | D6078 (#6078, CRL16a): the More menu for Pipeline and Commitments. |
| `capRelExports.js` | D6078 (#6078): spreadsheet-safe rows for the two CSV downloads. |
| `capRelPipelineFilters.js` | D6077 (#6077): pure rules for Pipeline's bar (CRL2, CRL3 `pipeBar`): search, the Stage, Fit, Warm path, Source and Next step filters, and the four sorts, over the loaded prospects read. |

## Where the tool lives

The tool is the Capital relationships module, not a page beside it.
- Overview is CycleRoute's module page. Since D5081 part 2 it owns that page (`owned`): its blocks and the module's own parts (receipt matches, Mercury, Notion, Evidence), with no generic "at a glance" card, tool door or Investors table under them. The header's primary is Overview's own (`homeAction`).
- The tab words (`/pipeline`, `/match`, `/outreach`, `/commitments`, `/calls`, `/activity`) arrive on the module's record route, `/raise/:slug/:id`. CycleRoute draws `CapRelTabPage` for them instead of a record (`isCapRelTab`).
- `/calls` (D1221, #2458) draws Calls for Capital, `../calls/CallsTab.jsx`; one sent call is at `/calls/:uid`, the one route `App.jsx` adds under this tool.
- `/closing` (D1213, #2424) is the round's closing room, `CLOSING` in `capRelModel.js`: not one of the seven tabs, so the tab bar keeps Commitments lit, and Commitments holds its door. It draws `../../closing/ClosingRoom.jsx`'s `FounderClosing`.
- An investor's own page is still its number, and `/new` is still Add investor.
- No route is added.

## The rules for adding here

- **Every row comes from a mounted read.** A read that fails says so where its block would be. A value nobody recorded says "Not recorded", never 0.
- **A refusal is not a failed read** (D5079, #5079). Overview mapped every failure, a 403 included, to Unreadable — "This is not a claim that nobody has committed" — which claims the store could not be read when it was simply not shown. `useProspects` now answers `refused` through `raiseReadState`, Overview draws `REFUSED_LINE` for it, and it reports the refusal to the module page through `onRefused`, which then draws none of the pipeline's card, records, bands or Evidence.
- **A commitment with no status is not counted as committed** (#2457 owner question 4).
- **The indicative check is not the commitment** (D6076, #6076). `commitmentOf` and `commitmentText` are the one rule for the figure a card, list or sheet shows; an investor whose commitment was never saved shows the check, named as the check.
- **Every write goes through the one writer** (`cloudflare-worker/src/services/raiseWriters.ts`, `cyclesWrite.raise.*`, or the record's own actions), never `contacts.ts`' older PUT.
- **Eadwyn proposes next steps, stage moves and message drafts.** It never writes an amount, a status or a Fit.
- **An admin reads one private response per reason (D1464, #4021).** `CapRelSupport.jsx` draws the reason gate on every tab for `admin`, then that one response read only: name, firm and stage, never an email or a note. Each further page asks for a fresh reason. The founder's Activity carries the reads (`../SupportReadsCard.jsx`).
