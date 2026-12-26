# `pages/investor/deals` — the Deals bucket, one file per artboard

**Three artboards are built, and ID1 is retired.** ID2–ID4 each have their
file below. ID1 Pipeline (its zone file is deleted) was retired by D1243 (#3256):
Deal flow's table at `/deals?view=table` does its job, and `/deals/pipeline`
forwards there with its query kept (`../dealflow/DealsPipelineRedirect.jsx`).
The bucket root `/deals` is My Deal Flow (`../dealflow/DealFlow.jsx`, D4815),
drawn by `frontend/src/workspaces/investor/InvestorDealsRoutes.jsx`. The deal rooms are at
`/deals/rooms` and Compare at `/deals/compare`.

`frontend/src/pages/investor/InvestorDealsWorkspace.jsx` (the invitation queue) is no longer
part of this bucket. It renders only from `frontend/src/pages/investor/InvestorWorkspacePage.jsx`,
on `/pipeline`, for a session browsing as an investor that holds neither the
Investor nor the Operating Partner licence (an investor licence goes to Deal
flow). Its Pass is the one control that answers an invitation `passed` (#6152).

`design/canvases/integrated/Pages · Investor Deals.dc.html` draws four
artboards — **ID1 Pipeline**, **ID2 Screening**, **ID3 Commit**, **ID4
Closing** — and each is a full composition rather than a card: a four-up strip,
a chip row, an ops row, an instrument with its own columns and note, and the AI
band underneath.

| File | Artboard | Route | Architecture |
| --- | --- | --- | --- |
| `ScreeningZone.jsx` | ID2 · Deals · Screening, redrawn to Deals v2 board DE06 (D4815, #5909) | `/deals/screening` | DECISION TABLE. The deals you can read, each with its venture scorecard strip (`POST /api/venture-scores/batch`), thesis fit and your decision (Move to diligence, Pass with a reason, through your deal flow); the pass taxonomy is a secondary view behind a disclosure. No Lab score, tier or flag, and no memo |
| `screeningModel.js` | — | — | The decision table's pure rules: the four summary figures, the Confidence cell and Your decision. Read by `ScreeningZone.jsx` and its test |
| `CommitZone.jsx` | ID3 · Deals · Commit, redrawn to Deals v2 DE07 and DE07b as the Investment committee page (D4815 part 7, #5910) | `/deals/commit` | LEDGER |
| `CommitPhone.jsx` | Deals v2 board DE27 · the Investment committee on a phone (D6151 part 3, #6151) | `/deals/commit`, below 768px | COLUMN. The decision on the card as one column: the tally with Recused beside it, a card per vote, the conditions linking to Closing, the minutes, and Vote pinned to the foot of the screen, which opens a sheet that requires the reason and sends `POST /api/ic/:uid/vote`. Also the refused state on both widths |
| `ClosingZone.jsx` | ID4 · Deals · Closing, redrawn to DX8 board DE08 A (D4815 part 8) | `/deals/closing` | COLLECTION. A deal-first list under a five-figure strip |
| `closingListModel.js` | (DX8) | — | The Closing zone's joins, pure: `closingKpis` and `closingRows`. The one file that changes when `GET /api/deals/closing-overview` (#6157) lands |
| `ClosingWorkspace.jsx` | DX17 to DX26 · the closing workspace (D6866, #6866) | `/deals/closing?deal=<id>` | WORKSPACE. One deal's Checklist, Paper, Conditions, Transfer and Audit tabs, rendered by `ClosingZone.jsx` when `?deal=` is set; the checklist item side sheet; the before-close rules; the investor's Open my closing room on their own line, to the deal page's Closing tab (D8838). Every read is a route main serves, scoped at the route |
| `closingWorkspaceModel.js` | (DX17 to DX26) | — | The workspace's pure rules: status words and glyphs, Overdue, condition order, the transfer hold, the Audit merge, the close rules, the side sheet's patch and where Open my closing room leads (`myClosingRoomHref`). Read by `ClosingWorkspace.jsx` and its test |
| `ClosingDraft.jsx` | DX17, DX18, DX21 · Eadwyn's drafts on the closing workspace (D6866-p4, #6866) | — | CARD. One draft beside its record: what is still unsigned, the evidence for a condition, or an item's owner and due date. Runs on a press, for the checklist's writers only |
| `closingDraftModel.js` | (D6866-p4) | — | The drafts' pure rules: the record each is about, which stored proposal stands, what a run answered, and the owner in words. Read by `ClosingDraft.jsx` and its test |
| `closingSeatModel.js` | (DX17, Q1 A) | — | Who opens `/deals/closing` (D9072, #9072): the route guard's roles, a partner's list narrowed to the rounds they lead, and the refusal on any other round. Agrees with the Worker's `cloudflare-worker/src/services/dealClosingAccess.ts`. Read by `ClosingZone.jsx`, `ClosingWorkspace.jsx` and their test |
| `commit/` | DE19 to DE23 of Deals v2 addendum B (D6142), built by D6144 (#6144) | `/deals/commit` | The Commit zone's own vote: `VoteDialogs.jsx` (Your vote, Cast or change my vote, Recuse yourself) and `commitVoteModel.js` (what the reader may do, the vote body, the roster line, a refusal in the Worker's words). Read by `CommitZone.jsx` |

## The rule for adding to this folder

One file per artboard, named `<Zone>Zone.jsx`, and register it in `ZONES` in
`frontend/src/workspaces/investor/InvestorDealsRoutes.jsx`. Every zone the shell
config lists (`screening`, `commit`, `closing`) is in that registry, so a zone
route always renders its own file; there is no fall-through (#6152).

**The chip and ops rows are declared, not written here.**
`frontend/src/workspaces/investorZoneFilters.js` and `frontend/src/workspaces/investorZoneActions.js`
carry them, and a label with no store behind it is marked `unbuilt` with its
reason — the builder drops the control rather than drawing one that does
nothing. Add the label there, not to the page.

**Absent is stated, never defaulted.** A figure the record does not carry
renders `Not recorded` in the cell that would have held it, and a tile the
PRODUCT has no store for is not drawn at all — its absence goes in the
`StatedLimit` block at the foot of the zone (D56/D68).

## Check the claim before you repeat it — it failed THREE times out of four

**ID2.** The screening ops row said *"no scoring run is stored"* and *"no
rubric is stored"*. Both were false: `score_snapshots` carries six dimensions
per snapshot with their sub-scores, a tier, an `admin_review_status` and
`anomaly_flags`.

**ID3.** The commit ops row said *"no vote is opened here, so none can be
closed"*. Also false, and in two lines of the same file it was written about:
`POST /api/ic/:uid/vote` moves a decision `draft` → `voting` on the first vote,
and `PUT /api/ic/:uid` with a `decision` forces `decided` and stamps
`decided_at`. What is missing is a screen — which is the narrower true thing,
and the idiom this table already had four rows down (*"served by the API; no
screen offers the form yet"*).

**ID4.** The closing ops row said *"no closing templates are stored"*.
`legal_templates` holds 21 seeded rows with merge fields and versioning, and
three of them are the closing paper the artboard names by name: `safe`, `spa`
and `subscription`. The gap is one layer ABOVE the templates — nothing stores a
closing CHECKLIST for one to be applied to. Its *"wires are not a stored
record"* was true but imprecise enough to cost the same lookup twice:
`capital_calls` carries an amount and a `paid_date`, but that is an LP paying
INTO the fund, not the fund wiring OUT to a company.

An `unbuilt` reason that overstates the gap is as misleading as a control that
does nothing — it tells the next reader not to look. **Three of the four zones
shipped one.** If you take one thing from this folder, take that: read the
schema before you trust a sentence about it, including the sentences here.

## What ID3 would not draw, and why it matters more here than elsewhere

`ic_votes.vote` is `yes | no | abstain`. The ID3 artboard's instrument note is
entirely about a partner who **recused** and was therefore excluded from the
denominator — and an abstention is not that. An abstention is a vote cast: the
voter was counted and declined. A recusal is a declared conflict.

Rendering one as the other would put a false statement about a conflict of
interest on a fund's screen, so no vote is drawn as recused, no denominator is
reduced, and the AI instruction forbids the word outright — that surface is the
one most likely to reach for it, because every IC memo ever written says it.
Conditions and minutes are stores now, and since D10718 so is quorum: the
commit-room read carries each decision's rule and result, and `StatedLimit`
states the rule in words until a canvas draws the figures.

## One scoped read, and only one

`ic_decisions` is tenant data. `cloudflare-worker/src/routes/ic.ts` exports `scopedDecisions`, and
both readers — the `/api/ic/commit-room` route and the `deals/commit` AI
gather — go through it. A second `SELECT ... FROM ic_decisions` written
anywhere else is how the hole migration 219 closed gets reopened, and an AI
gather is the worst place for it: `UNSCOPED_ROLES` is `{'admin'}`, so a
hard-coded `role: 'admin'` in a scope call quietly turns the predicate into
`1=1` and puts every firm's deliberations into one caller's prompt.
`frontend/test/investor_deals_id3.test.mjs` pins both.

## What ID4 would not draw, and the rule it followed instead

The artboard's instrument is a **Closing checklist** — Item / State / Owner /
Note — and nothing stores a closing checklist. Two tables look like candidates
and neither is: `dd_checklist_items` and `diligence_checklists` belong to
DILIGENCE, a different stage with a different owner, and drawing them here
would relabel diligence work as closing work on a document a fund hands to
counsel. D56 also forbids drawing the table as rows of "Not recorded".

So the instrument is the collection the stage really has — the executed paper
and its signature state — and the checklist's absence is stated rather than
mimed. **Executed means `status === 'completed'` and nothing else:** a
signature count reaching its recipient count is a different fact, and an
envelope with no recipients at all satisfies that ratio trivially.

## ID4 added no endpoint, and that was the point

ID3 ended on the rule that a second copy of a scoped query is how a tenancy
hole reopens. ID4 needed no new route and no new `api.js` method: `listDeals`
and `esignList` were both already served and already scoped —
`esign.get('/')` opens its WHERE clause with `esignEnvelopeScope`
unconditionally — so the zone composes two existing reads and joins them on
`deal_id` in the browser. `frontend/test/investor_deals_id4.test.mjs` pins the
API surface at exactly those two calls, so a third would fail the build.
