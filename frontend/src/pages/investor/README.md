# Investor workspaces

Dedicated canvas landing pages for the Investor / LP role, mirroring the
pattern in `../founder/`: a role-specific component owns the page instead of
the generic route wrapper once a canvas has graduated.

- `PortfolioSavedViews.jsx` manages private named filter and sort settings on Overview and Positions (PF-20 to PF-29, #6209).
- `StudioBackLink.jsx` (D8731, #8731) is "‹ Studio" on a phone, drawn first
  on a page a Studio card opened (the card link carries `FROM_STUDIO` from
  `investorHomeModel.js` as router state): Axal VC Fund and Pricing. At
  desktop, or reached any other way, it draws nothing.
- `FromMercury.jsx` (D840 part 4, #2349) is the "From Mercury" part of
  Deals · Commit and Closing, Fund · Calls, Accounting and Reporting, and
  Portfolio's member-facing bank-data boundary. Facts are shown;
  proposals have Accept and Dismiss, and nothing is written without Accept.
- `ProofOfFunds.jsx` (D752, #1891) is the investor's "Show Axal you can fund
  this": `useProofTargets`, `ProofDoor`, `ProofOfFundsSheet` and
  `SharedProofOfFunds`, drawn on the Deal Room, the LP workspace and My
  commitment for an investor on HQ only. It never draws a balance, and the
  account id lives in state only. `proofOfFundsModel.js` holds its words and
  rules, pure, and fills in the Worker's own consent and statement words.
- `FundTermsForm.jsx` (D6235, #6235) is Create a fund record on the Fund
  overview's no-fund state (FV1b, `POST /api/funds`) and Edit terms on the
  fund page (`PATCH /api/funds/:id`) for the general partner of record. Its
  rules and words are in `fundTermsModel.js`, pure, which reuses the admin
  console's parsers in `../admin/fundAdmin/fundsModel.js`.
- `PortfolioCompanyPage.jsx` (D1056, #2427) is the investor's page per
  portfolio company at `/portfolio/companies/:uid`, with Figures, Reports
  (`/reports`) and Terms (`/terms`). The header is the caller's own position
  (`GET /api/positions`), with the holding's route. D1061 (#2931) draws its
  blocks in `CompanyReports.jsx`: Figures as five small multiples from the
  frozen figures of the reports received, the Reports timeline with Read, Ask
  and Waive, Terms read only, the reader (640 wide) and the holding notes. Its
  address rules live in `../cycles/reportingModel.js`; the reporting words and
  sums in `portfolioReportsModel.js`, pure. D6224 (#6224): Figures offers
  "Download figures (CSV)", built in the browser from the same rows, with no
  read of its own.
- `WaterfallRail.jsx` (D6221, #6221) is the Exit Waterfall's rail
  (`../WaterfallPage.jsx`, `/portfolio/waterfall`): the Portfolio boards'
  `WorkerRail` in its `pf-rail` frame, with the page's note only.
- `PortfolioReports.jsx` (D1061, #2931) is RPT9 at the top of Portfolio ›
  Reports (`InvestorPortfolioUpdates.jsx`): four tiles and one row per company
  the investor signed into, from `GET /api/reporting/portfolio`, with filters
  and a sort. Lateness is amber, never red, and nothing ranks a company.
- `FundLocked.jsx` (D6233, #6233, FV2) is the one locked Fund surface:
  `/funds`, its four zones and `/funds/history` draw it below the
  Institutional tier, and `/funds/performance` for a member without the
  Investor licence. It lists the Fund bucket's own zones and offers Talk to
  Axal (the Contact form); its words and rules are in `fundLockedModel.js`,
  pure, and its styles in `fundLocked.css`.
- `InvestorWorkspacePage.jsx` is the shared investor workspace frame — it
  wraps a page with the investor chrome and, on the Deals route, renders
  `InvestorDealsWorkspace` inline rather than handing off to a separate page.
- `InvestorDealsWorkspace.jsx` is the deal-flow canvas rendered inside
  `InvestorWorkspacePage`, not routed directly.
- `InvestorStudioHome.jsx` is the investor's `/studio` home (canvas 69dc42f3,
  S2). Its stat rows and their states live in `investorStudioParts.jsx`,
  apart from the home so a Node test can render them. A source whose read
  failed draws one `Unreadable` line with a retry in place of its rows (D321).
- `InvestorThesisBand.jsx` (D1424, #3700, owner E) is the thesis band on
  Investor Home: `investor_profiles.thesis_text` from
  `GET /api/investor-profile/me`, with "Edit in Settings ›" to the My thesis
  card (`/account/security-privacy`), "No thesis set" when empty and
  "Your thesis could not be read · Try again" on a failed read.
  D6129 (#6129) adds the profile's own chips and a struck-through Excludes group.
- `investorHomeModel.js` (D6129, #6129) holds Investor Studio home v2's
  rules, pure, with `today` handed in: Needs you's rows and order, Funds per
  fund, Returns, Thesis fit's chips and Arrivals. Its modules are drawn by
  `../studio/tiles/investorHomeModules.jsx`.
- The seven Portfolio and Fund zone pages draw their header through
  `frontend/src/workspaces/ZoneHeader.jsx` inside a `ZonePrimaryScope` (D1424), so the zone's
  indigo primary (Chase all overdue, Log support, Add LP, New call) sits in the
  header beside the gated Ask. Value-add's Log support form carries D1595's Ask
  on "What happened".
- `InvestorFundLanding.jsx` owns `/funds` for the investor role (GP/admin
  keep the detailed `FundOpsWorkspace`); gated on the institutional tier via
  `fundUnlocked`.
- `InvestorFundCalls.jsx` is the Calls zone (`/funds/calls`, IF2): the fund's
  call ledger — numbered calls, each LP's line in whole cents with the rounding
  residual on one named line, receipts and the wire trail — with New call and
  Record receipt (D371, migration 312). Its arithmetic and labels live in
  `fundCallsModel.js` so a Node test can hold them. `/funds/capital-calls`
  redirects here.
- `managedFund.jsx` decides which fund a Fund-zone page operates: one the
  caller can run (`can_manage` on the fund list), chosen by `?fund=`, never
  the first row of a list that also carries funds they only invest in. The
  Calls, LPs and Reporting zones all use it.
- `InvestorPortfolioCanvas.jsx` is the investor branch rendered inside
  `PortfolioWorkspace.jsx`, the shared portfolio route both founder and
  investor land on. D5365 (#5365) keeps failed or partial reads visibly
  unavailable instead of rendering an empty or zero-valued book. The same
  decision formats update KPIs by their stored unit, formats alert dates for
  members, and removes internal roadmap copy from Portfolio screens.
- `InvestorNetworkWorkspace.jsx` owns `/network` for the investor role,
  parallel to `FounderNetworkDesk` in `../founder/` — same route, role-branched
  in `App.jsx` ahead of the founder ternary. D6259 (#6259) reads a tie's
  touch history and every reminder back on it: the touch panel lists the
  recorded touches, and the header's "Set reminders" opens a Reminders view.
- `InvestorResearchWorkspace.jsx` is the investor's `/research` overview.
  `/market-intel` rendered it too until D670 retired that page; the old URL now
  redirects to `/research`.
- The CSS files beside each component are route-scoped for the same reason as
  `../founder/`'s: dense canvas layouts should not leak into shared tools.
- `dealflow/` is D1236's Deal flow at the Deals root (`/deals`, `/deals/compare`),
  from the canvas "Deal flow" (#2423) — see its own README.
- `deals/` holds one file per Deals artboard (ID1–ID4), each a full
  composition — strip, instrument, note, AI band — rather than the single card
  `InvestorDealsWorkspace.jsx` draws for that zone. Its own README carries the
  registry and the rule for adding to it; a zone with no file there still falls
  through to the workspace, which serves the bucket root at `/deals` either
  way.
- `FundOverviewParts.jsx`, `FundQuarterChart.jsx` and `fundOverviewModel.js`
  (D6234, #6234) are the Fund overview's tiles, quarterly chart and pack gaps;
  `FundHistoryPage.jsx` is a fund's quarterly history at `/funds/history`.

`/network` and `/research` are role-branched on one route rather than
split into two — see the comment above each `<Route>` in `App.jsx` before
changing either branch; `frontend/test/founder_network_a6_contract.test.mjs`
and `frontend/test/founder_shell.test.mjs` both pin the founder side of these
same lines.

Shell migration status and the investor zone inventory live in
[`documentation/architecture/SHELL_MIGRATION.md`](../../../documentation/architecture/SHELL_MIGRATION.md).
Guard tests: `investor_shell.test.mjs`, `investor_shell_canvas.test.mjs`.

## IP1 · Positions — check the claim before you repeat it

`portfolio/positions` carried an `unbuilt` reason saying *"only the current mark
is stored; there is no history to open"*, and the page carried a card repeating
it: *"History remains read-only on this collection."* Both were false, and the
store had been contradicting them the whole time:

- `portfolio_marks` is a **history** table — one row per marking event with the
  `as_of_date` it speaks for, the `event` behind it, the `basis` it was arrived
  at on and free-text `source` provenance.
- `GET /positions/:projectUid` was **already returning that history**, under
  `canViewLpData`, to the same readers looking at the disabled button.

So the store existed, the read existed, and the reader was entitled. Only the
control was missing. `GET /positions/marks` adds no access and no store — it
answers the one question the per-project read cannot (what happened across the
whole book, in one call) without an N+1.

**The `basis` column is why the history matters.** It is
`round_price | secondary | gp_estimate | write_down | cost`, and the schema says
why: *a round-priced mark and a GP estimate must never look alike to an LP.* A
book showing only the latest FMV hides exactly that. A NULL basis renders as
unrecorded, never as the column's default — reporting it as a GP estimate would
invent the provenance the column exists to record.

**The follow-on reason had the modelling backwards.** It said follow-ons are
"recorded on the deal, not from the ledger". A follow-on **is** a ledger row —
`portfolio_positions.round_name`, one per round — and `POST /positions` creates
it. What is true is that the write is admin-only, so an investor's book does not
offer it. A permissions reason, not a modelling one.

Guard: `frontend/test/investor_portfolio_ip1.test.mjs`, 26 mutants. It checks
the SCHEMA and the EXISTING ROUTE rather than the corrected sentence, because a
sentence can be rewritten without any of those facts changing.

## IP2 · Updates — two rule sets, and the reason only described one

`portfolio/updates` marked its `Rules` chip unbuilt for want of an extraction
layer. That reason is true about extraction and beside the point about rules,
because two different rule sets are in play and only one of them is missing:

- **Collection rules are stored.** `portfolio_kpi_definitions` holds the KPI set
  companies are held to — the key, the name, the wording, the unit, the cadence,
  whether each is required and who it applies to — seeded firm-wide by migration
  168. `GET /positions/kpi-compliance` has returned the whole set as `kpi_set`
  on **every load of this page** since the page was written. Nothing rendered
  it.
- **Extraction rules are not.** Nothing stores how *"a team of ~12"* becomes a
  headcount, so there is no parse-review state, no ambiguity flag and no
  proposal queue. Those four stay absent and the strip keeps labelling them.

So the chip was dark over data already in hand while the sentence explaining why
described a different object. This is milder than IP1's — that reason denied a
store that existed *and* a read already serving it to the same reader; this one
named a real gap and generalised one word too far.

**`Rules` is a view, not a row predicate.** `This period` and `Overdue` narrow
the inbox; there is no way to narrow an inbox *by* a rule set, and a chip that
emptied it would read as "no update breaks a rule" — which is why the two dead
`return false` predicates were removed in the first place. So it swaps the body
for the rule set and leaves the strip alone.

**Three states, not two.** An unreadable compliance source (`null`) is not an
empty rule set (`[]`): the first says nothing about what companies owe, the
second says they owe nothing. **And the table is always a slice** — the route
filters `cadence = ?` and the page reads one cadence — so the panel says which
slice it is rather than presenting its rows as the whole of what is asked for.

**"Carried by" is not a compliance rate.** It counts the stored updates on the
page, each company's latest whatever period it speaks for. A key present with a
blank value is *not* carried: an asked-for figure that arrived empty is the gap
the column exists to show.

**Half the AI band is mounted.** The artboard drafts "parse N updates … arriving
as editable proposals". The flag-don't-guess half reads what arrived against
what was asked for and names the gaps; the proposal half has no store to land
in, and accepting a draft stamps the draft and writes nowhere else. So the label
promises a read, and the instruction refuses the one substitution that would
make it dangerous — turning a hedged phrase into a reported figure.

**Two ops reasons were rewritten.** `Edit rules` said "no reminder rules are
stored", which is true of an object this desk does not have; the set it *does*
have is stored firm-wide with no write path anywhere, so the reason now names
that. `Chase all overdue` said "nothing on this desk sends mail" — too broad by
one call: `notifyProjectFollowers` runs on create and on submit and `notify()`
does dispatch email. What is missing is anything addressed to the company that
stayed silent, which is the narrower reason that stays true if a chase is built.

Guard: `frontend/test/investor_portfolio_ip2.test.mjs`, 43 mutants. Like IP1's
it reads the schema, the seed and the existing route rather than the corrected
sentence.

## IP3 · Value-add — the one whose reasons were true, so it was built

`portfolio/value-add` said *"no support ledger exists to write to"*, *"there is
no support history to export"*, and *"a company is never counted as supported
from the position book alone"*. All three were checked the way IP1 and IP2's
were — read the schema, not the sentence — and **all three held**. Every table
joining an investor to a company records the investor **gaining access** to one,
never doing work for one: `investor_introductions` is an intro *requested*
against a paid quota (with a `status` written once and updated by nothing, and
used by `_investorProjectScope` to decide what an investor may *see*),
`intro_propositions` and `intro_credit_ledger` are the peer-matching engine, and
`engagements`/`engagement_hours` are a **partner's paid delivery**. The full
table and the reasoning are in `DECISIONS.md` D70 and migration 237's header.

So this page was not corrected, it was built: `portfolio_support_entries`,
`/api/portfolio-support`, and four chips that finally have something to filter.

**`promised` is the default state, and delivering is a write.** The artboard's
point is that *"an intro offered in June and never made is worse than one never
offered"*. Without `PATCH /portfolio-support/:uid` the column would freeze at
`promised` exactly as `investor_introductions`'s does — the defect that
disqualified that table in the first place. `withdrawn` is a real terminal state
so a promise can be retired honestly; both destinations are terminal and
re-opening one is a 409.

**Hours are nullable and NULL is never 0.** The tile reads "Not recorded" rather
than "0 h" when nothing was timed, the route returns `entries_without_hours`
beside the sum, and the blank form field is sent as *absent* rather than zero.

**The write is not admin-only, unlike every write in `positions.ts`.** A mark is
a governed valuation assertion; a support entry is a record of what a person
did, and an admin-only ledger stays empty. An investor may log against a company
already in their accessible book — same scope as the read — and nobody gains a
project they could not already see.

**`By company` is a view, not a predicate**, the same shape as IP2's `Rules`;
the ops row's `Per-company view` selects it, which is how the artboard draws it.
A company with no entry appears in that rollup rather than being omitted: it is
the row an LP report needs most and the one a ledger of activity naturally
drops.

Guards: `frontend/test/investor_portfolio_ip3.test.mjs` and
`cloudflare-worker/test/portfolio_support_scope.test.ts` — 56 mutants between
them, all caught. The worker one drives the access rules against real SQLite,
because the widened write gate is the riskiest part of the change.

The owner removed the AI side rail from `/spinout-lab/investor-workspace`
(2026-10-21). Its LP content, refresh control and access gates remain. The
zero-rail expectation is recorded in `NO_RAIL_ROUTES` for investors;
other Investor boards retain their existing rails.

`RoundCallIndex.jsx` (D6160, #6160) is the investor's round calls list at
`/round-calls`, drawn inside `../../workspaces/investor/InvestorDealsRoutes.jsx`'
shell (canvas DCA16, DCA17, DCA20, DCA21): each row names the company and
shows the investor's own response or "No response recorded", with Coming
soon, verification, empty and Unreadable states. Its words, filters and sort
live in `roundCallsModel.js`, pure. A founder's `?project_id` list stays in
`../founder/RoundCallPage.jsx`.
`introCreditModel.js` (D6262) uses the introduction service's spendable balance and counterpart answer, preserving unknown versus recorded zero and preventing acceptance against an unread balance.

- `settings/` holds the investor Firm Settings editor (#6287).
- `fund/` holds the Axal VC Fund workspace's section components and navigation (#6130).

- `FundPerformanceDetail.jsx` holds the GP-only read-only quarterly history and dated position marks on `/funds/performance` (D6253).
