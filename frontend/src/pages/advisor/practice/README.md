# `pages/advisor/practice` — the Practice bucket, one file per artboard

`design/canvases/integrated/Advisor Detail · Practice.dc.html` draws five
artboards, and each is a full composition rather than a card: a chip row, an ops
row, a four-up strip, one or two instruments with their own notes, and an AI band
underneath. Every zone here is a **body only** — no shell, no rail. The crumb,
the `h1`, the zone pills and the Worker AI rail are drawn by
`frontend/src/workspaces/advisor/AdvisorBucketRoutes.jsx`, which mounts each of these through
its `ZONE` map.

| File | Artboard | Route | Architecture | Store |
| --- | --- | --- | --- | --- |
| `OpportunitiesZone.jsx` | PR1 · Opportunities | `/practice/opportunities` | FEED | `advisor_bookings` |
| `EngagementsZone.jsx` | PR2 · Engagements, with Practice v2 PX-03's chips and cards (D4831) | `/practice/engagements` | WORK BOARD | `advisor_engagements` (migration 238) |
| `DeliveryZone.jsx` | PR3 · Delivery | `/practice/delivery` | COLLECTION | `advisor_deliverables` + `advisor_deliverable_versions` (migration 239) |
| `SessionsZone.jsx` | PR4 · Sessions | `/practice/sessions` | FEED | availability rules, session types, booking links (migration 240) + `advisor_bookings` amounts (205). Its emerald header primary "Block a date range" opens the page's own Block form (D1424, replacing D1596's three prompts). A Block card accepted in the Ask panel lands in the same form with its exact start/end shown in the advisor's timezone (`?block=<uid>&from=<instant>&until=<instant>`, D5364); a hand-entered range with no times remains whole-day, and the proposal is decided only after Block writes. A block is undone from the blocked slot's card or, for a range, from the same form (D11250) |
| `SessionActions.jsx` | PR4 · Sessions | `/practice/sessions` | CONTROLS | Publish a slot and close a confirmed session (held, no-show, cancel); no store of its own (D4687) |
| `EarningsZone.jsx` | **D4** · Earnings | `/practice/earnings` | LEDGER | the take rate, payout account, payouts and per-line cut (241) + the period note (242) + `advisor_bookings` amounts (205) + `advisor_engagements` retainers (238) |
| `DeliverableSheet.jsx` | Practice v2 PX-06 B–D · Delivery detail | `/practice/delivery` | SHEET + DIALOGS | One work product's detail sheet (latest version, immutable history with each version's own recipient and receipts), Add version and the send confirmation; no store of its own (D4833) |
| `VersionFile.jsx` | Practice v2 PX-06 B · a version's stored file | `/practice/delivery`, and the client's received list | CONTROL | A version's file name, size and Download, with an alert and Retry when the download fails, and `FileChoice`, the "Choose a file" picker Add version and New work product share; read-only, runs no model, no store of its own (D4833-p3, D5960) |
| `EngagementSheet.jsx` | Practice v2 PX-03b–d · Engagement detail | `/practice/engagements` | SHEET | One engagement in six tabs (Overview, Scope, Sessions, Delivery, Agreement, Activity): the PX-03c outcome choice for a signed engagement (D5316's reason), the #4684 warning naming who its work was sent to, and an Agreement tab that says none is linked; reads only its history (D4831) |
| `ClientSheet.jsx` | Practice v2 PX-04 · Client Sheet | every Practice zone that names a linked client | SHEET | One client in seven tabs (Overview, Engagements, Sessions, Delivery, Agreements, Access, Notes). Reads each source for itself, joins every row by the client's account id (`clientSheetModel.js`), and keeps a note "Private to you" in `advisor_client_notes`. Opened from Engagements; #4829, #4830 and #4832 import it (D4831) |
| `SourceState.jsx` | Practice v2 PX-08 · States | every Practice zone | STATE | One source's loading, empty, unreadable, not-recorded or withheld state in PX-08's words; a small stand-in for #5129's shared component; no store of its own (D4834) |
| `PracticeOverview.jsx` | Practice v2 PX-00/PX-10 | `/practice` | COCKPIT | Existing independent Practice reads, retries and shared Client Sheet entry points (D4829). |
| `practiceCockpit.js` | Practice v2 PX-00/PX-10 | `/practice` | DERIVATIONS | Canonical attention, Today, health and client facts, with timezone and partial-read rules (D4829). |
| `practiceCockpit.css` | Practice v2 PX-00/PX-10 | `/practice` | STYLES | Emerald cockpit, dark tokens and phone hierarchy (D4829); no store. |
| `PracticeRecordFocus.jsx` | Practice v2 cockpit links | `/practice/*` | FOCUS | Read-only exact-record focus once the existing zone loads (D4829); no store. |
| `sessionFeed.js` | Practice v2 PX-05 · Sessions | `/practice/sessions` | DERIVATION | Sessions' operational feed: which tab a booking is under (Upcoming / Past / Cancelled, Past being time that has passed), its recorded price (Free / Included / Unpriced / Priced) apart from its money state, its time line, and what Share booking link can share. Since D4832 the page's header is Block time and Share booking link, the session cards come first and Scheduling setup is its own section below; no store of its own (D4832) |

**THE OPS CANVAS'S FOUR PRACTICE SCREENS ARE SECTIONS OF THESE ZONES, NOT
ZONES OF THEIR OWN (D571).** `design/incoming/Ops Page.dc.html` draws
`/practice/deliverables`, `/practice/session-types`, `/practice/booking-links`
and `/practice/access-log`. Each is a question one of the five zones above
already reads the store for, so each address redirects into that zone
(`App.jsx`) and the zone gained the canvas's controls:

| File | Ops screen | Lands on | Writes |
| --- | --- | --- | --- |
| `DeliverablesByClient.jsx` | A1 · Deliverables | `/practice/delivery?view=by_client` — the "By client" chip now groups | `updateMyAdvisorDeliverable`, and a link as the next version |
| `SessionTypesPanel.jsx` | A2 · Session types | `/practice/sessions#session-types` | `createMyAdvisorSessionType`, `updateMyAdvisorSessionType` |
| `BookingLinksPanel.jsx` | A3 · Booking links | `/practice/sessions#booking-links` | create, toggle and repair booking links |
| `ClientAccessLog.jsx` | A4 · Client data access log | `/practice/engagements#access-log`, and the founder's grant panel | nothing: read-only |

`practiceTools.js` holds their derivations, and those of the profile a client
sees (A5, `../AdvisorProfilePage.jsx` at `/advisors/:uid`). Its header lists
the stored facts introduced by D573/migration 394: nullable due date and
planned/in-progress status, explicit included pricing, attributed booking
counts and link opens. Delivery and acceptance remain client receipts; only
the client can accept a sent version. The advisor reads only their own access
rows; document titles were not stored with those receipts and remain Not
recorded. Old booking rows have no type/link attribution; counts explicitly
say attributed rather than claiming a complete history.

`../PublicAdvisorBookingPage.jsx` opens `/b/*`, reusing A5's profile and the
existing directory booking dialog. Public profiles publish active types and
public enabled links, without account IDs or email. Cohort links require a
recorded cycle membership; payout-required links wait for verification.
Opens count accepted page-open requests, including repeat visits, since
instrumentation began. D571 and D573 frontend regressions cover the screens.

**PR5 IS A POINTER, AND ITS ARTBOARD IS ELSEWHERE.** `Advisor Detail ·
Practice.dc.html` draws Earnings as `/practice/earnings · drawn in full as D4`,
and D4 lives in `design/canvases/backlog/Detail Layer Canvas II.dc.html`. That
file stays in `backlog/` by decision — reading it for intent is not promoting
it — so `profile_zone_actions.test.mjs` and `profile_zone_filters.test.mjs`
each read **one artboard out of it by route** (`alsoZones`) rather than
sweeping the directory, which would hand this profile artboards belonging to
cohorts and to two partner buckets.

**The Architecture column is the canvas's, and three of these five used to be
wrong.** `Advisor Detail · Practice.dc.html` tags each artboard in its own
header and repeats the set in `setIndex`; the two agree. `shellConfig.js` said
MATCH ENGINE for Opportunities and WORK BOARD for both Delivery and Sessions,
and nothing objected, because the archetype only feeds `ZoneNav` and the badge —
a wrong one makes the nav advertise the wrong kind of page and breaks nothing.
`frontend/test/advisor_shell_canvas.test.mjs` now reads the canvas and pins all
five, the way `investor_shell_canvas.test.mjs` always has for that profile.

**Three of the five replaced a tab on the legacy Advisory workspace, and each
replacement is a redirect.** `/advisor/advisory/{opportunities,engagements,delivery}`
all `<Navigate>` to their zone in `App.jsx`, because two pages answering the same
question with different instruments is worse than one. Clients and Contracts have
no artboard, so they keep their `/advisor/advisory/*` URL and the legacy
workspace with it.

**The open receipt is written on the founder's side, not here.** `DeliveryZone.jsx`
reports whether a client read something and has no control that can say so:
`GET /advisors/received/deliverables` and `POST …/:uid/open` are the client's, and
they live beside the founder-facing half of `cloudflare-worker/src/routes/advisors.ts`
because the relationship carrying a deliverable is the engagement and no grant is
involved. A work product can only be SENT to an engagement whose client has an
Axal account, and `EngagementsZone.jsx` is where that account is linked — from the
people who have booked this advisor, never by typing an id. D73.

**A sent version keeps the person it was sent to** (D4684, #4684). The send
records `recipient_user_id`, and the client's reads and receipts are authorised
against it, never against the engagement's current client. Relinking an
engagement or a work product moves nothing already sent: new sends go to the
account linked now, and the trail says who each version went to. Each receipt
records the account that made it (`opened_by_user_id`, `signed_off_by_user_id`).

**What a replaced tab could do that its artboard does not draw moves with it.**
Delivery's post-session review loop — sessions held, which have a review, your
average rating, and the form that files one — is a section at the bottom of
`DeliveryZone.jsx`. It arrived on that tab when `/office-hours` retired as the one
capability living nowhere else, and an artboard that does not draw a working
feature is not an instruction to delete it.

## The pure modules beside the pages

A zone with real derivations keeps them in a sibling module that imports nothing:

- `opportunityLog.js` — PR1's decision log.
- `clientSheetModel.js` — PX-04's derivations: the account join, the relationship line, next session, last delivery to this client, recorded outstanding, recent activity and the client's own grants (D4831).
- `engagementBoard.js` — PR2's lanes, renewal rules and stored **calendar days**; since D4831 also PX-03's chips, price, scope and activity lines, and the #4684 recipients.
- `deliveryTrail.js` — PR3's version tags, open-state tones, seam line, median
  label and nudge targets, over **instants**; since #5961 (D4833-p3) also a
  version's summary and stored file, and the Add version draft's rules. Its one
  import is the pure `formatBytes` from `frontend/src/pages/learning/videoUpload.js`.
- `sessionGrid.js` — PR4's slot precedence, the four tile counts, day grouping
  and the blackout label. The first module here to hold **both** kinds of time,
  so its header says which is which.
- `earningsLedger.js` — D4's four windows, its cut note and its payout labels. D4679: `latestOnly` (only the newest request writes), `draftFitsPeriod` (text is filed only against its own period) and `stateTiles` ("You received" is the collected net only).
  It holds the third pairing: a period is a **calendar label** (`2026-Q3`, a
  key and a chip) whose **bounds are UTC instants**, because `created_at` is.
- `practiceTools.js` — D571's: the deliverable flow, the four price modes and
  the bookable rule, the booking-link slug rule, and the access log's stamps.
  A SQLite `CURRENT_TIMESTAMP` has no zone marker and is read as UTC.
- `practiceSetup.js` — D4830 (PX-01): the five setup steps, each from a recorded fact, and the progress that decides
  whether "Set up your practice" takes the board's place. `PracticeSetup.jsx` draws it as the Practice board's `lead`.
- `opportunityCard.js` — D4830 (PX-02): how long a request has waited and its session length, for the Opportunities card.

Two reasons, and the second is the one that matters. A guard test can import a
module and not a page — importing a page pulls React and a stylesheet through its
component tree, which the test loader cannot resolve — and a derivation that is
unit-tested in both directions is one a mutation cannot quietly break.

**A calendar day and an instant are formatted differently on purpose.**
`engagementBoard.js` parses `2026-11-04` out of the string, because
`new Date('2026-11-04')` is midnight UTC and would render "Nov 3" for every reader
west of Greenwich. `deliveryTrail.js` sends `sent_at` and `opened_at` through the
browser's own formatter, because those are written by `nowIso()` at the moment
something happened and the reader's local day is the right one. `sessionGrid.js`
holds one of each: a slot's `starts_at` is an instant, and a blackout window is a
weekday plus a clock reading that is never parsed into a `Date` at all. Each
module's header says which it holds.

**Chip narrowing stays in the page, not the module.** A chip declared live in
`frontend/src/workspaces/advisorZoneFilters.js` must be served by the page that mounts the chip
row, and `frontend/test/profile_zone_filters.test.mjs` enforces it: a predicate
one import away lets a chip be declared live over a page that cannot serve it.

## The rule for adding to this folder

One file per artboard, named `<Zone>Zone.jsx`, registered in `ZONE['/practice']`
in `frontend/src/workspaces/advisor/AdvisorBucketRoutes.jsx`. Then four things move together,
or the build fails:

1. The chip row in `frontend/src/workspaces/advisorZoneFilters.js` and the ops row in
   `frontend/src/workspaces/advisorZoneActions.js` — both read from the canvas, in its order,
   and an op with no store behind it is marked `unbuilt` with the reason that
   actually blocks it. **Check the schema before writing that reason**: two in
   this series were false on the first draft.
2. The zone's `ZONE_BLURB` line, which is the artboard's own sentence unless the
   artboard's carries a fixture count — then the count goes and the rest stays.
3. The zone leaves `excluded` in `frontend/test/profile_zone_actions.test.mjs`
   and `frontend/test/profile_zone_filters.test.mjs`, and the counts beside it
   move because an artboard landed, not because anyone edited a number.
4. A guard file, `frontend/test/advisor_practice_pr<N>.test.mjs`, that reads the
   canvas rather than remembering it.

**An absence is stated, never rendered as a plausible zero** (D56/D68): "Not
recorded" with a reason, never `0` and never an em-dash. `DeliveryZone.jsx` fixed
one it inherited on the way in.

**And the rule reaches the controls, not just the numbers.** `SessionsZone.jsx`
withholds "Change the rules" when the availability read failed, because
`PUT /me/availability` REPLACES the rule set rather than merging: saving that
form over a set the page never received would write four empty fields and an
empty blackout list over whatever the advisor configured. A control that would
destroy the thing it claims to edit is worse than no control, so the card says
why it is gone. The same read failure is why `rules` is seeded with its own
empty shape rather than `null` — `<ZoneBody>` builds its children before it
reads `loading`, so a null held there throws on the first render whatever
`loading` says (`frontend/test/_zoneGuards.mjs`, rule 2).
