# pages/admin — the admin console

Screens under `/admin/*`. The Admin Console is retired (D938, #2743): each of
its tools is its own component under `consoles/` (D648, see its README),
loading only its own data, and `ConsolePages.jsx` mounts each one at its own
address (#2375's route map) under the shared header, `../../ui/AdminPageHeader.jsx`.
`/admin` and every `/admin?tab=` forward before anything mounts
(`LegacyContractsRedirect.jsx`, one map: `ADMIN_TAB_MOVES`).
Everything here is gated to the `admin` role in `App.jsx`; the guard is on the
route, not in the component.

`AdminStudioHome.jsx` is the admin profile's `/studio` landing (rendered by
`Dashboard` when the active role is admin). Since D8728 it is
`StudioNeedsDecision.jsx` (Needs a decision — `StudioOverdueCard.jsx`, the
overdue approvals from the Inbox's own `age=past` read, modelled in
`studioOverdue.js` — then At a glance, four link tiles), then
`StudioSetup.jsx` (Eadwyn's interview as one resumable row, with
`StudioPosture.jsx`, the admin bank on record), then `AdminStudioOverview.jsx`:
one card per other Admin page. All of them read their figures and the one `UNAVAILABLE` sentinel
from `adminStudioOverview.js` (D246). The strip and the cards also read
`GET /api/admin/studio/glance` (D443, corrected by D447), which answers on both
tiers. Until that glance arrives the first paint says it is reading, and a
glance that is already in hand is not passed through the legacy props.
`AdminStudioHome.jsx` does not call that route yet. It is not an `/admin/*` route.

`HeldAccounts.jsx` is Admin › Accounts' Overview at `/admin/accounts`, and
`ConsolePages.jsx`'s `AllAccountsPage` is All accounts at `/admin/accounts/all`,
with one account's record at `/admin/accounts/all/:id` (D1299, #2377). The
addresses and the profile widgets are `accountsAddress.js`'s.
`deals/` is the private preparation queue, creation screen and revision editor (D5460). Its route module registers the admin role guard.
`security/` is the HQ-only Security reports inbox (D9820). Its Eadwyn rail lists the page's proposal without a composer.
`accounts/` is the account drawer's tabs and the in-page dialog every account
change opens (D1306, #3403) — see its own README.
`ArticlesQueuePage.jsx` is HQ › Content › Content queue (D1290, #2383): four
tabs at their own addresses and one address per article, all named in
`contentQueueModel.js`. Pipeline is the review queue; an article's address opens
its review as the shared Sheet over the full-width queue (D1317). Calendar is built
`contentQueueModel.js`. Pipeline is `contentQueue/` (D1295): the board and
list, the review drawer and its in-page dialogs. Calendar is built
(D1296, #3392) and Authors and Performance are D1297's, in `contentQueue/`
— see its README.

Roughly grouped by what they administer: accounts and roles, the Spin-Out Lab
cohort (applications, timing, journey preview, and `SpinoutModerationPage.jsx`
at `/admin/spinout-moderation`, which lists cases awaiting a decision apart
from sanctions in force, D448), content (articles, publications,
templates), the network (profiles, partners, referrals), and integrations
(Telegram, X). On `/admin/telegram`, `TelegramBotHealth.jsx` (words in
`telegramBotHealth.js`) shows Super Admins the Telegram Business interview
bot's health from `GET /api/admin/channels/telegram/webhook`, above the news
bot's tabs (D756).

The AI rail (D775, #2101). Every screen here that is a Super Admin board sits in
`RailFrame` with `WorkerRail`, as `contracts/ContractsDesk.jsx` does. Where a
plain admin also reaches the screen, the rail takes the viewer's tier.
`PublicationsFrame.jsx` is the one frame the three Publications routes share,
because they are one board. Which board each screen is, and the options it
offers, are listed in `frontend/src/lib/railOptions/superAdmin.js`.
A record view names its record as the rail's last crumb with
`useRecordCrumb.js` (D768's contract, as a hook).

`NetworkSourcesPage.jsx` is Admin › Network sources at `/admin/network-sources` (D9070, #9070; canvas D7679):
the shared Network directory's staged organizations, identity review and the organization-only apply, on the
`/api/network/directory/admin/*` routes, Super Admin only. Its words and the upload's in-browser check are
`networkSourcesModel.js`; no person record, contact column or personal profile link is uploaded or shown.
HQ › Content's roster panel holds its door.

`HeldZone.jsx` and `HeldAccounts.jsx` are the last landing of the Admin shell
on accounts HQ holds directly (canvas S20, D286): it embeds the console's Users
panel and links Exploring, Personas and Trash. Approvals (now
`approvals/AdminApprovals.jsx`, D1038, at `/admin/approvals`), Programs (now
`programs/ProgramsCatalogue.jsx`, D953), Community (now
`community/AdminCommunity.jsx`, D930) and Insights (now
`insights/AdminInsights.jsx`, D893) left `/admin/held/` when each was rebuilt
to its canvas. Since D555 the landing and Approvals read HQ's own figures from
the Studio glance through `heldFigures.jsx` (`useHeldGlance`, `Figure`,
`laneOf`): lane counts on Approvals and counts on the cards. Since D941
(#2746) the Accounts landing is at `/admin/accounts` (`AccountsAddress.jsx`
mounts it, and forwards a Super Admin to HQ › Team at `/admin/hq-team`;
`accountsAddress.js` holds the addresses and Team's moved notice), and
`/admin/held/accounts` forwards there (`HeldAccountsRedirect.jsx`). Every console link on them is literal, because
`frontend/test/admin_route_reachability.test.mjs` reads navigation syntax,
and `HeldZone` carries the always-visible scope sentence and the shell's one
Worker AI rail mount.

`AdminBoardFrame.jsx` is the rail on the Admin boards that drew none (D774,
#2100): each wraps its whole page in it, named for its board, and the rail
takes the viewer's tier (HQ's for a Super Admin, the admin's otherwise; none
outside the admin tier). `ConsolePages.jsx` hosts the remaining eight tools; Partner profiles, Persona
segments and Payments retain their own pages and rail frames. It draws it once around each console
page, named for the board D768's page map gives the address in the viewer's
profile; a page that is no board of the viewer draws none. The Spin-Out Lab
draws none (D317).
`../../lib/railOptions/admin.js` lists the Admin's boards, S1–S39, with the
file that mounts each one's rail.

`AdminCommissions.jsx` is `/admin/commissions` (D569, D572): the commission
rules (edited through D572's route, never created), every commission, the payout queue with
its confirmed process actions, and the HQ take rate for the super admin. A
Super Admin reaches it from the referral review console (`ReferralReview.jsx`,
mounted on Programs › Refer & Earn › Queue) and from Programs › Referral
partners, and it shares its drawing pieces with the partner earnings screens
(`parts.jsx`).

Assessment Studio (`/admin/assessment`) was removed at the owner’s request on 2026-10-21. Existing games and runs remain readable in HQ Content and Branch Programs.

`fundAdmin/` is D714's fund administration console at `/admin/fund-admin`, for
the Super Admin and every Admin on HQ: capital calls, distributions,
management fees, reconciliation, bank accounts and LP reports, each control
drawn from the Worker's act table — see its own README.

`programs/` is D953's Admin › Programs: the catalogue at `/admin/programs`,
one page per program with its tabs as sub-paths, and the redirects from
`/admin/held/programs`, `/admin/advisor-cohorts` and `/admin/refer-earn`. Its
Mentor cohort access › People and Refer & Earn › Queue mount the bodies of
`AdvisorCohortAssignments.jsx` and `ReferralReview.jsx` — see its own README.

`community/` is D930's Admin › Community at `/admin/community`, built to the
Community overview canvas from the reads that exist; `/admin/held/community`
redirects to it — see its own README.

`advisors/` is D972's Advisors & Partners at `/admin/advisors-partners`, built
to its canvas under the shared admin page header (D936). Its Deck roster tab
embeds `AdminNetworkProfiles.jsx`; `/admin/network-profiles` and
`/admin?tab=network-profiles` redirect to it — see its own README.

`licences/` is #4707's split of `AdminLicences.jsx` at `/admin/licences`: one
file per domain of the detail pane (lifecycle, territory, commercial terms,
contract, deployment, administrators, compliance notices, brand kit, coverage)
— see its own README.

`grants/` is D981's Program grants at `/admin/licences/programs`, the second
item of HQ's Licences strip, built to its canvas under the shared admin page
header (D936). No grant is stored yet, so its cells say "Not recorded" — see
its own README.

`productTesting/` is D1195's Product testing at `/admin/platform/product-testing`,
HQ only, under the shared admin page header: five tabs at their own addresses,
with Review and Programs drawn by D815's console in `consoles/` — see its own
README.

`kyc/` is D1228's KYC & KYB at `/admin/kyc`, under Approvals: four tabs at their
own addresses and one person's case at `/admin/kyc/people/:id`, with People
drawn by D648's queue in `consoles/` — see its own README.


`accounts/` is D1304's Overview of Admin › Accounts at `/admin/accounts`, drawn
by `HeldAccounts.jsx` over D1301's overview read (ACC1, ACC8–ACC11) — see its own README.

`promos/` is D1270's Promo codes at `/admin/platform/promo-codes`, HQ only, under
Platform: Codes and Usage at their own addresses and one code's drawer at
`/admin/platform/promo-codes/:id`, over D213's list in `consoles/` — see its own README.

`payments/` is D1008's Payments at `/admin/platform/payments`, HQ only, under
Platform, built to its canvas under the shared admin page header (D936).
`/admin?tab=payments` redirects to it; today's editor opens on request at the
foot of its Catalogue until D1008's dialogs land — see its own README.

`segments/` is D997's Persona segments at `/admin/persona-segments`, under
Accounts (HQ: Content), built to its canvas under the shared admin page header
(D936). `/admin?tab=personas` redirects to it. Each segment has its own page,
where members move by the Move dialog (D1005) — see its own README.

`profiles/` is D989's Partner profiles at `/admin/partner-profiles`, under
Approvals, built to its canvas under the shared admin page header (D936).
`/admin?tab=profiles` redirects to it; its review is the console's dialog until
D989 part 6 — see its own README.

`lab/` is D937's Spin-Out Lab page at `/admin/programs/spinout-lab`, built to
the Spin-Out Lab canvas under the shared admin page header (D936). Its tabs
mount `AdminSpinoutLab.jsx`'s consoles one section at a time;
`/admin/spinout-lab` and its `/preview` redirect to it — see its own README.

`formation/` is HQ's formation console at `/admin/formation` (Programs ›
Formation), built to the HQ Formation Console canvas. D6701 mounts the queue
(`FormationQueue.jsx`), one case with its action sheets (`FormationCase.jsx`,
`formationSheets.jsx`) and the filings board (`FormationFilings.jsx`) inside
`FormationShell.jsx`, with the rules in `formationConsoleModel.js`. D6702's
editors (the partner directory and page, the catalogue, the country and form
editor, and the rules) are standalone components with no route yet: #6702 adds
their tabs and routes the way D6701 lists.

`insights/` is D893's Admin › Insights at `/admin/insights`, built to the Admin
Insights canvas from the reads that exist; `/admin/held/insights` redirects to
it — see its own README.

`events/` is D915's Events desk: the tabs, the event page, the dialogs and the
model behind `AdminEventsPage.jsx`, which stays the routed page at
`/admin/events`, `/admin/events/review`, `/admin/events/all` and
`/admin/events/:id` — see its own README.

`partners/` is D923's Partner invitations desk: the tabs, the invitation and
deal records, the dialogs, Firm links and the model behind
`PartnerInvitations.jsx`, which stays the routed page at
`/admin/partner-invitations` and its sub-paths; `/admin/partners` redirects to
it — see its own README.

`contracts/` owns the D647 desk, counted agreement pages, related lists,
signing detail and guided envelope panel. Both shells reach `/admin/contracts`.

## Rules

- **The route guard is the boundary.** A component here assumes an admin caller;
  the worker re-checks anyway, and must.
- Impersonation ("View As") is audited server-side. A surface that impersonates
  without leaving a trail is a bug, not a convenience.
- Being admin-only is not a reason to invent data. These screens show real rows
  or say the list is empty.

D647, D938: `LegacyContractsRedirect.jsx` sends every `/admin?tab=` to its own page before anything mounts — `legal` to `/admin/contracts?moved=legal` — keeping the rest of the query and the hash.
