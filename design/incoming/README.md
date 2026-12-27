# design/incoming — new Claude Design UIs waiting to be integrated

**Drop new Claude Design exports here.** This is the intake queue: a canvas
lands in this folder, gets triaged, gets built, and then its row in the route map
(`documentation/architecture/route-map/`, one file per canvas, D4102) records
what shipped and what did not.

Nothing in this folder is built, bundled, imported or served. It is source
material. The app never reads it at runtime.

## Where the existing canvases live

The triaged canvases live in `design/canvases/`, sorted by whether a live route
exists for each — not by how far each has been built. Counts as of 2026-10-20:

| Folder | Meaning |
| --- | --- |
| `canvases/integrated/` | 104 — a live route exists for this canvas. **Not "it is finished"** — most are `UPGRADE`, meaning the route runs and the canvas asks for more than it does. `design/canvases/README.md` has a section on exactly this misreading; the gloss here read "the canvas is built" until 2026-09-07, which is what caused it. |
| `canvases/backlog/` | 27 — graded `NEW` or `DEFERRED`: no route yet. |
| `canvases/out-of-scope/` | 26 — deliberately not being built. |

(`canvases/uploads/` held 3 more that were never part of the triage split; they
were deleted as stale duplicates on 2026-11-27. The table read 53 / 27 / 27 until 2026-09-04: one canvas
had moved from `backlog/` to `integrated/` without the count following it, and
two more moved out of this folder in the commit that corrected it. It read
57 / 26 / 27 until 2026-09-07, when the two below left, and 59 / 26 / 27 until
2026-09-12, when the Partner four were resolved — see the section on them below.
It then read 61 / 26 / 27 until 2026-09-26, while the folders moved to
66 / 25 / 27. Five arrivals and one graduation went uncounted here, which is
exactly the drift this rule exists to prevent. 74 / 29 / 27 was counted on
2026-09-26, after Calendar and the three Advisor canvases left this queue and
eight new canvases arrived, four into each folder (D305). It read 74 / 29 / 27
until 2026-10-05, when `Advisor Studio` moved from `out-of-scope/` to
`backlog/` after the owner brought the Advisor Program into scope (#975, D565),
and 74 / 30 / 26 until 2026-10-06, when `Pages · Company analysis` moved from
`backlog/` to `integrated/`: its route had been live since D313 (D593). It read
75 / 29 / 26 until `Founder Studio` moved the same way the same day, when the
founder's `/studio` was built to it (D564), and 76 / 28 / 26 until
`Help Ticket Screen` arrived beside `Help Center`, whose new export imports it
(D599), 77 / 28 / 26 until `Ops · Boards` and `Ops Page` graduated with
all five of their areas built (D607), and 79 / 28 / 26 until the Eadwyn
Tickets canvas's two files arrived with their routes built (D606). It read
88 / 28 / 26 until the public website's export brought `Spin-Out Lab Page`
(to `integrated/`) and `Eadwyn Intelligence Page` (to `backlog/`) on
2026-10-11 (D673), and 89 / 29 / 26 until `Eadwyn Intelligence Page` moved
on to `integrated/` with `/intelligence` on 2026-10-12 (D678). It read
90 / 28 / 26 until `AIRail` moved from this folder to `integrated/` on
2026-10-15, when every rail was built to it (D698), and 91 / 28 / 26 until
`Account Menu · Mobile` and `Account Mobile Page` moved there together on
2026-10-17, with all ten account pages built on a phone (D700), and 93 / 28 / 26
until `Studio · Mobile` and `Studio Mobile Page` followed the same day, with
the four profile pages and the archetype card's phone layout built (D702),
and 95 / 28 / 26 until `Cycle Overviews · Mobile` and `Cycle Modules · Mobile`
moved there on 2026-10-17, with the cycle roots, module pages, add pages and
action pages built on a phone (D703), and 97 / 28 / 26 until
`Legal Documents · Templates` moved there on 2026-10-19, with D717's screens
built (#1782), and 100 / 28 / 26 until `Admin Insights Page` and
`Admin Insights · Boards` arrived on 2026-10-24 with their page built (D893,
#2366), and 102 / 28 / 26 until `Data Room · Boards` and
`Raise Data Room Page` moved there on 2026-10-26 with the Data room tool's
eight parts built and `Data Room` left `backlog/` for `scraps/` (D1109).
**If you move a file, move the number.**)

**A canvas whose bodies are built does not belong in this folder.** Move it to
`canvases/integrated/`; this queue should only ever hold work that is still
outstanding.

**The bar is the bodies, not the route.** A canvas whose zone routes all resolve
but whose zones still render "no store behind this yet" is exactly what this
queue is for — that is the state most of the list below is in. Moving it on the
strength of a live route would empty the queue of the work it exists to track.

## The pipeline

1. **Land it.** Save the export here as `<Surface Name>.dc.html`, keeping the
   name Claude Design gave it so it can be matched against the design source
   later. One file per canvas.
2. **Triage it** into one of six grades, and add its row as one new file under
   `documentation/architecture/route-map/canvases/part-N/` (D4102: one file per
   canvas; never a shared file):

   | Grade | Meaning |
   | --- | --- |
   | CURRENT | The shipped surface already matches. Nothing to do. |
   | RESKIN | Backend exists and is wired; this is presentation only. |
   | UPGRADE | Surface exists; the canvas adds zones or fields to it. |
   | NEW | No surface exists yet. |
   | DEFERRED | Real, but not this pass. Say what it is waiting on. |
   | OUT OF SCOPE | Not being built. Say why. |

3. **Check the data before the pixels.** For every number, name or figure the
   canvas shows, find the column it comes from. This is the step that decides
   the work:
   - the column exists and something already writes it → wire it;
   - the column exists and *nothing reads it* → that is the common case here,
     and it is a wiring job, not a backend job;
   - the column does not exist → it is a migration, and a migration is a
     decision, not a detail. Raise it before building around it.
4. **Build it**, worker route first (`cloudflare-worker/src/routes/`), then the
   page.
5. **Record the gap.** Whatever the canvas asks for that you did not build,
   write the reason into the `ROUTE_MAP.md` row *and* into the page, where the
   user can see it.
6. **Move the file** out of this queue once step 5 is done. Which folder is
   decided by ONE question — *is there a live route for this canvas?* — so
   `integrated/` if there is and `backlog/` if there is not, and nothing else
   enters into it. **Not "is it finished":** an `UPGRADE` whose route runs and
   whose extra asks are unbuilt still goes to `integrated/`, and its row in
   `ROUTE_MAP.md` is what records the part that is outstanding. This clause read
   "into `backlog/` if it is triaged but not yet built" until 2026-09-07, which
   contradicts `design/canvases/README.md` for every `UPGRADE` — live route,
   unbuilt canvas, both clauses firing at once — and on 2026-09-07 it sent
   `Trust Center v2.dc.html` to `backlog/` for a day, next to the `NEW` canvases
   that have no route, and away from the v1 of its own page.

## Landed 2026-11-04 — My events with recommendations, and the New event cover step (#3724)

The owner's two artifacts were decoded by `scripts/read-canvas.mjs` and replace the 10-25 versions:
- **`My Events Page.dc.html`** (artifact `BpnR4TosBL3NQumJUTtKRs`): My events with "Recommended for you", Why this, Not for me, Tune recommendations and People to invite, plus the New event editor with its cover step. The logo path was rewritten to `/axal-mark.png`.
- **`My Events · Boards.dc.html`** (artifact `7vEqinMZBc4u53iyCVzskH`): boards ME1 to ME13 and NE1 to NE5. Its bundle imported the page as "My Events v2 Page"; the import was renamed to "My Events Page" so it resolves to the file here.

The integration is D3724 (`documentation/architecture/decisions/D3724.md`), which lists the parts still waiting on Worker routes.

## Landed 2026-11-04 — Share cards, the centred revision (#3705)

Both artifacts were re-read with `scripts/read-canvas.mjs` and replace their files:
- **`Share Cards Page.dc.html`** (`NuqvJUKoNJbwYfqwZG44WY`): the card is now centred. The mark and "AXAL VC" sit at the top, then the eyebrow chip, the title and the description in the middle, and "axal.vc" at the foot. Violet arcs fill the top-right and bottom-left corners. Trust and legal cards keep the lavender ground and hairline frame, with a document glyph above the eyebrow; the private card has a round violet lock. The left band is gone.
- **`Share Cards · Boards.dc.html`** (`XJKVGprpDKwwSVNiNbZehv`): the boards SC0 to SC12 against the revised page.

`scripts/generate-og-images.mjs` draws the revision, and the 28 cards in `frontend/public/og/` are re-rendered. The record text the Worker injector (D1439) writes already matched the boards, so no Worker change was needed.

## Landed 2026-11-04 — Learning on Stream, the studio's ready row (#3726)

Both artifacts were decoded by `scripts/read-canvas.mjs`:
- **The page** (artifact `H2JdjkLfSYqaY6QMDh6uFo`) replaces `Learning Stream Page.dc.html`. Its one change is the studio's upload field: a ready video's file name truncates and its "Ready" pill sits under it.
- **The boards** (artifact `EaVXvZy3xJ5v5wqdGf6bpw`) are unchanged.

The same day the owner lifted Learning's coming-soon gate for every profile (D3726, update of 2026-11-04).

## Landed 2026-11-04 — The agent engine's screens, TM10–TM19 and TM5m (#3742 E8)

The owner's two artifacts were decoded by `scripts/read-canvas.mjs`:
- **`Agent Engine Page.dc.html`** (artifact `NvMDWjvwjLSwe9ZXeU6TjX`) is new. It draws goals and the planner (TM10), the handoff trail (TM13), evaluation (TM14), the agent-for-a-goal sheet (TM15), move notices (TM18), the engine's states (TM19) and an agent's memory and duties (TM5m). The logo is `/axal-mark.png` and the portraits `/agents/<key>.png`.
- **`Agent Engine · Boards.dc.html`** (artifact `DE8S63W88XcmjVo84CXMdF`) is new: one board per screen and state, each importing the page by name.

The integration is D1531 (`documentation/architecture/decisions/D1531.md`).
## Landed 2026-11-04 — Pitch › Present: pair a phone as a remote (#3828)

The owner's artifact `KBaBZ9jqPoEFTSqqS1WzQD`, republished, was decoded by `scripts/read-canvas.mjs`. Its page is the bundle's second file, taken out as it was: it already pointed at the shared runtime and Google Fonts. The logo paths were rewritten.
- **`Pitch · Boards.dc.html`** keeps every PS board and adds PR1 to PR6.
- **The page replaces `Pitch Deck Studio v2 Page.dc.html`.** All 124 earlier frames are kept. It adds 20:
  - pr1 to pr1e: Present's code panel and its states;
  - pr2 to pr2d: the phone's code entry and its states;
  - pr3 and pr3m: connected, and ⋯ Disconnect;
  - pr4a to pr4c: the connection states;
  - pr5a and pr5b: tablet;
  - pr6a and pr6b: light.

The build is D1581 §PR (`documentation/architecture/decisions/D1581.md`).
## Landed 2026-11-04 — HQ › AI agents: the agents' values, revised (#4137)

The owner's two HQ › AI agents artifacts were decoded by `scripts/read-canvas.mjs`:
- **The boards** (artifact `9ecDUL1qvu1FZLfWfMaUbV`) are unchanged.
- **The page** (artifact `LxnWj8iKZPZyfvLYJoeFT9`) replaces `HQ AI Agents Page.dc.html`. Its only change is the 16 agents' top values: every one is now an Axal value, and Empathy, Courage and Craft are gone.

The owner chose to store the canvas's values and its two areas per agent. That Worker change is #4388 (S16).

## Landed 2026-11-04 — Work: assignees from the team only, and My tasks (#3968, #3994)

The owner's two artifacts were decoded by `scripts/read-canvas.mjs`:
- **The boards replace `Work Compliance · Boards.dc.html`** (artifact `XJd9TTJgzjdasWvuJv6ArV`). Every earlier board is kept, and WK7's note now says its rows are the Team's people and agents only. Two boards are new:
  - **WK9, Assignees · the team only:** w9 (a project task), w9m (@-mentions), w9c (a company compliance task) and w9s (states: a seat ended, no match, an admin on HQ read-only access);
  - **WK13, My tasks:** w13 (Founder › Studio, grouped by team), w13b (where each licence finds it) and w13p (phone).
- **The page replaces `Work Compliance Page.dc.html`** (artifact `6snU4LwGECSELCgYtneiB3`). Every earlier frame is kept, and it adds w9, w9m, w9c, w9s, w13, w13b and w13p.

The frontend is #3994's (PR #4381). Every Worker read those screens need is on main.

## Landed 2026-11-04 — Pitch deck templates and the Gallery's covers (#3876)

The owner's four artifacts were decoded by `scripts/read-canvas.mjs`:
- **`Pitch Deck Templates · Boards.dc.html`** (artifact `RBKVDL4jz2C2DjFLQamWtk`) is new: one board per template, TPL-01 to TPL-24, six per stage. Each imports the page below.
- **`Pitch Deck Templates Page.dc.html`** (artifact `M4e1veoddTFbYEzTEt7JHt`) is new. It draws each template's title card large, then its swatch, type, decor, chrome, art and tone, then every card in order on the 12 × 6 grid. Its themes match `templateLibrary.ts` exactly. It rewrites TPL-01 to TPL-12's placeholders for AI-native companies (`HD1`, `SUP1`, `TL1`), which is #3876's content work.
- **The page replaces `Pitch Deck Studio v2 Page.dc.html`** (artifact `UJXCEzoW75JuqpM2njFxQH`). Every earlier frame is kept (119 of 119). It adds pd29c (24 covers, one row per stage), pd29s (selected, Use this template), pd29y (Yours, Save as my template), pd29strip (TPL-07's preview strip) and the tx01 to tx24 cover exports.
- **The boards replace `Pitch Deck Studio v2 · Boards.dc.html`** (artifact `AByWUAWjZT6e6VbeDWp5HN`). They add PF1 to PF5 and PD-29b to PD-29d. Every earlier board is kept.

The Gallery's integration is D3876 (`documentation/architecture/decisions/D3876.md`).

## Landed 2026-11-03 — Who knows them, relationship intelligence (#3572, #3564)

The owner's two relationship-intelligence artifacts were decoded by `scripts/read-canvas.mjs`:
- **`Who knows them · Boards.dc.html`** (artifact `P5Ptt9j9Pf8b7iPSCnMmyz`) lays out the boards RI1 to RI8: the sharing setting, the strip on a record, asking for an introduction, the introducer's inbox, the introductions log, follow-ups, withdraw and phone. Each board imports the page.
- **`Who Knows Them Page.dc.html`** (artifact `3ky9hz8rYRY1ApqcoRjSAQ`) draws 29 frames: ri1 to ri7 and their states (ri1n, ri1s, ri2s, ri3c, ri4e), phone (ri1p to ri7p) and dark (ri1-d to ri7-d, ri2p-d, ri3p-d, ri4p-d).

The build is D1357 (`documentation/architecture/decisions/D1357.md`): the frontend is #3572, and the Worker parts are 8a and 8b.

## Landed 2026-11-03 — Influencer program (#4289)

The owner's two artifacts were decoded by `scripts/read-canvas.mjs`:
- **`Influencer · Boards.dc.html`** (artifact `2gkGU5D6PNda3kviywEA6q`) lays out the boards IN0 to IN12, each importing the page below.
- **`Influencer Page.dc.html`** (artifact `UELC9D8NqGoo7VEcrq5DWj`) draws 28 frames: in0 and in0b (the sidebar row and the section header, as a founder and as an investor), in1 and in1s (Overview and its states), in2 (Links), in3 and in3b (Offers and Ask HQ for an offer), in4 (Earnings), in5 (Audience), in6 (Resources), in7 and in7s (the public @handle page, its states and link preview), in8 (`/influencers`), in9 and in9r (the application and its outcomes), in10 (the Refer & Earn card), in11a to in11d (Admin › Programs › Influencers), and in1p, in4p, in7p and in9p (phone) with in1-d, in4-d, in7-d and in9-d (dark).

The build is D4289 (`documentation/architecture/decisions/D4289.md`), parts P1 to P9 (#4290 to #4298).
## Landed 2026-11-03 — Raise › Pitch (#4254)

The owner's artifact `KBaBZ9jqPoEFTSqqS1WzQD` was decoded by `scripts/read-canvas.mjs`. It carries two files:
- **`Pitch · Boards.dc.html`** is new: the MAP (how Raise › Pitch connects to Pitch deck studio v2) and the boards PS0 to PS10.
- **The page replaces `Pitch Deck Studio v2 Page.dc.html`.** Every earlier frame (pd0 to pd40, aird1 to aird7, pf1a to pf5g) is unchanged. It adds 28 frames, ps0 to ps9d plus ps1-d, ps4-d and ps7-d (Overview, Decks, Script, likely questions, rehearsals, the teleprompter and its phone remote, Review, Share & analytics and its sheets and states, site traffic, Notes, phone, tablet and dark), and the composites psD, psE, psES, psEA, psR1 to psR3 and psS, which reuse PD frames inside the Pitch page.

Logo paths are `/axal-mark.png` and `/eadwyn-ai.png`. The build is D4254 (`documentation/architecture/decisions/D4254.md`), parts P1 to P5.

## Landed 2026-11-02 — AI agents and skills, v2 (#4116, #3945)

The owner's four artifacts were decoded by `scripts/read-canvas.mjs`:
- **`FvMdLdoYQbW4rRNQwwo29t`, the AI agents page.**
  - `Agents Skills Page v2.dc.html` is the page. It has one frame per `v` value: `ag1` to `ag7f` and `sk0` to `sk6g`. A `-d` suffix is dark.
  - `Agents Skills v2 · Boards.dc.html` is its board grid, "AI agents and skills". It holds Prompt A, AG1 to AG7: the agent card at three sizes, Add an AI agent (choose who, skills, model and cap), the agent profile, Team › AI agents and its states. It holds Prompt B, SK0 to SK6: the eight areas, the skill directory, the skill page, Assign to agents, New or edit skill, the cost explainer and the states. The grid imports the page by name.
- **`Lrm34Kx7eZcCDL7KLcFoh3`, the Skills boards.** It decodes to the same page as the agents artifact, apart from markup formatting, so it is not kept twice.
- **`7HhixL1bTg8Z16wyJZz5Fe`, the skill page.** It replaces `Agent Skills Page.dc.html` (D1612). The frame ids are unchanged, sk0 to sk9j, so `Agent Skills · Boards.dc.html` still imports it. The skills are no longer grouped by agent role: "Natural fit is a hint; any agent can take this skill", and every card carries its run cost.
- **`JYqNSRQiSPQCs5fXab9VKk`, SkillEnergy.** `Skill Energy Page.dc.html` holds EN1 to EN6: three styles, the 8 × 5 grid, uniqueness, in context, motion and the spec sheet. Style B is built (D4120).

**What wins over the canvases:**
- **Values:** the canvases still draw the older eight values (Courage, Craft, Empathy, …). Build with the six Axal values instead: Integrity, Stewardship, Curiosity, Resilience, Collaboration and Ambition (D4117 §1).
- **Removed from the persona:** no philosophy, no Schwartz bars and no trade-offs.

Logo paths are `/axal-mark.png` and `/eadwyn-ai.png`. The decision is `documentation/architecture/decisions/D4116.md`.

## Landed 2026-11-02 — Settings, simplified (#4152)

The owner's two artifacts for #4152 (boards ST1–ST6), decoded by
`scripts/read-canvas.mjs`:
- `Settings Page.dc.html` is the page, one frame per `v` value (`st1a` to
  `st6f`; a `-d` suffix is dark);
- `Settings · Boards.dc.html` is the board grid, ST1 to ST6. It imports the
  page by name.
## Landed 2026-11-02 — Learning on Stream (#3726)

The owner's two artifacts for #3726 (boards LR1–LR21), decoded by
`scripts/read-canvas.mjs`:
- `Learning Stream Page.dc.html` is the page, one frame per `v` value (`lr1`
  to `lr21b`; a `-d` suffix is dark);
- `Learning Stream · Boards.dc.html` is the board grid, LR1 to LR21. It
  imports the page by name.
## Landed 2026-11-02 — Calendar admin scopes (#4154)

The owner's two artifacts for #4154 (boards CA1–CA5), decoded by
`scripts/read-canvas.mjs`:
- `Calendar Admin Page.dc.html` is the page, one frame per `v` value (`ca1` to
  `ca5d`; a `-d` suffix is dark);
- `Calendar Admin · Boards.dc.html` is the board grid, CA1 to CA5. It imports
  the page by name.

**One edit, named.** The Axal VC mark (`uploads/axal-logo-200x200.png`) points
at `/axal-mark.png`, as in the earlier intakes. No other value was edited.

**Grade: REPLACES D1497's sidebar block and D1413's settings head (D4152).**
One "Settings" entry, Portfolio in the main navigation, Billing in the Account
menu, and one header and one General form per company. The logo upload waits
for G1 (#4201).
**Grade: EXTENDS D562 (D3726).** The home's progress strip, New this week and
Recommended; the player's resume, position writes, chapters and plain
transcript; and a member's own program page at
`/learning/my-programs/:program`. Stream itself, the studio, analytics and
the list reads wait for L1–L6 (#4176–#4181) and say so.
**Grade: EXTENDS the Calendar (D4154).** The Mine · Studio · Platform switcher
and the read-only staff views over the scoped read D1206 already serves. Each
item's owner, company, studio and link wait for C1 (#4196) and say so.
## Landed 2026-11-02 — Check before you send (#3661)

The owner's artifacts `UJXCEzoW75JuqpM2njFxQH` (the page) and `AByWUAWjZT6e6VbeDWp5HN`
(the board grid) were decoded by `scripts/read-canvas.mjs`.
- **The page replaces `Pitch Deck Studio v2 Page.dc.html`.** Every earlier frame (pd0 to pd40, aird1 to aird7) is
  unchanged except pd13, whose ⋯ menu gains a fourth section, **Before you send › Check before you
  send · Free**, between This card and Whole deck · uses AI. It adds frames pf1a to pf5g:
  - **PF1:** the ⋯ item; the toolbar chip in its five states; the gate before Share and the gate before Export.
  - **PF2:** the 400px results panel: To fix, Worth a look, Couldn't check and Passed. Show me, Dismiss
    with Undo, and "Ask Eadwyn to suggest a fix" as a quoted proposal.
  - **PF3:** the clipped title at export size, and the contrast pair.
  - **PF4:** out of date after an edit, then re-checked.
  - **PF5:** checking slide by slide, nothing to fix, couldn't check, a reader, out of tokens, and the phone.
- **The grid is the new `Pitch Deck Studio v2 · Preflight Boards.dc.html`.** It imports the same page.
  The existing `Pitch Deck Studio v2 · Boards.dc.html` is kept as it was.

Logo paths are `/axal-mark.png` and `/eadwyn-ai.png`. The build is D1370 part 2
(`documentation/architecture/decisions/D1370.md`).

## Landed 2026-11-01 — One interview, and its session (#3710)

The owner's artifacts `CoQEhHr637iFdxgpe2WKx9` (the page, `Interview Record Page.dc.html`)
and `MyWazkYQH52jTsYgMPdL1E` (the board grid, `Interview Record · Boards.dc.html`) were
decoded by `scripts/read-canvas.mjs`. The grid imports the page and frames it
as twenty-one groups:
- **Page**, the record at 1440 with the Ask panel closed;
- **IV-D1 to IV-D5**, the desktop header (one action row: primary, Ask with
  "[3] waiting", Email, Edit details, ⋯), the fact cards with their one action,
  the Email composer in the right Sheet, 1280, 1024 and dark, and the Ask
  panel open;
- **IV-M1 to IV-M7**, the phone: the header, the four sections, the transcript
  with search, tap-to-play and the sticky player, the findings in thumb reach,
  Ask as a bottom sheet, the record's states, and the tablet at 768 in two
  columns;
- **IV-S1, IV-S2**, the AI states and who is reading;
- **REC1 to REC6**, the session page: the one lifecycle stepper, one failure
  panel, the participants timeline, the transcript's states, cost as money,
  and the session's states (phone and dark among them).

**One edit, named.** The Axal VC mark (the export's
`uploads/axal-logo-200x200.png`) points at `/axal-mark.png`. No other value was
edited.

**Grade: UPGRADE (D1454 for the record, D1455 for the session page; D1456 is
the Worker part).** Built: one record header for every cycle
(`frontend/src/pages/cycles/RecordHeader.jsx`), the fact action, the phone
record's sections, player and tablet columns, the session page's stepper,
failure panel and money (`frontend/src/pages/founder/SessionLifecycle.jsx`).
Not built here, each filed: the channel pill, the fact actions' keys,
"Review findings (n)" and the failed step (#3710 W1 to W3, D1456); the Email
composer in the Sheet (IV-D3); the participants timeline (REC3); Ask as a
bottom sheet on the record (IV-M5, after #3706). Two files arrived and none
left this folder.
## Landed 2026-11-01 — Read with a reason (#3713)

The owner's artifacts `8PfdzapnNsUCxYSB3Yhh3X` (the page, `Read With A Reason Page.dc.html`)
and `3eydkF7Mvqy6cpg94Ypp2b` (the board grid, `Read With A Reason · Boards.dc.html`) were
decoded by `scripts/read-canvas.mjs`. The grid imports the page by name and frames:
- **RR00 to RR03**, the gate: grant mode on the Investor narrative, the field while typing, and the rail on a founder's record;
- **RR04 to RR06**, while the access lasts: the amber banner, End access now, and the grant running out;
- **RR07 to RR09**, what the founder sees: "Who read this narrative" on Home and Story, the notification, and the other three logs;
- **RR10 to RR14**, the same gate on the per-open records (Cap table, Data room, Capital relationships), the inline form in the New version dialog, and the Pitch deck with no gate;
- **RR15 to RR22**, the states, the phone at 390, the tablet at 768, and dark.

**One edit, named.** The Axal mark (the export's `uploads/axal-logo-200x200.png`)
points at `/axal-mark.png`. No other value was edited.

**Grade: UPGRADE (D1463).** The gate and the banner are built (`frontend/src/ui/ReasonGate.jsx`)
and used by the Investor narrative and the Cap table; the rail's founder-record mode is in
`frontend/src/ui/WorkerRail.jsx`. End access now and the venture header wait on the Worker
part (#3713 part 2); the Data room and Capital relationships pages wait on part 3.
Two files arrived and none left this folder.

## Landed 2026-11-01 — Work and company compliance (#3968)

The owner's artifacts `6snU4LwGECSELCgYtneiB3` (the page, `Work Compliance Page.dc.html`)
and `XJd9TTJgzjdasWvuJv6ArV` (the board grid, `Work Compliance · Boards.dc.html`)
were decoded by `scripts/read-canvas.mjs`. They draw **WK0 to WK8** (a project's
Work: entry points, board, backlog, burn-up, item sheet, run detail, activity
feed, workload, states) and **CO1 to CO5** (a company's compliance tasks: the
company card, the agenda, the task sheet with "Create work in a project…", the
Calendar, states). They follow the consolidated prompts, not S1's Prompt 1 v3
(tasks as GitHub Issues), which waits for its own canvas (the owner, 2026-11-01).

**One edit, named.** The Axal mark (the export's `uploads/axal-logo-200x200.png`)
points at `/axal-mark.png`. No other value was edited.

**Grade: UPGRADE (D1614).** `frontend/src/pages/work/` draws the board, backlog,
burn-up, item and run sheets and the compliance agenda and task sheet, behind
`frontend/src/pages/work/workAdapter.js`, which is off until #3969–#3972 and #3976.
Two files arrived and none left this folder.
## Landed 2026-11-01 — The Ask panel (#3706)

The owner's artifacts `6228BkjTtjxMY7C5mmMZRu` (the page, `Ask Panel Page.dc.html`)
and `5xbqiAp2WTW3iK6JL1pGFs` (the board grid, `Ask Panel · Boards.dc.html`) were
decoded by `scripts/read-canvas.mjs`. The grid imports the page and frames it
as fourteen groups:
- **AK1**, the Ask button's eight states, with their accessible names;
- **AK2 to AK8**, the docked panel on Validate, Build, Raise, Grow, Network,
  Research and Calendar, each with its suggested chips and proposal cards;
- **AK9**, Studio, which keeps its own chat and has no Ask;
- **AK10**, the Investor, Advisor and Operating Partner sections;
- **AK11**, the admin consoles, where Ask stands alone;
- **AK12**, the widths (1024 overlays the content only; 390 is a bottom sheet
  at 92%);
- **AK13**, the states (nothing to propose, running, an error, out of AI
  tokens, AI paused, a support session with no Ask);
- **AK14**, dark.

**One edit, named.** The Axal VC mark (the export's
`uploads/axal-logo-200x200.png`) points at `/axal-mark.png`. No other value was
edited.

**Grade: UPGRADE (D1443; the board-to-page map is D1444).** The panel and the
connected Ask are built (`frontend/src/ui/AskPanel.jsx`, `frontend/src/ui/AskButton.jsx`'s `PageAsk`),
mounted by `WorkerRail` for every licence. The pre-run quote and the
"N waiting" count wait on the Worker part, D1442, and are off in
`frontend/src/ui/askPanelAdapter.js`. Two files arrived and none left this folder.

## Landed 2026-11-01 — Profile zone headers (#3700)

The owner's two exports for #3700 arrived unpacked (the page's and the grid's
bundles, read as data only), were rebuilt into their bundled form, and were
decoded by `scripts/read-canvas.mjs`:
- `Zone Headers Page.dc.html` is the page, one component drawn per board
  through its `v` prop (`hero`, `ph0` to `ph22c-d`; a `-d` suffix is dark);
- `Zone Headers · Boards.dc.html` is the board grid: Page and PH0 to PH22. It
  imports the page by name; its captions and notes are inline in its `B(...)`
  calls (it has no `RENAME` or `NOTES` map).

**Two edits, named.** The Axal VC mark (`uploads/axal-logo-200x200.png`) points
at `/axal-mark.png` and the Eadwyn mark (`eadwyn-ai.png`) at `/eadwyn-ai.png`;
the bundles carried neither image. No other value was edited.

**Grade: UPGRADE for both (D1424).** Every Investor, Advisor and Operating
Partner zone header draws one filled primary from a live action in the
licence's accent, or none. Where the canvas departs from `main` (zone order,
page-type badges, Research › Companies, the IC memo's three preview fields),
`main` wins, as D1424 §5 lists. The header Ask, its panel and its "N waiting"
chip wait on #3706 (D1443, D1442), so both files stay here. No file moved, so
no count changed.

## Landed 2026-11-01 — Studio modularity (#3698)

The owner's two exports for #3698 arrived unpacked (the page's and the grid's
bundles, read as data only), were rebuilt into their bundled form, and were
decoded by `scripts/read-canvas.mjs`:
- `Studio Modularity Page.dc.html` is the page, one component drawn per board
  through its `v` prop (`sm0` to `sm6-d`);
- `Studio Modularity · Boards.dc.html` is the board grid "Studio modularity":
  SM0 to SM15. It imports the page by name, and its `RENAME` and `NOTES`
  overrides are the final titles and notes (frame `sm10f` is filtered out).

**Two edits, named.** The Axal VC mark (`uploads/axal-logo-200x200.png`) points
at `/axal-mark.png` and the Eadwyn mark (`eadwyn-ai.png`) at `/eadwyn-ai.png`;
the bundles carried neither image. No other value was edited.

**Grade: UPGRADE for both (D1419).** `/studio` draws the module grid on all
four Studios over the Worker's `/api/studio` (D1421, D1418, D1594). Eadwyn's
layout proposals (SM9, SM10, SM13c) wait behind
`frontend/src/pages/studio/studioProposalsAdapter.js` (#3864), so both files
stay here. No file moved, so no count changed.

## Landed 2026-11-01 — Portfolio and Incorporate (#3696)

The owner's three artifacts for #3696 (`389dc42b`, the Portfolio grid;
`588b23d8`, the Portfolio page; `76568bc4`, the Incorporate grid with its page
inside) were read as data only:
- `Portfolio Account Page.dc.html` is the page, one component drawn per board
  through its `v` prop (25 values, `pf1` to `pf2-d`), decoded by
  `scripts/read-canvas.mjs`;
- `Portfolio · Boards.dc.html` is the board grid "Portfolio": PF1 to PF8, with
  PF6m and PF7. It imports the page by name;
- `Incorporate Flow Page.dc.html` is the Incorporate page (`inc1` to `inc6d`),
  copied from the grid's bundle, where it arrived unpacked. It still carries
  dead Team canvas code no frame calls; it was not edited out;
- `Incorporate · Boards.dc.html` is the grid "Incorporate": INC1 to INC7, with
  INC5p. It imports the page by name.

**Two edits, named.** In both pages the Axal VC mark (`uploads/axal-logo-200x200.png`)
points at `/axal-mark.png`, and in the Incorporate page the Eadwyn mark
(`eadwyn-ai.png`) at `/eadwyn-ai.png`; the bundles carried neither image. The
grids' runtime references were rewritten to the shared support script by
`read-canvas.mjs`. No other value was edited.

**Grade: UPGRADE for both (D1413, D1414).** Portfolio is built on
`/account/portfolio` with the Worker's D1136, D1412, D1415, D1591, D1592 and
D1593 routes; Incorporate on `/incorporate` with `legal.ts`. What waits on a
route draws its unavailable state through
`frontend/src/pages/account/companies/portfolioAdapter.js` (#3932) and
`frontend/src/pages/incorporate/incorporateAdapter.js` (#3855, #3706). All four
files stay here: some bodies are outstanding. No file moved, so no count
changed.
## Landed 2026-11-02 — HQ › Decks (#4155)

The owner's two artifacts for #4155 (boards HD1–HD6), decoded by
`scripts/read-canvas.mjs`:
- `HQ Decks Page.dc.html` is the page, one frame per `v` value (`hd1` to
  `hd6d`; a `-d` suffix is dark);
- `HQ Decks · Boards.dc.html` is the board grid, HD1 to HD6. It imports the
  page by name.

**One edit, named.** The Axal VC mark (`uploads/axal-logo-200x200.png`) points
at `/axal-mark.png`, as in the earlier intakes. No other value was edited.

**Grade: NEW (D4155).** A Platform tab, Decks, after Promo codes at
`/admin/platform/decks` with five tabs. The reports queue and Resolve, the
flags read and the default templates read are live; the rest waits for K1–K5
(#4188–#4192) and says so.

## Landed 2026-11-02 — HQ › AI agents (#4137)

The owner's two artifacts for #4137 (boards SA0–SA9), decoded by
`scripts/read-canvas.mjs`:
- `HQ AI Agents Page.dc.html` is the page, one frame per `v` value (`sa0` to
  `sa9i`; a `-d` suffix is dark);
- `HQ AI Agents · Boards.dc.html` is the board grid "HQ › AI agents", SA0 to
  SA9. It imports the page by name.

**One edit, named.** The Axal VC mark (`uploads/axal-logo-200x200.png`) points
at `/axal-mark.png`, as in the earlier intakes. No other value was edited.

**Grade: NEW (D4137).** A new HQ row, AI agents, after Platform, at
`/hq/ai-agents` with four tabs. One read is live (the From Axal skills, D1612);
the rest waits for H1–H5 (#4158, #4160–#4163) and says so.
## Landed 2026-11-01 — Team › Agents › Skills (#3945)

The owner's two artifacts for #3945's consolidated prompt (boards SK0–SK9),
decoded by `scripts/read-canvas.mjs`:
- `Agent Skills Page.dc.html` is the page, one frame per `v` value (`sk0` to
  `sk9b`, `ph1`, `ph2`, `tab`; a `-d` suffix is dark);
- `Agent Skills · Boards.dc.html` is the board grid "Skills for AI agents",
  SK0 to SK9 (10 sections, 18 frames). It imports the page by name.

**One edit, named.** The Axal VC mark (the export's
`uploads/axal-logo-200x200.png`) points at `/axal-mark.png`, as in the earlier
Team and Pitch intakes. No other value was edited.

**Grade: NEW (D1612).** Skills is a new tab of the Team page (D1497), between
People and agents and Roles and rule books, plus a Skills and Values card on
the agent profile, a Skills step in Add an AI agent, and Team coverage on
People and agents. Every read and write goes through
`frontend/src/pages/team/agentsAdapter.js` and stays unavailable until A1
(#3951) and A2 (#3956) land their routes.
## Landed 2026-11-01 — Calendar: AI agent sessions (#3723)

The owner's artifacts `Bj7uoUqbMzkksEDU1XdUYK` (the page) and
`HQTr1DAQrsQx3Eb6eagVQn` (the board grid) were re-exported for #3723 and
decoded by `scripts/read-canvas.mjs`. They replace the pair that landed
2026-10-25 under #2420 (below), which they contain unchanged. What they add:
- board **CAL1b**, Ask beside New;
- the field triggers "Ask Eadwyn to fill …";
- the Eadwyn spine;
- the addendum **"A sixth source family: AI agents"**: AG8 (Schedule an AI
  agent, and its drag-on-a-slot form), AG9 and AG9D (agent blocks on the week
  and the day), AG10 and AG10B (the session sheet and the meeting brief), AG11
  and AG11P (the states, and the phone), and AG9-D and AG10-D (dark).

**One edit, named.** The Axal VC mark (the export's
`uploads/axal-logo-200x200.png`) points at `/axal-mark.png`. No other value was
edited.

**Grade: UPGRADE (D1613).** The agent sessions are built behind
`frontend/src/pages/calendarAgentsAdapter.js`, which is off until #3957's
routes land. The rail's source legend now names modules, not tables. The Ask
button is mounted the way Team mounts it: it draws nothing until #3706's Ask
panel exists. Two files were replaced and none left, so the folder counts above
do not move.

## Landed 2026-10-31 — Pitch deck studio v2 (#3716)

The owner's two exports for #3716's v2 prompt arrived unpacked (the page's and
the grid's bundles, read as data only) and were rebuilt into their bundled form
and decoded by `scripts/read-canvas.mjs`:
- `Pitch Deck Studio v2 Page.dc.html` is the page, one component drawn per
  frame through its `v` prop (73 values, a `-d` suffix is dark);
- `Pitch Deck Studio v2 · Boards.dc.html` is the board grid "Pitch deck studio
  v2": Page, PD-1 to PD-9 and Ask (11 sections, 58 frames). It imports the page
  by name.

**Two edits, named.** In the page, the Eadwyn mark points at `/eadwyn-ai.png`
and the Axal VC mark (the export's `uploads/axal-logo-200x200.png`) at
`/axal-mark.png`; the bundles carried neither image. The grid's `dc-import`
name was already `Pitch Deck Studio v2 Page`, so it needed no edit. No other
value was edited.

**Grade: UPGRADE (D1604).** The studio, New deck and the editor are live, and
the v2 surfaces are built onto them in the order of S1's plan on #3716; the
templates gallery (`/raise/pitch/templates`, pd29) is NEW. Surfaces whose
routes are not on main draw their unavailable state through
`frontend/src/pages/raise/pitch/deckV2Adapter.js`, keyed to the issue that
brings each route. The v1 pair from D894 (below) stays: the v1 surfaces with
no v2 board are kept. Two files arrived and none left, so the folder counts
above do not move (they count `design/canvases/`).

## Landed 2026-10-31 — Team: people and AI agents (#3727)

The owner's two artifacts (`U6FNNm7jdTGHb2kmaFswGr`, `7Qm97kr6oKKX5ws6TMP86g`)
came from the prompt on #3727:
- `Team Page.dc.html` is the page, one component drawn per board through its
  `v` prop, in the copy the grid's bundle carries (decoded by
  `scripts/read-canvas.mjs`, its body is the same);
- `Team · Boards.dc.html` is the board grid, TMA and TM1a to TM9f (33 boards,
  55 frames, with TM1e–TM1i on authority by scope and TM6c on Working here);
  it imports the page by name.

**Three edits, named.** In the page, the Axal VC mark points at
`/axal-mark.png` and the Eadwyn mark at `/eadwyn-ai.png`. In the grid, the
`dc-import` name is `Team Page` (Claude Design called the page
`Team Agents Page`), so the grid resolves its sibling. No other value was
edited.

**Grade: UPGRADE for people, NEW for agents (D1497).** The Team page is built
at four routes (`frontend/src/routes/team.jsx`) with people, invitations and
Move under or out of a company wired; agents, rule books, approvals and agent
settings draw their unavailable state through `frontend/src/pages/team/agentsAdapter.js`
until #3840–#3844 land. Both files stay here: the bar is the bodies, and the
agent bodies are outstanding. No file moved, so no count changed.

## Landed 2026-10-27 — Validate › Record a session › the ring visualiser (D1330)

The owner's artifact `3xHppg2QRN4HD78fR2VmW1` ("Recording View Canvas"):
- `Recording View Canvas · Boards.dc.html`, RV1 to RV13, which imports the page by name;
- `Recording View.dc.html`, the page;
- `ring-viz.js`, the reference visualiser the page draws with.

Decoded by `scripts/read-canvas.mjs`. **One edit, named.** The grid's `x-import` of the
visualiser points at `ring-viz.js` instead of its asset id. No other value was edited. The bundle also carried AI Rail, Cycle Action and Cycle Overview pages that
the grid does not draw; they are not landed here.

**Grade: UPGRADE.** D1330 ports `ring-viz.js`'s maths into `frontend/src/lib/ringViz.js`.
## Landed 2026-11-01 — Raise › Overview (#3714)

The owner's artifacts on #3714:
- `Raise Overview Page.dc.html` (`GxGHkfiM5nwEz3WTF8ZhQM`) is the page renderer, one frame per board;
- `Raise Overview · Boards.dc.html` (`4AduBLiHjYy6yETpzTyNN3`) is the board grid (RO00 to RO18); it imports the page by name.

Decoded by `scripts/read-canvas.mjs`. **No value was edited.**

**Grade: REDESIGN** of D661's shared overview (D1466). The grid rules (figure columns by count, equal-height
cards, the last card filling its row, compact empty states, the cut-off) apply to all four cycle overviews,
S1's pick C1. Raise gains the header Ask and the lead row (Next steps, From your tools); those two cards wait
on D1610's `next_steps` and `connectors`, and the six-figure row on its `deck_views_8w` and `data_room_files`.
RO05's fourth evidence shade (Stated) and RO13's plan lock on the cap table card are Worker parts of D1610.
RO08 and RO12's panel states are #3706's; RO16 and RO17 keep `PhoneCycleRoot` as it is.

## Landed 2026-11-01 — Social share cards (#3705)

The owner's artifacts on #3705:
- `Share Cards Page.dc.html` (`NuqvJUKoNJbwYfqwZG44WY`) is the card renderer, every family at 1200×630 (SC0 to SC12);
- `Share Cards · Boards.dc.html` (`XJKVGprpDKwwSVNiNbZehv`) is the board grid; it imports the page by name.

Decoded by `scripts/read-canvas.mjs`. **No value was edited.**

**Grade: REDESIGN.** The Open Graph pipeline already exists (`ogRegistry.js`, `scripts/generate-og-images.mjs`,
the prerender and the CI gate); its card was the dark SC0. #3705 replaces the generator's template with the
canvas's light families, adds the trust and legal document cards (SC7), the pricing tier chips (SC2), and
draws the record families (`event`, `profile`, `private`) ahead of the Worker card injector (D1439) and the
private-link card. SC9's crops and SC11's fallbacks belong to D1439's tests; SC12 (dark) does not ship.

## Landed 2026-10-31 — Event syndication (#3725)

The owner's artifacts on #3725:
- `Event Syndication Page.dc.html` (`CTvQpQezRb5F1Z9KX6UmcS`) is the page, boards SY0 to SY8;
- `Event Syndication · Boards.dc.html` (`N5wKmz3EzTyKn6vKikGHc2`) is the board grid; it imports the page by name.

Decoded by `scripts/read-canvas.mjs`. **No value was edited.**

**Grade: NEW.** Nothing syndicates on `main`: no store, route or adapter. D1491 mounts SY1, SY5 and SY6
at `/admin/platform/event-syndication` and the editor's SY2a/SY2u line, each stating that nothing posts
yet. The Worker core (D1490) and the first channel (D1492) are filed as slot tasks.

## Landed 2026-10-31 — Article Authoring (#3694)

The owner's artifacts on #3694:
- `Article Authoring Page.dc.html` (`1jEzUxXLkhRhSyqs66T4uJ`) is the page, boards AR1 to AR6 with their variants;
- `Article Authoring · Boards.dc.html` (`4dRuio91aWp2zWC1166jWy`) is the board grid; it imports the page by name.

Decoded by `scripts/read-canvas.mjs`. **No value was edited.**

**Grade: UPGRADE.** `/articles/draft` and `/articles/edit/:id` were live. D1408 builds the
library, the editor, Eadwyn's writing panel, the image sheet and Publish… on them, and
lists what the canvas draws that no store holds yet (its §3) and the slot tasks for it (§4).

## Landed 2026-10-27 — Fill with Eadwyn (#2431)

The owner's artifacts came from the prompt on #2431:
- `Fill with Eadwyn Page.dc.html` (`73TF4Ub69riRDiXitxfndd`) is the page;
- `Fill with Eadwyn · Boards.dc.html` (`DmT8zgB7VQw7oE4Vys5caW`) is the board
  grid, AF1 to AF24; it imports the page by name.

**Two edits, named.** In both files the Axal VC mark points at
`/axal-mark.png` and the Eadwyn mark at `/eadwyn-ai.png`. No other value was
edited.

**Grade: NEW.** Nothing is mounted: a trigger with no sheet read behind it would
be a dead control. S21's decision (D1323) records what the boards settle
(#2431's questions 1 to 5 and 7) and splits the build into six parts, D1324 to
D1329. The sheet is D1317's shared `Sheet`, at 520px.

## Landed 2026-10-27 — Grow › Publish to… and sent history (#2400)

The owner's artifacts came from the prompt on #2400:
- `Publish Sheet Page.dc.html` (`E1DVsKDVPjraAxCM7NFV4F`) is the page;
- `Publish · Boards.dc.html` (`RoUFfKU17q28BMT4hPoBTi`) is the board grid, PUB1
  to PUB12; it imports the page by name.

**Two edits, named.** In both files the Axal VC mark points at
`/axal-mark.png` and the Eadwyn mark at `/eadwyn-ai.png`. No other value was
edited.

**Grade: NEW.** No founder publish exists yet, and nothing is mounted: a
Publish to… with no Worker behind it would be a dead control. S21's decision
(D1318) records what the canvas settles (#2400's A, B, E and G) and splits the
build into four parts, D1319 to D1322. The sheet is D1317's shared `Sheet`.

## Landed 2026-10-27 — Google Workspace and Notion in the four cycles (#2402, #2405)

The owner's four artifacts came from the prompts on #2402 and #2405. Each was
decoded by `scripts/read-canvas.mjs`:
- `Google Workspace Page.dc.html` (`P8PKaJFr8nh7bCc9uHtj7E`) and
  `Google Workspace · Boards.dc.html` (`HrTskQMmPN7mKgiKnXzWoh`), GW1 to GW8;
- `Notion Page.dc.html` (`CrMqvY6NSNKNei6BAs1aZM`) and `Notion · Boards.dc.html`
  (`GsbtRkWwA8ScSE8ayxGsj2`), NT1 to NT8.
Each grid imports its page by name.

**One edit, named.** In both pages the Axal VC mark points at `/axal-mark.png`.
No other value was edited. NT6's proposal keeps Google's "Version 7 stays as it
is." line; it is recorded in D1314, not edited.

**Grade: UPGRADE.** S21's integration (D1314) adds their lines to Build's
connector parts; the build tasks are #2951–#2960.
## Landed 2026-10-27 — Lovable and Vercel in Validate and Build (#2398, #2408)

The owner's artifacts came from the prompts on #2398 and #2408. Each was
decoded by `scripts/read-canvas.mjs`:
- `Lovable Page.dc.html` (`VzvyBQScibFwCmPhwzqHvd`) is Lovable's page, LV1 to
  LV8, as variants of one page; the owner re-exported it the same day with the
  Build in Lovable dialog drawn (the first export left its body as
  `%%DLGBODY%%`);
- `Lovable · Boards.dc.html` (`C1Mmza6h8wpj3mukzvfUKx`) is its board grid; it
  imports the page by name;
- `From Vercel Page.dc.html` (`QyfJJphpixYJXkkGEsDLVL`) is Vercel's page;
- `From Vercel · Boards.dc.html` (`LwXtNrAiHcBPt1zsH86xuK`) is the board grid,
  VC1 to VC7; it imports the page by name.

**Two edits, named.** In both pages, the Axal VC mark points at
`/axal-mark.png` and the Eadwyn mark at `/eadwyn-ai.png`. No other value was
edited.

**Grade: UPGRADE.** The parts go on module pages that are live. S21's
integration (D1311) gives Build's modules one line per connector part, in the
canvases' order; the parts are #2947, #2948 (Lovable) and #2962, #2963,
#2964 (Vercel).
## Landed 2026-10-26 — Validate › Record a session › WhatsApp, Telegram, Calls (#2507, #2515, #2525)

The owner's four artifacts came from the prompts on #2507, #2515 and #2525.
Each was decoded by `scripts/read-canvas.mjs`:
- `Session Channels Page.dc.html` (`4v3ggoUM2D5gY9GbLZJ6fD`) is the page every
  board imports;
- `Record a session · WhatsApp Boards.dc.html` (`BkEkumPjoAYAJcjBgPw8Uk`),
  WA1 to WA13;
- `Record a session · Telegram Boards.dc.html` (`UBBGXNbpe1szG7Be38UPeo`),
  TG1 to TG7;
- `Record a session · Calls Boards.dc.html` (`4SjVojdrMwaPzreH3nq9fC`), MC1 to
  MC7.

**Two edits, named.** In the page, the Axal VC mark points at `/axal-mark.png`
and the Eadwyn mark at `/eadwyn-ai.png`. No other value was edited.

**Grade: UPGRADE.** S21's integration (D1309) gives each channel its address
under `/validate/record/`, pointing at today's connector page, chats inbox and
session page. The boards are #2507, #2515 and #2525 (S09). WhatsApp's (D862)
and Telegram's (D869) are built; Calls' (MC1–MC7) are built by S21 as D878
(#2525), so all three canvases are in the app.
## Landed 2026-10-26 — Admin › Accounts (#2377)

The owner's artifacts `7DW4GaGy3yFbJaiVcj6NDm` (the board grid) and
`S6bXhbUabNViWFDrFzJu9t` (the page) came from S21's prompt on #2377. Each was
decoded by `scripts/read-canvas.mjs`:
- `Accounts · Boards.dc.html` is the board grid (ACC1 to ACC14); it imports
  the page by name;
- `Accounts Page.dc.html` is the page.
## Landed 2026-10-26 — HQ › Content › Content queue (#2383)

The owner's artifacts `TLvMuife2sYnh4BtEpo39B` (the board grid) and
`XBryVcPJkeVM6D3SQKeR4b` (the page) came from S21's prompt on #2383. Each was
decoded by `scripts/read-canvas.mjs`:
- `Content queue · Boards.dc.html` is the board grid (ART1 to ART18); it
  imports the page by name;
- `Content Queue Page.dc.html` is the page.

**Two edits, named.** The reader left two image asset uuids in the page. The
Axal VC mark now points at `/axal-mark.png` and the Eadwyn mark at
`/eadwyn-ai.png`, both served from `frontend/public/`. No other value was
edited.

**Grade: UPGRADE.** S21's integration (D1299) gives Accounts its two tabs at
their own addresses, a widget per profile from the glance, and one account's
record at `/admin/accounts/all/:id`. The boards and their reads wait for
D1300–D1307, so this canvas stays in the queue until they land.
**Grade: UPGRADE.** S21's integration (D1290) gives the queue four tabs at
their own addresses and one address per article, under the shared header, and
the review notices open the article. The boards themselves wait for
D1291–D1298, so this canvas stays in the queue until they land.
## Landed 2026-10-27 — Email, which replaces Messages (D1347, #3547)

The owner's two artifacts came from S21's prompt on #3547. Each was decoded by
`scripts/read-canvas.mjs`, verbatim, with no asset uuid left:
- `Email · Boards.dc.html` is the board grid (EM1 to EM10). It imports the page
  by name.
- `Email Page.dc.html` is the page, with one variant per frame.

**Grade: NEW.** `/email` does not exist; `/messages` is retired by #3553. D1347
maps the boards to #3548–#3553 and to D1348's per-profile people and sources.

## Landed 2026-10-27 — Product testing, the member flow (D1335, #3517)

The owner's two artifacts came from S21's prompt on #3517. Each was decoded by
`scripts/read-canvas.mjs`, verbatim, with no asset uuid left:
- `Product testing member · Boards.dc.html` is the board grid (PT-M1 to PT-M5).
  It imports the page by name.
- `Product Testing Member Page.dc.html` is the page.

**Grade: NEW.** There is no member screen yet. D1335 maps the boards to the stores
on `main`. D1336 (Worker) and D1337 (frontend) build them.

## Revised 2026-10-27 — Content queue page, Builder page, and the Builder boards (D1332)

The owner republished `XBryVcPJkeVM6D3SQKeR4b` and `N7rt85KNNnDWNPQnGvvR4J`, and
sent `ExjNqxbFgaDkLJTZ6n6y6j`, each decoded by `scripts/read-canvas.mjs`:
- `Content Queue Page.dc.html`: the review drawer docks beside the Eadwyn spine,
  and the top articles read "Views, all time" and "Views per day since publish";
- `Builder Page.dc.html`: the drawers' border and shadow match the shared Sheet;
- `Builder · Boards.dc.html` is new here: the board grid (DEV1 to DEV14) for the
  Builder page, which D1315 integrated without it. It imports the page by name.

The logo uuids point at the files the earlier copies used. D1332 says what was
already built (the docked Sheet, D1317) and builds the top articles.

## Landed 2026-10-26 — Pricing › Models › Add tokens (#2452)

The owner's artifacts `Tq2eoropBxcFAJm2tHMVhH` (the board grid) and
`X8w6p3Kkb3jTD2goTvFWXj` (the page) came from S21's prompt on #2452. Each was
decoded by `scripts/read-canvas.mjs`:
- `Add tokens · Boards.dc.html` is the board grid (CRP1 to CRP18); it imports
  the page by name;
- `Add Tokens Page.dc.html` is the page.

**Two edits, named.** The reader left two image asset uuids in the page. The
Axal VC mark (`alt="Axal VC"`) now points at `/axal-mark.png`, and the Eadwyn
mark beside CRP9's refused run at `/eadwyn-ai.png`, both served from
`frontend/public/`. No other value was edited.

**Grade: UPGRADE.** S21's integration (D1285) opens `/pricing`'s Models tab
with a member's token balance and Token packs above the tables, one Buy per
pack straight to its checkout, and a failed read that says so. The band's
allowance and storage, the sheet's pack mode, one Add tokens everywhere and the
Worker's refusal words wait for D1286–D1289, so this canvas stays in the queue
until they land.

## Landed 2026-10-26 — Deals › Deal flow (#2423)

The owner's artifacts `4HugYQDAekRjwmbtv9Lkje` (the board grid) and
`A4SCd6ZjqoA5s3MSyaKhRP` (the page) came from S21's prompt on #2423. Each was
decoded by `scripts/read-canvas.mjs` as is:
- `Deal flow · Boards.dc.html` is the board grid (DLS1 to DLS18); it imports
  the page by name;
- `Deal Flow List Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** S21's integration (D1236) makes the Deals root Deal flow
for an Investor, with Board and Table, Mine, All deals and New for you in the
address, and Compare at `/deals/compare`. The rest is D1237–D1243.

## Landed 2026-10-26 — Approvals › Due diligence (#2385)

The owner's artifacts `PCAvq4xfUyaregxd9yeQzX` (the page) and
`5gehsd8xEv18KLhYwqx4tz` (the board grid) came from S21's prompt on #2385.
Each was decoded by `scripts/read-canvas.mjs` as is:
- `Due diligence · Boards.dc.html` is the board grid (DDL1 to DDL19); it
  imports the page by name;
- `Due Diligence Desk Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** S21's integration (D1244) makes the list's tabs and the
case's nine tabs addresses under both bases, with Overview as today's case
page and "Not scored yet" for a case with no band. The rest is D1245–D1252.


## Landed 2026-10-26 — Venture scorecard (#2428)

The owner's artifacts `KBDJEscuHJPbjGgfYGBurW` (the page) and
`HHEn5qeKtrg74ebvLx3vH6` (the board grid) came from S21's prompt on #2428.
Each was decoded by `scripts/read-canvas.mjs` as is:
- `Venture scorecard · Boards.dc.html` is the board grid (SC1 to SC22); it
  imports the page by name;
- `Venture Scorecard Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** S21's integration (D1253) puts the panel on the deal page's
Scorecard tab and the scope strip in the Deal flow table, and adds
`/scoring/method`, `/raise/scorecard` and `/admin/platform/scoring`, every
scope unread until the Worker's read lands. The rest is D1254–D1260.

## Landed 2026-10-26 — Raise evidence (#2430)

The owner's artifacts `3LXQnLHL5GWqtZaTtJcrPB` (the page) and
`4cnVeEUyzVAoBP5gCdTy4m` (the board grid) came from S21's prompt on #2430.
Each was decoded by `scripts/read-canvas.mjs` as is:
- `Raise evidence · Boards.dc.html` is the board grid (VR1 to VR19); it
  imports the page by name;
- `Raise Evidence Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** S21's integration (D1261) adds `/raise/evidence` with its item
and claim drawers, lights Evidence after Overview in Raise's tab rail, and puts
the investor's evidence block on the deal page's Evidence tab, every block
unread until its part lands. The rest is D1262–D1269.

## Landed 2026-10-26 — Platform › Promo codes (#2381)

The owner's artifacts `LNy4HFjYXBxN6GB9fKaEgC` (the page) and
`SgbteJkN5UB6De4WGNHc5k` (the board grid) came from S21's prompt on #2381.
Each was decoded by `scripts/read-canvas.mjs`:
- `Promo codes · Boards.dc.html` is the board grid (PRM1 to PRM13); it imports
  the page by name;
- `Promo Codes Page.dc.html` is the page.

**One edit, named.** The reader left two image asset uuids in the page: both are
the Axal VC mark in the shell's header and sidebar (`alt="Axal VC"`). Both now
point at `/axal-mark.png`, the mark `frontend/public/` serves. No other value was
edited.

**Grade: UPGRADE.** S21's integration (D1270) gives the page its Codes and Usage
tabs and one code's drawer as addresses, under the HQ only pill. The rest is
D1271–D1276.

## Landed 2026-10-26 — Account › Usage › AI tokens (#2482)

The owner's artifacts `4dVvhKMKyGTBMyNftUp29h` (the page) and
`Rv7G6qKfmv8k4TzqW5DqeQ` (the board grid) came from S21's prompt on #2482.
Each was decoded by `scripts/read-canvas.mjs`:
- `AI tokens · Boards.dc.html` is the board grid (TOKB1 to TOKB13); it imports
  the page by name;
- `AI Tokens Page.dc.html` is the page.

**One edit, named.** The reader left two image asset uuids in the page. The
Axal VC mark (`alt="Axal VC"`) now points at `/axal-mark.png`. The other is a
32px member avatar with no copy in the repository; it stays as the reader left
it, so that image does not render. No other value was edited.

**Grade: NEW.** S21's integration (D1277) puts AI tokens third in Usage's
column at `/account/usage/ai-tokens`, each card waiting, and adds Overview's
"Holds and prices ›". The build is #2482 itself (S20); the reads it waits on are
D1278.

## Landed 2026-10-26 — Approvals › KYC & KYB (#2384)

The owner's artifacts `9U6YH5eduDN6bpd5k4Tucm` (the board grid) and
`1GB2y5PhbYoTM3vaQ7iePE` (the page) came from S21's prompt on #2384. Each was
decoded by `scripts/read-canvas.mjs` as is:
- `KYC & KYB · Boards.dc.html` is the board grid (KYC1 to KYC17); it imports
  the page by name;
- `KYC KYB Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** S21's integration (D1228) gives `/admin/kyc` the canvas's
four tabs, People, Businesses, Renewals and Audit, each at its own address,
and one person's case at `/admin/kyc/people/:id`. The rest is D1229–D1235.

## Landed 2026-10-26 — Raise › Calls for Capital (#2458)

The owner's artifacts `J62CXhkW7Q3roPvNQKN9YD` (the page) and
`6WLiACF5362SF4bmKh1Zsb` (the board grid) came from S21's prompt on #2458. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Calls for Capital · Boards.dc.html` is the board grid (CLS1 to CLS15); it
  imports the page by name;
- `Calls for Capital Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** S21's integration (D1221) makes Raise's "Calls" tab open
Calls for Capital at `/raise/capital-relationships/calls`, off and on, and puts
one sent call at `/raise/capital-relationships/calls/:uid`. The rest is
D1222–D1227.

## Landed 2026-10-26 — The closing room (#2424)

The owner's artifacts `N3XUV6g4U2NAnLovRYYy96` (the page) and
`X79ZB6qGrE6DsL29pAhzyC` (the board grid) came from S21's prompt on #2424. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Closing room · Boards.dc.html` is the board grid (CP1 to CP21); it imports the
  page by name;
- `Closing Room Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** S21's integration (D1213) puts the founder's room at
`/raise/capital-relationships/closing`, the room under a deal at
`/deals/:dealId/closing`, and Contracts › Closings at `/admin/contracts/closings`
with one closing at `/admin/contracts/closings/:dealId`, drawn from today's
reads. The rest is D1214–D1220.

## Landed 2026-10-25 — Account menu › Calendar (#2420)

The owner's artifacts `Bj7uoUqbMzkksEDU1XdUYK` (the page) and
`HQTr1DAQrsQx3Eb6eagVQn` (the board grid) came from S21's prompt on #2420. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Calendar · Boards.dc.html` is the board grid (CAL1 to CAL21); it imports the
  page by name;
- `Calendar Page.dc.html` is the page.

No value was edited. They supersede `canvases/integrated/Calendar.dc.html` (C1–C6)
as the page's target; that file stays where it is until part 5 rebuilds the page.

**Grade: UPGRADE.** S21's integration (D1205) puts Month at `/calendar`, Week at
`/calendar/week` and Agenda at `/calendar/agenda`, makes the week Monday to Sunday,
shows a dash instead of 0 for a source that did not answer, and says Not read here
yet on deadlines, interview calls and a whole-calendar subscription. The grids,
drawers, dialogs, connected calendars and new kinds wait for D1205's seven parts,
so this canvas stays in the queue until they land.

## Landed 2026-10-25 — HQ › Platform › Product testing (#2382)

The owner's artifacts `Rdu2ReGAwHnT76E65WdjrB` (the page) and
`XyuTn3fWnt6fLCmQpYV7yS` (the board grid) came from S21's prompt on #2382. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Product testing · Boards.dc.html` is the board grid (TST1 to TST16); it
  imports the page by name;
- `Product Testing Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The page is `/admin/platform/product-testing`, with each tab
at its own address. S21's integration (D1195) draws Overview's tiles, places and
status chips from the programme list and the tester store, keeps D815's console
as Review and Programs, opens one program at `/programs/:uid`, and draws the
tester pool without email; the rest says Not read here yet. The reads, the
writes, the logo and the frontend wait for D1195's nine parts, and member intake
(TST10) for the owner's answer on #2318, so this canvas stays in the queue until
they land.

## Landed 2026-10-25 — Raise · Capital relationships (#2457)

The owner's artifacts `3z5VF6kEsVmbAWPV4UhNiL` (the page) and
`Gb57mGM9MedbZMms389a6J` (the board grid) came from S21's prompt on #2457. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Capital relationships · Boards.dc.html` is the board grid (CRL1 to CRL19);
  it imports the page by name;
- `Capital Relationships Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The tool is `/raise/capital-relationships`, with each tab a
word under the module. S21's integration (D1188) draws Pipeline's investors,
Commitments' closes and pro-rata, and Calls' history from today's reads, and says
Not read here yet on Match, Outreach and Activity. The board, the commitments
read, Match and Outreach and the old pages' retirement wait for D1188's six
parts, so this canvas stays in the queue until they land.

## Landed 2026-10-25 — HQ › Platform › Bank accounts (#2389)

The owner's artifacts `VKFadETWcanf49seVMzWT1` (the page) and
`Bhhofcvq6hNkvn16HeJv99` (the board grid) came from S21's prompt on #2389. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Bank accounts · Boards.dc.html` is the board grid (BNK1 to BNK12); it
  imports the page by name;
- `Bank Accounts Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The page is `/admin/platform/bank-accounts` (D938), with
Cash and History at their own addresses. S21's integration (D1181) draws Cash's
balances from Mercury's read and says Not read here yet on the series, monthly
totals and History. The lightbox, dialogs, charts and phone wait for D1181's six
parts, so this canvas stays in the queue until they land.

## Landed 2026-10-25 — Raise · Use of funds (#2455)

The owner's artifacts `RknpumZGmSfuuUECQr9Toq` (the page) and
`T1JUEHTPD2ZaTYKzViAh6w` (the board grid) came from S21's prompt on #2455. Each
was decoded by `scripts/read-canvas.mjs` as is:
- `Use of funds · Boards.dc.html` is the board grid (UF1 to UF22); it imports
  the page by name;
- `Raise Use Of Funds Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The tool is `/raise/use-of-funds`, with each tab a word
under the module. S21's integration (D1173) draws Allocation's sections from
the module read and says Not read here yet on the rest. The plan engine,
scenarios, Forecast and the old capital model's retirement wait for D1173's
seven parts, so this canvas stays in the queue until they land.

## Landed 2026-10-25 — Account · Usage · Storage (#2449)

The owner's artifacts `BGAhQ7BJjYZqecV3KSbauq` (the board grid) and
`YYDnkAx3NdxTZ3pA5QhJaE` (the page) came from S21's prompt on #2449. Each was
decoded by `scripts/read-canvas.mjs` as is:
- `Storage · Boards.dc.html` is the board grid (STG1 to STG20); it imports the
  page by name;
- `Account Storage Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** The page is `/account/usage/storage`, Usage's fourth page.
S21's integration (D1166) draws today's storage read by place and says Not read
here yet on the allowance, kinds, companies and largest files. The allowance,
the guard, Pricing's Storage group and HQ's totals wait for D1166's six parts,
so this canvas stays in the queue until they land.

## Landed 2026-10-25 — Admin · Fund admin (#2388)

The owner's artifacts `59ZPJbfN7dvmbpovwhZcWi` (the board grid) and
`WUodW2gUkvzpRSZbmUv15V` (the page) came from S21's prompt on #2388. Each was
decoded by `scripts/read-canvas.mjs` as is:
- `Fund admin · Boards.dc.html` is the board grid (FND1 to FND22); it imports
  the page by name;
- `Fund Admin Console Page.dc.html` is the page, the canvas "Fund
  Administration · Admin" that #1779 (D714) waited for.

No value was edited.

**Grade: UPGRADE.** The page is `/admin/fund-admin`, with each tab at a
sub-path and D714's `?tab=` links forwarding there. S21's integration (D1157)
draws today's reads on their tabs and says Not read here yet on Funds, LPs and
Books. The header, the tab bodies and Fund Ops' retirement wait for D1157's
eight parts, so this canvas stays in the queue until they land.

## Landed 2026-10-25 — Deals · the deal page (#2421)

The owner's artifacts `SG1gbgTjsbqyatvYDyhj1Z` (the board grid) and
`7ji9JjHGCXCFHbJPjM6T3s` (the page) came from S21's prompt on #2421, each
decoded by `scripts/read-canvas.mjs` as is:
- `Deal page · Boards.dc.html` is the board grid (DL1 to DL24, with the
  lettered boards); it imports the page by name;
- `Investor Deal Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The page is `/deals/:dealId`, with each tab at
`/deals/:dealId/<tab>`. S21's integration (D1148) draws today's reads on their
tabs and says Not read here yet on the rest; the stage track, the reading tabs
and the dialogs wait for D1148's seven parts, so this canvas stays in the queue
until they land.

## Landed 2026-10-25 — Raise · Fundraising readiness (#2433)

The owner's artifacts `XDZ4YKmUxUwBpLEPLYzx8i` (the board grid) and
`9nHXpZkpWtj6VdqinZAPN4` (the page) came from S21's prompt on #2433, each
decoded by `scripts/read-canvas.mjs` as is:
- `Fundraising readiness · Boards.dc.html` is the board grid (RD1 to RD19,
  with the lettered boards); it imports the page by name;
- `Fundraising Readiness Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** Product-market fit is a part of the Fundraising readiness
module at `/raise/fundraising-readiness`. S21's integration (D1141) draws it as
Not scored yet with model v1, and a door from Validate's overview; nothing
computes the score on `main`, so this canvas stays in the queue until D1141's
parts land.

## Landed 2026-10-25 — Account · Companies and projects (#2422)

The owner's artifacts `PVusZxQ7Qx91VaWXwBnE1s` (the board grid) and
`FxbmngPtN9uks5rgUSEL2k` (the page) came from S21's prompt on #2422, each
decoded by `scripts/read-canvas.mjs` as is:
- `Companies and projects · Boards.dc.html` is the board grid (CMP1 to
  CMP19, with the lettered boards); it imports the page by name;
- `Companies Projects Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** The section lives at `/account/companies`, second in the
Account list. S21's integration (D1134) draws Companies from the switcher's own
read and a founder's ventures by company; the lightboxes, dialogs and the
switcher hand-off wait for D1134's six parts, so this canvas stays in the queue
until they land.

## Landed 2026-10-25 — Raise · Data room (#2456)

The owner's artifacts `LEfVAaN5CLoLZ7gnz8LP9F` (the board grid) and
`T6VChA7YyxrX8YXt8rryuM` (the page) came from S21's prompt on #2456, each
decoded by `scripts/read-canvas.mjs` as is:
- `Data Room · Boards.dc.html` is the board grid (DR1 to DR24, with the
  lettered boards); it imports the page by name;
- `Raise Data Room Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The tool is the Data room module at `/raise/data-room`,
with six tab words under it. S21's integration (D1101) draws Files, Access and
Activity from the founder's room read; writes stayed in the files tool until
D1101's parts landed. **Graduated 2026-10-26 (D1109, #2989, part 8):** both
files moved to `design/canvases/integrated/`, unedited, and
`design/canvases/backlog/Data Room.dc.html` moved to `scraps/`, superseded.

## Landed 2026-10-25 — Account · Trust center (#2425)

The owner's artifacts `2zg26b61pd4Xm2WP4K6kbP` (the board grid) and
`2KSActnmAyVMcyYt59Dk55` (the page) came from S21's prompt on #2425, each
decoded by `scripts/read-canvas.mjs` as is:
- `Trust center · Boards.dc.html` is the board grid (TRU1 to TRU20, with the
  lettered boards);
- `Trust center Page.dc.html` is the page.

No value was edited.

**Grade: NEW** for the public part at `/trust`; the member part moves to
`/trust/me`. S21's integration (D1072) draws the six public tabs from what the
code shows and the status read; the content store, the editor and Your trust's
redesign wait for D1072's seven parts, so this canvas stays in the queue until
they land. The `ROUTE_MAP.md` row says what is drawn today. It replaces
`design/canvases/integrated/Trust Center v2.dc.html` once part 6 lands.

## Landed 2026-10-25 — Build · Validate → Build (#2426)

The owner's artifacts `P4pEfmEXmjGcCav3eAtzCY` (the board grid) and
`7fZasxkjxTJSL1MkXxreXk` (the page) came from S21's prompt on #2426, each
decoded by `scripts/read-canvas.mjs` as is:
- `Validate → Build · Boards.dc.html` is the board grid (VB1 to VB22, with
  the lettered boards);
- `Validate → Build Page.dc.html` is the page.

No value was edited.

**Grade: NEW.** The plan lives at `/build/plan` with Progress at
`/build/plan/progress`, and Build's overview opens it. S21's integration
(D1063) draws "What Validate proved" from the Validate overview read; every
proposal, handoff and stage waits for D1063's eight parts, so this canvas
stays in the queue until they land. The `ROUTE_MAP.md` row says what is drawn
today.

## Landed 2026-10-25 — Grow · Reporting to investors (#2427)

The owner's artifacts `1WS19b5qYpQdJSN1XXowQd` (the board grid) and
`AR3kPgNmC1WTvo1xqnERMr` (the page) came from S21's prompt on #2427, each
decoded by `scripts/read-canvas.mjs` as is:
- `Reporting · Boards.dc.html` is the board grid (RPT1 to RPT21, with the
  lettered boards RPT5d, RPT7a–b, RPT10r–t, RPT11l–w, RPT13a–c, RPT14b, RPT15b,
  RPT17a–b, RPT19a–b, RPT20a–c and RPT21a–c);
- `Reporting Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** Grow's Updates tab becomes Reporting at `/grow/reporting`
(with Duties at `/duties`; `/grow/updates` forwards there), Portfolio's Updates
becomes Reports, and each held company has a page at
`/portfolio/companies/:uid`. S21's integration (D1056) draws the History and
the investor's Reports from today's reads. Every block that needs a duty, a
period or a frozen figure says what it waits for until D1056's parts land, so
this canvas stays in the queue until then. The `ROUTE_MAP.md` row says what is
drawn today.

## Landed 2026-10-25 — Pricing · Checkout (#2451)

The owner's artifacts `UHZdASErjSvAZVJE5W5iAZ` (the board grid) and
`QWRAQTrCeyLyKVAU1iXGzp` (the page) came from S21's prompt on #2451, each
decoded by `scripts/read-canvas.mjs` as is:
- `Checkout · Boards.dc.html` is the board grid (PAYX1 to PAYX21, with the
  lettered boards PAYX6a–b, PAYX7b, PAYX10a–c, PAYX19a–b, PAYX20a–e and PAYX21b);
- `Checkout Page.dc.html` is the page.

No value was edited.

**Grade: UPGRADE.** The checkout sheet opens in place from `/pricing`'s Upgrade
and "Get …" for every signed-in member, never a second pricing page. S21's
integration (D1048) draws the plan summary from the public plans read and puts
today's payment form behind Continue. The quote, the designed refusals and
states, a change in place, the renewal banner, the other entry points, phone
and dark wait for D1048's seven parts, so this canvas stays in the queue until
they land. The `ROUTE_MAP.md` row says what is drawn today.

## Landed 2026-10-25 — Admin · Approvals (#2390)

The owner's artifacts `MGs5M2u9Cfr4XdNyH1eyce` (the board grid) and
`AzNTkGGaCTA1GJKRkUTT3w` (the page) came from S21's prompt on #2390:
- `Approvals · Boards.dc.html` is the board grid (APR1 to APR16, with the
  lettered boards APR2b, APR3a, APR4a, APR4v, APR5a–c, APR5r, APR6d, APR6t,
  APR7a–c, APR8a, APR8b, APR8d, APR11a–b, APR13a–c, APR14a–b and APR15a–c), as
  the artifact gave it;
- `Approvals Page.dc.html` is the page, in the copy the grid's bundle carries.
  The page artifact decodes to the same design, differing only in the font link
  and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/approvals` with Lanes, Decided and the three lane
boards is live for every admin, and `/admin/held/approvals` forwards to it. S21's
integration (D1038) draws the twenty lanes from the Studio glance (the nine new
ones as "Not read here yet"), the Inbox's waiting lanes oldest first with their
doors, HQ decides for a Super Admin, and the boards on the co-marketing queue
and the experts read, reading and never deciding. Items, assignment, the new
lanes' counts, the tester store, decision records, the log, the drawers and
dialogs, phone and dark wait for D1038's nine parts, so this canvas stays in
the queue until they land. The `ROUTE_MAP.md` row says what is drawn today.

## Landed 2026-10-25 — Events · My events (#2387)

The owner's artifacts `FmbzyxCRunXN3NDxo2dC8P` (the board grid) and
`NydozL4ZQeMNZ7PaC3XPg3` (the page) came from S21's prompt on #2387:
- `My Events · Boards.dc.html` is the board grid (MEV1 to MEV18, with the
  lettered boards MEV3a–d, MEV5b, MEV6a–c, MEV7a–b, MEV12a–b, MEV14a–c,
  MEV16a–b, MEV17a–b and MEV18a–c), the output of `scripts/read-canvas.mjs` as is;
- `My Events Page.dc.html` is the page, in the copy the grid's bundle carries.
  The page artifact decodes to the same design, differing only in the font link
  and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/my/events` and `/hosting`, `/discover` and `/past` are live
for every signed-in profile, Explorers included. S21's integration (D1030) draws
the tabs, Upcoming's next event, Going, Hosting soon and suggestions, Hosting's
groups, Discover's public events and Past, each from a read on `main`. The
drawers, dialogs, month view, calendar kinds, counts per event, the host header
and the phone wait for D1030's seven parts, so this canvas stays in the queue
until they land. The `ROUTE_MAP.md` row says what is drawn today.

## Landed 2026-10-24 — Admin · Community overview (#2367)

The owner's artifacts `3z8Z58GFCcS8SWMv4YbWiH` and `GewVUumBA5KASoPYNGUJuB`
came from S1's prompt on #2367, as the usual pair:
- `Community · Boards.dc.html` is the board grid (CM1 to CM13, with the
  lettered boards CM10 a–b and CM12 a–c), the output of
  `scripts/read-canvas.mjs` as is;
- `Community Page.dc.html` is the page, in the copy the grid's bundle carries.
  The page artifact decodes to the same design, differing only in whitespace,
  the font link and `data-dc-script=""`.

One change from the prompt: CM3 to CM6 are centred lightboxes, not right
drawers. The board's caption gives the owner's rule against side panels. No
value was edited.

**Grade: UPGRADE.** `/admin/community` is live, and `/admin/held/community`
redirects to it. S1's integration (D930) draws the shell and the blocks whose
reads exist: the queue, the next 30 days, Next up, the job board, circles and
the roster, Needs a decision, and the consoles. The period figures, the charts,
recent activity and the four lightboxes wait for D930's five parts (D931 to
D935), so this canvas stays in the queue until they land. The `ROUTE_MAP.md`
row says what is drawn today.

## Landed 2026-10-24 — Founder · Raise · Cap table (#2432)

The owner's artifacts `NtjTWkVfbEYkZ4xWk8n35Q` (the board grid) and
`Lxsy595iChD3Cmwh8j4qGi` (the page) came from S21's prompt on #2432:
- `Cap Table · Boards.dc.html` is the board grid (CT1 to CT24, with the lettered
  boards CT1c, CT2p, CT3b, CT5c, CT11a–c, CT12a–c, CT13n, CT15o, CT15n, CT16a,
  CT17a–b, CT18a–c, CT19a–c, CT21a–c, CT22a–b and CT23a–c), the output of
  `scripts/read-canvas.mjs` as is;
- `Raise Cap Table Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in the
  font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/raise/cap-table` is the tool: Overview is the module page
with the tool's tabs and the Modelled line, and `/instruments`, `/option-pool`
and `/scenarios` are tab words CycleRoute reads, with no route added. S21's
integration (D1015) draws the SAFEs sent through StudioOS, the model's
instruments and conversion lines, the 409A, the model's pool and the scenario
cards, each from a read on `main`. The record, the access levels, History,
Access, Import and export, the drawers, the dialogs, the investor's panel, phone
and dark wait for D1015's fourteen parts, so this canvas stays in the queue
until they land. The `ROUTE_MAP.md` row says what is drawn today.

**The old pages are retired (D1029, #2866, part 14).** `/raise/capital/cap-table`
forwards to `/raise/cap-table?moved=cap-table`, `/build/captable` to
`/raise/cap-table`, `/raise/cap-table/variants` to
`/raise/cap-table/scenarios?moved=variants` and a variant to its scenario, each
keeping its query and hash with `?project=` read as `?project_id=`. The tool
says "Cap table has a new address. Update your bookmark." or "Draft variants is
now Scenarios, under Cap table." once. The simulator, the variants page, its
409A and equity-plan panels and Capital's Cap Table tab are deleted; the Lab's
copy (`/spinout-lab/captable`) stays until #2297's Lab redesign. The Ops canvas's
V1 board (`ct-variants`) now names `/raise/cap-table/scenarios/[scenario]`.

## Landed 2026-10-24 — HQ · Platform · Payments (#2386)

The owner's artifacts `N9XiycCLan8HmGXX4ZoQYY` (the board grid) and
`MCmPfNiemjhjW7sYZLYS45` (the page) came from S21's prompt on #2386:
- `Payments · Boards.dc.html` is the board grid (PAY1 to PAY13, with the
  lettered boards PAY2c, PAY3a–d, PAY4a–c, PAY6a–f, PAY8a–b, PAY10b and
  PAY12a–d), the output of `scripts/read-canvas.mjs` as is;
- `Payments Page.dc.html` is the page, in the copy the grid's bundle carries.
  The page artifact decodes to the same design, differing only in whitespace,
  the font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/platform/payments` and `/stripe` are live behind
`hqOnly`, and `/admin?tab=payments` forwards there with the moved notice. S21's
integration (D1008) draws the header, Needs you from the keys and the webhook,
the tiles, the grouped catalogue, and the Stripe connection's account, key,
webhook, deliveries and mirror, and keeps today's editor on request. The Worker
gates, the catalogue checks, the lightbox, the dialogs, the change log, dark and
phone wait for D1008's six parts, so this canvas stays in the queue until they
land. The `ROUTE_MAP.md` row says what is drawn today.

## Landed 2026-10-24 — Accounts · Persona segments (#2378)

The owner's artifacts `JGt34N1bs5jqo9bBp2sHnq` (the page) and
`YKKJwaY3jHiUFzjXXcv7PJ` (the board grid) came from S1's prompt on #2378:
- `Persona Segments · Boards.dc.html` is the board grid (SEG1 to SEG14, with the
  lettered boards SEG3i, SEG4a–c and SEG4t, SEG5d, SEG6c and SEG6s, SEG12d and
  SEG12f, SEG13a–b and SEG14a–b), the output of `scripts/read-canvas.mjs` as is;
- `Persona Segments Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/persona-segments` and `/unclassified` are live, and
`/admin?tab=personas` forwards there with the moved notice. S21's integration
(D997) draws the header in the viewer's shell, the tiles, segments by profile,
how segments were set, the confidence bands, the segment cards and the
Unclassified list, and keeps today's re-tag table. Needs and offers, answers,
archetypes, a segment's page, the Move dialog, edit, suggestions, activity and
the phone layout wait for D997's ten parts, so this canvas stays in the queue
until they land. The `ROUTE_MAP.md` row says what is drawn today.

## Landed 2026-10-24 — Approvals · Partner profiles (#2380)

The owner's artifacts `VCDLJZYykybEB6hZ8oSrs8` and `59A3MvD1qSbS8dpFwZZp8f`
came from S21's prompt on #2380, as the usual pair:
- `Partner Profiles · Boards.dc.html` is the board grid (PRF1 to PRF12, with
  the lettered boards PRF3b–c, PRF4a–c, PRF5a–f, PRF7a–b, PRF9a–c, PRF10a–c and
  PRF11a–c), the output of `scripts/read-canvas.mjs` as is;
- `Partner Profiles Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/partner-profiles` and `/all` are live, and
`/admin?tab=profiles` forwards there with the moved notice. S21's integration
(D989) draws the header, the Waiting tile, the queue oldest first, the status
chips, the onboarding categories, search and pages, and keeps today's review
dialog. Ages, sources, accounts, identity checks, Drafts, the weekly chart, the
lightbox, the dialogs and the phone layout wait for D989's seven parts, so this
canvas stays in the queue until they land. The `ROUTE_MAP.md` row says what is
drawn today.

## Landed 2026-10-24 — HQ · Program grants (#2376)

The owner's artifacts `9bU81t2zZxckmAmhrKenc6` and `DSX8rakWCr4VBkoRddA3yU`
came from S1's prompt on #2376, as the usual pair:
- `Program Grants · Boards.dc.html` is the board grid (GR1 to GR15, with the
  lettered boards GR5d, GR9a–b, GR10a–d, GR12a–b and GR15a–d), the output of
  `scripts/read-canvas.mjs` as is;
- `Program Grants Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/licences/programs` (Super Admin) and
`/admin/my-licence/programs` (a licence's Administrator) are live. S21's
integration (D981) draws the header, the Licences strip, the studios tile and
the grid of studios against the nine programs, with the fixed facts. No grant
is stored yet, so every grantable cell says "Not recorded"; the grants, the
requests, the default terms, the dialogs and the charts wait for D981's seven
parts, so this canvas stays in the queue until they land. The `ROUTE_MAP.md`
row says what is drawn today.

## Landed 2026-10-24 — Admin · Advisors & Partners (#2369)

The owner's artifacts `1CmAZBBZSUtJvnSx8mwcYQ` and `JwaxHtcBqegNPRvcKmCanF`
came from S1's prompt on #2369, as the usual pair:
- `Advisors Partners · Boards.dc.html` is the board grid (AP1 to AP14, with
  the lettered boards AP8a–b, AP9a–d, AP11a–b, AP12a–c and AP13a–d), the
  output of `scripts/read-canvas.mjs` as is;
- `Advisors Partners Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and `data-dc-script=""`.

No value was edited.

**Grade: UPGRADE.** `/admin/advisors-partners` is live with Overview, Firms
and Deck roster. `/admin?tab=network-profiles` and `/admin/network-profiles`
forward to the Deck roster with the moved notice. S21's integration (D972)
draws the header, the tiles whose reads exist, Needs you, the firms table
and today's roster. Sessions, settlements, the four charts, People, the
drawers and dialogs, and the roster's redesign wait for D972's eight parts,
so this canvas stays in the queue until they land. The `ROUTE_MAP.md` row
says what is drawn today.

## Landed 2026-10-24 — Admin page header (#2375)

The owner's artifact `KhVPwtFC4WkDiPYCFmSdjv` came from S1's prompt on #2375.
It is one canvas, not the usual pair: `Admin page header.dc.html` is a single
page whose `board` switch draws SHL1 to SHL9, with SHL7 as two boards (SHL7a,
the HQ-only notice; SHL7b, a member on an admin page). It is the output of
`scripts/read-canvas.mjs` as is. No value was edited.

**Grade: UPGRADE.** S21's integration (D936) builds the shared header,
`frontend/src/ui/AdminPageHeader.jsx`: the breadcrumb, the title row with one
pill and at most one primary button, the line, the scope chip, the moved
notice and the tab bar with its three kinds of count. The Spin-Out Lab
(#2374) is its first page. Moving every Admin Console tab to its own address
under it, the redirect keys, the Accounts address and the stale copy wait for
D936's parts, so this canvas stays in the queue until they land.

## Landed 2026-10-24 — Admin · Spin-Out Lab (#2374)

The owner's artifacts `PR6dqaBiLeUjUj84opEe86` and `SregZZjCTPU5GkUgXsukAZ`
came from S1's prompt on #2374, as the usual pair:
- `Spin-Out Lab Admin · Boards.dc.html` is the board grid (SL1 to SL21, with
  the lettered boards the page's `board` switch lists: SL2b, SL3b, SL4a–g,
  SL5l, SL8a–c, SL10d, SL11r, SL12s, SL13d, SL14s, SL16a and e, SL19a–b,
  SL20a–d and SL21c), the output of `scripts/read-canvas.mjs` as is;
- `Spin-Out Lab Admin Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and `data-dc-script=""`.

The page's script also defines a credits chart (`divSvg`, "spent on perk
claims") that no board calls; it came along from the Programs canvas and
is not part of this design. No value was edited.

**Grade: UPGRADE.** `/admin/programs/spinout-lab` is live, with its tabs as
sub-paths. `/admin/spinout-lab`, its `/preview` and the Admin Console's
`?tab=lab-applications` forward there with the moved notice. S21's
integration (D937) draws the header, the tabs whose consoles exist, and the
Overview blocks whose reads exist. The charts, the paged queue, the drawers
and dialogs, How it runs, Settings and Activity wait for D937's parts, so
this canvas stays in the queue until they land. The `ROUTE_MAP.md` row says
what is drawn today.

## Landed 2026-10-24 — Pitch deck studio (D894, #2434)

The owner's artifacts `W5hRpjNZ4nsGBTJ7gd71Dy` and `RYeTPyEEdrmRnuUDktJcL3`
came from S21's prompt on #2434, as the usual pair:
- `Pitch Deck Studio · Boards.dc.html` is the board grid (PD1 to PD28, with the
  lettered boards: 39 in all), the output of `scripts/read-canvas.mjs` as is;
- `Pitch Deck Studio Page.dc.html` is the page, in the copy the grid's bundle
  carries.

The bundle also carried a newer `AIRail` whose one change is the Pitch deck
page's model group (`deck`: a writing model, two image models, a reading
model). It replaced `design/canvases/integrated/AIRail.dc.html` in place,
which moves no number. No value was edited.

**Grade: UPGRADE.** `/raise/pitch` is live. S1's integration (D894) draws the
studio's shell, Decks (PD2) and Share & analytics (PD19) from the reads that
exist, and keeps the builder at `/raise/pitch/edit`. The other boards wait for
stores the Worker does not have, so this canvas stays in the queue until its
eleven parts land (#2674 to #2684; D894 §6 lists them). The `ROUTE_MAP.md` row
says what is drawn today.

## Landed 2026-10-24 — Investor narrative (#2454)

The owner's artifacts `7vsSgDnajKcbZLcv1KAT3K` and `7sRjYom236PZz4ydGqooxQ`
came from S21's prompt on #2454, as the usual pair:
- `Investor Narrative · Boards.dc.html` is the board grid (NAR1 to NAR21, with
  the lettered boards: 33 in all), the output of `scripts/read-canvas.mjs` as is;
- `Investor Narrative Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace and the font link.

No value was edited.

**Grade: UPGRADE.** `/raise/investor-narrative` is live. S1's integration
(D906) makes the module page the tool's Home, with the canvas's tab bar under
its header, and draws Story, Check, Versions (with Compare) and Positioning (a
door to today's generator) from the reads that exist. The other boards wait for
stores the Worker does not have, so this canvas stays in the queue until its
eight parts land (#2691 to #2698; D906 §6 lists them). The `ROUTE_MAP.md` row
says what is drawn today.

**Revised 2026-10-25.** The owner sent the same two artifacts again. The board
grid decodes byte for byte as committed. The page is a layout revision, with no
board, copy or data change:
- the Versions and Compare tables use `minmax(0, …)` columns with no minimum
  width, so they fit without a sideways scroll;
- NAR3 is 20px taller.

`Investor Narrative Page.dc.html` now holds the revision. The built tool
(D906–D914) sets no minimum width on either table, so it already matches.

## Landed 2026-10-24 — Admin · Community · Events (#2368)

The owner's artifacts `6RLtJiyzxKwuknTBk2wjBU` and `76AGQxpRVoEjQGqDXchcHn`
came from S1's prompt on #2368, as the usual pair:
- `Events Console · Boards.dc.html` is the board grid (EV1 to EV17, with the
  lettered boards: 32 in all), the output of `scripts/read-canvas.mjs` as is;
- `Events Console Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace and the font link.

It is the admin desk at `/admin/events`, not the member canvas `Events.dc.html`
above. No value was edited.

**Grade: UPGRADE.** `/admin/events` is live. S1's integration (D915) makes it
the desk's Overview, with Review at `/admin/events/review`, All events at
`/admin/events/all` and one page per event at `/admin/events/:id`, and draws
the blocks whose reads exist: the tiles and status strip, the review queue with
Approve and Send back, the events table with its counts under Guard G, and the
event page with its publish gate, tiles, agenda and dialogs. The other boards
wait for reads and columns the Worker does not have, so this canvas stays in
the queue until its seven parts land (#2699 to #2705; D915 §6 lists them). The `ROUTE_MAP.md`
row says what is drawn today.

## Landed 2026-10-24 — Admin · Community · Partner invitations (#2370)

The owner's artifacts `RVjg7kcnqPJpv5v9Mp1R63` and `FuLoT1AKA9NCDwKwhrp7ZM`
came from S1's prompt on #2370, as the usual pair:
- `Partner Invitations · Boards.dc.html` is the board grid (PI1 to PI12, with
  the lettered boards: 29 in all), the output of `scripts/read-canvas.mjs` as is;
- `Partner Invitations Page.dc.html` is the page, in the copy the grid's bundle
  carries. The page artifact decodes to the same design, differing only in
  whitespace, the font link and one empty attribute's spelling.

It draws the desk at the proposed `/admin/partner-invitations` (Overview,
Invitations, Deals, Referrals), the invitation and deal lightboxes (the canvas
uses centred lightboxes where the prompt said drawers), the new-invitation
dialog and the confirm dialogs. No value was edited.

**Grade: UPGRADE.** `/admin/partner-invitations` is live. S1's integration
(D923) makes it the desk's Overview, with Invitations, Deals and Referrals at
their own addresses, one address per invitation and per deal (a lightbox over
its tab, a full page on a phone), Firm links kept off the canvas at
`/admin/partner-invitations/firm-links`, and `/admin/partners` redirecting with
the moved notice. It draws the blocks whose reads exist: the tiles and Needs
you, the invitations table under Guards L and I, the deals table with Top
deals, the referrals under Guard F, the two records, New invitation and the
Resend, Revoke and Terminate dialogs. The charts and the other boards wait for
reads and columns the Worker does not have, so this canvas stays in the queue
until its nine parts land (D923 §6 lists them). The `ROUTE_MAP.md` row says
what is drawn today.

## Landed 2026-10-24 — Admin · Programs (#2371)

The owner's artifacts `QWsj2LjALVRBd1rsTg8bW3` and `8GEfQTVW1ebBpZsWbG8CG6`
came from S1's prompt on #2371, as the usual pair:
- `Programs · Boards.dc.html` is the board grid (PG1 to PG20, with the lettered
  boards: 45 in all), the output of `scripts/read-canvas.mjs` as is;
- `Programs Page.dc.html` is the page, in the copy the grid's bundle carries.
  The page artifact decodes to the same design, differing only in whitespace,
  the font link and one empty attribute's spelling.

It draws the program catalogue and one page per program (Mentor cohort access,
Referral partners, Refer & Earn, Perks, Investor cohort access, Learning,
AI-native Venture), the Super Admin's catalogue and proposals, and the proposal
flow. Grant terms stay on the Licences canvas. No value was edited. S1's
integration lands next and records its grade here.

## Landed 2026-10-20 — Licences (D795, #2228)

**Graduated 2026-10-20 (D800, #2233):** both files below now live in
`design/canvases/integrated/`, unedited. The rest of this section is as written
on arrival.

The owner's artifacts `JuwTf19EDxowZR7dm7QbiZ` and `SY4GwA4i3MebF9ratAbrFE`
came from S1's prompt on #2233. They are two files of one canvas:
- `Licences · Boards.dc.html` is the board grid. It holds rows L1–L9 and imports
  the page once per board, with that board's state.
- `Licences Page.dc.html` is the page itself: the Administrator's
  `/admin/my-licence` and its five tabs, plus HQ's terms editor (`board: 'hq'`).

S1 read both with `scripts/read-canvas.mjs`. `Licences · Boards.dc.html` is
that script's output as is. `Licences Page.dc.html` is the copy the first
bundle carries as the board grid's import. It is the same design, but it names
the logo by path (`./uploads/axal-logo-no-black.png`, not committed) where the
reader leaves an asset uuid. No value was edited.

**Grade: UPGRADE.** `/admin/my-licence` is live (`MyLicencePage.jsx`, read-only).
The canvas adds five tabs, the terms schedule, requests and HQ's editor. The data
check (step 3) found three things the D795 tasks had not covered:
- **Two licensors:** platform IP from Axal VC Holdings, trademark and brand from
  Axal VC Management.
- **A revenue share per stream,** plus a royalty on platform licences the
  subsidiary sells, drawn as its own statement stream.
- **Annual licence-fee invoices,** each with a PDF.

Each is a column or a table that does not exist yet, so each is filed as a task
(#2228). The `ROUTE_MAP.md` row is written by the page task when it builds, and
the file moves to `canvases/integrated/` then.

## Landed 2026-10-20 — Pricing (D786, #2211)

The owner's artifacts `YQjGvJvAXdoynRZjnFGKyF` and `YQD3Gj2NBhYfwe6sfipr9M`
came from S1's prompt on #2211, as the same pair:
- `Pricing · Boards.dc.html` is the grid: rows Founder, Investor, Advisors,
  Operating Partners, Models and States, each at desktop and phone. It is the
  output of `scripts/read-canvas.mjs` as is.
- `StudioOS Pricing.dc.html` is the page, in the copy the grid's bundle carries.

No value was edited.

**Grade: UPGRADE.** `/pricing` is live (D786 part 1).

**The owner's rulings of 2026-10-20 change two things the canvas draws:**
- Advisor Pro and Operating Partner Pro cost $20 a month. The canvas says
  "Partner Pro", at [$29] and [$99].
- Every paid plan has a yearly price at 15% off. The canvas shows 20% on the
  founder plans, and "monthly only" on the other tabs.

**The data check found:**
- **Prices live in the Stripe catalogue,** which HQ edits from its catalogue
  console. The new prices are an owner step, and the page reads them, never a
  hard-coded figure.
- **Checkout:** the advisor and partner checkout already takes
  `interval: 'year'`, but the founder and investor checkouts sell a single
  recurring price. Both are filed as a task on #2210.

## Landed 2026-10-20 — Usage & Billing console (D785, #2210)

The owner's artifacts `PySQ4tRfmERwGZReinXTGk` and `8CcbBdGm6XJLuneNXL217f`
came from S1's prompt on #2214. They are the same pair as Licences:
- `Usage · Boards.dc.html` is the board grid (B1–B5, each with a phone frame
  except B5), and the output of `scripts/read-canvas.mjs` as is;
- `Usage Page.dc.html` is the page the grid imports, in the copy the grid's
  bundle carries. Its image paths (`axal-logo.png`, `uploads/…`) are not
  committed. No value was edited.

The boards are `/account/usage` (B1), `/account/usage/cost` (B2),
`/account/billing` (B3), `/account/usage/limits` (B4) and
`/admin/platform/ai-usage` (B5).

**Grade: UPGRADE** for B1–B4, whose routes are live; **NEW** for B5. The data
check found most figures already read by the Worker:
- `/api/ai-budget/me`, `/limit`, `/cost` and `/cost.csv` (D787, D788);
- `/api/orders`, with each order's PDF;
- `/api/billing/overview`: the plan, the cards and Stripe's invoices;
- the Stripe portals;
- packs and offers (D755, D790);
- auto-reload (D794);
- HQ's read (D791).

**Four figures have no read yet,** and each is filed as a task on #2210:
- the Cost totals split into token, audio and speech, and image cost, with the
  count of runs that recorded no output tokens;
- today's token-pack orders against the daily limit;
- one invoice list joining token-pack orders and plan invoices, newest first,
  25 to a page;
- the card's billing address.

## Graduated 2026-10-19 — AIRail · every page (D720, D769)

The owner's artifact `UzN4NdcwEHVYuh4ZoPLkTp`, the rail on every page, landed
here as `AIRail · every page.dc.html`, a newer export of
`canvases/integrated/AIRail.dc.html`. D769 PR 2 (#2088) built the rail to it
and moved it to `canvases/integrated/AIRail.dc.html`, replacing D698's export
in place under the name `Cycle Overview` imports it by. It adds:
- the per-page switch, "Turn off AI assistance on this page";
- each suggested model's billed price, in and out;
- All models in ten groups, with New badges;
- the Llama Guard sentence;
- the Usage box with Add tokens.

`airail-every-page-data/canvas.json` holds the canvas's own tables, extracted
by S1 with no value edited:
- `profiles`: the six profiles' sections and modules;
- `task_kind`: each page's kind of work, one of fourteen;
- `suggested`: each kind's models, with role and line;
- `all_models`: the groups;
- `cost`: Cloudflare's cost, before the × 1.25 the canvas shows;
- `new_models`.

`airail-every-page-data/cloudflare-pricing-2026-10-15.md` is Cloudflare's
Workers AI pricing page, published 2026-10-15. S1 copied it through the
Cloudflare documentation connector, because the host refuses sessions'
requests to `developers.cloudflare.com`. It covers 69 models, with the neuron
rate behind each price. D760 (#2017) prices its catalogue from it.

D764 generates the Worker's matrix from `canvas.json`. The data folder follows
the export into `canvases/integrated/` in D769 PR 2 once D771 PR 8 (#2160),
which edits two of its readers, has merged.

## In the queue now — the four-profile layout pass (2026-09-03)

Eleven canvases landed here from the layout pass. Everything else the owner
sent in that batch was already committed under `design/canvases/`, byte for
byte, so only what the repository did not already hold is here.

**Eight the repository had never seen.** Each governs a bucket whose zone
routes are live and whose bodies have not yet been built up to the canvas —
which is exactly what this queue is for. Partner · Pipeline was the one bucket
of the four whose canvas was already committed — it is in
`design/canvases/integrated/` and was not repeated here **until 2026-09-07**,
when a newer export of it arrived; that duplicate is gone again as of
2026-09-12, see "The Partner four" below.

**Four of the eight had left by 2026-09-12** — two on 2026-09-07 and the two
Partner ones on 2026-09-12. **The three below left on 2026-09-26**, graduating
to `canvases/integrated/` once their routes were confirmed live (D305). The
table stays as the record of what each governed when it left:

| Canvas | Governs | Grade | Still outstanding |
| --- | --- | --- | --- |
| `Pages · Advisor Expertise.dc.html` | `/expertise`, `/expertise/{profile,services,proof,thinking,visibility}` | UPGRADE | `thinking` has no store; `visibility` needs an impression pipeline, not a table. **The file is the 2026-09-07 export**, which replaced the 2026-09-03 one in place; both gaps still stand, and the newer one adds that every zone renders only the impersonation gate card. |
| `Pages · Advisor Network.dc.html` | `/network/*` on the advisor licence | UPGRADE | `organizations` reads nothing for this licence |
| `Pages · Advisor Research.dc.html` | `/research/*` on the advisor licence | UPGRADE | only `markets` and `companies` are live |

## Landed 2026-09-07 — four newer exports, reported as not matching

The owner sent four artifacts, each saying the shipped subpages do not match
the design. All four were decoded and committed here as `.dc.html`, so the
comparison could be made against a file in the repository rather than against a
link. **Two of them — Offers and Pipeline — turned out to be raw re-exports of
canvases already processed in `integrated/`, identical in design data, and were
deleted on 2026-09-12; see "The Partner four" above.** The rows stay because the
comparison they record is what the reports were about:

| Canvas | Governs | Supersedes | Why it is here |
| --- | --- | --- | --- |
| `Pages · Founder Research.dc.html` *(deleted 2026-10-05 — raw twin, D546)* | `/research/{ask,markets,companies,funds,library}` | — | Five zones, `PAGES` shape (ids fs1–fs5): `filters`, `ops`, four `adds` stat tiles, `head`/`rows` with status pills, and an AI-rail offer per zone. The processed copy in `canvases/integrated/` carries the same logic and markup; this one differed only by its runtime uuid, 35 inlined `@font-face` rules and the Claude Design badge, the #155 case. |
| `Pages · Partner Offers.dc.html` *(deleted 2026-09-12 — duplicate)* | `/offers/{catalog,perk-deals,visibility,proof,audience-fit}` | **nothing — it was the same canvas** as the `integrated/` copy | Same shape. Its `ops` match what `partnerZoneActions.js` already carries; its `filters` do **not** exist in `partnerZoneFilters.js` at all — that table has no `offers/*` key, and that gap is still open. |
| `Pages · Partner Pipeline.dc.html` *(deleted 2026-09-12 — duplicate)* | `/pipeline/{leads,proposals,negotiations,retainers,analytics}` | **nothing — it was the same canvas** as the `integrated/` copy | **The one that changes a standing decision**, and that decision is still open. See below; the canvas it describes is now only in `integrated/`. |
| `Pages · Advisor Expertise.dc.html` | `/expertise/{profile,services,proof,thinking,visibility}` | the 2026-09-03 export in this folder | Newer export of the same surface, 54K against 39K. Its `h1` per zone is not the zone name — `Practice profile`, `Service ledger`, `Evidence`, `Published thinking`, `Surfaces & funnel` — and each zone has its own blurb, where the shipped pages print Visibility's on all five. |

### The Partner four — resolved 2026-09-12 (#155)

`design/incoming/` held four Partner canvases. The task read as a four-file move;
**it was two moves and two deletions**, because two of the four already existed
in `integrated/` under the same name with different bytes.

| Canvas | What it was | What happened |
| --- | --- | --- |
| `Pages · Partner Network.dc.html` | processed (its runtime is `src="./support.js"`), no `integrated/` twin | **moved** to `canvases/integrated/` |
| `Pages · Partner Research.dc.html` | same | **moved** to `canvases/integrated/` |
| `Pages · Partner Offers.dc.html` | **raw** export (runtime still an artifact asset uuid), twin already in `integrated/` | **deleted**; the processed twin stays |
| `Pages · Partner Pipeline.dc.html` | same | **deleted**; the processed twin stays |

**Why deletion was right rather than adopting the newer bytes.** The two
`incoming/` copies looked newer and larger — 52K against 37K, 74K against 59K —
and the obvious reading was that they carried a corrected design the shipped
pages did not match. They did not. The whole of the difference is the intake
normalisation `scripts/read-canvas.mjs` performs: the raw copies still name the
artifact's asset uuid as their runtime (`<script src="a408a8e7-…">`) where the
processed copies name `src="./support.js"`, and they carry the un-collapsed markup the
decoder reflows. **The design data is identical** — one `text/x-dc` block each,
23994 characters for Offers and 26183 for Pipeline, the same in both directories
after whitespace normalising, and the same `route:` / `filters:` / `ops:`
declarations. So the raw copies were duplicates that would have overwritten a
working canvas with one whose runtime reference cannot resolve.

**The duplicates were also causing a live inconsistency, which is the real reason
this mattered.** Both guards merge canvases with `out[live(route)] = labels` —
last write wins — and their `canvasDirs` are in **opposite order**
(`filters` reads `incoming` then `integrated`; `actions` reads `integrated` then
`incoming`). With a twin in each directory, the filters guard was deriving Offers
and Pipeline from the *processed* copy and the actions guard from the *raw* one.
Nothing failed, because the data matched — but two guards reading different files
for the same canvas is a coincidence holding a contract together. One copy per
canvas removes it by construction.

**What did NOT change, and must not be read as settled by this.** The Pipeline
`ops` question is exactly where it was: the canvas is shape B (`sc-` markup, no
`route:`), the seven ops are still unbuilt, and integrating them still needs
either the guard's parser to learn that shape or a re-export in the `PAGES` shape
— see the section below, which stands unamended. Nothing here adopted an op,
changed a filter table, or touched a rendered page.

**What the two moved canvases still ask for**, stated here because the canvases
left the queue and the asks did not — the same treatment Delivery and Offers got
on 2026-09-04: Partner Network's `organizations` reads nothing for this licence
(its artboard's empty state *is* the page, per #128), and Partner Research still
has zones whose store is absent, tracked as `RESEARCH_STORE_GAPS` in
`frontend/src/workspaces/noStoreCopy.js` rather than held open here.

**Eight references were repointed**, all of them `const CANVAS = raw('…')` in
tests that read these canvases as the source of truth for their expectations
(`frontend/test/network_*.test.mjs`, `frontend/test/offers_*.test.mjs`), plus one
comment in `profile_zone_filters.test.mjs`.

**Three citations still name the old path, each left alone on purpose.**

`cloudflare-worker/sql/migrations/221_research_ask_sessions.sql` names it in a
comment, and `scripts/migrate-d1.mjs` records a **checksum** per migration file —
editing an applied migration to chase a path rename risks the production ledger
for a comment, which is the worse trade.

The other two are the docblocks of `frontend/src/workspaces/canvasKit.jsx` and
`partnerZoneFilters.js`, and the reason is a **gap in `check-docs-fresh`** worth
recording. That guard is deliberately commit-based — `docsTs >= srcTs`, the
newest commit touching `docs/` against the newest touching `frontend/src` — so
ANY commit touching `frontend/src` without one touching `docs/` fails it under
`--strict`, which CI uses. A comment-only edit produces a **byte-identical**
bundle: the fix the guard itself prints (`npm run build && git add docs`) leaves
`docs/` with nothing to commit, verified here — the root build ran clean and
`git status docs/` came back empty. So the guard has no satisfiable fix for a
comment change in `frontend/src`, and a correct one-line citation fix is
unshippable on its own. Both edits were made, found to trip exactly that, and
reverted. **Fixing the guard is its own task**; the two comments are wrong about
a path and right about everything else, which is the cheaper of the two wrongs.

### Partner Pipeline: the exemption that expired, and the one that has not

`partnerZoneActions.js` carried a paragraph saying `/pipeline` "specifies NO
zone-header actions … left alone until the canvas gains an `ops:` array". This
export **has** one — seven ops across the five zones:

| Zone | Chips | Ops |
| --- | --- | --- |
| Leads | Open · Strong fit · Warm intros · Passed · All sources | `Edit capability weights` |
| Proposals | All · Opened, unanswered · Never opened · Won · Lost | `Bulk: nudge unopened` · `Export win/loss CSV` |
| Negotiations | All · Awaiting you · Awaiting them · Stalled 7d+ | `WIP limit: 5 per stage` |
| Retainers | All · Renewing 30d · Under-consuming · Over scope | `Export MRR schedule` |
| Analytics | Q3 2026 · Q2 2026 · Year to date · By shape | `Export chart` · `Save benchmark` |

**But the table cannot adopt them yet, and the reason is a shape difference
rather than a judgement.** `profile_zone_actions.test.mjs` derives the expected
ops by globbing `canvases/integrated/` and parsing `route:'…'` plus `ops:[…]`
out of a `PAGES` declaration. This export does not use that shape: its labels
live in the `__bundler/template` as `sc-` markup (`<sc-for list="{{ l_views }}">`,
`class="vm"` on each op) and its data in a single `text/x-dc` block keyed by
zone prefix — `l_` Leads, `pr_` Proposals, `n_` Negotiations, `r_` Retainers,
`a_` Analytics. Adding the ops to the table without a canvas the guard can read
was tried and correctly rejected: 21 zones against the 16 the canvases declare.

So integrating this one needs a decision that is not a styling call: either the
guard's parser learns the `sc-` shape, or the surface is re-exported in the
`PAGES` shape the other three use. Until then the ops stay unbuilt, and the
five Pipeline zones keep the empty header they have had since the exemption was
written.

**What each of the four named ops would need**, checked against the stores
rather than guessed:

| Op | Needs | State |
| --- | --- | --- |
| `Export win/loss CSV` | the loaded proposal rows | **buildable now** — `kind: 'export'`, same as every other zone's |
| `Export MRR schedule` | the loaded retainer rows | **buildable now** |
| `Export chart` | the loaded analytics rows | **buildable now** |
| `Edit capability weights` | a capability register and a weight per capability | neither is stored |
| `Bulk: nudge unopened` | a send mechanism, and `opened_at` set by the client | nothing here sends mail, and `opened_at` is the client's column with no surface to set it — "unopened" means "we do not know" |
| `WIP limit: 5 per stage` | a per-stage limit stored for this firm | not stored; the canvas's 5 is its own sample, and adopting it would police the board with an invented number, the same call `delivery/capacity` makes about the hardcoded 40 |
| `Save benchmark` | a figure with a source and a sample | `research_benchmarks` (216/217) exists but stores what the reader entered *with* its provenance; this page has neither to give it |

**Moved to `canvases/integrated/` on 2026-09-04**, both by #431, which built
their stores (migrations 208 and 209) and their bodies:

| Canvas | Governs |
| --- | --- |
| `Pages · Partner Delivery.dc.html` | `/delivery`, `/delivery/{board,deliverables,capacity,status-reports,health}` |
| `Pages · Partner Offers.dc.html` | `/offers`, `/offers/{catalog,perk-deals,visibility,proof,audience-fit}` |

**Moved on 2026-09-07**, each because the one thing this queue was holding it
for now exists — checked against the store, not the route, per the bar above:

| Canvas | Was waiting on | What closed it |
| --- | --- | --- |
| `Pages · Founder Validate.dc.html` | "`hypotheses` and `verdict` have no store" | **Retired (D704, #1666).** The canvas stays in place; its four zones are Validate's module pages, and its three page addresses redirect to them. Migrations 211 and 214 stay the stores; `founder_validate.ts` still serves the board and hypothesis routes, and a claim is created and linked from the module's section and the hypothesis record. |
| `Navigation Shell · Anatomy.dc.html` | "the rail's model card" | `WorkerRail.jsx` reads `ASSIST_SURFACES[WORKSPACE_SURFACE]` and imports `modelsForTask` / `priceForTask`. The registration gap that made the card unshippable is closed, so it names a model for a page that does call one. |

**Both carry zero `filters:` and zero `ops:` rows, which is why the move was a
file move.** `profile_zone_filters.test.mjs` and `profile_zone_actions.test.mjs`
glob `integrated/` for `Pages · Founder *`, so a canvas arriving there with zone
rows would change the founder profile's expected zone count. These two do not:
the set stayed 26 zones and 108 labels across what is now six files. Any of the
five canvases still listed above WOULD change it.

**The rest of that sentence used to say such a move "would also need
`canvasDirs` updated in both guards", and that is no longer true.** Both guards
were widened since, and each names a `canvasDirs` list holding **both**
directories — `profile_zone_filters.test.mjs:232` and `:300`,
`profile_zone_actions.test.mjs:145` — so a canvas moving between `incoming/` and
`integrated/` needs no guard edit at all. The actions guard says so in its own
comment: *"Both are read, so a canvas that moves between them does not"* matter.
Verified on 2026-09-12 by moving two and deleting two: both guards stayed green
at 58 and 45 with no change to either `canvasDirs`.

Two things those two canvases asked for were **not** built, and are stated on
the pages themselves rather than held open here: nothing records a firm's
capacity **cap**, so Capacity shows real hours and seats and marks nobody over;
and `opened_at` on a deliverable is the client's to set, so Deliverables does not
claim it. Both are absent facts, not unbuilt bodies — which is why the canvases
moved rather than staying in the queue for them.

**Three are newer exports of canvases already in `canvases/backlog/`** —
`AIRail.dc.html`, `Founder Workspaces Canvas.dc.html` and
`Investor LP Canvas.dc.html`. They land here rather than overwriting the
backlog copies, which is the same route the newer `Support Security · Super`
export took. Triage decides whether each replaces its predecessor; until it
does, **the backlog copy is still the one that was built against**, so read
both before treating a difference as intent.

`AIRail.dc.html` is the one to read first. It, `PartnerRail.dc.html` and
`EmberRail.dc.html` specify the same rail in the same block order — Mode, a
fill-the-blanks toggle, **Model · this page**, Batch, Usage, and a Screened
footer — differing only in profile accent. The shipped rail has Mode,
Coverage, Unavailable here, Usage and the guardrail footer. **The model card
cannot honestly ship yet**: it names a model and a per-million rate, and those
come from the aiRouter task class a surface is bound to through
`ASSIST_SURFACES`. No workspace surface on any of the four licences is
registered there, so the card would name a model for a page that never calls
one. That is a registration gap behind a content gap, not a layout defect, and
`frontend/test/workspace_frame_contract.test.mjs` pins the rail shut against it
in the meantime.

**What already shipped against these**, so nobody re-derives it: the frame
itself. All eleven specify the same `.frame` / `.side` / `.main` / `.rail`
geometry with exactly one crumb, one `<h1>`, one sub-line, one zone-pill row
and one rail, and that contract is now enforced across all four licences —
including `.main`'s padding, which lives on `WorkspaceShell` rather than on
the page container it used to come from. What remains per profile is the
BODIES: the cards, tables and empty states inside the frame.

## The 2026-09-04 batch — forty-two artifact links, forty already committed

The owner sent forty-four `claude.ai/code/artifact/...` links (forty-two
unique; two were pasted twice) and asked what was there, what matched and what
was missing. **Forty of the forty-two are canvases this repository already
holds**, and the checking is worth recording so nobody repeats it.

**How they were matched.** An artifact is a bundled *render* of a canvas, not
the canvas file. Its source sits in a `<script type="__bundler/template">` JSON
string, and the bundler rewrites it on the way in: the Google Fonts `<link>`
becomes ~17 KB of inlined `@font-face` rules pointing at asset ids, camelCase
attributes are hyphenated (`onClick` → `sc-camel-on-click`,
`dangerouslySetInnerHTML` → `sc-camel-dangerously-set-inner-h-t-m-l`), bare
attributes gain `=""`, entities resolve (`&amp;` → `&`), and a fixed
"Made with Claude Design" badge is appended. Undo those four and the artifact
matches the committed `.dc.html` exactly — verified character by character, not
by eye.

**So an artifact link is good enough to identify and diff a canvas, and not
good enough to land one.** Two of the rewrites are lossy: a component canvas's
`data-props="{&quot;page&quot;:…}"` schema is truncated at its first quote (the
AIRail and ForgeRail artifacts both arrive as `data-props="{`), and self-closing
void tags are normalised in a direction this repository is not consistent about
(`<input …/>` appears 81 times and `<input …>` 98 times across these files).
Reconstructing a file from an artifact would therefore commit a component whose
props schema is gone. **Send a `.dc.html` export, not an artifact link, when the
intent is to land a canvas.**

**Where the forty already live**

| Canvas | Folder |
| --- | --- |
| Pages · Founder Build / Grow / Raise / Network / Research | `canvases/integrated/` |
| Pages · Founder Validate | `canvases/integrated/` (moved from `incoming/`, 2026-09-07) |
| Pages · Investor Deals / Portfolio / Fund / Research | `canvases/integrated/` |
| Pages · Advisor Expertise / Network / Research | `canvases/integrated/` (moved from `incoming/`, 2026-09-26) |
| Pages · Advisor Cohorts | `canvases/backlog/` |
| Pages · Partner Pipeline | `canvases/integrated/` |
| Pages · Partner Delivery / Offers | `canvases/integrated/` (moved from `incoming/`, 2026-09-04) |
| Pages · Partner Network / Research | `canvases/integrated/` (moved from `incoming/`, 2026-09-12, #155) |
| Founder Workspaces Canvas, Investor LP Canvas | `incoming/`. The Founder Workspaces Canvas imports `AIRail`, which no longer resolves here: AIRail moved to `canvases/integrated/` (D698). |
| AIRail | `canvases/integrated/` (moved from `incoming/`, 2026-10-15, D698) |
| Advisor Canvas | `canvases/integrated/` |
| Partner Operator Canvas, ForgeRail | `canvases/backlog/` |
| Account, Company Settings, Team, Trust Center v2, Get Paid &amp; Invoicing, Emails, Help Center, Contracts · Super, Contracts · Subsidiary, Support · Subsidiary, Support Security · Super | `canvases/integrated/` |
| Team · Authority (sent twice, byte-identical), Funds · Fabric, Send for Signature | `canvases/backlog/` |

**The two the repository does not hold.** One is landed here; the other cannot
be, and the difference is instructive.

1. **`Navigation Shell · Anatomy.dc.html` — LANDED**, and moved on to
   `canvases/integrated/` on 2026-09-07 once the rail's model card shipped.
   Five artboards: N1 shell
   anatomy (one chrome, six role fills), N2 company switcher in three states,
   N3 admin tiers (subsidiary and HQ), N4 founder and investor/LP, N5 advisor
   and service partner. It carries no `data-props`, so nothing about it was
   lost in the bundle, and it reconstructs cleanly.

   It is a **different document** from the committed
   `canvases/integrated/Navigation Shell.dc.html`, which is a single rendered
   shell with no artboards — a name lookup would have said "already have it".
   Hence the distinct filename; do not overwrite the other one.

   One thing is NOT byte-faithful and is worth knowing before it is diffed
   against a fresh export: the bundler normalises self-closing void tags, so
   an `<img … />` in the original arrives as `<img …>`. This repository is
   itself inconsistent about that — 81 `<input … />` against 98 `<input …>`
   across these files — so there is nothing to restore it to. The markup is
   semantically identical.

2. **The second AIRail export — NOT landed, and it cannot be.** Same six
   blocks in the same order as `AIRail.dc.html` in this folder, differing in
   two lines: the Manual blurb reads "Tables, boards and models work alone. No
   tokens." rather than "No tokens. Page works alone.", and the Usage cap is
   bound — `of {{ plan }}` — where the committed copy hardcodes `of $40.00`.

   Its artifact is corrupt, not merely lossy. `data-props="{` truncates at its
   first quote, and because that quote opens an HTML attribute the rest of the
   document is swallowed into it: the canvas source extracts to 5,406 bytes
   against the committed file's 16,068, with the entire `<script
   type="text/x-dc">` logic block — every value behind every `{{ }}` — inside
   an attribute value. The markup survives; the component does not.

   Grafting the committed file's logic onto the recovered markup would not
   reproduce it either, and the reason is exactly the change that makes this
   export interesting: the committed logic returns no `plan` key at all and
   hardcodes `/ 40` in its `spendPct`. `{{ plan }}` would render unresolved.
   **A `.dc.html` export is the only way to land this one.**

   **The shipped code is already on the right side of that difference** and
   must not be "corrected" toward the older canvas: `WorkerRail.jsx` reads
   `spend.month.cap_usd` from the router and renders no cap at all when the
   server does not give one. A hardcoded $40.00 would be a fabricated fact of
   exactly the kind the rule below exists to stop.

**Zone coverage is complete.** Counting the two the batch did not include but
the repository holds — `Pages · Investor Network` and
`Advisor Detail · Practice`, both in `canvases/integrated/` — there is a canvas
for all twenty-one workspace buckets across the four licences. Nothing in the
four-profile layout pass is now waiting on a missing design.

## The rule that matters most

**A canvas is a proposal, not a specification.** These designs are drawn with
plausible sample content — named companies, advisors with specialities, reach
figures, conversion rates. If the platform does not store the fact behind one of
those, the surface must say it is not recorded. It must not render the sample.

That is not a style preference. The audit that started this integration found
whole surfaces — a partner's "portfolio", an advisor's "practice", a fund's
performance — that were canvas sample data shipped as fact, and a public
directory naming three advisors who do not exist. Every one of them looked
finished.

## Do not touch

Two constraints carry over from the current pass, both deliberate:

- **The Spin-Out Lab's TOOL pages are not a target.** Not for diffs, not for
  upgrades, not for re-routing. The one exception, taken deliberately and on
  the owner's instruction, is `/spinout-lab` itself — the programme
  introduction on both the public and the signed-in surface, re-integrated
  from the Spin-Out Lab · Intro canvas. Its four gates still render from
  `PIPELINE_PHASES` in `frontend/src/lib/spinoutLab.js`, never from a canvas's
  own list, and nothing behind the Lab's gates moved. See DECISIONS D38.
- **`/studio`, `/founder`, `/partner-portal` and `/office-hours` are untouched**
  in this pass.

And do not create `/founder`, `/investor`, `/advisor` or `/partner` as new
top-level roots — the persona is a role gate on an existing route, not a URL
prefix.

## Three artifacts, one new canvas — 2026-09-07

Three Claude Design artifact URLs arrived together, reported as designs the
shipped pages did not match: Refer & Earn, Trust Center and Help Center.
**Only one of the three is a canvas this repository did not already hold.**

`scripts/read-canvas.mjs` decodes a published artifact back into a `.dc.html`.
An artifact is a bundler shell: gzip+base64 assets in
`<script type="__bundler/manifest">`, the design itself in
`<script type="__bundler/template">`. Decoded, it is exactly this format — so an
artifact never needed a browser to read, and does not need to stay in one.

Decoding all three and diffing them against `canvases/` gave the triage:

| Artifact | Verdict |
| --- | --- |
| Refer & Earn | **Genuinely newer.** 67 literals added, 3 removed, every one of them in the share card — a post-and-story block the shipped page had no trace of at triage (#477 built one the same day). It was in this queue until 2026-09-26, when it replaced the `integrated/` copy in place (D305). |
| Trust Center | **Already held.** Identical to `Trust Center v2.dc.html`, which was already committed. |
| Help Center | **Already held.** Identical to `Help Center.dc.html`, which was already committed. |

"Identical" is measured, not eyeballed: normalising only HTML serialisation —
`<input>` versus `<input />`, `data-dc-script` versus `data-dc-script=""`, and
line breaks a DOM round-trip cannot preserve — the decoded output and the
committed file are the same bytes. Publishing also adds a dismissible "Made with
Claude Design" badge and mangles camelCase attributes
(`dangerouslySetInnerHTML` → `sc-camel-dangerously-set-inner-h-t-m-l`); the
decoder undoes both, which is what made a byte comparison possible at all.

**So the mismatch being reported is not a stale canvas. It is unbuilt work.**
That is worth saying plainly, because "the design changed" and "the design was
never built" call for completely different responses.

**`Trust Center v2.dc.html` is filed correctly, and the table above was not —
that is the correction this triage found.** The two are worth separating,
because the first thing this triage did was get it backwards.

The canvas is genuinely unbuilt. `ROUTE_MAP.md` grades it UPGRADE, and the
shipped page is still v1 on the two points v2 turns on: v2 says *"Identity data
is managed in Account Settings · this page reports status only"*, while
`TrustCenterPage.jsx:819` renders an editable `<KycVerification embedded />`,
and v2's multi-company selector appears nowhere — the string `company` does not
occur in that file.

So it was moved to `canvases/backlog/`, on the strength of this table's line
reading *"the canvas is built"*. **That was wrong and has been reverted.**
`design/canvases/README.md` is the README of the folder being sorted, it states the
sort key as *"is there a live route for this canvas?"*, and it carries a section
headed *"A file in `integrated/` does not mean 'finished'"* saying that most of
`integrated/` is `UPGRADE` — a live route that the canvas asks more of. `/trust`
is live. `backlog/` is *"graded `NEW` or `DEFERRED`. No route yet"*, so filing
an UPGRADE there makes that description false. And v1 — `Trust Center.dc.html`,
graded CURRENT — sits in `integrated/`; splitting the two versions of one route
across two folders would stop the folder answering its own question.

The defect was this table's one-line gloss, which said something narrower than
the folder means. It has been rewritten to match. **Counts unchanged: 59 / 26 /
27, recounted rather than assumed.** A canvas that is triaged but not built is
recorded in its `ROUTE_MAP.md` row, which is where "what shipped from this
canvas" lives — never by moving the file.

`Help Center.dc.html` stays in `integrated/`, because its ROUTE_MAP row already
records precisely what shipped and what is blocked on an absent store, and it
governs **`/docs`** — not `/help`, which is `TicketsPage`. D39 renamed the menu
label "Support" to "Help Center" and moved `/tickets` to `/help`; the component
was never touched. Anyone reading that design at `/help` is reading it at the
wrong address.

## Landed 2026-09-10 — Calendar, and why it took three asks

`Calendar.dc.html` governs **`/calendar`** on every licence. It is here because
the owner asked for it more than once — *"I told you many times to integrate
the new Calendar page … which was never done"* — and the reason it kept not
happening is recorded in step 1 of the pipeline above: **the canvas was never
landed.** Three requests each pointed at a `claude.ai/code/artifact` link, and
every one of them was worked from the link or not at all, so there was nothing
in the repository to compare the page against and no file for a guard to parse.

**It is a bundled export, which is why it did not decode like the others.** The
artifact ships as a loader plus a gzipped `__bundler/manifest`: sixteen assets,
fourteen of them Inter `woff2` faces, and the design itself as a 34 KB
`__bundler/template` string. Decompressed, that template is byte-for-byte the
shape every other file in this folder has — `<x-dc>`, a `helmet` with
`design_doc_mode: canvas`, and one `text/x-dc` script. The published bundle also
appends a "Made with Claude Design" branding widget, which is host chrome rather
than canvas source and is not in the committed file.

| Canvas | Governs | Grade | Still outstanding |
| --- | --- | --- | --- |
| `Calendar.dc.html` | `/calendar`, all five licences | UPGRADE — **built 2026-09-10**; graduated to `canvases/integrated/` 2026-09-26 (D305) | Six boards (C1–C6) are **states of one page**, not per-profile designs; the only role variation drawn is whether the viewer may create an IC meeting, which matches `canScheduleIc` exactly. All six states are now in `CalendarPage.jsx` and parsed back out of this file by `frontend/test/calendar_page_c1.test.mjs`. **Two deliberate departures, both recorded there:** the page draws six kinds where the canvas draws five (see below), and it withholds the push control on a Calendly event, which the canvas draws and `PUSHABLE_KINDS` refuses with a 400. |

**The canvas caught a bug that was actually there.** It says its kind list
exists *"so `partner_office_hour` cannot lose its chip again"* — and on
`CalendarPage.jsx:366` it has: the filter row lists `advisor_booking`,
`ic_meeting`, `founder_checkin` and `calendly_event`, and office hours are
reachable only under **All**. The kinds are hardcoded in three separate places
in that file (`KIND_LABEL`, `KIND_COLOR`, the filter array), which is how one of
them drifted.

**And one claim in it is wrong about this repository**, which is worth writing
down because the canvas states it as fact: *"expert_booking is in the type union
and produced by nothing, so it is absent here."* It **is** produced —
`services/wellbeing/bookings.ts:267` writes a `calendar_events` row on a
confirmed booking. It never arrives, but for a different reason: that INSERT
names four columns the table does not have and omits three `NOT NULL` ones, so
it throws.

**So the built page draws six kinds, not five** — migration 235 gave
`calendar_events` the four columns those writers name, and with the row
arriving the kind is real, so it gets a chip, a legend row and a dot. Its mark
is derived in the canvas's own idiom rather than borrowed: a distinct shape
first (`0 50% 0 50%`, against the drawn circle / square / pill / hard square /
teardrop) and one low-saturation hue second (`#be123c`, lifting to `#fda4af`
in dark), asserted by the guard to reuse neither a drawn shape, nor a drawn
hue, nor the violet accent. The guard also re-reads the canvas's own sentence
about `expert_booking`, so if this file is ever re-exported saying something
different, the note above stops being true out loud instead of quietly.

See the `ROUTE_MAP.md` row for the rest.

## Landed 2026-10-05 — the Research rebuild's seven canvases (D546)

The owner asked on 2026-10-05 to "wire the wireframes". That approves the
canvas #1079–#1082 cite, `https://claude.ai/artifact/NzuiaEyGymWqABC1kd8Nyj`,
which Session 1 drew from what the platform records (AGENTS.md, "Missing UI").
Its seven page files are committed here byte for byte. They were already in
this folder's format: the shared runtime
(`design/canvases/shared/support.js`) and no inlined fonts.

| Canvas | Governs | Grade | Issue |
| --- | --- | --- | --- |
| `Research · Main.dc.html` | the overview panel on `/research` (founder desk, investor workspace, advisor and partner board) | UPGRADE | #1082 |
| `Research · Companies.dc.html` | `/research/companies` | UPGRADE | #1079 |
| `Research · Company.dc.html` | `/research/companies/company/:uid` | UPGRADE | #1079 |
| `Research · Markets.dc.html` | `/research/markets` | UPGRADE | #1080 |
| `Research · Sector.dc.html` | `/research/markets/sector/:slug`, one page per tracked sector | UPGRADE | #1080 |
| `Research · Geography.dc.html` | `/research/geographies`, `/research/geographies/:code` | NEW | #1080 |
| `Research · Funds.dc.html` | `/research/funds`, `/research/funds/catalog/:id` | UPGRADE | #1081 |

**How to build from them.**
- Put each body inside `WorkspaceShell`, with its zone pills, in the app's
  type: the signed-in app sets Space Grotesk on `body` through `--font-app`
  (`html.app-type` in `frontend/src/index.css`), and figures take Roboto
  Mono. Don't copy the canvas's own font rules, and drop its public top bar.
- The figures drawn are 4 October counts. A screen prints the API's `total`,
  source and coverage, never a number copied from a canvas.
- The 24px logo in each header is an artifact asset (`/_blob/…`) that no repo
  file resolves. `scripts/read-canvas.mjs` would have reported it rather than
  inline it; nothing depends on it.
- Each canvas draws its loading, no-result, `Not recorded` and `Unreadable`
  states. Build all four.

**The four pages the owner shared on 2026-10-04 are not new canvases.** Each is
byte-identical to one already committed, for a route that is already built:
Companies is `canvases/integrated/Pages · Company analysis` (in `backlog/`
until 2026-10-06, D593; `/research/companies/:id`), Funds is `canvases/integrated/Pages · Fund dossier`
(`/research/funds/:uid`), Markets is `canvases/integrated/Pages · Market reading`
(`/research/markets/:uid`) and the Research overview is this folder's
`Founder Workspaces Canvas` (its A7 is `/research` for founders). They stay the
reference for those routes. Two later pages drawn from #1077's prompt are one
design in two layouts with their own sidebar and type; they are not committed.

**Calls Session 1 made for the build (D546).**
- The `/research` panel follows `Research · Main`, since A7 draws none of
  #1082's zones.
- The sector page is one per tracked sector (the twelve market-intelligence
  sectors), because the six index series exist only per sector. Its
  sub-markets are the taxonomy markets under it. A market slug that is not a
  sector slug redirects to its sector's page; a market that maps to no
  tracked sector keeps today's page.
- Geographies get their own zone pill.
- Named comparables on a market reading ("Add an engagement") stay unbuilt:
  `ROUTE_MAP.md` records that choice, and no canvas changes it.
- #1083's three questions and #1081's currency question stay with the owner.
  Until they are answered, those parts of the screens print `Not recorded`
  with the reason.

Each build PR adds or updates its route-map row file (pipeline step 5; D4102). A
canvas leaves this folder for `canvases/integrated/` once its route is live.

## Landed 2026-10-06 — the Ops canvas: five areas of screens for stored data (D566)

**Graduated 2026-10-06 (D607).** Both files, and `ops-data.js` beside them,
moved to `canvases/integrated/`: all five areas run on main (D567 to D571).
The owner then sent a newer export of the same page
(`https://claude.ai/artifact/M9fKUxwvHAipiYQcof8ApV`; the three other links
sent with it carry the same `Ops Page`, and `XACu9r2t6YmMSXRcdLrJDr` is the
earlier one). It replaced `Ops Page.dc.html` there. Its one change is the
Account center's section list on a phone: one "Section ▾" row instead of a
sideways row of chips, built on `/account` by D607. The board file did not
change. This section is kept as the record of the landing.

The owner approved `https://claude.ai/artifact/AZQC6nqkCj4ewoaJUvTH7F` on
2026-10-06 and asked for the event organiser to be built first. It was drawn
from the five prompts on #1165. It is one design with two files, both in this
folder's format:

| File | What it is |
| --- | --- |
| `Ops · Boards.dc.html` | The board: rows of artboards at 1440 and 390, chosen by its `set` property (`events`, `account`, `partner`, `wellbeing`, `advisor`, since 2026-10-07 `deals`, `hq` and `pieces`, and since 2026-10-08 `contracts` and `usage`). Each artboard imports `Ops Page` with one `screen`. |
| `Ops Page.dc.html` | Every screen's markup, one `sc-if` block per screen id: `evo-eligibility`, `evo-queue`, `ev-mine` and `evo-agenda` for events; `ac-*` for the Account center; `pe-*` and `pea-*` for partner earnings; `wb-*`, `wbx-*` and `wba-*` for Wellbeing; `adv-*` and `advpub-*` for the advisor's practice. Since 2026-10-07: `dr-*`, `fd-*`, `sy-close`, `ct-variants` and `st-*` for area 6, `hq-*` for area 7, and `sp-*` for area 8. Since 2026-10-08: `us-*` for Usage, `hq-allowances`, and `ctr-*` for Contracts (data entries written by S1, see `design/canvases/README.md`). |

| Area | Screens | Governs | Grade | Issue |
| --- | --- | --- | --- | --- |
| Event organiser | E1 Eligibility, E2 Registrations queue, E3 My registration (phone), E4 Agenda editor | `/events/:id/manage`, `/events/:id/manage/registrations`, `/events/:id`, `/events/:id/manage/agenda` | UPGRADE | #1173 |
| Account center, partner earnings, Wellbeing, advisor practice | the `ac-`, `pe-`/`pea-`, `wb-`/`wbx-`/`wba-` and `adv-`/`advpub-` screens | `/account`; `/partner/earnings`, `/partner/referrals`, `/partner/leaderboard`, `/partner/relationships/:id` and `/admin/commissions`; `/wellbeing`, `/wellbeing/book`, `/wellbeing/practice` and `/admin/wellbeing/resources`; `/practice/*` and `/advisors/:uid` | UPGRADE — built (D568 to D571) | #1174, #1183 |

**The sample text.** The first export had no copy of the script that holds
`Ops Page`'s text. A newer export of the same page, published 2026-10-06 at
`https://claude.ai/artifact/LH7tQqy7UZJ8vE52o63PRh`, carries it. That page
replaced `Ops Page.dc.html` here, and its script is committed beside it as
`ops-data.js` (the page loads it by that name). Every label, count and state
each screen draws is now in the repository; the figures are bracketed
placeholders, never data.

**Areas 6 to 8 arrived on 2026-10-07 (#1387).** They were drawn from #1165's
prompts for those areas, and they replaced all three files in place in
`canvases/integrated/`. `design/canvases/README.md` has the record. None of
their 25 screens is built yet. Each row's task builds them, and each task owns
its own pages.

| Area | Screens | Governs | Grade | Issue |
| --- | --- | --- | --- | --- |
| Deal rooms | D1–D4, M5 References, F3 Close a syndicate | `/deals`; `/deals/:dealId`, its header and three tabs | UPGRADE | #1388 (D630) |
| Funds | F1 Fund page (phone), F2 Quarterly report editor | a fund's page and its reporting period | NEW | #1389 (D631) |
| Cap table variants and colleague seats | V1, S1, S2 (phone) | the cap table's variants (Scenarios since D1029); seats; `/invite/:token` | NEW (V1, S1), UPGRADE (S2) | #1390 (D632) |
| HQ: registry, credits, obligations | Q1–Q3 | `/admin/contracts`, `/admin/team`, `/admin/security` | UPGRADE | #1391 (D633) |
| HQ: content, revenue, identity | Q4–Q6 | `/admin/articles`, `/admin/revenue`, the KYC and partner-profile review windows | UPGRADE | #1392 (D634) |
| Founder Validate | M1 (phone), M2 (phone), M3 | `/validate/verdict`, `/validate/interviews`, `/validate/hypotheses` | UPGRADE | #1393 (D635) |
| Brand and watchlist | M4, M6 | `/spinout-lab/brand`, `/watchlist` | UPGRADE | #1394 (D636) |
| Delivery, co-founders, co-marketing | M7, M8 (phone), M9 | `/delivery/health`, `/delivery/capacity`, `/build/team`, `/comarketing` | UPGRADE | #1395 (D637) |

## Landed 2026-10-06 — the Learning canvas (#1157)

The owner approved the Learning design on 2026-10-06
(`https://claude.ai/artifact/M7oxbLxb94CQhfjM8kHbNA`, the newest of three
exports of it) and asked for it to be built: backend by S07, S08 and S09,
frontend by Session 1. `Learning.dc.html` is that export, decoded with
`scripts/read-canvas.mjs`.

| Rows | Screens | Routes | Grade | Issues |
| --- | --- | --- | --- | --- |
| Learner | Learning home and tabs, course, lesson player, webinar, exercise, exam, Articles and Publications, My learning | `/learning`, `/learning/courses/:slug`, `/learning/courses/:slug/:lesson`, `/learning/webinars/:slug`, `/learning/exercises/:slug`, `/learning/exams/:slug`, `/learning/me` | NEW | #1158, #1160, #1161, #1162, #1163 |
| Super Admin | Learning studio and its editors, regional programs | `/learning/studio`, `/learning/studio/programs`, `/learning/studio/programs/:program` | NEW | #1158, #1159, #1163 |
| Admin | An assigned program's members against its content | `/learning/programs`, `/learning/programs/:program` | NEW | #1159, #1163 |

The two earlier exports (`G8nEx8nxtggBJbPBei5rc4`, `BbW5Sze3zEzDC9nnRgpn3c`)
draw the same screens as a component board split by role. They are not
committed. Build to the app's own styling: the pages in the left sidebar are
the reference, as with every canvas here.

## Landed 2026-10-06 — three Research page re-exports (D593)

The owner sent three canvases on 2026-10-06. Each one re-exports a canvas
already committed for a live route, and adds one note board plus imports of
the Research Page canvas, which is this folder's `Research · *` set (D546).
Nothing new needed a file here, so none is kept in this folder:

| Export (Claude Design name) | Committed as | New boards | Grade | Issue |
| --- | --- | --- | --- | --- |
| Pages · Founder Research Fund | `canvases/integrated/Pages · Fund dossier` | F0 (note), F1 and F2 (the funds directory and fund profile) | UPGRADE | #1220 |
| Pages · Research Market Reading | `canvases/integrated/Pages · Market reading` | M0 (note), M1 to M3 (the Markets index, a sector page, a geography page) | UPGRADE | #1220 |
| Pages · Founder Research Analysis | `canvases/integrated/Pages · Company analysis` (in `backlog/` until this change) | C0 (note), C1 and C2 (the company directory and company profile) | UPGRADE | #1220 |

The new boards were added to the committed files, which keep their names and
their processed logo path; every other board was already there byte for byte.
Match a later export to these files by the Claude Design names above.

What was built, and what waits on the owner, is in
`documentation/architecture/decisions/D593.md` and the `ROUTE_MAP.md` rows
for each route.

## Landed 2026-10-09 — Connectors and the cycle actions (D649, #1461)

The owner shared two artifacts on 2026-10-09:
- `La8TWdcedFRfFRhiF5wrMv`: the Connectors page;
- `HxBPFULwiHvfag1BbxiRwa`: its board.

Both were decoded with `scripts/read-canvas.mjs`. Both import the same third canvas, `Cycle Action`, which is committed as decoded from the bundle. Connectors replace Integrations, and appear in the user menu.

**Superseded in presentation by D753 (2026-10-20, F8 #1992).** The three Connectors canvases (`Connectors Page`, `Cycle Action`, `Connectors · Boards`) draw the connector sheet as a right-hand side sheet. That sheet is gone: every connector is managed on its own page, `/account/connectors/<key>`, and Build's "Connect a tool" keeps its lightbox. The canvases still hold for the hub, the cards and the copy.

| Canvas | Screens | Routes | Grade | Issues |
| --- | --- | --- | --- | --- |
| `Connectors Page.dc.html` | 26 screens: Yours, Discover, the user menu, the Add menu, the redirect, the connector sheet, the connect flow and its states, the forms, the rail, and the page states | `/account/connectors` (replacing `/account/integrations`) | UPGRADE | #1462, #1463, #1464 |
| `Cycle Action.dc.html` | the side sheets: Build's "Connect a tool" (`connect`), Raise's "Call for Capital" (`call`), Grow's "Share an update" (`update`), and the connector sheet (`connector`) | the headers of `/build`, `/raise` and `/grow` | NEW | #1463, #1465, #1466, #1467 |
| `Connectors · Boards.dc.html` | the board: eight rows of frames, C1 onwards | — | — | #1461 |

Every figure in them is a bracketed placeholder.

**"Call for Capital" is stored as `round_calls`.** `capital_calls` is already a GP's call on its LPs. It ships behind a flag until counsel answers the general-solicitation question on #1008.

Move each file to `canvases/integrated/` once its bodies are built.

## Landed 2026-10-09 — the four cycles and the interview session (D656, #1469)

The owner shared seven artifacts on 2026-10-09:
- `NyLYXDDmQBEvWcAJymQa37`: the Cycle Overview canvas;
- `Fxui55FyoHTWvTDi1iXysL`: the overview board (republished on 2026-10-13 as "Record a Session · Boards", below);
- `1X7wXqoDBNe3uWn8UusEGn`: the module board;
- `LXcVAvZXP2NGQnNxKVQya7`: the cycle actions board;
- `RazxF7VUNpr5S1k78A7xDT`: the Recording View;
- `3xHppg2QRN4HD78fR2VmW1`: its board;
- `Er5G9JWKahz5Mpz6VzUf9Z`: the Interview Session.

Each was unpacked from its bundle. Every nested `Cycle Overview`, `Cycle Action` and `AIRail` copy was byte-identical, so each is committed once. `pro-cycles.js` and `ring-viz.js` are the two data and drawing scripts the canvases load by name.

| Canvas | Screens | Routes | Grade | Issues |
| --- | --- | --- | --- | --- |
| `Cycle Overview.dc.html` + `pro-cycles.js` | One component for all four cycles: the overview (`full`, `new`, `states`) and each module's page (`module` 0–6). **Moved to `canvases/integrated/` on 2026-10-10:** all four cycles are wired (D661). Replaced there on 2026-10-13 by an export that no longer loads `pro-cycles.js` (below). | `/validate`, `/build`, `/raise`, `/grow` and `/:cycle/:module` | UPGRADE | #1472, #1474, #1475, #1476, #1477 |
| `Cycle Overview · Boards.dc.html`, now `Record a Session · Boards.dc.html` | O1–O5. **Moved to `canvases/integrated/` on 2026-10-10;** renamed and replaced there on 2026-10-13 (below). | — | — | #1469 |
| `Cycle Modules · Boards.dc.html` | MV1–MV6, MB1–MB6, MR1–MR7, MG1–MG7. **Moved to `canvases/integrated/` on 2026-10-10.** | — | — | #1469 |
| `Cycle Actions · Boards.dc.html` | Each cycle's primary action as its own page, with every step and state | — | — | #1469 |
| `Cycle Action.dc.html` (updated) | Adds `action=record`: Validate's "Record a session". **Superseded for Record a session on 2026-10-13** by the centred setup modal in `Cycle Overview` (below). | Validate's header | NEW | #1473 |
| `Interview Session.dc.html` | `start`, `record`, `liveoff`, `text`, `review`, with the speech-to-text and structuring model rail | `/validate/session/:id` | NEW | #1470, #1471, #1473 |
| `Recording View.dc.html` + `ring-viz.js` | The phone recording view with its 11 states, light and dark. **Moved to `canvases/integrated/` by D660;** replaced there on 2026-10-13 (below). | the same route, full-screen on a phone | NEW | #1473 |
| `Recording View · Boards.dc.html`, now `Recording View Canvas.dc.html` | RV1–RV12. **Moved to `canvases/integrated/` by D660;** renamed and replaced there on 2026-10-13 (below). | — | — | #1473 |
| `AIRail.dc.html` (updated) | "Recommended" now reads "Default" | — | — | — |

Every figure in them is a bracketed placeholder.

The speech-to-text and structuring models named in the rail are Cloudflare Workers AI models. Their prices come from the Workers AI catalogue, never from the canvas.

Move each file to `canvases/integrated/` once its bodies are built.

## Landed 2026-10-13 — Record a session, redesigned (D685)

The owner republished `Fxui55FyoHTWvTDi1iXysL` on 2026-10-13. It is the artifact the D656 landing above calls "the overview board", now named "Record a Session · Boards", and it redesigns Record a session in Validate › Interviews. Its bundle carries six canvases. Each was decoded and compared with the committed copy. None is a new canvas, so each was replaced where it already sat, and two were renamed to the names Claude Design now gives them:

| Canvas | What happened | What changed |
| --- | --- | --- |
| `Record a Session · Boards.dc.html` | Renamed from `Cycle Overview · Boards.dc.html` in `canvases/integrated/` and replaced there. Normalised with `scripts/read-canvas.mjs`. | O2n, O3n and O4n; `page`, `module` and `mobile` passed to Cycle Overview; a `#recording` section that imports Recording View Canvas and names the routes `/validate/record` → `/validate/record/live` |
| `Recording View Canvas.dc.html` | Renamed from `Recording View · Boards.dc.html` in `canvases/integrated/` and replaced there | RV1–RV13 unchanged; the ring import reads `from="./ring-viz.js"` instead of an asset uuid |
| `Cycle Overview.dc.html` | Replaced in `canvases/integrated/` | The setup modal and the full-screen Recording View mount; real hrefs; an "Interviews" tab; linked Interviews rows; a phone layout. **It no longer loads `pro-cycles.js`**: its data is inline. `pro-cycles.js` stays in `integrated/`, because D656 and D661 cite it. |
| `Recording View.dc.html` | Replaced in `canvases/integrated/` | A `callLabel` pill ("Video call · Zoom"), `onClose` on "Exit full screen", and the two video tiles |
| `Cycle Action.dc.html` | Replaced here, in place | The × is a real close button (`onClick="{{ onClose }}"`, `role="button"`, `aria-label="Close"`) |
| `AIRail.dc.html` | Nothing | Byte-identical to the copy here |

**What the redesign draws.**
1. The header CTA "Record a session" links to `/validate/record` and opens a centred setup modal over the page you are on. Its sections are Who, How (In person | Video call | Audio call | Text chat), Talking points, Transcript and Consent.
   - It replaces the side sheet built to `Cycle Action`'s `action=record` (D660).
   - It also replaces `Interview Session.dc.html`'s `start` step.
2. Start opens `/validate/record/live`, the full-screen Recording View.
3. "Exit full screen" minimises it to a 64px live ring and the timer in the corner (RV13). Tapping the ring returns to full screen.
4. Stop asks "Stop and process this session?", then runs Uploading → Transcribing → Summarising → Placing findings, then opens the review at `/validate/interviews/:id`.

The same export also gives the other three cycle CTAs a centred lightbox that imports `Cycle Action`, and gives each cycle a history tab. A separate gap analysis covers those three.

**Grade: UPGRADE.** `/validate` and `/validate/session/:id` are live. `/validate/record`, `/validate/record/live` and `/validate/interviews/:id` do not exist yet. `ROUTE_MAP.md`'s Record a session row changes when they ship. D685 lists what is already built and what each slot builds.

`Cycle Action.dc.html` stays here for the three other actions. `Interview Session.dc.html` stays here as before: only its `start` step is superseded. **Counts unchanged: 90 / 28 / 26.** Every figure in these canvases is a bracketed placeholder.

## Landed 2026-10-14 — module pages with one record, Verdict, and the phone layouts

The owner shared seven artifacts on 2026-10-14:
- `1X7wXqoDBNe3uWn8UusEGn`: the module board, republished;
- `RkPSFTKNHWDb9verht2qx8`: the cycle overviews on a phone;
- `SKWT3FCcE7iBk8ZXhusscD`: the module pages on a phone;
- `Ex1E4N7yPM6zN3VciZ1kJt`: Studio on a phone;
- `QztA6XP75A3vXbZ78jD34Z`: the account menu's pages on a phone;
- `9bDXXmxoezij98VN4WRggY`: the account page canvas those import, on its own;
- `Fxui55FyoHTWvTDi1iXysL`: "Record a Session · Boards", republished.

Each top-level board was normalised with `scripts/read-canvas.mjs`. Each nested canvas is committed as decoded from its bundle. Every nested `Cycle Overview`, `Cycle Action`, `AIRail` and `Recording View` copy was byte-identical across the seven bundles, so each is committed once.

| Canvas | What happened | What it draws | Routes |
| --- | --- | --- | --- |
| `Cycle Overview.dc.html` | Replaced in `canvases/integrated/` | Validate gains a seventh module, **Verdict** (decisions: Proceed, Pivot or Stop, for the venture or one hypothesis). Every module page is its chart, then its records table. A row opens **one record** (`record`), and the page's button opens its **add form** (`form="add"`). The records tables of Problem discovery, Customer research and Experiments and evidence are Pain themes, Interviews and Hypotheses. A full phone layout (`mobile`): One Next Thing per cycle and per module, the company and account sheets, the Eadwyn panel and the full-screen recording view. | `/validate`, `/build`, `/raise`, `/grow` and `/:cycle/:module` |
| `Cycle Modules · Boards.dc.html` | Replaced in `canvases/integrated/` | MV1–MV7 (MV7 is Verdict, new), MB1–MB6, MR1–MR7, MG1–MG7, each with "one record" beneath it | — |
| `Cycle Overviews · Mobile.dc.html` | New; moved to `canvases/integrated/` on 2026-10-17 with D703's phone pages (#1665) | O1m–O4m, O1nm, O6m (switch company), O7m (account), O8m (Eadwyn), O9m (recording), each beside the page its button opens. On a phone every button opens a page, never a lightbox. | the four cycle roots |
| `Cycle Modules · Mobile.dc.html` | New; moved to `canvases/integrated/` on 2026-10-17 with D703's phone pages (#1665) | MV1m–MG7m: the module page, one record, and the page its button opens | `/:cycle/:module` |
| `Studio · Mobile.dc.html` + `Studio Mobile Page.dc.html` | New; both moved to `canvases/integrated/` on 2026-10-17 with D702's pages (#1664), after D701 (#1663) built S1m–S5m | S1m–S10m: Conversations, Tasks, My tickets, Open a ticket, the Eadwyn menu, You, Your venture, the archetype card, What others see, Visibility | `/studio`, `/profile`, `/profile/venture`, `/studio/archetype`, `/profile/preview`, `/profile/visibility` |
| `Account Menu · Mobile.dc.html` + `Account Mobile Page.dc.html` | New; both moved to `canvases/integrated/` on 2026-10-17 with their build (D700, #1662) | A1m–A10m: Account, Usage, Connectors, Trust Center, Perks, Calendar, Events, Learning, Help Center, Plans & Pricing | `/account`, `/account/usage`, `/account/connectors`, `/trust`, `/perks`, `/calendar`, `/my/events`, `/learning`, `/help`, `/plans-and-pricing` (the member routes; `/events` and `/pricing` are the public pages) |
| `AIRail.dc.html` | Replaced here, in place; moved to `canvases/integrated/` on 2026-10-15 with its build (D698) | The rail as "Eadwyn AI": a profile pill and crumbs, an "Eadwyn \| Manual" switch, suggested models for the page, "All models" and a Usage box | every page that mounts `WorkerRail` |
| `Record a Session · Boards.dc.html`, `Recording View Canvas.dc.html`, `Recording View.dc.html`, `Cycle Action.dc.html` | Nothing | Byte-identical to the committed copies once normalised | — |

**The owner's instructions with these canvases (2026-10-14).**
- The Validate overview's spacing between content and border matches its module pages'.
- `/validate/interviews`, `/validate/pain-map` and `/validate/hypotheses` stop being pages. Their content becomes the bottom section of Customer research, Problem discovery, and Experiments and evidence.
- Verdict gets its own module page.
- The end of Record a session goes to Customer research, to see Interviews.
- Every module in Validate, Build, Raise and Grow gets the new UIs, and every screen gets its phone version. The owner called them lightboxes; the canvas draws a row's record as a **page** inside the cycle, and only the **Add** form as a centred lightbox (D689 D-c).

**Grade: UPGRADE** for the cycle canvases and the Studio and account phone canvases. Every route they govern is live except four: `/profile`, `/profile/venture`, `/profile/preview` and `/profile/visibility` do not exist yet (`/profile` redirects to settings today), and D702 (#1664) builds them. (Since 2026-10-17 they are live: D702's PR 2 built them, for founders, and both Studio canvases moved to `canvases/integrated/`.) `Account Mobile Page.dc.html` and `Studio Mobile Page.dc.html` name `axal-logo.png`, `eadwyn-ai.png` and two `uploads/` images that the bundles carry only as unnamed assets, so the images are not committed. The phone header's band, `uploads/spin-out-lab-04622b47.png`, is the illustration already served as `frontend/public/site/lab-band.webp`, so D699 (#1661) uses that file. Every figure in these canvases is a bracketed placeholder. **Counts unchanged: 90 / 28 / 26.**

**The build is epic #1654 (D689),** one issue per PR. A task too long for one issue is filed as numbered parts of one decision.

| Decision | Slot | Issue | What it builds |
| --- | --- | --- | --- |
| D690 | S18 | #1690 | one gated record contract all four cycles share, an activity row for every Validate write, stable row ids, and the interviews and pain-map exports closed to partners |
| D690 | S18 | #1691 | Validate's module reads carry the canvas's columns, filters and sorts, each interview's state, the bottom sections' fields and FVW's views |
| D690 | S18 | #1692 | every Validate record has a one-record read and a store behind each canvas field, with its writes, evidence, form-options and recorded audio |
| D690 | S08 | #1693 | Build's six lists match the canvas, with stable ids and stored values, every Build write logs its record, and migration 461 adds the stores |
| D690 | S08 | #1694 | every Build record has a one-record read, with its facts, sections, writer-only gates and activity |
| D690 | S08 | #1695 | every Build record has a write behind each canvas field: the six Add forms and their Edits, the record actions, proof uploads and form-options |
| D691 | S19 | #1696 | Grow's obligation writes stop failing against production's compliance_events, and the Durable company-building card reads them |
| D691 | S19 | #1697 | every Grow Add form gets a store behind each field, a POST and an Edit, with Enter a KPI, Open a role, the canvas's lists and stable ids |
| D691 | S19 | #1698 | every Grow record has a one-record read, its actions, its activity and form-options, with the feedback-theme band and in-app reminders and alerts |
| D691 | S11 | #1699 | every Raise record has a one-record read, a stable id and its activity, on migration 463's stores and keyed cap-table entries |
| D691 | S11 | #1700 | every Raise record gets a write behind each canvas field: its Add and Edit routes, record actions, deck-link settings, per-file data-room access and form-options |
| D692 | S19 | #1701 | each cycle's phone root has its One Next Thing: Build, Raise and Grow return a focus, a meter and an index, and Validate's reads the new canvas |
| D693 | S12 | #1702 | decisions are kept for the venture or one hypothesis, withheld below the evidence bar and never overwritten, and the old verdict routes read and write through one module |
| D693 | S12 | #1703 | a decision rests on the venture's own evidence, a Pivot starts its hypothesis, and each decision gets its record, with commitments, that partners never read |
| D693 | S12 | #1704 | Verdict is Validate's seventh module, with its card, Decisions table, Record a decision and memo, and /validate/verdict renders it instead of FounderValidateWorkspace |
| D694 | S09 | #1655 | every cycle page shares the overview's gutter, Record a session ends on Customer research, and Validate's Interviews tab and phone row go |
| D695 | S11 | #1656 | every Add and Edit opens the canvas's centred lightbox, each Add is a page on a phone, and Validate and Build get their canvas forms |
| D695 | S11 | #1657 | Raise's and Grow's fourteen modules get the canvas's Add forms and their Edits, and the overview cards that linked to old tools open those forms |
| D696 | S20 | #1658 | every row in a cycle module opens its one record as a page inside the cycle, with its facts, sections, actions and activity |
| D697 | S02 | #1659 | Customer research, Problem discovery and Experiments and evidence carry everything the Interviews, Pain map and Hypotheses pages did, and an interview opens as Customer research's record |
| D698 | S12 | #1660 | the rail becomes "Eadwyn AI" on desktop and in a phone right panel, and its mode and model pick follow the founder across devices |
| D699 | S09 | #1661 | founders get the phone shell: the photo header with the company pill, Studio, bell and avatar, the Validate/Build/Raise/Grow/More tabs, the company and account sheets, and the More page |
| D700 | S08 | #1662 | the account menu's ten pages get their phone layouts, and /account becomes a tappable index of its sections |
| D701 | S11 | #1663 | on a phone, Studio is Eadwyn: Conversations, Tasks, My tickets and Open a ticket, one menu away, with the founder's conversations listed |
| D702 | S10 | #1664 | founders get You, Your venture, What others see and Visibility pages, including "Let investors find my venture", with the archetype card on a phone |
| D703 | S20 | #1665 | on a phone, each cycle opens on its One Next Thing, and every module, record, add form and cycle action is its own page |
| D704 | S09 | #1666 | /validate/interviews, /validate/pain-map and /validate/hypotheses stop being pages and redirect to their modules, with every link, zone, test and doc that named them |
| D691 | S10 | #1705 | the deck share link's signup gets Turnstile and a rate limit |

Move each new file to `canvases/integrated/` once its bodies are built.

## Landed 2026-10-18 — Legal Documents · Templates (D717, #1782)

The owner approved the Claude Design canvas "Legal Documents · Templates" (artifact `VfkEZzQ8npTgCiQuKJu1MA`) for #1782's screens and the paper they print. #1850 lands it here so that every slot can read it: a slot on another account cannot open the artifact link.

**Moved 2026-10-19 (#1854).** With D717's screens built (#1851 to #1857 and #1859), the file moved, unedited, to `design/canvases/integrated/Legal Documents · Templates.dc.html` when #1854 closed #1782. The record below keeps its history.

**How it was made.** The Artifact tool read version `1792327281-a3b9` of the artifact, the version S1 read. `scripts/read-canvas.mjs` decoded it and exited 1, naming exactly the two content scripts the template loads by asset id. A one-off script outside the repository inlined both as plain `<script>` blocks, in the template's order, and checked that neither contains `</script`:

- `window.LEGAL` (the paper renderer, the 111-document registry, thumbnails, the Fund I checklist, the accounts and the map), sha256 `18c8ed12a531e257145035b80f53dd082d85812f3fa12bdf21dc041a1bcf3252`;
- `window.LEGALDESK` (the 14 Templates-tab screens), sha256 `22cac9601af2c7e6d721e96b8a76e656a6e32db2ca304a08601c86529cd67528`.

Both hashes match S1's decode, so this is the content S1 read. The font link was written by hand to name all six families of the template's three `@font-face` blocks (Jost, Inter, Bricolage Grotesque, Public Sans, Roboto Mono and Space Grotesk). `read-canvas.mjs` keeps only the first block's families (`:166-174`), so its own link named Jost alone; the script is unchanged, and S1 decides whether to file the fix. The canvas carries no `data-props`, so it rebuilt without the loss described above. The react and react-dom assets are not committed: the runtime loads them.

| Canvas | Boards | Routes | Grade | Issues |
| --- | --- | --- | --- | --- |
| `Legal Documents · Templates.dc.html` | R0, R1, R2, L0–L12 (there is no L13) | `/admin/contracts?tab=templates`, `/admin?tab=bank-accounts`, `/esign/:token`, `/spinout-lab/investor-workspace` | UPGRADE | #1782; #1851, #1852, #1853, #1854, #1855, #1856, #1857, #1858, #1859, #1860, #1861, #1862, #1863, #1864, #1865, #1866 |

**How to build from it.**

- D717 decision 1: where the export and #1782 differ, the export wins on layout and copy, and the issue wins on data, routes and who may act.
- The screens use the app's type (`--font-app` and `html.app-type`, `frontend/src/index.css`), not the canvas's Inter. The paper keeps the faces in `cloudflare-worker/src/templates/legal/paper/`.
- Every name, figure and date except the four entities, their signatory and their address is a bracketed placeholder, as the canvas's own header says.
- "Helvetica" on the page header, L0 and L1 is the WinAnsi fallback only, and L0's "red" CONFIDENTIAL is the violet accent: the paper renderer maps `red` to `#6d28d9`. The only `#b91c1c` left is board chrome (L1's "Avoid" labels and L9's deletion marks), never paper.
- Not built, by decision: the "New draft · counsel review" and "Stub — counsel to confirm" states (no record holds them); the canvas's 44-row Fund I checklist (the 41 slugs of `frontend/src/lib/fundIDocuments.js` win); the "Stripe payouts" purpose on L11; per-branch Retry on the push results; R0's Jost and A4 layout (a content and structure reference only); the Investment Memorandum (no catalog row); and the canvas's counts (screens print what the store returns).
- The canvas prints four account endings. They are the entities' public endings, so the file keeps them as drawn, but no screen, test or fixture copies one: screens read the registry, and tests use synthetic numbers.

| Decision | Slot | Issue | What |
| --- | --- | --- | --- |
| D717 | S08 | #1851 | L8/L9: the catalog, page-1 thumbnails, the Fund I panel, "Not in the catalog", Push to branches |
| D717 | S07 | #1852 | L9: the editor, Publish v[N] and Withdraw |
| D717 | S07 | #1853 | L9: the editor's Pages view and version compare |
| D717 | S09 | #1855 | L10: the map on screen and its doors |
| D717 | S09 | #1856 | L11: the registry, restyled per entity |
| D717 | S07 | #1854 | L12: Templates on a phone; closes #1782 and moves this file |
| D717 | S10 | #1857 | L12: signing in four steps |
| D717 | S11 | #1859 | L12: the capital-call wire details and the fee statement |
| D716 | S11 | #1860 | L6/L12: the LP's notices |
| D716 | S14 | #1866 | L7/L12: the Subscription Booklet on screen |
| D759 | S10 | #1858 | L7/L12: a submitted booklet sent for e-signature |
| D758 | S12 | #1861 | L8/L9: every catalog row has a coded template |
| D758 | S12 | #1862 | no free text on any send path |
| D758 | S13 | #1863 | one text per document |
| D758 | S13 | #1864 | L8: the generated documents in the catalog |
| D711 | S14 | #1865 | L0–L7: every library document passes the paper rules |

**Counts unchanged: 97 / 28 / 26**, recounted. Nothing entered `canvases/`.

## Landed 2026-11-07 — Admin v2 redesigns: Approvals, Community, Contracts and Platform (#4814, #4820, #4811, #4860)

The owner's Claude Design canvas "Axal VC – platform design" carries four new board sets, drawn on 2026-11-07 from the issue briefs. Each landed under the name Claude Design gave it, as a page plus its boards, and each board file imports its page by that name:
- **`Approvals v2 Page.dc.html`**, **`Approvals v2 · Boards.dc.html`**: boards AP-01 to AP-19 (D4814).
- **`Community v2 Page.dc.html`**, **`Community v2 · Boards.dc.html`**: boards CM01 to CM12e (D4820).
- **`Contracts v2 Page.dc.html`**, **`Contracts v2 · Boards.dc.html`**: boards CT01 to CT16 and spec boards CT90 to CT94 (D4811).
- **`Platform v2 Page.dc.html`**, **`Platform v2 · Boards.dc.html`**: boards PL01 to PL12 (D4860).

The v1 `Approvals` and `Community` canvases stay in place: the live pages are built to them, and their tests read them. Each v2 replaces its v1 when its build lands. None is built yet; each surface's build is its own task. The canvases' figures are sample content: the decision files list which figures need a read or a store confirmed.

## Landed 2026-11-07 — HQ and Research v2 redesigns: Security, Research, Programs, Fund administration and Licences (#4803, #3701, #4873, #4812, #4819)

Five more board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-07 from the issue briefs. As before, each landed under the name Claude Design gave it, as a page plus its boards, and each board file imports its page by that name:
- **`Security v2 Page.dc.html`**, **`Security v2 · Boards.dc.html`**: boards SE01 to SE12 and spec boards SEA to SEE (D4803, covering #4800 to #4803).
- **`Research v2 Page.dc.html`**, **`Research v2 · Boards.dc.html`**: boards RS01 to RS12 and spec boards RSA to RSC (D3701, the canonical V2 prompt).
- **`Programs v2 Page.dc.html`**, **`Programs v2 · Boards.dc.html`**: boards PG01 to PG08 (D4873).
- **`Fund Admin v2 Page.dc.html`**, **`Fund Admin v2 · Boards.dc.html`**: boards FA01 to FA14 (D4812).
- **`Licences v2 Page.dc.html`**, **`Licences v2 · Boards.dc.html`**: boards L00 to L22 (D4819).

None is built yet; each surface's build is its own task. Figures are sample content, except where a decision file says a board shows the live state (Licences L0, the zero-licence ledger). Each decision file lists what is frontend-only and what needs backend work.

## Landed 2026-11-08 — HQ Support and Revenue v2 (#5034, #5039)

Two more board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-08 from the issue briefs, each as a page plus its boards under the names Claude Design gave them:
- **`Support v2 Page.dc.html`**, **`Support v2 · Boards.dc.html`**: boards SU01a to SU14 (D5034).
- **`Revenue v2 Page.dc.html`**, **`Revenue v2 · Boards.dc.html`**: boards RV01 to RV15 (D5039).

Neither is built yet. Subsidiaries, people, tickets, customers and amounts are sample content; each decision file lists what is frontend-only and what needs backend work.

## Landed 2026-11-09 — Deals, Delivery, Practice, Pipeline and Cohorts v2 (#4815, #4822, #4874, #4838, #4813)

Five more board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-07 from the issue briefs, each as a page plus its boards under the names Claude Design gave them:
- **`Deals v2 Page.dc.html`**, **`Deals v2 · Boards.dc.html`**: boards DE01 to DE18 (D4815). The shell follows the owner's #3704 rule over the prompt's account switcher.
- **`Delivery v2 Page.dc.html`**, **`Delivery v2 · Boards.dc.html`**: boards DL01 to DL09 (D4822).
- **`Practice v2 Page.dc.html`**, **`Practice v2 · Boards.dc.html`**: boards PX00 to PX13 (D4874).
- **`Pipeline v2 Page.dc.html`**, **`Pipeline v2 · Boards.dc.html`**: boards PP01 to PP10 (D4838).
- **`Cohorts v2 Page.dc.html`**, **`Cohorts v2 · Boards.dc.html`**: boards CH01 to CH19 (D4813).

None is built yet. Companies, people, clients and amounts are sample content; each decision file lists what is frontend-only and what needs backend work.

## Landed 2026-11-09 — Company settings, Skill library and Portfolio v2 (#4966, #4956, #4817)

Three more board sets from the owner's Claude Design canvas "Axal VC – platform design", each as a page plus its boards under the names Claude Design gave them:
- **`Company Settings v2 Page.dc.html`**, **`Company Settings v2 · Boards.dc.html`**: boards CS-00 to CS-16, drawn 2026-11-08 (D4966).
- **`Skill Library v2 Page.dc.html`**, **`Skill Library v2 · Boards.dc.html`**: boards SK-01 to SK-16 and specs SK-A to SK-D, drawn 2026-11-08 (D4956). It extends `Agents Skills v2` (D4116) rather than replacing it.
- **`Portfolio v2 Page.dc.html`**, **`Portfolio v2 · Boards.dc.html`**: boards PF-01 to PF-12, drawn 2026-11-07 (D4817). The shell follows #3704: Portfolio opens from the Account menu.

None is built yet. Companies, people, skills and amounts are sample content; each decision file lists what is frontend-only and what needs backend work.

## Landed 2026-11-10 — Pitch Studio v2, Platform States, and the Licences and Contracts v2 addendum (#4839, #5129, #5303)

Three more board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-10, each as a page plus its boards under the names Claude Design gave them:
- **`Pitch Studio v2 Page.dc.html`**, **`Pitch Studio v2 · Boards.dc.html`**: sections PS-00 to PS-13, 42 frames (D4839). A design and interaction pass over Pitch Deck Studio v2 (D1604), which stays the baseline.
- **`Platform States Page.dc.html`**, **`Platform States · Boards.dc.html`**: boards ST-00 to ST-14 (D5129). The shared data-state vocabulary every surface cites; drawn to Question 2's pick A.
- **`Licences and Contracts v2 Addendum Page.dc.html`**, **`Licences and Contracts v2 Addendum · Boards.dc.html`**: boards L23 to L40 and CT-17 to CT-20 (#5303; addendum sections in D4819 and D4811). Extends the Licences v2 and Contracts v2 canvases rather than forking them.

None is built yet. Ventures, people, investors and amounts are sample content, except the addendum's package names, programs, base fees and guidance ranges, which are the seeded ones; each decision lists what is frontend-only and what needs backend work.

## Landed 2026-11-10 — Admin › Deals (#5459)

One more board set from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-10 and revised the same day for the owner's two amendments, as a page plus its boards under the names Claude Design gave them:
- **`Administrator Deal Preparation Page.dc.html`**, **`Administrator Deal Preparation · Boards.dc.html`**: sections ADPW-00 to ADPW-26, 56 frames (D5459). The Admin profile's **Deals** workspace at `/admin/deals`; the investor Deals redesign stays `Deals v2` (D4815).

Not built yet. Ventures, funds, firms, people and amounts are sample content; the decision lists what is frontend-only, what needs backend work and what waits on the owner's policy decisions.

## Landed 2026-11-14 — Validate v2, Build v2, Grow v2, Raise v2, Offers v2, Account v2 and the Network workspace (#4837, #4846, #4861, #4863, #4872, #4955, #4799)

Seven board sets the owner approved on 2026-11-10 and that were never committed, so about twenty build issues waited on them. Six come from the owner's Claude Design canvas "Axal VC – platform design", each as a page plus its boards under the names Claude Design gave them, byte for byte:
- **`Validate v2 Page.dc.html`**, **`Validate v2 · Boards.dc.html`**: boards V0 to V16 (D4837).
- **`Build v2 Page.dc.html`**, **`Build v2 · Boards.dc.html`**: boards BD-0 to BD24, revised 2026-11-09 (D4846).
- **`Grow v2 Page.dc.html`**, **`Grow v2 · Boards.dc.html`**: boards GR-01 to GR-20 (D4861).
- **`Raise v2 Page.dc.html`**, **`Raise v2 · Boards.dc.html`**: boards RA-01 to RA-26 and RA-A to RA-D, revised 2026-11-09 (D4863).
- **`Offers v2 Page.dc.html`**, **`Offers v2 · Boards.dc.html`**: boards OF-01 to OF-10 (D4872).
- **`Account v2 Page.dc.html`**, **`Account v2 · Boards.dc.html`**: boards AC-0 to AC-11 (D4955).

The seventh is a design of its own, kept in a folder because its files import each other by name:
- **`network-workspace/`**: `Main.dc.html` (NW1) with `NW1-2-Empty`, `NW2-Relationships`, `NW3-Intro-detail`, `NW5-States`, `NW8-Phone`, `NW10-Dark` and `canvas.json`, which holds the board titles (D4799).

Each decision file records the SHA-256 of what was committed. For Build, Grow, Raise, Offers and Account they equal the digests recorded on the issues on 2026-11-13. None is built as a whole yet. Ventures, people and amounts are sample content.

## Portfolio audited-gap addendum — owner review required (#4817)

- `Portfolio v2 · Addendum.dc.html` — D4817 review-only collection of additional company rights/reporting/KPI, responsive/dark, source-state and route/access handoff specimens, imported from the existing Portfolio Page. The landed PF boards are retained; production implementation waits for owner review and #5311. See D4817 for the audit-gap map and current backend fit.

## Landed 2026-11-14 — Expertise v2 (#4823)

One more board set from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-07 from the #4823 brief and approved by the owner on 2026-11-10, as a page plus its boards under the names Claude Design gave them:
- **`Expertise v2 Page.dc.html`**, **`Expertise v2 · Boards.dc.html`**: boards EX-01 to EX-16 (D4823). Each file is byte-for-byte the approved export: SHA-256 `b0c44c7c…5e01a40` (page) and `a3fed64f…e4bd446d` (boards), the digests recorded on #4823.

Not built yet. People, companies, services and articles are sample content; D4823 lists what is frontend-only and what needs backend work (#5315).

## Landed 2026-11-14 — 49 canvases: Validate, Build, Raise and Grow addenda, the investor surfaces, and Admin and HQ

Forty-nine board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-14 from the issue briefs, each as a page plus its boards under the names Claude Design gave them. Most are addenda to canvases already here and continue their look; where several addenda to one canvas start from the same board number, they are renumbered in landing order, as each decision says.

**Validate**
- **`Validate v2 Discovery and ICP Page.dc.html`**, **`Validate v2 Discovery and ICP · Boards.dc.html`**: Validate v2 Addendum · Discovery and ICP (#5995, D5995).
- **`Validate v2 Market and Demand Page.dc.html`**, **`Validate v2 Market and Demand · Boards.dc.html`**: Validate v2 Addendum · Market and Demand (#6009, D6009).
- **`Validate v2 Verdict Page.dc.html`**, **`Validate v2 Verdict · Boards.dc.html`**: Validate v2 Addendum · Verdict (#6021, D6021).

**Build**
- **`Build v2 Not Drawn Page.dc.html`**, **`Build v2 Not Drawn · Boards.dc.html`**: Build v2 Addendum · Not Drawn (#6026, D6026).
- **`Build v2 Roadmap and Team Page.dc.html`**, **`Build v2 Roadmap and Team · Boards.dc.html`**: Build v2 Addendum · Roadmap and Team (#6034, D6034).
- **`Build v2 Company Creation Page.dc.html`**, **`Build v2 Company Creation · Boards.dc.html`**: Build v2 Addendum · Company Creation (#6035, D6035).

**Raise**
- **`Raise v2 Calls Follow-through Page.dc.html`**, **`Raise v2 Calls Follow-through · Boards.dc.html`**: Raise v2 Addendum · Calls Follow-through (#6053, D6053).
- **`Raise v2 Prepare Export and Evidence Page.dc.html`**, **`Raise v2 Prepare Export and Evidence · Boards.dc.html`**: Raise v2 Addendum · Prepare Export and Evidence (#6054, D6054).
- **`Raise v2 Investor Narrative Page.dc.html`**, **`Raise v2 Investor Narrative · Boards.dc.html`**: Raise v2 Addendum · Investor Narrative (#6067, D6067).
- **`Raise v2 Data Room Page.dc.html`**, **`Raise v2 Data Room · Boards.dc.html`**: Raise v2 Addendum · Data Room (#6071, D6071).
- **`Raise v2 Cap Table and Use of Funds Page.dc.html`**, **`Raise v2 Cap Table and Use of Funds · Boards.dc.html`**: Raise v2 Addendum · Cap Table and Use of Funds (#6088, D6088).

**Grow**
- **`Grow v2 Report Questions Page.dc.html`**, **`Grow v2 Report Questions · Boards.dc.html`**: Grow v2 · Report Questions (#6096, D6096).
- **`Grow v2 Feedback Page.dc.html`**, **`Grow v2 Feedback · Boards.dc.html`**: Grow v2 · Feedback (#6099, D6099).
- **`Grow v2 Markets Page.dc.html`**, **`Grow v2 Markets · Boards.dc.html`**: Grow v2 · Markets (#6119, D6119).
- **`Grow v2 Company Page.dc.html`**, **`Grow v2 Company · Boards.dc.html`**: Grow v2 · Company (#6121, D6121).
- **`Grow v2 From Facebook Page.dc.html`**, **`Grow v2 From Facebook · Boards.dc.html`**: Grow v2 · From Facebook (#5861, D5861).
- **`Grow v2 From TikTok Page.dc.html`**, **`Grow v2 From TikTok · Boards.dc.html`**: Grow v2 · From TikTok (#5865, D5865).

**Investor home, fund and settings**
- **`Investor Studio Home v2 Page.dc.html`**, **`Investor Studio Home v2 · Boards.dc.html`**: Investor Studio Home v2 (#6126, D6126).
- **`Axal VC Fund v2 and LP Workspace Page.dc.html`**, **`Axal VC Fund v2 and LP Workspace · Boards.dc.html`**: Axal VC Fund v2 and LP Workspace (#6127, D6127).
- **`Investor Onboarding v2 Page.dc.html`**, **`Investor Onboarding v2 · Boards.dc.html`**: Investor Onboarding v2 (#6128, D6128).
- **`Investor Fund v2 Page.dc.html`**, **`Investor Fund v2 · Boards.dc.html`**: Investor Fund v2 (#6229, D6229).
- **`Investor Fund Detail Pages Page.dc.html`**, **`Investor Fund Detail Pages · Boards.dc.html`**: Investor Fund Detail Pages (#6244, D6244).
- **`Investor Firm Settings Page.dc.html`**, **`Investor Firm Settings · Boards.dc.html`**: Investor Firm Settings (#6286, D6286).

**Investor deals**
- **`Deals v2 Deal Rooms and Phone Page.dc.html`**, **`Deals v2 Deal Rooms and Phone · Boards.dc.html`**: Deals v2 Addendum · Deal Rooms and Phone (#6141, D6141).
- **`Deals v2 IC Actions Page.dc.html`**, **`Deals v2 IC Actions · Boards.dc.html`**: Deals v2 Addendum · IC Actions (#6142, D6142).
- **`Deals v2 IC Decision Record Page.dc.html`**, **`Deals v2 IC Decision Record · Boards.dc.html`**: Deals v2 Addendum · IC Decision Record (#6153, D6153).
- **`Deals v2 Closing Workspace Page.dc.html`**, **`Deals v2 Closing Workspace · Boards.dc.html`**: Deals v2 Addendum · Closing Workspace (#6158, D6158).
- **`Deals v2 Round Calls Page.dc.html`**, **`Deals v2 Round Calls · Boards.dc.html`**: Deals v2 Addendum · Round Calls (#6159, D6159).
- **`Deals v2 Deal Page Evidence Page.dc.html`**, **`Deals v2 Deal Page Evidence · Boards.dc.html`**: Deals v2 Addendum · Deal Page Evidence (#6163, D6163).
- **`Deals v2 Diligence and Data Room Page.dc.html`**, **`Deals v2 Diligence and Data Room · Boards.dc.html`**: Deals v2 Addendum · Diligence and Data Room (#6176, D6176).
- **`Deals v2 Terms and Closing Room Page.dc.html`**, **`Deals v2 Terms and Closing Room · Boards.dc.html`**: Deals v2 Addendum · Terms and Closing Room (#6188, D6188).

**Investor portfolio**
- **`Portfolio v2 Reporting Settings Page.dc.html`**, **`Portfolio v2 Reporting Settings · Boards.dc.html`**: Portfolio v2 Addendum · Reporting Settings (#6213, D6213).
- **`Portfolio v2 Founder Asks Page.dc.html`**, **`Portfolio v2 Founder Asks · Boards.dc.html`**: Portfolio v2 Addendum · Founder Asks (#6215, D6215).
- **`Portfolio v2 Shareable Statement Page.dc.html`**, **`Portfolio v2 Shareable Statement · Boards.dc.html`**: Portfolio v2 Addendum · Shareable Statement (#6217, D6217).
- **`Portfolio v2 Exit Waterfall Page.dc.html`**, **`Portfolio v2 Exit Waterfall · Boards.dc.html`**: Portfolio v2 Addendum · Exit Waterfall (#6220, D6220).
- **`Portfolio v2 Rights and Request a Mark Page.dc.html`**, **`Portfolio v2 Rights and Request a Mark · Boards.dc.html`**: Portfolio v2 Addendum · Rights and Request a Mark (#6228, D6228).

**Investor network, research and diligence**
- **`Network v2 Investor Page.dc.html`**, **`Network v2 Investor · Boards.dc.html`**: Network v2 Addendum · Investor (#6256, D6256).
- **`Investor Research v2 Rooms Page.dc.html`**, **`Investor Research v2 Rooms · Boards.dc.html`**: Investor Research v2 · Rooms (#6268, D6268).
- **`Investor Research v2 Benchmarking and Library Page.dc.html`**, **`Investor Research v2 Benchmarking and Library · Boards.dc.html`**: Investor Research v2 · Benchmarking and Library (#6273, D6273).
- **`Investor Research v2 Data Room to Library Page.dc.html`**, **`Investor Research v2 Data Room to Library · Boards.dc.html`**: Investor Research v2 · Data Room to Library (#6283, D6283).
- **`Eadwyn on a Diligence Case Page.dc.html`**, **`Eadwyn on a Diligence Case · Boards.dc.html`**: Eadwyn on a Diligence Case (#6294, D6294).

**Admin and HQ**
- **`Approvals v2 Best-Fit Consultation Page.dc.html`**, **`Approvals v2 Best-Fit Consultation · Boards.dc.html`**: Approvals v2 Addendum · Best-Fit Consultation (#5884, D5884).
- **`Licences v2 New Licence Steps Page.dc.html`**, **`Licences v2 New Licence Steps · Boards.dc.html`**: Licences v2 Addendum · New Licence Steps (#5930, D5930).
- **`Licences v2 Initial Invoice Page.dc.html`**, **`Licences v2 Initial Invoice · Boards.dc.html`**: Licences v2 Addendum · Initial Invoice (#5955, D5955).
- **`Pricing Outcome Examples Page.dc.html`**, **`Pricing Outcome Examples · Boards.dc.html`**: Pricing Outcome Examples (#5957, D5957).
- **`Skill Library v2 Extension Compare Page.dc.html`**, **`Skill Library v2 Extension Compare · Boards.dc.html`**: Skill Library v2 Addendum · Extension Compare (#5963, D5963).
- **`HQ Advisory Refunds Page.dc.html`**, **`HQ Advisory Refunds · Boards.dc.html`**: HQ Advisory Refunds (#5305, D5305).
- **`Help Center v2 Page.dc.html`**, **`Help Center v2 · Boards.dc.html`**: Help Center v2 (#4957, D4957).
- **`WorkGraph PR Conflicts and Reservations Page.dc.html`**, **`WorkGraph PR Conflicts and Reservations · Boards.dc.html`**: WorkGraph · PR Conflicts and Reservations (#5580, D5580-p3).

None is built yet. Ventures, investors, funds, people and amounts are sample content. Owner questions in the briefs are drawn as option A and marked ⚑; each decision lists what is frontend-only, what needs backend work and what waits on the owner.

## Landed 2026-11-15 — Incorporate in any country: entry points, the founder flow, the HQ formation console and the partner workspace (#6719, #6720, #6721, #6722)

Four board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-15 from the briefs under #6681, each as a page plus its boards under the names Claude Design gave them. They extend `Incorporate Flow Page.dc.html` (D1414) and continue its INC numbering:
- **`Incorporate Entry Points Page.dc.html`**, **`Incorporate Entry Points · Boards.dc.html`**: INC8 to INC12 (D6719).
- **`Incorporate Any Country Page.dc.html`**, **`Incorporate Any Country · Boards.dc.html`**: INC13 to INC26 (D6720).
- **`HQ Formation Console Page.dc.html`**, **`HQ Formation Console · Boards.dc.html`**: HQI-01 to HQI-14 (D6721).
- **`Formation Partner Workspace Page.dc.html`**, **`Formation Partner Workspace · Boards.dc.html`**: FORM-00 to FORM-10 (D6722). Not scheduled: #6681 question 4 is A, partners are HQ records first.

None is built yet. Companies, founders, partners, countries' details and amounts are sample content; government fees read Not recorded and legal and tax wording waits on counsel. Open owner questions on #6681 and #6682 are drawn as option A and marked ⚑.

## Landed 2026-11-16 — Sign in v2 (#6956)

One more board set from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-16 from the copy-paste prompt on #6956, as a page plus its boards:
- **`Sign In v2 Page.dc.html`**, **`Sign In v2 · Boards.dc.html`**: SGN-00 to SGN-14, 40 frames (D6956). The component loads the production artwork from `frontend/public/auth/login-background.webp`. A clickable prototype is linked from #6956.

Not built yet. Addresses and codes are fictional; Apple sign-in waits on #6957.


## Landed 2026-11-27 — Seven addenda: Beehiiv in Grow, Grow Feedback themes, Research overview for advisors and partners, workflow run timeline, compute capacity, skill restore and WorkGraph confirm (#8819, #8822, #8823, #8825, #8832, #8833, #8835)

Seven board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-27 from S1's design prompts on these issues. Each set is a page plus its boards and continues a landed canvas with the board ids its brief gives. The owner chose option A on #8823 (only Super Admins open a workflow run, in HQ) and on #8833 (a Super Admin presses Confirm publication). Every other question is drawn as option A, landed at the owner's request before it was answered.

- **`Grow v2 Beehiiv`** (GR-32 to GR-42 and GRB-H, 27 frames): the From Beehiiv figures, the connected Newsletter tab, the composer ending in Publish to…, and the draft handoff and failure states such as the paid-plan message (#8819, D4861-p2).
- **`Grow v2 Feedback Themes`** (GR-43 to GR-50 and GTM-H, 19 frames): renaming a theme and merging two, on the selected theme's heading (#8835, D6099-p3). The brief numbered these GR-32 to GR-39; they were renumbered because `Grow v2 Beehiiv` holds GR-32 to GR-42.
- **`Research v2 Advisor and Partner Overview`** (RS-23 to RS-28 and RSV-H, 14 frames): the Research Overview for the advisor and partner licences, from the stores they already reach (#8822, D8822).
- **`HQ AI Agents Workflow Run Timeline`** (SA25 to SA31 and SAW-H, 28 frames): the Startup Assessment run timeline under Operations › Runs, its nodes, attempts, brief sections and decision (#8823, D4137-p5).
- **`HQ AI Agents Compute Capacity`** (SA32 to SA37 and SAQ-H, 17 frames): a Compute view of workspace quota, admission and waiting runs (#8832, D4137-p6).
- **`Skill Library v2 Restore`** (SK-26 to SK-33 and SKR-H, 13 frames): the Super Admin control that restores a published version as a reviewed draft (#8825, D4956-p1).
- **`WorkGraph Frozen Export and Confirm`** (WG-10 to WG-20 and WGX-H, 35 frames): the drafting page's frozen export and the Super Admin Confirm publication strip (#8833, D5580-p6).

Every person, venture, agent and figure is bracketed sample content, except names the briefs give. Each file is the canvas export as published; no value was edited. None is built yet.

## Landed 2026-11-27 — Access and orientation: seven canvases from the 25 November role audit (#8676, #8677, #8678, #8682, #8683, #8684, #8687)

Seven board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-27 from the briefs filed after the 25 November role audit. Each set is a page plus its boards. They were landed at the owner's request before the briefs' questions were answered, and each open question is drawn as option A.

- **`Sign In Email Verification Readiness`** (EML00 onward, 18 frames): the email-link form checking readiness, ready to send, needing the visitor, and verification unavailable with retry and another method, sending once (#8687, D8687).
- **`Registration Role Confirmation`** (RGR00 onward, 32 frames): generic registration confirms the intended role before creating an account, and the LP sign-in to registration journey keeps its LP context (#8676, D8676).
- **`Account Menu Narrow Screens`** (AMN00 onward, 25 frames): one narrow header for every role, with the account menu fully reachable at 390 px and focus returned on close (#8682, D8682).
- **`Investor LP and Own Fund Navigation`** (LPV00 onward, 22 frames): the investor's LP relationship with Axal VC Fund and the fund they manage, told apart in the sidebar, collapsed rail, phone menu and page titles (#8683, D8683).
- **`Operating Partner First Delivery`** (OPO00 onward, 21 frames): a new operating partner's route from offer to pipeline, proposal and first engagement (#8684, D8684).
- **`HQ Team Inline Instructions`** (HTM00 onward, 34 frames): HQ Team's Move, Retry invitation, Support and Unbind instructions inside the actions they explain, with Unbind reviewed first (#8678, D8678).
- **`Partial Failure Recovery`** (PFR00 onward, 28 frames): one recovery path for a part that failed to load across Practice, Expertise and Cohorts (#8677, D8677).

Cast: founder [Maya Ruiz], Super Admin [Iris Chen], Admin [Tom Becker], investor [Lena Sato], advisor [Dr. Jonas Weber] and operating partner [Sara Holm]. Every person, venture and figure is bracketed sample content. Each file is the canvas export as published; no value was edited. None is built yet.

## Landed 2026-11-29 — Missing UIs: 36 canvases for 29 briefs from the 29 November design backlog

Thirty-six board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-29 from each issue's latest Claude Design prompt and owner answers, each as a page plus its boards. Where a brief continues a landed canvas, it keeps that canvas's board ids; renumbering is stated on the canvas's handoff board and in its decision. The owner answered #9087 (Q1 A, Q2 A, Q3 A) and #9096 on 29 November; every other question is drawn as option A, landed at the owner's request before it was answered.

**Owner decision, 29 November: the AI rail has no chat box and no prompting** (D652's amendment, repeated). No canvas here draws a question box, a prompt list, task chips or a command picker in the rail. The rail shows the header, proposals waiting with Review, recent runs with Reopen, its states and the trust line, with models and usage in its settings. Eadwyn starts work from page controls such as "Draft with Eadwyn", and its proposals land on the page with Accept, Edit and Discard.

- **`Eadwyn Rail Shell`** (42 frames): the shared Eadwyn rail: no chat box and no prompting, proposals and recent runs, models and usage in settings (#5130, D5130).
- **`Studio Home Founder Eadwyn Workspace`** (38 frames): Eadwyn commands, recording a session and the Teams tab in the Studio conversation (#9274, D9274).
- **`Grow v2 Publishing and Corrections`** (23 frames): the connector's Publishing section and correcting a sent update (#9086, D9086).
- **`Team Co-founder NDA`** (32 frames): reading and signing the co-founder mutual NDA (#9089, D9089).
- **`Raise v2 Cap Table Share Classes`** (24 frames): adding and editing share classes and the record's currency (#9085, D6088-p3).
- **`Raise v2 Accounting Ledger`** (23 frames): choosing the accounting entity and reconciling a Use of Funds line (#5836, D4863-p2).
- **`Fund Admin v2 Books Controls`** (40 frames): periods, accounts, journal entries, expenses, fee terms and accrual (#9092, D4812-p2).
- **`Portfolio v2 Saved Views`** (41 frames): private saved views in Overview and Positions (#6209, D4817-p14).
- **`Pitch Studio v2 Proof and Variants`** (32 frames): proof behind a figure, investor variants, pasting cards and button clicks (#9087, D4839-p2).
- **`WorkGraph Release Administration and Review`** (50 frames): HQ release lines, approvals, publication and the reviewer's decision (#8608, D5580-p7).
- **`Axal VC Fund v2 and LP Workspace Investor Cohorts`** (16 frames): an investor browsing cohort ventures and asking for introductions (#9093, D6127-p3).
- **`Account v2 Investor Cohort Privacy`** (12 frames): the founder's cohort visibility and introduction decisions (#9093, D4955-p2).
- **`Expertise v2 Profile Drafts`** (17 frames): drafting an advisor profile privately before publishing (#9094, D4823-p2).
- **`Pipeline v2 Negotiation Lane Limits`** (13 frames): work-in-progress limits for each negotiation lane (#9094, D4838-p11).
- **`Build v2 Cadence Removal`** (24 frames): retiring, restoring and deleting a ritual or a logged run (#9088, D4846-p3).
- **`Research Funds My Funds and Dossier Removal`** (14 frames): removing a fund from My funds (#9090, D7033-p3).
- **`Research Markets Comparable Prices Removal`** (16 frames): removing market readings, attachments and brief notes (#9090, D7039-p3).
- **`Article Authoring Review Replies`** (22 frames): the author reading and replying to review comments (#9091, D9091).
- **`Research Companies Entry Screen`** (18 frames): one heading and clear Find, Resume and Compare tasks (#7809, D7809-p6).
- **`Companies and projects Archived Restore`** (16 frames): restoring a trashed venture from Archived (#9099, D9099).
- **`Email Draft Delete`** (16 frames): deleting a saved email draft (#9099, D9099-p2).
- **`Notifications Inbox Remove`** (15 frames): removing a notification from the inbox (#9099, D9099-p3).
- **`Wellness Member Home Facilitator Sessions`** (23 frames): the facilitator's group sessions, attendees, scheduling and cancelling (#8989, D8989).
- **`Studio Home Role Previews`** (24 frames): one safe example item in the Investor, Advisor and Operating Partner previews (#9265, D9265).
- **`Studio Home My Tasks`** (21 frames): My tasks loading, empty, unavailable and recovery states (#9266, D9266).
- **`Security v2 Reports Inbox`** (24 frames): HQ triage of security reports (#9095, D4803-p2).
- **`Help Center v2 Security Reports`** (13 frames): the member's view of their security reports (#9095, D4957-p3).
- **`Platform v2 Requested Tools`** (13 frames): the inbox for Request a tool submissions (#9095, D4860-p7).
- **`Platform v2 Capacity and Incidents`** (44 frames): capacity and health, alerts and muting, and publishing a public incident (#9096, D4860-p6).
- **`Licences and Contracts v2 Addendum Lifecycle and Exclusivity`** (28 frames): suspending, reinstating, ending and renewing a user licence, and exclusivity reviews (#9097, D4819-p62).
- **`Licences and Contracts v2 Addendum Next-term Changes`** (15 frames): scheduling or cancelling a package change for the next term (#5026, D4819-p74).
- **`Ops Deck Run Refund`** (19 frames): refunding a failed deck-generation run from a member's AI usage (#9098, D9098).
- **`Public Site Network and Articles Filters`** (16 frames): Public Articles filtered no-results, empty and failed states (#8791, D8791-p2).
- **`Due Diligence Desk Phone Templates`** (19 frames): Diligence Templates on phones (#8792, D8792-p2).
- **`Sign In v2 Session Expiry and Return`** (24 frames): session expiry, return to the intended workspace and sign-out (#8793, D8793).
- **`Trust center Incident History`** (19 frames): the 90-day incident history on phones (#8794, D8794-p2).

Every person, venture, agent and figure is bracketed sample content, except names the briefs give. Each file is the canvas export as published; no value was edited. None is built yet.

## Landed 2026-11-26 — Learning: nine canvases from the 25 November production audit (#8662 to #8670)

Nine board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-26 from the Learning briefs that followed the 25 November browser audit of axal.vc, each as a page plus its boards. Landed at the owner's request before the briefs' questions were answered; each open question is drawn as option A. Release work stays with #8288; the umbrella is #3726.

- **`Learning Home and Catalogue`** (LHM00 onward): Home and catalogue navigation (#8662, D8662).
- **`Learning Course Cards`** (LCC00 onward): Course cards (#8663, D8663).
- **`Learning Course Overview`** (LCO00 onward): Course overview and syllabus (#8664, D8664).
- **`Learning Lesson Reader`** (LRD00 onward): Lesson reader (#8665, D8665).
- **`Learning Exercise Workspace`** (LEW00 onward): Exercise workspace and marking criteria (#8666, D8666).
- **`Learning Exam Readiness`** (LEX00 onward): Exam readiness, draft preview and attempts (#8667, D8667).
- **`Learning Personal Learning`** (LPL00 onward): My Learning, plan and assigned programs (#8668, D8668).
- **`Learning Studio`** (LST00 onward): Studio inventory, authoring and member preview (#8669, D8669).
- **`Learning Media Articles and Events`** (LMA00 onward): Media, articles and events (#8670, D8670).

All nine use one catalogue: the observed production course "Evidence-based pitch narratives" with its ten lessons and its exam "What can you substantiate?". Every learner, other title and figure is bracketed sample content. Each file is the canvas export as published; no value was edited. None is built yet.
## Landed 2026-11-26 — Studio home by role: seven canvases from the 26 November role audit (#8727 to #8733)

Seven board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-26 from the Studio home briefs of the 26 November role audit (#8689), each as a page plus its boards. Landed at the owner's request before the briefs' questions were answered; each open question is drawn as option A. Real-role qualification stays with #8688.

- **`Studio Home HQ Super Admin`** (SHQ00 onward, 23 frames): escalations that tell loading, failure and a confirmed-empty queue apart, with actionable work ahead of unavailable task controls (#8727, D8727).
- **`Studio Home Admin`** (SAD00 onward, 21 frames): the overdue decision on the first screen, opening Approvals with its queue filter kept (#8728, D8728).
- **`Studio Home Founder`** (SFD00 onward, 24 frames): the active venture and its next action on the first phone screen (#8729, D8729).
- **`Studio Home Previews`** (SPV00 onward, 23 frames): Founder and Exploring previews without HQ interview questions or Admin links, and one answer on profiling while Exploring (#8730, D8730).
- **`Studio Home Investor`** (SIV00 onward, 22 frames): card actions that open the fund terms, the investor's commitment and investor plans (#8731, D8731).
- **`Studio Home Advisor`** (SAV00 onward, 24 frames): a booked session in Today opens that booking (#8732, D8732).
- **`Studio Home Operating Partner`** (SOP00 onward, 19 frames): an alert opens its engagement, and alerts past the first six are reachable (#8733, D8733).

Cast: founder [Maya Ruiz], Super Admin [Iris Chen], Admin [Tom Becker], investor [Lena Sato], advisor [Dr. Jonas Weber], operating partner [Sara Holm]; "Atlas Orchard" and "Axal Fund I" are the briefs' own names. Every other person, venture and figure is bracketed sample content. Each file is the canvas export as published; no value was edited. None is built yet.

## Landed 2026-11-26 — Team, Pitch and Build: ten canvases from the 26 November browser walkthrough (#8767 to #8776)

Ten board sets from the same canvas, drawn on 2026-11-26 from the briefs that followed the authenticated browser walkthrough of axal.vc, each as a page plus its boards. Landed at the owner's request before the briefs' questions were answered; each open question is drawn as option A.

- **`Team Task Assignment`** (TMA00 onward, 40 frames): assigning "Draft a first-pass runway analysis" from a named agent, through draft, proposal and human review, and what to say when execution is off (#8767, D8767).
- **`Team Skill Eligibility`** (TMS00 onward, 18 frames): one eligibility rule in the skill directory, the existing-agent picker and the new-agent wizard (#8768, D8768).
- **`Team Agent and Model Choice`** (TMM00 onward, 20 frames): choosing an agent and a model by job, readiness and expected cost (#8769, D8769).
- **`Pitch Template Composition`** (PTP00 onward, 24 frames): template previews that keep their composition, theme and type at small sizes (#8770, D8770).
- **`Pitch Export Disclosure`** (PTX00 onward, 19 frames): what a PDF or PowerPoint export includes and what stays editable, before a founder sends it (#8771, D8771).
- **`Pitch Preflight Repair`** (PTF00 onward, 22 frames): a preflight finding that opens the exact slide element and is rechecked on the same version (#8772, D8772).
- **`Build Lovable Handoff Privacy`** (BLP00 onward, 19 frames): the outgoing Lovable prompt, a neutral alias and accurate privacy-check wording (#8773, D8773).
- **`Build Connector Scope`** (BLS00 onward, 23 frames): account, company and project scope before Build promises that connected tools feed it (#8774, D8774).
- **`Build Feature to Evidence`** (BLV00 onward, 27 frames): a validated feature through must-have, builder and reviewer, Lovable prototype and test result to evidence for Pitch (#8775, D8775).
- **`Build Roadmap Shortcut`** (BLR00 onward, 17 frames): the Now/Next/Later entry and the roadmap view it opens, kept distinct from quarterly objectives (#8776, D8776).

Founder [Maya Ruiz] and venture [Atlas Orchard] run through all ten; the Pitch canvases share one clearly marked fictional deck, the Team canvases one set of agents and skills, and the Build canvases one feature and project. Every person, agent and figure is bracketed sample content. Each file is the canvas export as published; no value was edited. None is built yet.

## Landed 2026-11-21 — HQ AI agents: capability policies, execution budgets and the agent registry (#8070, #8071, #8080)

Three addenda to the landed `HQ AI Agents` canvas (D4137, SA0 to SA9), drawn on 2026-11-21 from the owner's Claude Design canvas "Axal VC – platform design", each as a page plus its boards. Landed at the owner's request before the briefs' questions were answered; each open question is drawn as option A.

- **`HQ AI Agents Capability Policies`** (SA10 to SA14, SAP-H), Operations › Policies › Capabilities, D4137-p2.
- **`HQ AI Agents Execution Budgets`** (SA15 to SA19, SAB-H), Operations › Spend › Agent budgets, D4137-p3.
- **`HQ AI Agents Registry`** (SA20 to SA24, SAR-H), Roster › Registry, D4137-p4.

Each file is the canvas export as published; no value was edited (the Axal mark already points at `/axal-mark.png`). The three canvases use the same eight sample agents. None is built yet.

## Landed 2026-11-21 — Research Markets, Funds and Companies, and Network people, introductions, sources and organizations (#7703, #7738, #7809, #7676 to #7680)

Seventeen board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-19 (#7703, #7738) and 2026-11-21 (the rest), each as a page plus its boards. Landed at the owner's request before the briefs' owner questions were answered: every open question is drawn as its option A, and boards a brief says wait for a letter are marked "not for build until answered" on the canvas and in their decision.

- **Research → Markets (#7703):** `Research Markets Observations` (RMO-00 to RMO-06, RMO-H) and `Licences Country Data Sheets` (LCD-00 to LCD-08, LCD-H), D7703; `Research Markets Market Study` (RST-00 to RST-18), D7703-p2; `Research Markets Market Study Models and Report` (RST-20 to RST-35; RST-26 and RST-27 held for Questions 2, 4 and 10), D7703-p3. All four were approved by the owner on 2026-11-27 with every drawn option A.
- **Research → Funds (#7738):** `Research Funds Source Import Console` (FND-I00 to FND-I17), D7738; `Research Funds Directory Mandate Filters` (RFD-08 to RFD-17), D7031-p3; `Research Funds Profile Statements` (FND-P12 to FND-P23), D7032-p3.
- **Research → Companies (#7809):** `Research Companies Trust and Coverage` (RCT), D7809; `Research Companies Search and Shortlist` (RCQ), D7809-p2; `Research Companies Competitor Evidence and Criteria` (RCE), D7809-p3; `Research Companies Investment Firms` (RCF), D7809-p4; `Research Companies Partnership Prospects` (RCN), D7809-p5.
- **Network:** `Network People Directory` (NPD, #7676, D7676); `Network Requester Profile and Readiness` (NRD, #7677, D7677); `Network External Introduction Requests` (NIE, #7678, D7678); `Network Shared Source Import` (NSI, #7679, D7679); `Network Organizations People First` (NPO, #7680, D7680).

Each file is the canvas export as published; no value was edited. Every person, firm, fund, source and figure is bracketed sample content. None is built yet.

## Landed 2026-11-17 — Program presentations: ten public pages and PDF decks (#6966 to #6975)

Ten board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-16 from the briefs under #6965, each as a page plus its boards. The Spin-Out Lab pilot defines the program presentation kit, the admin entry points (PGS07) and the public Programs index (PGS08); the nine others reuse it:
- **`Program Spin-Out Lab Presentation Page.dc.html`**, **`Program Spin-Out Lab Presentation · Boards.dc.html`** (#6966, D6966).
- **`Program AI-native Venture Presentation Page.dc.html`**, **`Program AI-native Venture Presentation · Boards.dc.html`** (#6967, D6967).
- **`Program Mentor Cohort Access Presentation Page.dc.html`**, **`Program Mentor Cohort Access Presentation · Boards.dc.html`** (#6968, D6968).
- **`Program Investor Cohort Access Presentation Page.dc.html`**, **`Program Investor Cohort Access Presentation · Boards.dc.html`** (#6969, D6969).
- **`Program Referral Partners Presentation Page.dc.html`**, **`Program Referral Partners Presentation · Boards.dc.html`** (#6970, D6970).
- **`Program Refer and Earn Presentation Page.dc.html`**, **`Program Refer and Earn Presentation · Boards.dc.html`** (#6971, D6971).
- **`Program Perks Presentation Page.dc.html`**, **`Program Perks Presentation · Boards.dc.html`** (#6972, D6972).
- **`Program Learning Presentation Page.dc.html`**, **`Program Learning Presentation · Boards.dc.html`** (#6973, D6973).
- **`Program Product Testing Presentation Page.dc.html`**, **`Program Product Testing Presentation · Boards.dc.html`** (#6974, D6974).
- **`Program Influencers Presentation Page.dc.html`**, **`Program Influencers Presentation · Boards.dc.html`** (#6975, D6975).

**One edit, named.** The pages drew the public site's artwork as `./site/<file>`; every such reference now points at `/site/<file>`, served from `frontend/public/site/`, where each file already exists. No other value was edited.

None is built yet: `/programs/*` and `frontend/public/program-briefs/` are new with #6966. Availability labels, dates and edition dates are drawn from what main records or bracketed; open owner questions are marked ⚑ in each decision.

## Landed 2026-11-17 — Wellness: the member home at /wellbeing and the public presentation (#7117, #7121)

Two board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-17 from the #7117 and #7121 briefs and the owner's Wellness direction of the same day, each as a page plus its boards:
- **`Wellness Member Home Page.dc.html`**, **`Wellness Member Home · Boards.dc.html`**: Wellness · Member Home, Reflections and Bookings, WLM00 to WLMH (D7117).
- **`Program Wellness Presentation Page.dc.html`**, **`Program Wellness Presentation · Boards.dc.html`**: Program · Wellness Presentation, PGW01 to PGW08, the eleventh in the #6965 series (D7121).

**One edit, named.** Both pages drew the owner's dawn image as `./site/wellness-dawn.webp`; it now points at `/axal-vc-future.png`, the same image already served from `frontend/public/`. The presentation's other `./site/` references now point at `/site/` (`frontend/public/site/`). No other value was edited.

None is built yet. Daily and monthly journals, recommendations and group sessions are drawn as planned (#7118, #7119, #7120). Every provider, session, date and price is sample content; the live provider roster is unverified. Open owner questions are marked ⚑ in each decision.
## Revised 2026-12-19 — HQ Formation Console: requests to partners (#10171)

The improved 2026-12-19 revision of `hq-formation-requests-to-partners/` (HQI-15 to HQI-19), landed by #10553 and approved by the owner on 2026-12-19 in S01's session. It keeps the folder, board ids and the owner's answers in D6721-p1; only the drawing changed (D6721-p2).

Not built. Names, figures and dates are sample content.

## Landed 2026-11-16 — Network: Organizations, Relationships and Introductions (#7051–#7066)

Fourteen board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-16 from the Network briefs, each as a page plus its boards. They extend the approved Network workspace (`network-workspace/`, #4799) and the investor addendum (`Network v2 Investor Page.dc.html`, #6256), and keep their shell, four links, Person Sheet and state words. Section labels carry the NW board ids the briefs ask for; frame keys carry each canvas's prefix.

Organizations:
- **`Network Organizations Founder Page.dc.html`**, **`Network Organizations Founder · Boards.dc.html`**: 20 frames, keys NOF01 to NOFH (D7051).
- **`Network Organizations Partner Page.dc.html`**, **`Network Organizations Partner · Boards.dc.html`**: 25 frames, keys NOP1 to NOPH (D7052).
- **`Network Organizations Advisor Page.dc.html`**, **`Network Organizations Advisor · Boards.dc.html`**: 20 frames, keys NOA4 to NOAH (D7053).
- **`Network Organizations Investor Page.dc.html`**, **`Network Organizations Investor · Boards.dc.html`**: 17 frames, keys NOI4 to NOIH (D7054).

Relationships (#7050):
- **`Network Relationships Investor and Partner Page.dc.html`**, **`Network Relationships Investor and Partner · Boards.dc.html`**: 34 frames, keys NRI1 to NRIH (D7056).
- **`Network Relationships HQ and Advisor Page.dc.html`**, **`Network Relationships HQ and Advisor · Boards.dc.html`**: 27 frames, keys NRH11_1 to NRHH (D7057).
- **`Network Relationships Founder Add Person Page.dc.html`**, **`Network Relationships Founder Add Person · Boards.dc.html`**: 20 frames, keys NRF01 to NRFH (D7058).
- **`Network Relationships Founder Follow-ups Page.dc.html`**, **`Network Relationships Founder Follow-ups · Boards.dc.html`**: 25 frames, keys NRU01 to NRUH (D7059).
- **`Network Relationships Team Warm Paths Page.dc.html`**, **`Network Relationships Team Warm Paths · Boards.dc.html`**: 19 frames, keys NRT01 to NRTH (D7060).
- **`Network Relationships Startup Leads Page.dc.html`**, **`Network Relationships Startup Leads · Boards.dc.html`**: 22 frames, keys NRL1 to NRLH (D7061).

Introductions (#7062):
- **`Network Introductions Workspace and Inbox Page.dc.html`**, **`Network Introductions Workspace and Inbox · Boards.dc.html`**: 22 frames, keys NID01 to NIDH (D7063).
- **`Network Introductions Curated Match Consent Page.dc.html`**, **`Network Introductions Curated Match Consent · Boards.dc.html`**: 19 frames, keys NIC01 to NICH (D7064).
- **`Network Introductions Quarterly Ask Page.dc.html`**, **`Network Introductions Quarterly Ask · Boards.dc.html`**: 26 frames, keys NIQ01 to NIQH (D7065).
- **`Network Introductions Teammate Decision Page.dc.html`**, **`Network Introductions Teammate Decision · Boards.dc.html`**: 29 frames, keys NIT01 to NITH (D7066).

None is built yet. People, companies, credits and dates are sample content. Owner questions on each issue are drawn as option A and marked ⚑; each decision lists what is frontend-only, what needs backend work and what waits on the owner.
## Revised 2026-12-19 — Key-result editor, study reviewers and Network access (#8776, #7703, #10158)

The improved 2026-12-19 revisions of three canvases landed on 2026-12-13, approved by the owner on 2026-12-19 in S01's session. Each keeps its folder, board ids and recorded owner answers; only the drawing changed (shells, wrapped figures, frame heights, dark boards).

- **`build-roadmap-shortcut-key-results/`**: BLR09 to BLR09F (D8776-p5).
- **`research-market-study-reviewers/`**: RST-26 to RST-27H (D7703-p5).
- **`network-access/`**: NIE23 to NIE33 (D10158-p1).

None is built yet. Names, figures and dates are sample content.

## Landed 2026-11-29 — Agent capacity: the Team engine card, requests for an agent, and HQ's team capacity ceilings (#7078)

**Approved by the owner on 2026-11-29** (recorded on #7078, with the renumbering and option A for the ◇ values, #9454). Drawn on 2026-11-29 by slot S07 from the design prompt on #7078 (comment of 2026-11-27), continuing the landed `Agent Engine` (D1531, TM10 to TM19) and `HQ AI Agents` (D4137, SA0 to SA24) canvases with their shells, tokens and components copied verbatim. Two pairs, each a page plus its boards:

- **`Agent Engine Capacity Page.dc.html`**, **`Agent Engine Capacity · Boards.dc.html`**: TM20 to TM30, Team › Settings (the TM19a engine card grown: capacity, sub-agents, backlog stop, daily limit, the live line, what it can cost) and Team › People and agents (requests for an agent, Approve and Decline), D7078.
- **`HQ AI Agents Team Capacity Page.dc.html`**, **`HQ AI Agents Team Capacity · Boards.dc.html`**: SA38 to SA43, Operations › Policies › Team capacity, D4137-p7. The prompt numbered these SA25 to SA30; open PR #8928 already uses SA25 to SA37.

Violet dashed ◇ tags mark values the platform does not record yet (runs now, why the next task is not starting, what live runs have reserved, the per-run ceiling as a team sees it, a request's plan title, teams at the HQ ceiling); the build hides them until the Worker reads them. Every person, agent, team and figure is bracketed sample content. None is built yet.

## Landed 2026-12-15 — Public site, Grow From X and Distribution canvases (#6977, #6978, #6980, #6981, #8816, #6105)

Redrawn on 2026-12-15 from the updated Claude Design prompts S26 posted on each brief on 2026-12-13, and approved by the owner the same day in S01's session. Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and a note.

- **`public-site-home/`**: HP-01 (`Main.dc.html`) with `HP-02` to `HP-09`. The homepage, header, mobile menu and footer (#6977, D6977). The other public-site canvases take their header and footer from here.
- **`public-site-audiences/`**: AXW-01 (`Main.dc.html`) with `AXW-02` to `AXW-11`. The five audience pages and the investor versus LP entry (#6978, D6978).
- **`public-site-platform/`**: SITE-01 (`Main.dc.html`) with `SITE-02` to `SITE-08` and `SITE-03B`. The Platform page, Eadwyn's first screens and Request a walkthrough (#6980, D6980).
- **`public-site-network-lists/`**: WS-01 (`Main.dc.html`) with `WS-02` to `WS-09`. The Network hub, directory, circles, jobs and articles, with their empty states (#6981, D6981).
- **`grow-v2-from-x/`**: X1·A (`Main.dc.html`) with `X1-B` to `X5`. A reconstruction of the lost X1–X5 export for Grow's From X (#8816, D8816).
- **`grow-v2-distribution/`**: DS1 (`Main.dc.html`) with `DS2` to `DS13` on the DS page and the MK gap boards (`MK1` to `MK16`) on the MK page. A reconstruction of Grow's Distribution canvas (#6105, D6105).

The images are artifact uploads (`/_blob/…`) copied from `frontend/public/`; no repo file resolves those links, and the build uses the files in `frontend/public/`. None is built yet. Names, figures and dates are sample content.

## Landed 2026-12-03 — Public Site: Firm, Team and Contact (#6982)

**Approved by the owner on 2026-12-03** as drawn (option A), recorded on #6982. Drawn on 2026-11-16 from the #6982 brief; it supersedes the FIRM and CONTACT views of "Axal VC Website" (D677, D680) and reuses the homepage canvas's site kit (#6977). One pair:

- **`Public Site Firm Team and Contact Page.dc.html`**, **`Public Site Firm Team and Contact · Boards.dc.html`**: WEB-01 to WEB-09, Firm, Team, Contact per topic, the newsletter cadence line and the no-link confirm and preferences pages with "Email me a fresh link" (D6982).

◇ marks what the platform does not serve yet (a public sample issue of the Brief); the build hides it. People, entries and references are bracketed sample content. None is built yet.

## Landed 2026-12-19 — Roadmap canvases, batch 4 of 5 (#10644, #10645, #10646, #10647, #10648, #10649, #10650, #10651, #10652, #10653)

Ten canvases drawn from the roadmap issues' Claude Design prompts between 2026-12-14 and 2026-12-19, improved and independently reviewed, and approved by the owner on 2026-12-19 in S01's session ("Approve all canvases"). Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and notes. Each decision file lists the canvas's open owner questions, drawn as option A.

- **`grow-partner-pilot/`**: PPD-01 (`Main.dc.html`) with `PPD-02` to `PPD-08` and dark `PPD-D1` to `PPD-D7`. A partner prospect in Grow › Partnerships becomes a scoped pilot, the partner gets a limited Delivery view, and the founder compares accepted work against direct delivery before a day-30 continue, change or stop decision (#10644, D10644).
- **`event-decision-follow-up/`**: EVD-01 (`Main.dc.html`) with `EVD-02` to `EVD-24`. A private Attend, Host or Decline brief at `/my/events`, field notes that are private by default, a follow-up queue that needs a purpose and a permitted use, and a 30-day review, at desktop and phone in light and dark. It extends `My Events` (#10645, D10645).
- **`perk-eligibility-value/`**: PEV-01 (`Main.dc.html`) with `PEV02` to `PEV09`, `PEV11`, the phone flow `PEV10` and `PEV10D`, and the dark boards `PEV01D` to `PEV09D`. It extends `/perks` and the Perk queue with an eligibility checklist, dated terms, activation steps, usage confirmation, a correction request, the expiring source sheet and a four-week synthetic pilot, and it keeps nominal credits, eligible amount, verified use and avoided expense as four separate figures (#10646, D10646).
- **`raise-round-revision/`**: RRV-01 (`Main.dc.html`) with `RRV02` to `RRV09`, `RRVP1` to `RRVP6` and their dark twins (`RRV01D` to `RRV07D`, `RRVP1D` to `RRVP6D`). It adds a versioned round review to the Raise war-room and cap-table scenarios: funding goal, cash bridge, ownership before and after, readiness gaps with owners, money by dated state, a partly specified instrument, returning to an earlier revision, and the issued investor view that stays until a reviewer accepts a new one (#10647, D10647).
- **`raise-view-as-investor/`**: IVP-01 (`Main.dc.html`) with `IVP-02` to `IVP-07`, `IVP-08` (IVP-08a), `IVP-08b`, `IVP-08c` and `IVP-09`. View as investor on the Pitch deck's Review tab: two audiences compared, the room as one investor sees it, a proof request for one chart with its scoped approval and stale link, and the export limits panel, at 1440 and 390 in light and dark (#10648, D10648).
- **`compliance-evidence-qualification/`**: CEQ-01 (`Main.dc.html`) with `CEQ02` to `CEQ08` and the dark twins `CEQ01D` to `CEQ07D`. Founder Compliance & Filings at `/raise/legal-engine/compliance` with a dated next obligation, the mark-ready sheet and what each document establishes, plus the HQ reviewer's entity and authority timeline, seven-part qualification, version compare and decision history (#10649, D10649).
- **`diligence-decision-versions/`**: CDV-01 (`Main.dc.html`) with `CDV-02` to `CDV-07c`, their dark twins `CDV-01d` to `CDV-07cd`, the phone boards `CDV-08`/`CDV-08d`, the states `CDV-09`/`CDV-09d` and `CDV-10`. It draws one diligence case carried into a versioned committee decision (review v2 keeps v1, its ballots and minutes), a non-voter's masked view, and a closing checklist reconciled against the approved terms (#10650, D10650).
- **`deal-performance-claims/`**: PCR-01 (`Main.dc.html`) with `PCR-02` to `PCR-11`. A Performance claims panel in the deal page's Evidence & documents tab, extending the Administrator Deal Preparation boards ADPW-27 to ADPW-29: claim versus source, affected placements, held and blocked claims, the audience preview and release history (#10651, D10651).
- **`grow-board-pack/`**: BPK0 (`Main.dc.html`) with `BPK1` to `BPK19` and the dark boards `BPK1d` to `BPK10d` and `BPK13d` to `BPK19d`. It draws a founder's board pack in the report builder: one period and one currency, a KPI source drawer, a recipient preview with a withheld section, and a corrected version 2. It also draws a restricted reviewer's coverage view of granted holdings before and after a revoke. It extends `Reporting` (#10652, D10652).
- **`fund-period-close/`**: the GP close checklist FPC-01 (`Main.dc.html`) with the cash and holdings reconciliation FPC-02, the missing-price sheet with its exception owner FPC-03, the corrected-period comparison FPC-04, the LP statement preview FPC-05, states FPC-06, the 390 flow FPC-07 and FPC-08f, dark FPC-08a to FPC-08e, and accessibility and data contracts FPC-09. It draws a provisional Q3 2026 close where each missing price, unknown reserve, unmatched receipt, custody difference or unapproved waterfall rule holds its figure with a named owner, a late correction kept beside the as-issued period, and an LP who sees only its own allocation (#10653, D10653).

## Landed 2026-12-15 — HQ Formation Console: requests to partners (#10171)

**Approved by the owner on 2026-12-15** in S01's session. Drawn the same day from S14's Claude Design prompt on #10171, with both owner questions drawn as option A. It continues `HQ Formation Console` (D6721, HQI-01 to HQI-14) with its HQ admin shell, case header and step-up. One small project in its own folder:

- **`hq-formation-requests-to-partners/`**: HQI-15 (`Main.dc.html`) with `HQI-16`, `HQI-16B`, `HQI-17`, `HQI-18` and `HQI-19`. The Requests to partners section on the HQ case page: preview the exact text and send each deletion or return request once, behind step-up (D6721-p1). `canvas.json` holds the board titles and a note.

None is built yet. Firms, cases and dates are sample content; ◇ marks backend work, and no legal wording is drawn.
## Landed 2026-12-19 — Roadmap canvases, batch 3 of 5 (#10634, #10635, #10636, #10637, #10638, #10639, #10640, #10641, #10642, #10643)

Ten canvases drawn from the roadmap issues' Claude Design prompts between 2026-12-14 and 2026-12-19, improved and independently reviewed, and approved by the owner on 2026-12-19 in S01's session ("Approve all canvases"). Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and notes. Each decision file lists the canvas's open owner questions, drawn as option A.

- **`diligence-case-specialists/`**: DDL30 (`Main.dc.html`) with `DDL31` to `DDL38` and the dark copies `DDL30D` to `DDL36D`. The Eadwyn plan preview on `/due-diligence/:uid` that offers one agent or a lead with read-only specialists, the checker's disagreement and abstention, an incomplete branch, the reviewer's final review, and the HQ trial that compares the two arms before a person keeps or changes the single-agent default; it extends `Eadwyn on a Diligence Case` (#10634, D10634).
- **`validate-hypothesis-decision/`**: HVD-01 (`Main.dc.html`) with `HVD-02` to `HVD-11` and the dark copies `HVD-01D` to `HVD-07D` and `HVD-11D`. It takes a hypothesis saved before results, with its permitted excerpts, survey versions and AI draft themes kept apart, to one recorded Proceed, Pivot or Stop decision that opens at most one roadmap item, across /validate, /validate/verdict and Grow Feedback (#10635, D10635).
- **`build-weekly-review/`**: BWR-01 (`Main.dc.html`) with `BWR-02` to `BWR-12`. The founder's weekly review across `/build/this-week`, `/build/board` and `/build/kpi`. It draws separate capacity kinds, a Move to… alternative to dragging, milestones traced to evidence, and a technology review drawer (#10636, D10636).
- **`grow-gap-to-role-onboarding/`**: HG01 (`Main.dc.html`) with `HG02` to `HG10` and the dark twins `HG01D` to `HG06D` and `HG08D`. It draws a gap on Grow › Talent becoming a role request, a consented skills comparison with a person's decision, one invitation from two approvals, a private applicant view and onboarding with a permission review on `/build/team` (#10637, D10637).
- **`spin-out-lab-pilot/`**: SLP-01 (`Main.dc.html`) with `SLP02` to `SLP15` and the dark copies `D01` to `D08` and `D10` to `D15`. It draws the 30-day Spin-Out Lab pilot: the founder's four-stage calendar and their own decision, mentor input on `/cohorts/this-week` and `/cohorts/outcomes`, a sponsor review limited to agreed milestones, and the HQ participant view with a late decision that has an owner and a team that stops after discovery (#10638, D10638).
- **`raise-runway-forecast/`**: RWR-01 (`Main.dc.html`) with `RWR-02` to `RWR-08`, the dark `RWR-01D` to `RWR-07D`, and the phone `RWR-P1` to `RWR-P6` with `RWR-P1D` to `RWR-P6D`. It draws the Use of funds Runway forecast and Scenarios compared pages: a three-period cash bridge to unrestricted operating cash, a dated source drawer, monthly commitments by entity and currency, a scenario difference table, and choosing the revision a board pack uses without changing the books (#10639, D10639).
- **`grow-customer-opportunities/`**: COR-01 (`Main.dc.html`) with `COR-02` to `COR-22`. A customer opportunity on `/grow/customers` and `/pipeline/leads`, with next action, scope, deliverables, collection and renewal as five separate dated states, the hand-off to `/delivery/deliverables`, a disputed acceptance with service recovery, and dark, phone 390, states, access and accessibility boards (#10640, D10640).
- **`network-shortlist-introductions/`**: NWI-01 (`Main.dc.html`) with `NWI-02` to `NWI-09`. A founder turns one accepted shortlist entry into a consent-based introduction, with requester, introducer and recipient views on Network › Introductions, every outcome, phone 390 and dark (#10641, D10641).
- **`grow-launch-claims/`**: GLC-01 (`Main.dc.html`) with `GLC-02` to `GLC-09`. The `/grow/launch` campaign editor, where each claim is approved as exact wording, asset version and audience against its evidence, with placement previews, the claim lifecycle, withdrawal of one fact and its separate external corrections, states, the 390 flow and dark (#10642, D10642).
- **`grow-acquisition-experiments/`**: AQX-01 (`Main.dc.html`) with `AQX-02` to `AQX-20`. An Experiments tab on `/grow/reporting`: a locked experiment brief, a channel comparison that keeps acquisition aggregates apart from identified customer outcomes, missing attribution and spend sensitivity, and a continue, revise or stop decision with dated aggregates to reproduce it, in light, dark and phone 390 (#10643, D10643).

## Landed 2026-12-13 — Key-result editor, study reviewers and Network access (#8776, #7703, #10158)

Three canvases drawn on 2026-12-13 from S01's Claude Design prompts and approved by the owner the same day. Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and a note.

- **`build-roadmap-shortcut-key-results/`**: BLR09 (`Main.dc.html`) with `BLR09B` to `BLR09F`. The key-result editor on By quarter, which extends `Build Roadmap Shortcut` (#8776, D8776-p4).
- **`research-market-study-reviewers/`**: RST-26 (`Main.dc.html`) with `RST-26B` to `RST-26F` and `RST-27` to `RST-27H`. They are the reviewer boards that `Research Markets Market Study Models and Report` held for the owner (#7703, D7703-p4). The note lists the changes still to make to that canvas's RST-29 to RST-35.
- **`network-access/`**: NIE23 (`Main.dc.html`) with `NIE24` to `NIE33`. `/hq/network/access`, which extends `Network External Introduction Requests` (#10158, D10158).

None is built yet. Names, figures and dates are sample content; ◇ marks backend work, and owner questions are drawn as their answered option A.
## Landed 2026-12-19 — Roadmap canvases, batch 2 of 5 (#10624, #10625, #10626, #10627, #10628, #10629, #10630, #10631, #10632, #10633)

Ten canvases drawn from the roadmap issues' Claude Design prompts between 2026-12-14 and 2026-12-19, improved and independently reviewed, and approved by the owner on 2026-12-19 in S01's session ("Approve all canvases"). Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and notes. Each decision file lists the canvas's open owner questions, drawn as option A.

- **`capital-match-eligibility/`**: MEL-01 (`Main.dc.html`) with `MEL-02` to `MEL-10`. Eligibility by route on Raise › Capital relationships › Match: each route checked against a dated rule and sorted into five classes, plus the most useful missing fact, the no-fit and conflicting-source paths, and the exact shortlist and cost before any paid ranking (#10624, D10624).
- **`research-fund-timeline/`**: RFT-01 (`Main.dc.html`) with `RFT-02` to `RFT-08`. A Timeline tab on `/research/funds/:uid` that keeps targets, closes, reported commitments, linked vehicles and private receipts apart, with the "why these totals cannot be combined" sheet and a Super Admin history page. It extends `Research Funds Fund Profile and Comparison` (#10625, D10625).
- **`research-market-estimates/`**: RMC-01 (`Main.dc.html`) with `RMC-02` to `RMC-09`. The calculation sheet on `/research/markets/:uid` with dated assumptions, scenarios that keep the original, and the comparison drawer on `/research/benchmarking/:uid` that never pools excluded peers, which extends `Research Markets Market Study Models and Report` (#10626, D10626).
- **`research-companies-thesis-row-coverage/`**: RTF-01 (`Main.dc.html`) with `RTF-02` to `RTF-09`. Two comparable variants of the thesis row on `/research/companies` for the 24-case discovery study: the control with the fit figure only, and one that adds "1 of 4 criteria recorded", field dates, an evidence drawer and a next question (#10627, D10627).
- **`data-export-preview/`**: DXM-01 (`Main.dc.html`) with `DXM-02` to `DXM-10`. One reusable Export preview for the cap table, the Financials forecast and Network: scope, column meanings, what is left out, where the file can go and the no-re-import note, with the access re-check, stale, retry and done states at 1440 and 390 in light and dark (#10628, D10628).
- **`role-onboarding-studio-resume/`**: ROS-01 (`Main.dc.html`) with `ROS-02` to `ROS-11`. Founder Studio resume, the resumed founder brief, the investor LP-or-fund-manager choice and the partner and advisor routes to a first delivery, each check explained separately, with states, phone 390, dark and accessibility boards (#10629, D10629).
- **`team-reassignment-handoff/`**: TM31 (`Main.dc.html`) with `TM32` to `TM42`. The roster impact sheet, the recipient's accept-or-decline handoff in Eadwyn Teams and the resume-each-task view, which extend the Agent Engine canvases on Company settings › Team (#10630, D10630).
- **`eadwyn-who-can-act/`**: EID-01 (`Main.dc.html`) with `EID-02` to `EID-10`. The AI disclosure and Who can act panel in the `/studio` Eadwyn chat and its Teams room, with review, confirmation and correction cards and their result states, which extends `Eadwyn Rail Shell` and `Studio Home Founder Eadwyn Workspace` (#10631, D10631).
- **`founder-investor-shortlist/`**: TRR-01 (`Main.dc.html`) with `TRR-02` to `TRR-19`. The founder path from a saved mandate on the Team task through Research Funds candidates and Raise Match correction to an accepted shortlist version, with the reviewer view, states, the Eadwyn entry, phone 390 and dark copies (#10632, D10632).
- **`notifications-review-decisions/`**: NRD-01 (`Main.dc.html`) with `NRD-02` to `NRD-07` and `NRD-06-D1` to `NRD-06-D3`. A reviewer's inbox grouped by venture and urgency, the case diff with Decide, Return and Reassign, and delivered, read, decided and effect shown as separate records, at 1440 and on a 390 phone, in light and dark. It extends the landed Notifications canvas (#10633, D10633).

## Landed 2026-12-13 — Public Site: Spin-Out Lab (#6979)

**Approved by the owner on 2026-12-08** as drawn (option A on both open questions), recorded on #6979. Drawn on 2026-11-16 from the #6979 brief. It revises the signed-out Spin-Out Lab views (D38, D305, D385) and reuses the homepage canvas's site kit (#6977). One pair:

- **`Public Site Spin-Out Lab Page.dc.html`**, **`Public Site Spin-Out Lab · Boards.dc.html`**: WB-01 to WB-09. They cover the signed-out `/spinout-lab` at 1440, 768 and 390; the cohort card and graduates in every state; the application handoff strip on `/register` and `/spinout-lab/apply`; the programme card on `/events` and `/resources`; contrast and focus; and the handoff (D6979).

The single ◇, the stored starting point, is on main (#6989). Cohort values, tool counts and graduates are bracketed sample content. None is built yet.

## Landed 2026-12-19 — Roadmap canvases, batch 5 of 5 (#10654, #10655, #10656, #10657, #10658, #10659, #10660, #10662, #10663, #10664)

Ten canvases drawn from the roadmap issues' Claude Design prompts between 2026-12-14 and 2026-12-19, improved and independently reviewed, and approved by the owner on 2026-12-19 in S01's session ("Approve all canvases"). Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and notes. Each decision file lists the canvas's open owner questions, drawn as option A.

- **`offers-paid-service-qualification/`**: QV-01 (`Main.dc.html`) with `QV-02` to `QV-07`, their dark twins `QV-01d` to `QV-07d`, the phone boards `QV-10` to `QV-16` and `QV-10d` to `QV-16d`, the states `QV-20` and `QV-20d`, and the handoff `QV-30`. A versioned buyer-value against full-cost comparison on `/offers/testing`, with a buyer preview, a decision, the no-recommendation state, and a commercial record on `/delivery/deliverables` (#10654, D10654).
- **`venture-allocation/`**: VXA-01 (`Main.dc.html`) with `VXA-02` to `VXA-26`, `VXA-15a` and `VXA-20a`. An Allocation tab on AI-native Venture and a Venture allocations lane in Approvals that weigh three proposals against people-hours, AI budget and cash, compare sponsor-sprint staffing, and preview a pause that keeps evidence (#10655, D10655).
- **`billing-access-explainer/`**: EAX-01 (`Main.dc.html`) with `EAX02` to `EAX09`, `EAX11` to `EAX16`, `EAX21` to `EAX25` and `EAX31` to `EAX35`. It draws "Why I have access" beside Market Intel's founder lens and "Where this charge came from" in Account › Billing and orders as dated timelines, with two overlapping sources, an ending licence, a usage hold, a partial refund, a masked payer and a support request that carries a safe reference only, at 1440 and 390 in light and dark (#10656, D10656).
- **`portfolio-review-decisions/`**: PRD-01 (`Main.dc.html`) with `PRD-02` to `PRD-10` and the dark twins `PRD-01D` to `PRD-09D`. It draws an investor's review queue on Portfolio Overview, a consented advisor handoff with the advisor's scoped brief, an outcome comparison, a dated decision memo with a human review step, a partial exit and a closure with unresolved obligations (#10657, D10657).
- **`learning-evidence-revision/`**: RVD-00 (`Main.dc.html`) with `RvdL1` to `RvdL3`, `RvdA1`, `RvdA2`, their dark and 390 variants, `RvdStates`, `RvdA11y` and `RvdHandoff` (RVD-01 to RVD-23). It draws a learner revising a fictional case after one piece of evidence is corrected, two sealed assessor ratings and one adjudicated score, with completion, mastery and delayed transfer kept apart. It extends `Learning Exercise Workspace` and the Learners tab of `/admin/programs/learning` (#10658, D10658).
- **`learning-evidence-sharing/`**: LEV-00 (`Main.dc.html`) with `LEV01` to `LEV12` (learner flow and recipient view at 1440), their `-dark` twins, `LEV21` to `LEV32` (390, light and dark) and `LEV40` to `LEV42` (states, focus order, data contracts). An Evidence tab in My learning where a learner shares one narrow statement about one assessment by an expiring, revocable link, and the minimal recipient view (valid, amended, withdrawn, expired, refused), which extends `Learning Personal Learning` (#10659, D10659).
- **`edition-correction-propagation/`**: PCE-01 (`Main.dc.html`) with `PCE02` to `PCE05`, the dark copies `PCE01D` to `PCE05D`, the phone flow `PCE06` and `PCE06D`, and `PCE07` to `PCE09`. One correction in HQ › Content › Publications traced across the Kids, Beginner and Expert editions, with passage comparison, release checks, the answer-key lane, an editorial hold, a printable learner preview and the reader's corrected-edition notice (#10660, D10660).
- **`unresolved-operations/`**: URC-01 (`Main.dc.html`) with `URC-02` to `URC-09` and `URC-11` to `URC-23` (no URC-10). The Super Admin console in HQ › Platform for operations whose outcome is unknown: an age and reason queue, a redacted case sequence with a receipt comparison, request evidence, record verified outcome, escalate, stale-revision conflict recovery and the member's own safe status, at 1440 and 390 in light and dark, with no resend anywhere (#10662, D10662).
- **`platform-operation-outcomes/`**: OM-00 (`Main.dc.html`) with `OM01` to `OM10`, `OM01R`, their dark twins, and the 390 flow `P01` to `P08` (light and dark). An Operation outcomes card on the HQ Platform overview, `/admin/platform`, with packet assembly, release publish and withdrawal sheets, telemetry unavailable, incident recovery and the 30-day observation plan. It extends Platform v2 and Capacity and Incidents (#10663, D10663).
- **`agent-cost-reconciliation/`**: IRC-01 (`Main.dc.html`) with `IRC-02` to `IRC-08`, the 390 boards `IRC-P1` to `IRC-P5` and a `-dark` board for each. A third Spend view on `/hq/ai-agents/operations/spend` that keeps provider spend, customer charges, review time and the reconciliation difference apart, with the breakdown, missing rate, cost of retries and cohort compare (#10664, D10664).

None is built yet. Names, figures and dates are sample content; ◇ marks backend work not on main.

## Landed 2026-12-19 — Roadmap canvases, batch 1 of 5 (#10092, #10465, #10474, #10481, #10613, #10614, #10615, #10618, #10622, #10623)

Ten canvases drawn from the roadmap issues' Claude Design prompts between 2026-12-14 and 2026-12-19, improved and independently reviewed, and approved by the owner on 2026-12-19 in S01's session ("Approve all canvases"). Each is a small project in its own folder: `Main.dc.html` is its first board, the other boards sit beside it, and `canvas.json` holds the board titles and notes. Each decision file lists the canvas's open owner questions, drawn as option A.

- **`licence-region-edit-retire/`**: RGE01 (`Main.dc.html`) with `RGE02` to `RGE15` and their dark twins (`…Dark.dc.html`). Edit and Retire on each row of the HQ › Licences named-regions picker, with the recorded author and date, the edit and retire sheets, the 409 conflict with Reapply or Discard, and the phone kept read-only; it extends L69 and L69B of `Licences and Contracts v2 Addendum Lifecycle and Exclusivity` (#10092, D10092-p1).
- **`ic-decision-versions/`**: ICV01 (`Main.dc.html`) with `ICV02` to `ICV07` and `ICP01` to `ICP06`, light and dark. The committee decision page at `/deals/commit/:uid` shows its versions: amending a decided decision needs a reason, closes the version with its votes and meeting, and opens a new one awaiting review. It extends `Deals v2 IC Decision Record` (#10465, D10465).
- **`pipeline-csv-import-amounts/`**: the index (`Main.dc.html`) with `CIX1` to `CIX11` and their dark boards `CIX1d` to `CIX11d`. The Capital relationships Pipeline CSV import dialog, which keeps the indicative cheque, the commitment and each row's currency apart and holds Import until an ambiguous Amount and duplicate columns are mapped. It is drawn at desktop 1440 and phone 390 with its states and keyboard order, and extends CRL5 of `Capital Relationships Page` (#10474, D10474).
- **`raise-match-rank-shortlist/`**: RKS-01 (`Main.dc.html`) with `RKS-02` to `RKS-15`. Match in Capital relationships with funds ticked across pages, a review sheet, the free count ("Ranks N funds: <scope>") beside the paid Rank by fit, a refused fund, the result repeating the same scope, and its states in light, dark and at 390 (#10481, D10481).
- **`research-report-decision-packet/`**: RST-36 (`Main.dc.html`) with `RST-37` to `RST-46`. The named reviewer's decision packet for a My Research report: compare two frozen versions, return one item with a reason and next owner, or accept. The boards also show the producer's correction loop beside the recipient preview, a receipt in Eadwyn's task detail, and the states, phone and dark versions. It continues the study reviewer boards RST-26 and RST-27 (#10613, D10613).
- **`research-source-corrections/`**: RSC-01 (`Main.dc.html`) with `RSC-02` to `RSC-08`. A founder opens a dated citation in Research › Ask or a saved report, sees the issued and corrected facts side by side, which conclusions changed and a withheld-passage receipt, and a reviewer gets an impact list with pending and confirmed removals (#10614, D10614).
- **`hq-analytics-accepted-work/`**: HQA-01 (`Main.dc.html`) with `HQA-02` to `HQA-11`. An Accepted work tab on HQ Analytics (`/admin/analytics`, H15) that compares two founder cohorts by accepted packets, windows and denominators, and keeps the review queue, returning accounts and institutional purchase decisions apart (#10615, D10615).
- **`support-case-access/`**: SE13 (`Main.dc.html`) with `SE14` to `SE21` and `SE20b` to `SE20d`. Time-limited support access on one case, on `/admin/hq-support` and `/admin/security`: the requester's redacted case page, the approver's review and its review history, the access in progress, and how access ends, all at 1440 and 390 in light and dark (#10618, D10618).
- **`research-fund-field-review/`**: FND-I18 (`Main.dc.html`) with `FND-I19` to `FND-I22` (each with a `-dark` copy), `FND-I23`, `FND-I23B`, `FND-I24` and `FND-I25`. Field review in the Research Funds source import console, extending `Research Funds Source Import Console`: raw and parsed values, hold reasons and rights by destination, a one-column correction with impact preview, a restricted source with hidden raw values and withdrawal, and a partial batch with retry of held fields only (#10622, D10622).
- **`fund-identity-review/`**: IDR-01 (`Main.dc.html`) with `IDR-02` to `IDR-12`. The identity reviewer's side-by-side comparison of a manager, a fund vehicle and an organization on `/research/funds` and `/network/organizations`, with reversible verdicts, a preview, Undo, dated roles, suspended linking and the founder's view of reviewed relationships only (#10623, D10623).

## Landed 2026-12-24 — HQ Analytics: Follow-up answers (#10615)

- **`hq-analytics-follow-up-answers/`**: HQA-12 (`Main.dc.html`) with `HQA-13` to `HQA-18`. A Super Admin page under Analytics that records whether each founder account came back (yes, no or unknown), one account's answers, states, phone and dark, and the button that opens it from Accepted work. It extends HQA-01 to HQA-11 (#10615, D10615 part 4). Not built.

## Landed 2026-11-16 — Research v2: Companies, Markets and Funds (#7031–#7046)

Fifteen board sets from the owner's Claude Design canvas "Axal VC – platform design", drawn on 2026-11-16 from the Research briefs, each as a page plus its boards. They extend Research v2 (`Research v2 Page.dc.html`) and the Platform States vocabulary (D5129).

Companies (RS-13 to RS-18):
- **`Research Companies Analysis Setup and Results Page.dc.html`**, **`Research Companies Analysis Setup and Results · Boards.dc.html`**: RCA00 to RCA13, 25 frames (D7041).
- **`Research Companies Saved Analyses and Export Page.dc.html`**, **`Research Companies Saved Analyses and Export · Boards.dc.html`**: RCS01 to RCS10, 24 frames (D7042).
- **`Research Companies Comparisons Page.dc.html`**, **`Research Companies Comparisons · Boards.dc.html`**: RCC00 to RCC09, 24 frames (D7043).
- **`Research Companies Sign-in and Licence Access Page.dc.html`**, **`Research Companies Sign-in and Licence Access · Boards.dc.html`**: RCL00 to RCL17, 32 frames (D7044).
- **`Research Companies Directory Search Page.dc.html`**, **`Research Companies Directory Search · Boards.dc.html`**: RCD00 to RCD08, 24 frames (D7045).
- **`Research Companies Profiles Peers and Evidence Page.dc.html`**, **`Research Companies Profiles Peers and Evidence · Boards.dc.html`**: RCP01B to RCPH, 21 frames (D7046).

Markets:
- **`Research Markets Directory and Investor View Page.dc.html`**, **`Research Markets Directory and Investor View · Boards.dc.html`**: RMD00 to RMD14, 29 frames (D7036).
- **`Research Markets Listed Search and CSV Exports Page.dc.html`**, **`Research Markets Listed Search and CSV Exports · Boards.dc.html`**: RMLJ to RMLH, 20 frames (D7037).
- **`Research Markets Ranked Signals and Evidence Page.dc.html`**, **`Research Markets Ranked Signals and Evidence · Boards.dc.html`**: RMS01 to RMS08B, 18 frames (D7038).
- **`Research Markets Comparable Prices Page.dc.html`**, **`Research Markets Comparable Prices · Boards.dc.html`**: RMP00 to RMPH, 28 frames (D7039).

Funds (FND-D, FND-P, FND-S, FND-Q and FND-G on the canvas):
- **`Research Funds Directory and Discovery Page.dc.html`**, **`Research Funds Directory and Discovery · Boards.dc.html`**: RFD00 to RFD07, 22 frames (D7031).
- **`Research Funds Fund Profile and Comparison Page.dc.html`**, **`Research Funds Fund Profile and Comparison · Boards.dc.html`**: RFP00 to RFPH, 25 frames (D7032).
- **`Research Funds My Funds and Dossier Page.dc.html`**, **`Research Funds My Funds and Dossier · Boards.dc.html`**: RFM00 to RFM09, 26 frames (D7033).
- **`Research Funds Quarterly Reports Page.dc.html`**, **`Research Funds Quarterly Reports · Boards.dc.html`**: RFQ00 to RFQ11, 25 frames (D7034).
- **`Research Funds Google Sheets Sync Page.dc.html`**, **`Research Funds Google Sheets Sync · Boards.dc.html`**: RFG00 to RFG10, 26 frames (D7035).

The two sign-in canvases (D7044, D7031) load the production artwork from `frontend/public/auth/login-background.webp`, and D7044 also loads `frontend/public/site/ead-map.webp`, so no second copy is committed.

None is built yet. Companies, funds, markets, people and amounts are sample content; the Funds boards cite the committed fund lists only with their publisher and date. Owner questions on each issue are drawn as option A and marked ⚑; each decision lists what is frontend-only, what needs backend work and what waits on the owner.
