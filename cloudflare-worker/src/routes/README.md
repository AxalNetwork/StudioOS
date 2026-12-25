# Worker route handlers — production source of truth

D851 part 2 (#2474): `admin_integration_keys.ts`'s Super Admin `GET /` also carries `model_providers` (`../services/aiProviders.ts` `modelProviderRows`): each model provider called with the platform's own key (pattern C), its switch's value and whether its key secret is set, never the key, with no write path and no call to the provider.

D1239: `deal_views.ts`, mounted before `deals.ts`, provides Professional investor fit reads and private/accepted-seat firm saved views. Settings confer no deal access; defaults, version checks and identifier-only audit writes are atomic.


D1254: scoring and project intake record scores without changing project
status or stage. Intake creates an applied deal independently of the score.
The Screening read in `deals.ts` admits investors only to readable deals and
uses verified, audited snapshots; staff retain their own projections. Venture
risk's investor read stays scoped to a readable deal, with the portfolio
matrix and writes reserved to staff. Trust batches preserve Not recorded;
investor trust reads require a shared deal, rather than an intro alone.


D1144: `cycle_raise.ts` returns the stored Product-market fit part, its paged `/pmf/history` read and Re-score’s `pmf: true` flag. The founder/admin project gate is unchanged. `../services/scoring/README.md` names the shared snapshot/checklist/audit transaction.

D1147: `pmf_explain.ts` mounts at `/api/cycles/raise/pmf/explain` before Raise.
It previews input-only explanations/questions without saving a reading; only
the founder's verified Keep writes accepted wording and its audit. It never
writes a score or recomputes PMF.

These files are the production API behind `https://axal.vc/api/*`. They are
mounted by `cloudflare-worker/src/index.ts` and run on Cloudflare Workers
against D1 (`env.DB`), KV, R2, Vectorize, AI, Queues and Durable Objects.

Issue #2460 removes blanket Operating Partner access from the shared
founder-resource guard and the financial/revenue loaders. Financial recompute
requires the same edit permission as saving. A project relationship for these
outside members is pending #2438; the generic guard grants them no access in
the meantime. Deal-room reads retain their separate partner rule. Legacy legal
entity listing and other routes with independent role gates are separate
policies, not grants from the founder-resource guard.

D1150: `deal_context.ts`, mounted before the deal router at `/api/deals`,
provides investor-owned stage/visit metadata and author/firm-private notes.
No admin bypass; migration 600; writes and audit rows share a batch.

D1587 (#3834): `deck_grants.ts`, mounted before `deal_context.ts` at `/api/deals`.
An investor reads the deck version the venture granted them on that deal (`GET /:id/deck`),
with the share link's rules and no provenance. The venture's founder grants, lists and withdraws
(`/:id/deck-grants`). The founder's answers never carry an investor's note, score or decision. Migration 745.

D1582 (#3829): `deck_qa.ts`'s `GET /api/decks/:id/qa` takes `?prospect=<id>`: that investor's objections rank first. The prospect is read with the deck's `project_id` (404 `prospect_not_found` otherwise, after the founder gate). No new mount, no migration.

D1153: `deal_workroom.ts`, mounted before `deals.ts` at `/api/deals`, serves
the investor's working tabs: the data room's door and a request to the founder,
the round as a count and a total, and a withdrawal with a required reason kept
in the same batch as the withdrawal. Investors on the deal only; no migration.

D973 reads live in `admin_network_reads.ts`, mounted before D976’s
`admin_network.ts` at `/api/admin/network`. Opaque person refs use the
read-only drawer; numeric account IDs continue to the standing router.

D1136's reads of the caller's own companies, ventures and invitations, and
answering an invitation while signed in, live in `account_companies.ts`,
mounted at `/api` with full paths before `projects.ts` and `company.ts`.
D1415's Portfolio reads (the switcher, the settings scope for a selection,
and `/c/…/p/…` address resolution) live in `account_portfolio.ts`, mounted
at `/api` with full paths beside it. A project's slug is set in
`project_lifecycle.ts` (`PUT /api/projects/:id/slug`), beside its move.

D1591's slug availability read, `GET /api/account/slug-check`, lives in
`slug_check.ts`, mounted at `/api` right after `account_companies.ts`.

D979's Firms reads live in `admin_partner_firms.ts`, mounted at
`/api/admin/partners` before `admin_partners.ts`: `/firms` (search, filters,
sort and pages with an exact total) and `/firms/:id` (one firm's drawer). Both
are read only; the tab's writes stay in `admin_partners.ts`.

D1131's `_eventCalendar.ts` schedules connected-calendar cleanup after successful
member, host or admin event cancellations. The existing queue durably continues
bounded immediate work; provider failures do not undo local cancellation, and
failed mappings remain retryable. `/events/suggested` now includes
the authenticated caller's actual registration eligibility.

## Mounting a new router (#4105)

A **new** router mounts itself; do not add an import or an `app.route(...)`
line to `index.ts`, which changed in 63 of 403 commits in one week for exactly
that reason. Export a `mount` descriptor from the router's file
(`RouteMount`, `../util/routeRegistry.ts`):

```ts
import type { RouteMount } from '../util/routeRegistry';
import decks from './decks';

export const mount: RouteMount = { path: '/api/decks', router: deckQuotes, before: [decks] };
// several routers, mounted in this order:
export const mount: RouteMount[] = [{ path: '/api/a', router: a }, { path: '/api/b', router: b }];
```

and nothing else: `node scripts/build-route-registry.mjs` checks every
descriptor and writes `_registry.ts` (generated, because Workers cannot list
a folder at runtime; gitignored and never committed, D5612 —
`scripts/build-generated.mjs` writes it before every build, typecheck and
test). Write `path` as a string literal and `router` and
each `before` entry as identifiers: the drift check reads them statically.

Where it mounts:

- **No `before`:** in the registry's slot, `routeRegistry.mountRemaining()` in
  `index.ts`, after the last hand-written `app.route(...)` and before
  `app.notFound` — where a line appended to the route table always went. Any
  router mounted earlier on a covering prefix (a `/:id`, a `use('*')`) still
  sees the request first, as it did for an appended line.
- **`before: [r]`:** ahead of `r`. If `r` is still mounted by a line in
  `index.ts`, immediately above that line; if `r` is registered too, simply
  first. This is how a router claims paths an older router's `/:id` would
  answer (`deck_quotes.ts`, `deck_reports.ts` and `deck_stage_norms.ts` are
  `before: [decks]`).
- Otherwise file-name order, then a module's own array order.

`cloudflare-worker/test/route_registry_4105.test.ts` fails while `_registry.ts`
is stale or a descriptor is unsound (a `before` naming a router nobody mounts, a
cycle, a router mounted both ways), and holds the deck pair's order on the real
Worker. The mounts already in `index.ts` stay there.
## Files

Every route module in this folder, one row each. The list below is generated, not written: `node scripts/check-folder-docs.mjs --write` fills it in your working tree from each file's own header comment (its first line), and `--clean` empties it again. It is never committed, so adding a file never edits this README (#4104), and `check-folder-docs` fails a file here that has no header comment.

**The rule for a new file:** open it with a header comment whose first line says what it is and which decision or issue it belongs to. Write nothing here. The per-file notes elsewhere in this README predate #4104; they are kept as they are and take no new entries.

<!-- files:begin -->
<!-- files:end -->

## Mount map

`index.ts` mounts each router under `/api/<prefix>`, and `_registry.ts` the
routers that mount themselves (#4105). **This is a selected list,
not the whole set** — there are 155 `app.route()` calls in `index.ts` and 35
rows here, most of the remainder being the `/api/admin/*` family. `index.ts` is
the complete answer; this map exists to name the ones worth knowing first.

Every filename below is now checked. `check-folder-docs.mjs` used to read only
backticked tokens, so names sitting bare inside this fence were invisible to
it — which is how the row for `/api/market-intel` came to point at a hyphenated
spelling of `market_intel.ts` that has never existed, while a guard written to
catch exactly that ran green over this folder. The guard reads fenced blocks as
of 2026-09-07. (Naming the wrong spelling in backticks here would fail the
widened guard on this very sentence, which is the rule working.)


```
/api/admin/partner-profiles → admin_partner_profiles.ts (D990: HQ's partner profile list with search, filters, sort and pages, the counts, and one profile by its pp_ reference; Admin, each read logged by reference. D993: agreement readiness, each row's envelope state, and Unbind for a Super Admin with a step-up)
/api/admin/product-testers → admin_product_testers.ts (D1042: the product tester pool, migration 576: list per status with the member's name, email, role, email verification and identity check, one tester with their programs and history, and approve, decline, pause, resume and remove, each telling the member; D1132: a removal ends the member's open program places; Admin)
/api/admin/sub-accounts → admin_sub_accounts.ts (D1302: an account's sub-accounts for Admin › Accounts, read where each lives — the Product tester row and its history from migration 576, LP from approved `lp_applications` — and the Overview's two counts; reads only; Admin, another administrator's record the Super Admin's)
/api/admin/partner-settlements → partner_settlements.ts (HQ drafts; Super Admin issue/void, D713)
/api/partner-settlements → partner_settlements.ts (own non-draft settlements, D713)
/api/mercury/personal → mercury_personal.ts (a member's own Mercury (founders, partners, and investors on HQ): status, payment matches and raise receipts, read-only, D713, D752; connected only by Sign in with Mercury since D881. Never Axal VC's own accounts: D879, guarded by D883's `check-mercury-member-surfaces.mjs`)
/api/integrations/mcp → connector_mcp_oauth.ts (D1080: Sign in with <Provider> for every MCP record but Mercury's: start, callback, and the public client ID metadata document; mounted ahead of the integrations router)
/api/connectors/custom → connectors_custom.ts (D852: a member's own remote MCP servers behind CUSTOM_MCP_ENABLED: configure, sign in, approve read tools one by one, health and revoke; founders on a paid plan)
/api/teams → team_agents.ts (D1496, D5366: team agents on a company or a project — roles, agents CRUD, versioned rule books within the floor; 404 team_agents_off unless TEAM_AGENTS_ENABLED; company manage = companyWriteDenial, project manage = isProjectManager; adding needs a paid Founder plan)
/api/teams → team_skills.ts (D1612: the agent skill library — HQ skills by a Super Admin, a company's by its editors, immutable published versions in the open Agent Skills Markdown format, an agent's skills pinned to a version and checked against its role and approved tools, the agent's 8-axis radar; same TEAM_AGENTS_ENABLED switch; migration 759)
/api/mercury/attestations → mercury_attestations.ts (an investor's proof of capital: dated statements from their own Mercury, consented and revocable; read-only, HQ only, D752)
/api/mercury/investor → mercury_investor.ts (an investor's own Mercury feeding Deals · Commit and Closing and Fund · Calls, Accounting and Reporting: facts written, proposals accepted, Pipeline shown only; read-only, on HQ or in a branch (D884), the caller's own data only, D840 part 4)
/api/admin/capital-attestations → admin_capital_attestations.ts (HQ admins read an investor's shared proof of funds; audited before it answers; reads capital_attestations only, never a connection; D752)
/api/testing/mail  → testing_mail.ts (D811: programme-signed preferences and one-click unsubscribe; no newsletter opt-in required)
/api/testing/programmes/:uid/logo, /api/partner/testing/programmes/:uid/logo, /api/admin/testing/programmes/:uid/logo → testing.ts (D1199: the programme logo, PUT and DELETE by its owner, GET for its readers; the testingLogo service)
/api/mail-link     → mail_link.ts (D811: Mail HMAC only, before session middleware; audiences, recipients, feedback and health)
/api/auth          → auth.ts
/api/scoring       → scoring.ts
/api/company/…     → company_lifecycle.ts (D1137: archive, restore and the primary-admin transfer in one batch, primary admin only, each with its membership event; mounted at /api before company.ts)
/api/company/…     → company_legal.ts (D1415: the legal record, sealed tax ID, officers (ceased, never deleted), locations (one open registered address; closed, never deleted) and the company slug with its history; member reads, editor writes; mounted at /api after company_lifecycle.ts, before company.ts)
/api/company/…     → company_documents.ts (D1592: a company's documents, `GET`/`POST /company/:uid/documents` and `GET /company/:uid/documents/:docUid/file`; the four named slots, other, and the ventures' documents the caller may already read; R2 before the row; member reads, editor uploads; mounted at /api after company_legal.ts, before company.ts)
/api/company/…     → company.ts (#4201, #4152 G1: the company logo, `POST`/`DELETE`/`GET /company/:uid/logo`; PNG or SVG ≤2 MB, near-square, unsafe SVG refused; R2 `COMPANY_LOGOS`, logo_url the served path `/api/company/<uid>/logo?v=…`; editor writes by PATCH's `canEdit`, member reads; each write records one `logo_change` company event (migration 202611031619). Decision D4152 is not on main yet: the route-map's Company Settings row holds the note)
/api/company/…     → company_compliance.ts (D1614 CO2–CO5, #3976: a company's compliance tasks, `/company/:uid/compliance`, its assignee picker, each task's timeline, comments, ready for review, mark done and reopen, and "Create work in a project…"; a seat reads, a company admin changes, an agent never closes; mounted at /api/company before company.ts)
/api/projects      → project_lifecycle.ts (D1137, D5366: POST /:id/move to a company the owner belongs to, or out of one; POST /:id/transfer the owner seat to a co-founder with a founder account; each with its membership event; a company project first passes companyWriteDenial; mounted before projects.ts)
/api/projects      → projects.ts (D5366: every mutation of an existing company project first passes companyWriteDenial; the existing project-authority rule still decides after it; the members read returns can_edit/can_manage/write_reason)
/api/cycles/build  → cycle_build.ts      (Build overview, six module reads, D662 field writes, and D686 system mappings)
/api/legal         → legal.ts
/api/legalcap      → legalcap.ts
/api/partners      → partners.ts
/api/admin/partners → admin_partner_deal_reads.ts (D928: one deal in full, terminate preview, redemptions across deals, agreement ready; read only, mounted before admin_partners.ts)
/api/partnernet    → partnernet.ts
/api/partner/…     → partner_pipeline.ts  (the partner WORKSPACE's own stores)
/api/capital       → capital.ts
/api/tickets       → tickets.ts
/api/deals         → deals.ts
/api/portfolio-support → portfolio_support.ts  (the IP3 value-add ledger, D70)
/api/founder/validate → founder_validate.ts, founder_validate_sessions.ts  (D657's interview sessions: /interviews/:id/sessions, /sessions/*; D685's one-call setup POST /sessions and PUT /sessions/:id/points/:pointId; its processing POST /sessions/:id/{finish,process,summarise}; GET /sessions/active; D9280: GET /sessions/conversations)
/api/portfolio-updates → portfolio_updates.ts  (founder updates; D654/D686 Share an update: venture and open-call context, shipped facts, validated audience, retry-safe send, co-founder authors, author/recipient pages)
/api/cycles/grow   → cycle_grow.ts  (D664/D686: the Grow overview, module reads including update ask replies and Updates history, and store writes; shared card types live in cycleCards)
/api/cycles/raise  → cycle_raise.ts  (D663: the Raise overview, module reads and the readiness, narrative, checklist and next-step writes)
/api/personas/segments → persona_segments.ts  (D1000: the segment profiles HQ writes, their history and the needs read; mounted before /api/personas → personas.ts)
/api/users         → users.ts
/api/market-intel  → market_intel.ts
/api/market-intel-public → market_intel_public.ts
/api/advisory      → advisory.ts
/api/activity      → activity.ts
/api/admin/accounts → admin_accounts.ts (D1303: All accounts' bulk resend of verification, saved views and the export with its reason; mounted ahead of admin.ts)
/api/admin         → admin.ts
/api/private-data  → private-data.ts
/api/monitoring    → monitoring.ts
/api/ai-budget     → ai_budget.ts       (member allowance/held reads; D1278: GET /prices from the metering policy and GET /holds, the caller's own holds in progress; Super Admin reviews and plan caps, D640; D755: GET /top-up packs and latest purchase, GET /history, and the Super Admin's /members/:userId, /members/:userId/adjustments and /reconcile; D776: GET /runs, the member's own runs grouped by page, option or record)
/api/admin/ai-usage → admin_ai_usage.ts (D791: HQ › AI usage; the platform's AI use, the top members and the abuse flags; Pause AI and a member's own monthly cap; the member search by ID or email prefix, and one member's detail. Super Admin with step-up; a member is named by id, name and email on this route only; every write audited with its reason)
/api/admin/catalog/token-packs → catalog.ts (D755: the Super Admin creates, adopts, changes and archives token packs; the generic catalog writes refuse a pack)
/api/public/plans-and-packs → public.ts (D755: every plan's price and AI allowance and the packs on sale; D1 only, no session)
/api/usage         → usage.ts           (the caller's own stored files by area, across all their companies; never another member's, D642)
/api/connectors/health → connectors_health.ts (D848: the caller's connections, each with its granted companies, its health state, the time it was checked, its error category and its last ten checks; never a token or a provider's message. Mounted before the connector router)
/api/carta/investor → carta_investor.ts (#2634: the caller's own active investor grant; live read-only firms, funds, investments, certificates, convertible notes, warrants and capitalization tables; no support/admin bypass, founder imports or personal-data logs)
/api/connectors    → integrations.ts    (canonical connection catalogue, company scope, requests, suggestions and logs; D650; connector pages (`GET /directory/:key`, D753))
/api/integrations  → integrations.ts    (temporary alias to the same handlers; D650)
/api/connectors/webhook/vercel → vercel_webhook.ts (D1096: Vercel's signed deliveries for every installation, mounted ahead of integrations.ts)
                                         (D655: GET /:uid/sync-status, GET /:uid/fed, GET|PUT /:uid/repositories for GitHub)
/api/infra         → infra.ts
/api/funds         → funds.ts
/api/fund-fees     → fund_fees.ts       (D709: the management fee's terms, admissions, net invested capital, offsets, and fee periods the GP previews and issues; moves no money)
/api/fund-admin    → fund_admin.ts      (D714: GET /access, which fund acts this admin may take, from FUND_ACTS; D1158: GET /lps, the LP roster)
/api/closings      → closings.ts        (D1215: a closing as a record — open, lines, route, evidence, the cap-table proposal, complete; the admin desk `adminClosings` is mounted at /api/admin/closings)
                                         (D1220: the operator's order through these routes, from Open to Mark Closed, is `documentation/operations/CLOSING.md`. Adding a line and recording or withdrawing evidence have no page control yet; the runbook's §10 says how they are sent. `company_receiving_accounts.ts` (D1217, receiving instructions) is mounted at /api/closings/company-receiving-accounts, before this router (#3214))
/api/reporting     → reporting.ts       (D1058: reporting duties and periods — the founder's desk, the expected date and reminders; the investor's own duties, ask and waive)
/api/reporting     → reporting_reports.ts (D1059: a report from the Grow modules — draft, choices, preview, send with frozen figures, correct as a revision, the open, and private statements)
/api/fund-reporting → fund_reporting.ts
/api/fund-booklets → fund_booklets.ts (D716: the Subscription Booklet, the applicant's ticks, paper and submit, HQ's read, PDF and withdraw; the e-sign send and the GP's acceptance (D759))
/api/fund-notices  → fund_notices.ts    (D716: an Admin previews, the Super Admin issues, the LP reads their own; kept PDFs through Browser Run)
/api/email         → email.ts
/api/pipeline      → pipeline.ts
/api/search        → search.ts
/api/kyc           → kyc_governance.ts, kyc.ts  (D1232: renewals, renewal periods, the audit read and its export, mounted first so `/admin/:userId` does not read them as ids)
/api/legal/esign   → esign.ts            (frontend calls /api/legal/esign/*; D1216: a closing line's paper under /staged — preview, start, read, the line's envelopes, signed in order (company, investor, then Axal), and the Super Admin's step-up countersign, `closing.countersign`)
/api/network       → network.ts
/api/networkfx     → networkfx.ts
/api/profiling     → profiling.ts
/api/profile       → profile_history.ts, founder_profile.ts  (D702: the founder's /me, /venture and /preview after the archetype history reads)
/api/dashboard     → dashboard.ts
/api/matches       → matches.ts         (Best-Fit's /summary only; the AI Matching Engine was removed)
/api/research      → research.ts        (the Research bucket's own stores)
/api/research      → research_markets.ts (markets and geographies, through the D533 crosswalk)
/api/advisor-grants → advisor_grants.ts (a founder's per-scope grant to a named advisor)
/api/learning      → learning.ts        (the Learning center, member side: catalog, courses, items, progress; D557)
/api/admin/learning → admin_learning.ts (authoring the Learning center; Super Admin only; D557)
/api/learning      → learning_assessment.ts (exercises and exams, graded on the server; D559)
/api/admin/learning → admin_learning_assessment.ts (authoring exercises and exams, reviewing submissions; D559)
/api/learning/plan → learning_plan.ts (#3959: a member's own learning plan — GET a range with each repeat expanded, POST, PATCH /:uid, DELETE /:uid, POST /:uid/done; only what canSeeLearning allows; mounted before learning.ts)
/api/admin/money-rails → admin_money_rails.ts (each Axal entity's role and each money kind's rail; admin only; D707)
/api/ai           → ai.ts              (the caller's own AI spend, by task, page, model and day; the rate card at /rates, D641; GET /catalogue, the offered models with cost and billed unit prices, and cost and billed on /pricing and /rates, D760)
/api/connector/v1 → connector_api.ts (D1361: read-only REST over the MCP read tools for a Lovable custom connector; an Axal VC OAuth token or a member API key; GET /me, /companies, /companies/:id/validate-context, /interview-guide, /build-progress)
/api/admin/connector-clients → admin_connector_clients.ts (D1361: the Lovable connector's non-expiring OAuth client, Super Admin; GET reads it without the secret, POST mints or replaces it and returns the secret once)
/api/developer/assistants → developer_assistants.ts (D1316, #3474: GET /overview, the MCP server's address, scopes, tools by their listed name, the limits in force and whether the caller can connect a company; 404 with the MCP flag off)
/api/developer/usage → developer_usage.ts (D845: the caller's own usage reports over `api_usage_events`; GET / grouped by day, key, provider, connector, tool or model, GET /events the request history with a `(created_at, id)` cursor, GET /keys each key's cap, this month's charge and the 80% / 100% flag) D1320 (#2481): `GET /events/:execution_id` (one of the caller's own requests), `grant=` and `outcome=failed` on `/events`, and `group=category`.
/api/ai/rail/proposals → ai_rail_proposals.ts (D780: the caller's own drafts, proposals and notes from a rail option's run, `ai_rail_proposals`; GET by option or (D1442) by page, with record, status and run filters, POST /:uid/decide accept, edit or discard)
/api/founder/validate → founder_validate_structure.ts (structure a session's transcript, compare two runs, ask it; accept, edit then accept or discard each placement; D658. Since D757 (#1925) `POST /sessions/:id/placements/accept` is Accept all, for a module (`{ slug }`) or chosen placements (`{ ids }`, at most 50): each placement's own claim and writer, every outcome reported)
/api/founder/validate → founder_validate_meetings.ts (D684: schedule, list, cancel and import a Zoom or Google Meet call on an interview; D871: attach a Meet call from the member's own Calendar, and GET …/:refUid/recording, its Drive recording link; D1346: GET /meetings/bot, whether Eadwyn AI can join, and POST /meetings/instant, a meeting starting now on the member's own Zoom or Google account; D1358: GET /meetings/capabilities, and a hosted Zoom call attached with no session for import after it ends; D1359: POST /meetings/instant also creates a Microsoft Teams meeting on the member's Microsoft calendar connection)
/api/validate → validate_conversations.ts (D858: a session's and a venture's conversation analytics, read only; `canReadBoard`, else 404; the venture read is aggregates only; D873: calls, `kind=chats|calls|all`)
/api/venture-scores → venture_scores.ts  (D1256: the venture scorecard's reads by the visibility rule, every non-founder read logged; the deal list's strip; Re-score; reviews of ±15 points; Ask to correct; Your weighting; the founder's sharing; HQ's fairness check)
/api/channels         → founder_validate_meetings.ts `zoomWebhook` (the public Zoom webhook, mounted first), then channels.ts (D684: Telegram and WhatsApp connections, the conversation inbox, replies, and their public webhooks; D754: consent requests in the chat and the member's word)
/api/admin/channels   → channels.ts `channelsAdmin` (D684: the channels bot's setWebhook and its health read, D756; super admin)
/api/admin/bank-accounts → admin_bank_accounts.ts (D1184: audit-first masked Mercury association and resolver notice_preview on the existing list; source-UID check on add, support denied. D1182: audited masked history, stable snapshot pages and recorder names; failed read/audit returns 503. D708: each Axal entity's bank accounts, masked, with add, relabel, purposes, retire and a recorded reveal; Super Admin, HQ only; mounted beside /api/admin/stripe, before the /api/admin catch-all)
/api/admin/fund-structure → admin_fund_structure.ts (D717: the entity and money map, read-only; masked accounts for the Super Admin, and each entity's active accounts masked (#1855); #1773's sentence for a plain Admin; HQ only; mounted beside /api/admin/bank-accounts, before the /api/admin catch-all)
/api/admin/mercury    → admin_mercury.ts (D710: each Axal entity's read-only Mercury connection, its accounts, transactions and reconciliation matches, and D749's Not ours marks; D1183 adds audit-first GET /balances and /monthly chart reads. Connect is the Super Admin's behind the write bar, the rest an Admin's on HQ. The only home of Axal VC's own accounts, drawn in HQ › Fund administration › Bank accounts, never on a member connector: D879, D880, D883)
/api/admin/mercury    → admin_mercury_safe_basis.ts (D966, #2630: POST /safe-basis-repair, the owner's repair of Mercury SAFEs accepted before #2629, whose model entry has no basis. A dry run unless `dry_run: false`, Super Admin; a write takes the write bar and a reason; paused by the recovery cool-off (`COOL_OFF_ROUTES`); paged by proposal id; every run audited, each written entry with its rollback record. Answers ids, keys and outcomes only. Mounted before admin_mercury.ts; reads no entity account)
/api/eadwyn       → eadwyn.ts          (the Worker AI rail's conversations, their connector switches, and Send/Cancel for a write Eadwyn proposed; D652. D1442: the quote before Send, and support-session and Explorer refusals on create, quote and ask)
/api/wellbeing     → wellbeing.ts       (check-ins, the expert directory and bookings; sample experts are seeded outside production only and never shown to members, D643)
/api               → realtime.ts (WebSocket fan-out, Durable Objects)
```

Prefixes mirror the FastAPI routers in `backend/app/api/routes/*.py` so the
local FastAPI dev backend exposes the same `/api/...` paths the frontend
calls in production.

D1159 (#3066): `funds.ts` adds LP names to distribution previews and enforces
and audits `fund.create`. `fund_performance.ts` enforces and audits
`fund.valuation` for marks and fund attribution. Admin controls use the shared
act table; existing institutional GP ownership/tier scope remains. The overview
also returns an independent per-fund booklet waiting block.

D1174 (#3101): `financials.ts` no longer returns, writes or exports the Capital
score; its column remains. Export/recompute require a person-saved model.
`cycle_records.ts` supplies a verified founder/session/company marker before a
Use of funds section may read private accepted Mercury actuals. Missing and
unreadable bank data stay distinct, with no provider call.

### Build operating systems (D686)

`GET /api/cycles/build/systems/choices?project=<id>` returns the caller's own
company-enabled connector choices by system kind. Workspace choices come from
the caller's personal Google Calendar or Microsoft 365 token. A caller outside
the project's company receives `403 not_in_company`.

`PUT /api/cycles/build/systems/:kind?project=<id>` maps one of `bank`,
`accounting`, `payroll`, `crm`, or `workspace`. For connector kinds, send
`integration_uid` (or the legacy numeric `integration_id`); `null` unmaps.
Workspace takes `provider_key` (`google_calendar` or `microsoft_365`) instead;
`null` unmaps. The caller must own the enabled connector or Workspace token
and belong to the project's company. The route records the actor. Refusals
include `400 invalid_kind`, `400 kind_mismatch`, `403 not_in_company`,
`403 workspace_not_connected`, and `409` when the project has no company.
An unowned or company-disabled connector also returns `403`.

`GET /api/cycles/build/modules/operating-systems?project=<id>` includes
`parts.tools` with `cols`, `rows`, and `total`: Tool, Category, State, Last
good sync, Failed at (`integrations.last_error_at`), Feeds, Owner, and an Open
action. Its facts include `tools_connected`, `tools_failing`, and `tools_total`.
The rows include only company-enabled connectors whose owner remains a company
member; personal Workspace connections are excluded. A member sees teammate
names, while an admin or partner outside the company sees no teammate name.

## Known gaps vs the FastAPI dev backend

These FastAPI routers in `backend/app/api/routes/` have no worker
counterpart. Calls hit the worker as 404. The frontend touches some of these,
so re-implementing them on the worker (or accepting the broken UI affordance)
is a follow-up:

- `pipeline_votes.py` — `/api/pipeline/vote*`, `/api/pipeline/votes*` (used by
  the deal-card voting widget). The worker `pipeline.ts` only handles
  `/active`, `/projects/*`, `/ws/*` — voting endpoints are missing.
- `company.py` — `/api/company/*`. No frontend usage spotted, but FastAPI
  exposes it; flagged for parity.

These have been broken on prod whether the worker proxied or not (the proxy
target was never deployed). Re-implementing them is out of scope for the
"restore login" patch.

## Why the worker owns the API (not FastAPI)

An earlier "audit #4" plan proposed making FastAPI the canonical backend and
turning this worker into a thin proxy. That migration was never completed:
the 23 production user accounts live in D1, which the FastAPI process can't
reach, and FastAPI was never deployed publicly. The worker is therefore the
canonical production API. FastAPI in `backend/` stays as the local dev
backend so you can iterate without round-tripping through Cloudflare.

If you ever decide to revisit the FastAPI-canonical plan, you'll need to:

1. Migrate the D1 user/session data to whatever DB FastAPI talks to.
2. Deploy FastAPI publicly (e.g. Replit Deployment, Fly, Render).
3. Turn `index.ts` back into a `FASTAPI_ORIGIN` proxy.
4. Keep `realtime.ts` mounted at the edge (Durable Objects can't move).

Until that work happens, treat the files in this folder as the live API.

D647 (#1441): `admin_contracts.ts` is mounted at `/api/admin/contracts` in
`index.ts`. It provides the four-source agreement union, validated bound
filters/paging/search and null-last sorting, stats, recipient/deal pickers,
template fields and existing template/actions/download reads. Union list/stats
fail with 503 Unreadable rather than inventing empty sources. The separate
`admin_contract_doc_registry.ts` mount at `/api/admin/contracts/registry` is
canonical Super Admin only. Migration 434 records explicit published template snapshots. The new guided
preview/send routes verify the same version and body fingerprint, and history
and signed-PDF routes project safe fields and hash the actual PDF bytes. The
new desk opts into recorded send-event dates with `recorded=true`.

D659 (#1472): `cycle_validate.ts` is mounted at `/api/cycles/validate` in
`index.ts`. It serves #1469's shared cycle read for Validate. `GET /overview`
returns four figures and six cards, and `GET /modules/:slug` returns one card
plus its records (search, filters, sort, pages). The manual writes for
migration 440's records go through `../services/validateWriters.ts`. Reading
follows the founder board's `canReadBoard` rule and writing follows
`canWrite`. A card whose store fails is `unreadable` on its own. See
`documentation/architecture/decisions/D659.md`.

D693 (#1704): Verdict is the seventh module `cycle_validate.ts` serves. The
overview adds the Verdict card only for a viewer `canReadDecision` admits, and
`GET /modules/verdict` refuses anyone else with 403 "Partners do not see
decisions." before reading anything. Every Validate read sends
`can_read_decisions`. Decisions are recorded through `cycle_verdict.ts`
(`POST /api/cycles/validate/decisions`), and each one's record, activity,
actions and form-options are `../services/records/verdict.ts`'s. See
`documentation/architecture/decisions/D693.md`.

D663 (#1476): `cycle_raise.ts` is mounted at `/api/cycles/raise` in
`index.ts`. `GET /overview` returns the four Raise figures and seven cards,
and `GET /modules/:slug` returns one card plus its records. The reads are
`../services/raiseCycle.ts`; the writes are `../services/raiseWriters.ts`:
D663's five (a readiness score, the computed rescore, a narrative version, a
data-room file's checklist item, a prospect's next step and warm path) and,
since D691 (#1700), one behind each Add and Edit form (a version's edit, a
deck link, a cap-table holder, the use-of-funds split, an investor), each
logging its record's row through `logCycleWrite`. Reading and writing both
follow `canWrite`: the cards carry the cap table, the investor pipeline and
who opened the data room. `decks.ts`'s share
heartbeat also takes `slides`, the viewer's seconds per slide, stored through
`../services/deckSlideDwell.ts`. See
`documentation/architecture/decisions/D663.md`.

D982 (#2773): `admin_program_grants.ts` mounts `/api/admin/program-grants`: HQ's program grants per licence (the grid, one licence, its history, the default terms) under `requireSuperAdmin`, and grant, change terms, pause, resume, end and the defaults under `requireSuperAdminWriteBar` with a reason of at least 10 characters. Each grant write appends one `licence_events` `program_changed` row; the store is migration 553 and `../services/programGrants.ts`. See `documentation/architecture/decisions/D982.md`.

D1156 adds `GET /api/admin/program-grants/licences/:uid/in-use` (HQ Super
Admin) and `POST /api/licence/mine/programs/report` (local branch Admin).
Both delegate to `../services/programUsage.ts`; neither accepts member data.

D983 (#2774): `admin_program_requests.ts` mounts `/api/admin/program-grants/requests`, ahead of part 1's routes: the studios' program requests (a grant, a terms change, an end) from HQ's lane and every branch's, under `requireSuperAdmin`, and HQ's approve and decline under `requireSuperAdminWriteBar` with a reason of at least 10 characters. An approval records a draft as a `program_changed` event (`request_approved`); Grant stays `admin_program_grants.ts`'s write. The generic `PATCH /api/admin/escalations/:uid` refuses these kinds. The checks are `../services/programRequests.ts`. See `documentation/architecture/decisions/D983.md`.

D956 (#2789): `admin_programs.ts` adds `PUT /:key/grantable`, Offer to studios, under `requireSuperAdminWriteBar` with a reason: D982's "can be granted" switch, switched on only with a published playbook, as `admin_program_grants.ts`'s defaults write now also requires. The catalogue and `/:key` carry each program's `grant` for the viewer (`../services/programGrantStates.ts`). An approval for one studio (`admin_program_proposals.ts`) opens a `draft` grant (migration 562), which `admin_program_grants.ts`'s grant write takes to `granted`; every other move from a draft is refused. See `documentation/architecture/decisions/D956.md`.

D984 (#2775): `licence_programs.ts` mounts `GET /api/licence/mine/programs` at `/api/licence`, beside `licence_requests.ts`: the nine programs HQ grants the caller's licence, read only, with each grant's terms. On HQ it binds the caller through `licence_admins` and reads the store; an account no licence binds reads `linked: false`, "On HQ-held accounts, HQ runs every program." On a branch it answers, to an admin only, from HQ's dated copy (`branch_licence.program_grants_json`, migration 554) with `as_of`. A D1 error or an unreadable copy is a 503. Since D984, `admin_program_grants.ts`'s grant writes push the licence to its branch and answer `pushed`. See `documentation/architecture/decisions/D984.md`.

D986 (#2776): `admin_partner_deal_types.ts` mounts `/api/admin/partner-deal-types`: which partner deal types each licence may offer, read under `requireSuperAdmin` and set under `requireSuperAdminWriteBar` with a reason (one `program_changed` licence event, action `deal_types_changed`, then a push to the branch). `licence_partner_deal_types.ts` mounts `GET /api/licence/mine/partner-deal-types` ahead of `licence.ts`: the bound Administrator on HQ, or a branch admin reading its copy. The branch's partner invitation write (`admin_partners.ts`) refuses a type the copy does not allow. The store is migration 555 and `../services/partnerDealTypes.ts`. See `documentation/architecture/decisions/D986.md`.

D1075 (#2967): `trust_public.ts` mounts the public trust center's reads under `/api/public` (`GET /trust`, `/trust/changes`, `/trust/matrix`; published blocks only, each part read on its own) and the subprocessor notices' subscribe, confirm and unsubscribe (double opt-in; confirm and unsubscribe CSRF-exempt). `admin_trust_center.ts` mounts `/api/admin/security/trust-center`, ahead of `admin_security.ts`: the store's drafts, subprocessors, auditor's reports and Publish with one change note, read under `requireSuperAdmin` and written under `requireSuperAdminWriteBar`, each write in the admin audit log. `security_reports.ts` mounts Help's Security category at `/api/help/security-reports` (a member's private report, HQ only) and HQ's read at `/api/admin/security/reports` (Super Admin). The store is migration 584 and `../services/trustContent.ts`, `../services/subprocessorNotices.ts` and `../services/securityReports.ts`. See `documentation/architecture/decisions/D1075.md`.

D896 (#2675): `deck_sources.ts` mounts `GET /api/decks/sources` and `POST /api/decks/:id/refresh`, after `deck_share_actions.ts` and before `decks.ts`, so that `decks.ts`'s `GET /:id` cannot answer `/sources`. Both read only, through `projectOwned`; Mercury's slots are read only for the venture's own founder. The adapters are `../services/decks/sources.ts`. See `documentation/architecture/decisions/D896.md`.

D897 (#2677): `deck_new.ts` mounts New deck — `GET /api/decks/new/context`, `POST /new/quote`, `POST /outline`, `POST /generate` (moved here from `decks.ts`; it now builds a proposal), `POST /proposals/:id/keep-slides` and, from D897 §9 (#3659), `POST /proposals/:id/regenerate-card` — after `deck_sources.ts` and before `decks.ts`. Code fills every figure from `../services/decks/sources.ts` through `../services/decks/newDeck.ts`; the runs write words only, and their price is `quoteRun`'s before they run. See `documentation/architecture/decisions/D897.md`. D1599 (#3877): `GET /new/context` also answers `inferred` (stage, audience, length, round and a one-line why, from `../services/decks/inferBrief.ts`) and `freshness` (each connected deck connector's `as_of`, `stale` and its `POST /api/connectors/:uid/sync`, from `../services/decks/freshness.ts`; Mercury for the venture's own founder only), and `fast_path` takes the inferred audience and length. Either key is left out when its read fails.

D899 (#2678): `deck_assist.ts` mounts Eadwyn's card tools — `POST /api/decks/:id/cards/:card/assist/quote` and `POST /api/decks/:id/cards/:card/assist` — after `deck_new.ts` and before `decks.ts`. Each press is one rail option on "Founder · Raise · Pitch deck" (`deck:rewrite`, `deck:shorten`, `deck:expand`, `deck:tone`, `deck:translate`, `deck:chart`, `deck:table`, `deck:timeline`), runs through `run()`, and leaves one `ai_rail_proposals` row; nothing writes a version. A bound figure is refused 422 `never_fill` before anything runs. See `documentation/architecture/decisions/D899.md`.

D1583 (#3830): `deck_derive.ts` mounts a teaser, a one-pager and a memo from one deck version — `POST /api/decks/:id/derive/quote`, `POST /api/decks/:id/derive`, `POST /api/decks/:id/derive/:uid/accept`, `GET /api/decks/:id/derivatives` and `GET /api/decks/derivatives/:uid` — after `deck_assist.ts` and before `decks.ts`. A press files one `derive:*` proposal on "Founder · Raise · Pitch deck"; only its own accept route stores it (`deck_derivatives`, migration 744), in one batch with the accept. The teaser and the one-pager run no model; the memo is one `memo_write` run on the AIRail's pick. See `documentation/architecture/decisions/D1583.md`.

D903 (#2682): `deck_images.ts` mounts the deck's card and background images — `POST /api/decks/:id/images/quote`, `POST /api/decks/:id/images`, `POST /api/decks/:id/images/upload`, `GET /api/decks/:id/images`, `GET /api/decks/:id/images/plan` (D903 §10, #3660: the artwork plan, a proposal only), `POST /api/decks/images/:uid/keep`, `POST /api/decks/images/:uid/discard` and `GET /api/decks/images/:uid/file` — after `deck_assist.ts` and before `decks.ts`, so `GET /:id` cannot answer `/images/…`. Each image is one `run()` of the `deck_image` task (FLUX.1 Schnell) on the rail option `deck:image`, stored in R2 and served at an https app URL; a real person, a figure and a chart are refused before anything is quoted or held. Migration 543. See `documentation/architecture/decisions/D903.md`. D1506 (#3757): an upload, a drawn image and `POST /api/decks/:id/images/import` (an external image copied into R2 through the safe fetcher) are stripped of metadata, measured from their header (over 50 MP refused) and stored once per venture by `sha256` (migration 718).

D1544 (#3784): `deck_image_edits.ts` mounts `POST /api/decks/images/:uid/edit/quote`, `POST /api/decks/images/:uid/edit` and `POST /api/decks/images/:uid/revert`, before `deck_images.ts`. An edit (vary, edit, erase, expand) runs DK5 (FLUX.2 Klein 4B) with the parent, resized through the `IMAGES` binding, as its first reference, priced with its post-draw checks in one hold, and is stored as a proposed child naming its parent (migration 735); revert discards the child and answers the unchanged parent. An image showing a person is never edited.

D1565 (#3812): `deck_investor_links.ts` mounts `GET`/`POST /api/decks/:id/investor-links`, `POST /api/decks/:id/investor-links/:shareId/withdraw` and `GET`/`POST /api/decks/:id/variants` — after `deck_images.ts` and before `decks.ts`. Built on the existing per-prospect links: `createDeckLink` makes a link and writes its recipient watermark, this route adds the variant, and Withdraw is `revokeShareLink`. Migration 738. See `documentation/architecture/decisions/D1565.md`.
D1580 F1 (#3827): `deck_rehearsals.ts` mounts `POST /api/decks/:id/rehearsals/quote`, `POST`/`GET /api/decks/:id/rehearsals`, `GET /api/decks/:id/rehearsals/:uid` and `PUT /api/decks/:id/rehearsals/:uid/keep-audio` — after `deck_images.ts` and before `decks.ts`. A rehearsal is one `run()` of the `transcribe` task on the rail option `transcribe:rehearsal`, quoted and held; the report is counted in code (`../services/decks/rehearsal.ts`). The audio is held in R2 for an hour unless kept (`../services/rehearsalAudio.ts`, swept by the cron). Migration 743. See `documentation/architecture/decisions/D1580.md`.

D1580 part 2a (#3827): `deck_rehearsals.ts` adds `POST /api/decks/:id/rehearsals/:uid/coach/quote` and `POST …/coach` (`rehearse_coach` on the rail option `rehearse:coach`, written once, its points checked by `../services/decks/rehearseCoach.ts`; the audio's hour restarts from it). Keep the audio now asks `assertStorageRoom` (413 `storage_full`) and counts in the `deck_rehearsals` storage area.

D1590 F11 (#3837): `deck_recordings.ts` mounts itself before `decks.ts` (`mount`, `before: [decks]`): the walkthrough's quote, a take per card (`POST /api/decks/:id/recordings`, captions through `run()` on `WALKTHROUGH_CAPTIONS`), the list, a take's media, its delete (R2 first, then the row) and attaching to a share link. Behind `deck:walkthrough`; uploads ask `assertStorageRoom`. See `documentation/architecture/decisions/D1590.md`.

D1580 part 2b (#3827): `deck_rehearsals.ts` adds `POST /api/decks/:id/rehearsals/live/quote` and the WebSocket `GET /api/decks/:id/rehearsals/live` — the live transcript for pd38's words a minute and notes checklist, on the rail option `transcribe:rehearsal-live`, through the interview's relay (`../services/liveTranscription.ts` `relayLive`) with the rehearsal's owner (`../services/decks/rehearsalLive.ts`). The live text is never stored. The read route's `:uid` is constrained to a uid so it cannot answer `/live`.

D1579 (#3826): `deck_card_status.ts` mounts `GET /api/decks/:id/card-status` — after `deck_comments.ts` and before `decks.ts`. Each card's status and assignee on a version, filtered by status and assignee, the cards not Done (for the pre-share warning and the home deck card) and who a card can be assigned to (`../services/decks/deckPeople.ts`, D1570's rule). Status and assignee are card fields, saved with the version: `decks.ts` `PUT /:id` checks each new assignee and notifies them once (`../services/decks/cardStatus.ts`). No migration. See `documentation/architecture/decisions/D1579.md`.

D1564 (#3811): `deck_publish.ts` mounts `GET`/`PUT /api/decks/:id/investor-links/:shareId/publish` (a share link published as a web page, its state in the link's own `include_json`, no migration) and `POST /api/decks/share/:token/email` (the email gate) — after `deck_investor_links.ts` and before `decks.ts`. A 506(b) round never publishes (409 `exemption_506b`); public (un-gated) views are off until owner decision T (409 `public_views_off`, and the share read in `decks.ts` answers `gate: 'email'` with no card and no view used). It also exports `serveDeckEmbed` (`/embed/:token`, called by `index.ts` before Hono: the shell framed only by the link's listed origins, `frame-ancestors`, no `X-Frame-Options`) and `serveDeckShareCard` (a published link's own `og:image` card, only while public views are on).
D1556 (#3803): `deck_quotes.ts` mounts `POST /api/decks/quotes/search` and `POST /api/decks/quotes/index` — after `deck_images.ts` and before `decks.ts`. Both run paid models, so both are POSTs; `projectOwned` decides, and indexing needs `write: true`. Until the owner approves the `axal-deck-quotes` index (decision L), `DECK_QUOTES` is unbound and both answer "Quote retrieval is not switched on yet." The rules are `../services/decks/quoteRetrieval.ts`. See `documentation/architecture/decisions/D1556.md`.
D4375 (#4375): `admin_deck_images.ts` mounts `POST /api/admin/deck-images/:uid/takedown` (`requireHqAdmin`, its `mount` export): HQ takes down one deck image with a required reason. The rules are `../services/decks/imageTakedown.ts`; `deck_images.ts`'s file route answers the placeholder (`../services/decks/takedownPlaceholder.ts`) for a taken-down image, and the reports queue lists each report's images with `taken_down`. See `documentation/architecture/decisions/D4375.md`.
D1589 (#3836): `deck_stage_norms.ts` mounts a venture's stage norms (migration 746) — `GET /api/decks/stage-norms?project_id=&stage=`, `POST /api/decks/stage-norms`, `PUT` and `DELETE /api/decks/stage-norms/:uid` — after `deck_images.ts` and before `decks.ts`, so `GET /:id` cannot answer `/stage-norms`. `projectOwned` decides; writes need `write: true`. A norm without its source or sample size is refused, and a stage with no row reads "No stage benchmark recorded". The rules are `../services/decks/stageNorms.ts`. See `documentation/architecture/decisions/D1589.md`.
D1570 (#3817): `deck_comments.ts` mounts `GET`/`POST /api/decks/:id/comments`, `POST /api/decks/:id/comments/:uid/assign`, `POST /api/decks/:id/comments/:uid/resolve`, `GET /api/decks/:id/approval`, `PUT /api/decks/:id/approvers` and `POST /api/decks/:id/approve` — after `deck_notes.ts` and before `decks.ts`. Comments pinned to a card and optionally an area, @mentions that notify each person once, an assignee and Resolve, and the approvers a share waits for (`../services/decks/deckApproval.ts`, asked by `POST /:id/share` and `createDeckLink`). Founders, and advisors or Operating Partners only under the founder's `scope_deck` grant (`advisor_grants.ts`, owner decision Q = B). No model in a thread. Migration 741. See `documentation/architecture/decisions/D1570.md`.
D1556 (#3803): `deck_quotes.ts` mounts `POST /api/decks/quotes/search` and `POST /api/decks/quotes/index` — before `decks.ts`, through its own `mount` export (#4105: `before: [decks]`, just below `deck_investor_links.ts`). Both run paid models, so both are POSTs; `projectOwned` decides, and indexing needs `write: true`. Until the owner approves the `axal-deck-quotes` index (decision L), `DECK_QUOTES` is unbound and both answer "Quote retrieval is not switched on yet." The rules are `../services/decks/quoteRetrieval.ts`. See `documentation/architecture/decisions/D1556.md`.

D1540 (#3791): `deck_reports.ts` mounts `POST /api/decks/proposals/:uid/report` (a founder's report of their own deck rail proposal; never a support session) after `deck_quotes.ts` and before `decks.ts` (its `mount` export, #4105), and HQ's queue at `/api/admin/deck-reports` (`GET /`, `POST /:uid/resolve`, `requireHqAdmin`). Store `deck_proposal_reports` (migration 733). It refunds nothing. #4188 (D4155 K1): the queue's rows name the founder (uid and name, never an email), the deck version, the card, what was asked and the words before and after; `GET` takes `model` and `reason` and answers `counts` (null when unreadable, never 0); resolve requires a note of at least 10 characters, audited with the admin's name. `deck_new.ts`'s pinned quotes and the owner's daily ceiling are `../services/decks/runQuotes.ts`. See `documentation/architecture/decisions/D1540.md`.

D1563 (#3810): `deck_imports.ts` mounts `POST /api/decks/imports?project_id=` (Start from › Import a document) before `decks.ts` (its `mount` export). Paste, DOCX and PDF become New deck's outline proposal (`../services/decks/documentOutline.ts`; a DOCX or PDF is read first by `../services/deckExtract.ts`'s `extractDeck`, the router's metered conversion), which then builds through `deck_new.ts`'s `/generate`. A .pptx becomes one editable card per slide (`../services/decks/pptxCards.ts` over D11's `pptxTemplate.ts`), switched by `deck:pptx_import`. Both write the venture's one unkept proposal through `deck_new.ts`'s `writeProposal`. No model reads the document here. See `documentation/architecture/decisions/D1563.md`.
D1589 (#3836): `deck_stage_norms.ts` mounts a venture's stage norms (migration 746) — `GET /api/decks/stage-norms?project_id=&stage=`, `POST /api/decks/stage-norms`, `PUT` and `DELETE /api/decks/stage-norms/:uid` — after `deck_reports.ts` and before `decks.ts` (its `mount` export, #4105: `before: [decks]`), so `GET /:id` cannot answer `/stage-norms`. `projectOwned` decides; writes need `write: true`. A norm without its source or sample size is refused, and a stage with no row reads "No stage benchmark recorded". The rules are `../services/decks/stageNorms.ts`. See `documentation/architecture/decisions/D1589.md`.

D4155 K5 (#4192): `admin_deck_stage_norms.ts` mounts HQ's stage norms at `/api/admin/deck-stage-norms` (its `mount` export, no `before`): `GET /?stage=&status=`, `POST /`, `PUT /:uid`, `POST /:uid/retire` and `GET /projects/:id` (a venture's own norms, read-only), behind `requireHqAdmin`. Every write needs `source` and a reason and writes one admin audit row; migration `202611022230`. `deck_stage_norms.ts` now refuses an admin's write (403 `hq_read_only`).

D1409 (#3695): `article_assist.ts` mounts Eadwyn's writing options on an article — `POST /api/articles/:id/assist/quote` and `POST /api/articles/:id/assist` — before `articles.ts` at `/api/articles`. Each press is one of eight rail options on "<Profile> · Articles" (`../services/articleAssist.ts`), quoted, run once through `run()`, charged to the presser, and kept as one `ai_rail_proposals` row; nothing writes the article. The gate is `loadOwned` (the author or an admin), not published, not a support session. Part 2 adds the images: `POST /api/articles/:id/images/quote`, `/images/generate` (at most four, each one run of the `article_image` task, stored at `articles/<id>/img-<uuid>.<ext>` with one proposal) and `/images/:uid/discard`; `articles.ts`'s `POST /:id/cover` also takes `{ image }`, a copy of one of the article's own images. See `documentation/architecture/decisions/D1409.md`.

D1490 (#3904): `admin_event_syndication.ts` mounts HQ's event syndication at `/api/admin/event-syndication` (channel accounts, settings, the log), before the `/api/admin` catch-all. `event_syndication.ts` mounts one event's listings at `/api/events/:id/syndication…`, before `events.ts`, gated by `events.ts`'s exported `canManage`. `events.ts` (PATCH, cancel) and `admin_events.ts` (approve, unpublish, cancel) call `../services/eventSyndication/hooks.ts`, which never fails the event write. See `documentation/architecture/decisions/D1490.md`.

D1493 (#3906): `event_syndication_assist.ts` mounts Ask on one event's syndication at `/api/events/:id/syndication/assist` (and `/quote`), next to `event_syndication.ts` and before `events.ts`, behind the same `canManage` gate (`managed`, exported from `event_syndication.ts`). A run leaves proposals only; it never writes `event_syndications`. See `documentation/architecture/decisions/D1493.md`.
D1406 (#3892): `articles.ts` serves the author's revision reads — `GET /api/articles/:id/revisions` and `GET /api/articles/:id/revisions/:rev` — behind `loadOwned`, with a support session refused 403; the admin's twins stay in `admin_articles.ts`. Its `PUT /:id` writes an `autosave` revision at most once per 15 minutes of body edits, and its author shape carries `publish_at` with who set it by name. See `documentation/architecture/decisions/D1406.md`.

D900 (#2679), the check: `deck_check.ts` mounts `GET /api/decks/checks` (each version's last check, `checked: false` for one never checked), `GET` and `POST /api/decks/:id/check` (D1264's claim check on that version, written to `raise_claims` with `surface = 'deck'` and stamped in `deck_checks`; Stale from the version's bindings), and `POST /api/decks/:id/claims/:uid/use-record` (the record's figure swapped in and saved as a new version), before `deck_sources.ts` and `decks.ts`. Only the venture's founder runs or swaps; other readers read states. "Keep mine, with a note" is `POST`/`DELETE /api/cycles/raise/evidence/claims/:id/note` in `cycle_raise.ts` (`../services/raiseClaimNotes.ts`). See `documentation/architecture/decisions/D900.md`.

D1499 (#3749), The Grid: `deck_grid.ts` mounts `GET /api/decks/:id/grid` beside `deck_check.ts` — the deck's aspect (16:9 or 4:3), slide, frame, cell, 8 px baseline, the 17 structures and each card's structure and areas (derived from its blocks for a card saved before v2), every area with its box from `../services/decks/structures.ts`'s `boxOfAt`. Read by whoever may read the deck (`projectOwned`); writes nothing. See `documentation/architecture/decisions/D1499.md`.

D1538 (#3787), typed figures: `deck_typed_values.ts` mounts `GET`, `PUT` and `DELETE /api/decks/:id/typed-values[/:key]` beside `deck_grid.ts` — the venture's typed figures (migration 734), each Stated with who typed it; read by whoever may read the deck, written with write access and never by a support session. See `documentation/architecture/decisions/D1538.md`.

D1562 (#3809), the deck brand kit: `deck_brand_kit.ts` mounts `PUT /api/decks/brand-kit?project_id=` (the kit of migration 737, replaced whole: an OFL font pair `{ display, body }`, palette roles, image style, up to three kept-image references and a logo uid; write access) and `POST /api/decks/:id/apply-brand` (one new version: theme `brand`, the font pair, the logo corner and the art direction; no model and no charge; a contrast failure is named and nothing is written), before `decks` through the route registry. The read stays `decks.ts`'s `GET /brand-kit`, which adds `kit.deck`, `font_options` and `pick`. See `documentation/architecture/decisions/D1562.md`.

D1543 (#3781), venture-record elements: `deck_venture_elements.ts` mounts `GET /api/decks/:id/venture-elements[/:element]` (team grid and bios, use of funds, round terms, cap-table totals, logo wall, interview quote, each from records with its Source and grade and no model, or refused by its gate: `no_consent`, `no_permission`, `totals_only`, `not_included`, `subject_to_counsel`, `quotes_not_switched_on`) and `GET`/`POST /api/decks/:id/logos`, `PATCH`/`DELETE /api/decks/:id/logos/:key` (migration 732's logos with a permission flag) beside `deck_typed_values.ts`, before `decks`. Read by whoever may read the deck; logos written with write access, never by a support session. `decks.ts`'s `PUT /:id` and `deck_draft.ts`'s card `PATCH` refuse an unpermitted logo or an unconsented quote (409, `../services/decks/saveGates.ts`). See `documentation/architecture/decisions/D1543.md`.
D1523 (#3775), figure badges: `deck_figures.ts` mounts `GET /api/decks/:id/figures` after `deck_typed_values.ts` — every figure on the version, Linked, Stated, Uncited or Not recorded, and the counts, from `../services/decks/figures.ts`. Read by whoever may read the deck (`projectOwned`); the editor's alone (Present, share links and exports never call it); writes nothing. See `documentation/architecture/decisions/D1523.md`.
D1501 (#3751): `deck_draft.ts` mounts `PATCH /api/decks/:id/cards/:uid` and `GET`/`DELETE /api/decks/:id/draft` beside `deck_grid.ts`, before `decks`: a version's working copy, card by card (migration 715), so a paid result is never lost to a closed tab. A card's PATCH needs `If-Match: <rev>` (0 for its first copy; 428 without it) and is one conditional statement, so a stale revision is 409 `card_rev_conflict` with the server's copy. `PUT /api/decks/:id` reads `If-Match: <version>` too: a stale one is 409 `deck_version_conflict`, the same body #3748's stale base answers (`versionConflictBody`: current, `rev`, the server's copy). Readers read the draft and writers change it (`projectOwned`); nothing else reads `pitch_deck_cards`, so no share link, export or reader sees it. See `documentation/architecture/decisions/D1501.md`.

D1502 part 2 (#3753): `deck_batches.ts` mounts `GET /api/decks/areas/batches/:uid`, `GET …/events` and `POST …/cancel` beside `deck_grid.ts`, before `decks`: a deck generation run read to resume it, followed live from its `DeckGenRoom`, and stopped by the member who started it. Readers are the deck's (`projectOwned`); a run they may not read is 404. Runs start through `cloudflare-worker/src/services/decks/genRooms.ts`'s `admitDeckRun`, never from here. See `documentation/architecture/decisions/D1502.md`.

D1512 (#3764): `deck_areas.ts` mounts `POST /api/decks/:id/areas/quote`, `POST /api/decks/:id/areas`, `GET /api/decks/:id/areas/proposals`, `POST /api/decks/:id/areas/:card_uid/:area_id/accept` and `POST /api/decks/:id/areas/proposals/:uid/discard` beside `deck_batches.ts`: Generate into areas, one quote and one run under one hold, as proposals that nothing places until Accept. The deck's writers only (`projectOwned` with write). See `documentation/architecture/decisions/D1512.md`.

D1521 (#3773): `deck_instruct.ts` mounts `POST /api/decks/:id/areas/instruct/quote` and `POST /api/decks/:id/areas/instruct` beside `deck_areas.ts`: an instruction or one action (shorten, expand, rewrite, more visual) on up to six areas of one card, quoted and run as one batch under one hold and one Idempotency-Key, answered as #3764's proposals for the selected areas only. An instruction that names a figure is 422 before any quote. The deck's writers only. See `documentation/architecture/decisions/D1521.md`.
D1516 (#3768): `deck_narrative.ts` mounts `POST /api/decks/narrative/outline` and `POST /api/decks/narrative/build` beside `deck_areas.ts`. The outline returns the stage's cards with recorded proof, their grid plan, the theme and template picked, and the `deck_build` quote. The build saves a version that is not current, bound to the narrative version it read, and runs one `deck_build` run over every area under one hold, as #3764's proposals (`insertProposals`, shared with `deck_areas.ts`). The venture's writers only. See `documentation/architecture/decisions/D1516.md`.
D1600 (#3879): `deck_batches.ts` also mounts `POST /api/decks/areas/batches/:uid/retry-failed` (a new run of only the failed areas, under what is left of the first run's quote; its starter only, with an `Idempotency-Key`), `GET /api/decks/:id/batches?state=done&unseen=1` (the return banner, for the deck's writers) and `POST …/seen`. Retrying admits through `admitDeckRun`, so it is a run-starting path under `deck_generate`. The work is in `cloudflare-worker/src/services/decks/batchFollowUp.ts`. See `documentation/architecture/decisions/D1600.md`.
D1577 (#3824): `deck_coedit.ts` mounts `PATCH /api/decks/:id/cards/:uid/areas/:area`, `POST /api/decks/:id/restore-card` and `GET /api/decks/:id/presence` (and `/presence/ws`) right after `deck_draft.ts`, before `decks`. An area save applies one area onto the card's working copy as the server holds it now and retries on a moved `rev`, so two members on different areas never lose an edit and two on one area get 409 `area_conflict`. Single-slide restore writes a new version with one card from an older one and nothing else changed. Presence runs in `DeckPresence` (`../durable-objects/deck-presence.ts`), bound as `DECK_PRESENCE` once the owner approved its cost; a Worker without the binding answers 503 `presence_off`. See `documentation/architecture/decisions/D1577.md`.

D1581 (#3828): `deck_remote.ts` mounts itself (`mount`, before `decks`): `POST /api/decks/:id/remote/pair`, `GET`/`DELETE /api/decks/:id/remote`, `GET /api/decks/:id/remote/ws` (Present's socket), `POST /api/decks/remote/join` and `POST /api/decks/:id/remote/step`. A phone paired by a six-digit code (ten minutes, one join) moves Present through `DeckRemote` (`../durable-objects/deck-remote.ts`). Every route needs a member who may read the deck; a member who cannot gets the wrong-code answer at the join. Pair and join sit under fail-closed buckets. Without the `DECK_REMOTE` binding every route is 503 `remote_off`. See `documentation/architecture/decisions/D1581.md`.
D1503 (#3754): `deck_element_models.ts` mounts `GET` and `PUT /api/decks/:id/element-models` beside `deck_grid.ts`, before `decks`. For each grid element they answer its suggested models (at most three), the rest under `more`, the stored pick and the model the next run uses (`../services/decks/elementModels.ts`, `resolveElementModel`). A PUT stores the deck's pick or the caller's own, and HQ's lock refuses it with 403 `role_locked`. `elementModelFor` is what `deck_new.ts` (`/generate`, the quote, regenerate-card) and `deck_images.ts` call to pick each run's model. See `documentation/architecture/decisions/D1503.md`.

D1549 (#3796): `deck_model_presets.ts` mounts `GET` and `PUT /api/decks/:id/model-presets` beside `deck_element_models.ts`, before `decks` (the deck's preset, Fast, Balanced, Best or Custom, per element group, and the groups HQ locked), and `GET` and `PUT /api/admin/ai/deck-models` (HQ's org default and lock per group, a Super Admin's with a recent step-up, audited). Both write `deck_model_picks`. See `documentation/architecture/decisions/D1549.md`.
D1509 (#3760): `admin_feature_flags.ts` mounts `GET` and `PUT /api/admin/feature-flags`, HQ's switches for The Grid (`grid_generate`, one per element, one per model; migration 723). What each flag does is `../services/featureFlags.ts`, read by `ai.ts` (`GET /api/ai/rail`, the pick), `deck_element_models.ts` (both routes and `elementModelFor`), `deck_new.ts` (the one press and Body's words) and `deck_images.ts`. See `documentation/architecture/decisions/D1509.md`.
D1522 (#3774), the stage plan: `deck_stage.ts` mounts `GET /api/decks/:id/stage-plan?stage=&investor_type=` beside `deck_grid.ts` — the order for the deck's stage and investor type, a why line per card and the missing-proof warnings, from `../services/decks/stagePlan.ts`. Read by whoever may read the deck (`projectOwned`); bank-derived sources only for the founder (`mercuryFor`). No model, no charge, writes nothing. See `documentation/architecture/decisions/D1522.md`.
D1560 (#3807): `deck_transform.ts` mounts `POST /api/decks/:id/transform/quote` and `POST /api/decks/:id/transform` (`{ action, cards?, language? }`: `speaker_notes`, `proofread`, `fix_slide` on one card, `translate`) after `deck_assist.ts` and before `decks.ts`. Each call is one `run()` under its rail option (`deck:notes`, `deck:proofread`, `deck:fix-slide`, `deck:translate`), quoted and held, leaves one `ai_rail_proposals` row and writes no version; a block whose figures changed is listed in `dropped`, and a translation outside Llama Guard's languages carries `warning`. The founders only (`projectOwned` with `write`). See `documentation/architecture/decisions/D1560.md`.
D1584 (#3831): `deck_update_reuse.ts` mounts `GET /api/decks/:id/derive-update` (the version's tiles bound to an update's five figures, refreshed from the latest **sent** investor update: a proposal, nothing written; write access) and `GET /api/decks/:id/changes-since` (what changed between this version and the current one, for pd35's "Changes since vN"; read access), through the route registry (#4105, its `mount` export). The rules are `../services/decks/updateReuse.ts`.
D1557 (#3804): `deck_critic.ts` mounts `POST /api/decks/:id/critic/quote` and `POST /api/decks/:id/critic` (`{ investor_type?, stage? }`) after `deck_assist.ts` and before `decks.ts`. The rule findings (A23's stage rules, Not backed figures, a market with no source) are free and always answered; the critic's own findings are one `run()` under `deck:critic` (a reason option) on a model of another family than the writer's, and a stage benchmark is cited only when the venture recorded a norm ("No stage benchmark recorded" otherwise). Nothing is written but one activity row. The founders only. See `documentation/architecture/decisions/D1557.md`.

D1552 (#3799): `deck_critique.ts` mounts `POST /api/decks/:id/critique/quote` and `POST /api/decks/:id/critique` (`{ vision? }`) after `deck_critic.ts` and before `decks.ts`: ⋯ › Whole deck › Fix with critique. The free checks (density, fit, the theme's contrast, image-style drift; `../services/decks/critique.ts`) always answer. Each block to shorten is one `run()` under `deck:shorten` (`rail_write`), kept as a rail proposal on `deck:<id>` in the shape a card's Shorten leaves, so the Ask's "Waiting for you" offers it with Accept and Accept all; nothing is placed. A shortening that names a figure the text did not, or still does not fit, is left for the founder with why. The vision pass (DK9, `rail_vision`) reads each card rendered by the deck's print page, on a model of another family than the writer's, only with the `BROWSER` binding; otherwise it says why. The deck's writers only (`projectOwned` with write). See `documentation/architecture/decisions/D1552.md`.

D1559 (#3806): `deck_qa.ts` mounts `GET /api/decks/:id/qa` after `deck_critic.ts` and before `decks.ts`: the deck's likely investor questions, the venture's real objections first, then the critic's free rule findings (`deck_critic.ts`'s `readAll`), each answer bindings to its records with no figure a binding does not carry (`../services/decks/deckQa.ts`). No model, nothing written; the founder alone (`deck_check.ts`'s `reader`). Kept answers are written by `cycle_raise.ts` (`PUT`/`DELETE /narrative/questions/:question/answer`, migration 736). See `documentation/architecture/decisions/D1559.md`.

D1553 (#3800), Remix: `deck_remix.ts` mounts `POST /api/decks/:id/remix` (`{ card, remove? }`) beside `deck_grid.ts` — four layouts for the posted card (its unsaved edits included, sanitised as a save would be) and, with `remove`, the card after pd5's reflow, from `../services/decks/remix.ts`. Read by whoever may read the deck (`projectOwned`). No model, no hold, no charge, works with AI paused, writes nothing. See `documentation/architecture/decisions/D1553.md`.

D900 (#2679): `deck_review.ts` mounts `POST /api/decks/:id/review` (a version's own review, each point naming a card, with the run's cost) and `GET /api/decks/:id/reviews` (the venture's reviews per version, the first reader of `deck_review_history`), after `deck_notes.ts` and before `decks.ts`. Founders run a review; an Admin and the Super Admin read. The review is `../services/deckVersionReview.ts`; uploads and pasted text stay `deck_reviewer.ts`'s. See `documentation/architecture/decisions/D900.md`.

D653: `round_calls.ts` mounts `/api/round-calls`. Every operational route checks the default-off flag. Founder writes require venture ownership and verified active-company scope; investor reads/responses require active investor role, approved KYC and recipient entitlement; counsel reads/approval require HQ plus Super Admin, with fresh step-up on approval writes. D686 (#1594) adds owner counsel requests and the independent Super Admin counsel queue (registered before the UID route); request notices are emitted only after the winning audited write commits. Structured key terms, commitment dates and privacy-limited audience facts are stored/read by the Worker. Actual writes record the actor in activity_logs. `portfolio_updates.ts` links capital asks to an open private call without granting additional access.

D667 (#1497): the assistant interview tools are service functions in
`../services/assistantInterviews.ts`, registered through D669's common callTool gate on #1496's MCP server, not
routes of their own. Two routes here changed:
- `founder_validate_structure.ts`'s `GET /sessions/:id/placements` now gives
  each placement and run a `source` (`assistant` or `studioos`) and the
  assistant's `submitted_via_name`.
- Deleting a session (`founder_validate_sessions.ts`) now deletes its pending
  proposals. See `documentation/architecture/decisions/D667.md`.

D757 (#1897): `founder_validate_structure.ts`'s accept response gains `pain`
(`mention` and `group_id`) for an accepted pain, and `GET
/sessions/:id/placements` gives each pain its `theme` and, once that theme is
deleted, `theme_missing`.

D666: `mcp_consent.ts` mounts `/api/mcp/consent` and `/api/connectors/assistants` (the latter before the connector router). They are the SPA's half of connecting an AI assistant: read, approve or deny a parked authorization request (single-use, ten minutes), list the caller's grants and revoke one. The MCP server and its OAuth endpoints are not routers here: `../index.ts`'s `fetch` sends `/api/mcp`, `/api/oauth/*` and the two `/.well-known/oauth-*` paths to `../mcp/oauth.ts` first. Everything is 404 with `MCP_SERVER_ENABLED` off.

D686 (#1592): `integrations.ts` returns the signed OAuth destination `/build/connect`, exposes connector `feed_modules` and `last_error_at`, and keeps existing connections syncing on Free. Google Calendar, Microsoft and LinkedIn accept the literal Build return token in their existing callback flows.

D753 (#1878): `catalogueEntry` builds each catalogue item for `/available` and for `GET /directory/:key`, the descriptive page read registered above `/:key`. The page fields come from `../integrations/connectorPages.ts` through the registry. `crunchbase.ts`'s `connect_path` and the onboarding checklist's `ef.stripe`, `ef.plaid` and `inv.crm` steps link to `connectorPagePath(key)`, the connector's own page (#1946).

D6713: the compliance wizard's pack read and the legal entity pack door use
`formationPacks.ts`/`formationCatalogue.ts`. A catalogue form with no pack gives
an empty list; an unsourced rule never creates a dated compliance event.

D691 (#1696): Grow obligation routes use the production `compliance_events`
columns (`due_date`, `completion_status`), translate the existing API keys in
TypeScript, require a due date and record manual provenance and the entity’s
jurisdiction. Duplicate event/date writes return 409.

D886 B1 (#2579): `meeting_bot_callbacks.ts`, mounted at `/api/meeting-bots`,
accepts bounded HMAC-authenticated events and one-use audio uploads, then forwards
them to `MeetingBotRun`. It uses no member session or provider credential.
`founder_validate_sessions.ts` supplies the authenticated creator-only dispatch,
status and stop routes; consent withdrawal and deletion stop the bot too.
See D886 §12 for the concrete contract and feature gates.

D886 B7: the sessions router adds creator-only `…/bot/participants` for the saved
roster. The meetings router accepts `auto_send_bot:false`, otherwise queues B1
for the consented session at the scheduled start. Bot refusal is separate from
successful call creation; cancellation stops the bot before the provider call.

D1168 (#3081): `admin_platform.ts` mounts `POST /api/admin/platform/storage/backfill-sizes`, an audited, bounded metadata-only batch for HQ Super Admin with TOTP and recent step-up. Discovery cursors stay in D1; only counts leave the route.

D886 B10 (#2588): `admin_platform.ts` mounts Super Admin-only
`/meeting-bots` count/charge reads and `/meeting-bots/test` dispatch/timing reads.
Dispatch requires TOTP plus recent step-up and calls B1's service with the
operator's own consented session; status events supply content-free timings.
#3708 adds `/meeting-bots/diagnose` (start, TOTP plus step-up), `/diagnose/:id`
and `/diagnose/:id/screenshot` (reads, the starter only), and
`meeting_bot_callbacks.ts` takes the container's signed
`/diagnostics/:id/{report,screenshot,probe}` (`../services/meetingBotDiagnose.ts`).

D1128 (#3008): `persona_segments.ts` adds HQ-only `POST /` creation and the
admin `GET /:key/completion` count. `personas.ts` exposes authenticated
`GET /audience-segments` (names/statuses only); `/me` includes the member’s
missing segment questions. Its existing answer route accepts an expected-primary
check for follow-up; custom stored segment IDs work in sign-up and retag.

D1011 (#2830): `admin_payments.ts` is the Payments page's Super Admin reads,
mounted at `/api/admin/payments`: the change log over the catalogue's and
Stripe's audit rows, its CSV export (a recorded reason, failing closed), and the
webhook's deliveries by hour. D1129 adds bounded `q` search to the log and
CSV, plus `/change-log/admins` (all admin ids/names, no email). `catalog.ts`
records a failed sync.

D1065 (#2935): `build_plan.ts` mounts at `/api/cycles/build/plan` before the Build router. GET reads a scoped plan; POST prepares/updates only for the venture’s founder or admitted Lab owner. Admins read; company-linked partners read only landed accepted items without a decision or pending proposal. D1066 (#2936) adds the item decisions (`/items/:uid/accept`, `PATCH /items/:uid`, `/items/:uid/dismiss`, `/modules/:module/accept`), founders only, and exports `buildEvidenceRoutes`, mounted at `/api/cycles/build/evidence` for each Build row's trail. D1071 (#2941) adds Eadwyn's wording: `POST /word` (one metered `draft:build/plan` run, founders only, stored as a wording row on `build_plan:<uid>`), `GET /word`, and `/word/:uid/keep` and `/word/:uid/discard`; an item's wording is kept by `PATCH /items/:uid { wording }`. D1068 (#2938) adds Send to… and Back in: `POST /handoffs` (founders only; the link or the Markdown, recorded), `GET /handoffs` (the text for founders only), `GET /links` (a partner sees links only), `/links/:uid/accept`, `/links/:uid/dismiss`, and `POST /items/:uid/link` (a link by hand).

D971 (#2756): `admin_lab_operations.ts` is mounted by `admin_cohort.ts` under
`/api/admin/cohort`: read-only `/settings` and `/activity`, both Admin gated.
The latter filters/paginates one safe projection of existing stores and never
returns staff identities or free-form audit payloads. An unavailable source is
503, never an empty successful log. Reads create no schema or data.

D1105 (#2985): `data_room.ts` adds the owner's and a co-founder's `GET /:projectUid/activity` (any period, by investor, paged), `GET /:projectUid/activity.csv` and `GET /:projectUid/checklist`, from `../services/dataRoomActivity.ts`; migration 596 records each file's source (`document`, `connector`, `signed`). See `documentation/architecture/decisions/D1105.md`.

D1102 (#2982, part): `data_room.ts` keeps founder details and mutations owner-only.

D1089 (#2954): `data_room.ts`'s upload stores through `storeDataRoomFile` (the storage guard, the derived key, the row, its log and the notice), which a Notion snapshot calls too, so a file reaches the room one way only.
The ordinary admin GET returns scoped aggregate counts and checklist coverage,
with unavailable blocks explicit and no file names, investor identities or access
rows. `POST /:projectUid/support-read` takes an admin's required reason and must
write a founder-visible activity row before loading read-only details; it also
calls `logAdminAction`. It grants no subsequent write permission. Admins cannot
use legacy investor grants through `/shared` instead. The data-room spec in
`../services/records/raise.ts` uses the same owner-only gate. File uploads default
to NDA when visibility is omitted; explicit Open remains allowed for the owner.
D1102 part 2: `cycle_raise.ts`'s data-room paths (the overview's data-room card,
`GET /modules/data-room`, `PUT /data-room/files/:id/checklist`) take that rule too;
a non-owner's overview card is `data_room.ts`'s `roomSummary`. `projects.ts`
(`PUT /:id`, `data_room_nda_choice`) and `decks.ts` (`PUT /:id`, a changed NDA flag
only) store the founder's NDA choice, migration 608.

D1091 (#2956): `google_workspace.ts` mounts `/api/connectors/google-workspace`: scoped chosen files, draft mapping, Stop using and ephemeral five-row preview. Calendar adds `/google/workspace-files/connect`; Google tokens stay in its one store. Support sessions are refused. See `../services/google/README.md`.
D1093 (#2958): `build_google.ts` mounts `/api/cycles/build/google` before the Build cycle's routes: From Google on Solution design and Product roadmap, the sync, and a spec Doc's Accept and Dismiss, on `google_workspace.ts`'s scope check. See `../services/google/README.md`.

D1385 (#3731): `posthog.ts` mounts `GET`/`PUT /api/connectors/:uid/posthog-projects` (the one PostHog project each venture reads) ahead of the integrations router. The connection's own member only; a support session is refused; a link needs venture write access and the company switched on, and a venture linked through a teammate's PostHog is named, never taken over.

D1609 (#3731 part 2): `posthog.ts` also serves `GET /api/connectors/:uid/posthog-insights` and exports `posthogCycleRoutes`, mounted on `/api/cycles` ahead of the cycle routers: a module's From PostHog (team only), tracking an insight, untracking, deleting a fact, and Accept or Dismiss on a proposal. Tracking, Accept and Dismiss are the member whose PostHog serves the venture; untracking and deleting are any team member who may write it. D1605 (part 3): `POST /:section/posthog/sync` runs the section's registered sync (Validate's first), and `GET`/`PUT /validate/posthog/surveys[/:id/marks]` mark which survey question means what; all three are the serving member's, outside a support session.

D1086 (#2951): `notion.ts` mounts `/api/connectors/notion` (search, the sources a founder picks with their field map, Stop using, a five-row preview that stores nothing) ahead of the integrations router, and its `notionCycleRoutes` on `/api/cycles` (`/:section/notion`: the read, Sync, Accept, Dismiss and Delete) ahead of the section routers. The sync itself is `../services/notion/sync.ts`. Every write checks the owner, the venture and the company; a support session is refused.

D1325 (#3486): `fills.ts` mounts `/api/fills`: `GET /sheet?page=&form=&project=&record=`, the Fill with Eadwyn sheet's read. Per field of a FILL_FIELDS form: the value now and its mark (`../services/fills/provenance.ts`' `marksForRows`), what each source has waiting (`../services/fills/sources.ts`), the never-fill flag and the trigger; then each source's state and as-of, and Eadwyn's quote. A reader and a support session get marks and no trigger; each block that fails is `unreadable` on its own. No model runs; part 3 (D1326) adds the run, the record and the undo.

D1326 (#3487): `rail_run.ts` mounts `/api/ai/rail` for `POST /run`, D720 §7's run path with its `form` handler (a stream of `meta`, `guard` and `done`; proposals only, never the record). `fills.ts` adds `POST /record` (after the form's own Save, keeps only fields equal to what was proposed), `POST /rows/accept` (Accept all, at most 50, each through its form's writer) and `POST /:id/undo` (only while the field holds the fill).

D1133: `billing.ts` mounts `/alerts/:id/pay` and `/alerts/:id/update-card` under `/api/billing`, both recent-TOTP gated. They prepare in-page Stripe forms for the caller’s open failed renewal; opening neither confirms a charge nor changes the default card.

D1135: `company.ts` adds member self-leave and validates create/rename; `projects.ts` counts live ventures, adds owner restore within 30 days and sends email-mode team invitations.

D1123: `admin_lab_operations.ts` adds `/cohorts/:cohort/capacity`, the latest stored capacity event for SL6, separately from current Settings. It never returns free-form event details.

D892 §6 (#2673): `admin_billing.ts` mounts `POST /subscriptions/reconcile-incomplete` under `/api/admin/billing`, the owner-run repair of founder and investor rows left at `incomplete`. A dry run unless `dry_run: false`; a dry run needs a Super Admin, a write the write bar and a reason; every run is audited, one that fails part-way included. The owner runs it against production, straight after the deploy.

D1176: `cycle_use_of_funds.ts`, mounted by `cycle_raise.ts` under `/api/cycles/raise/use-of-funds`, serves the plan, scenarios/compare, milestones, hire edits and Base split. Founder/admin and company scoped; support is read only, Mercury stays the founder's own. D1177 (#3104) adds `GET /history`: the plan's `raise.use-of-funds` activity, newest first, 20 a page, with who and an admin flag; Mercury rows are the founder's alone.

D1206 (#3172): `calendar.ts` applies Investor Professional only to
IC creation; calendar reads, including the token subscription, remain available
on every plan. Studio/All studios are separate read-only Admin/Super Admin
scopes with explicit availability; personal ownership and deal-party gates
still govern every sync, push and export.
D4154 C1 (#4196): each scoped item also carries `owner`, `company`, `where`,
`open_href` and, on `scope=all`, `studio`; `can` stays all false.

D1231: `kyb_admin.ts` mounts at `/api/kyc/businesses` before `kyc.ts`.
The admin queue and case reads keep sensitive fields masked; each showing and
R2 document view is audited. Decisions, owner links, import actions and uploads
require step-up and an unsuspended studio. Licensed studios require Super Admin.
Migration 616's views discover company, corporate and imported source records.
Each authorized staff-scope view calls the existing admin audit helper with
only its scope and normalized date window; no event content is recorded.

D1237 (#3250): `deals.ts` records the verified firm on a room request; the
unique investor/deal row cannot be claimed or removed from another selected
firm. The Free quota and join/leave exceptions live in
`../middleware/requireInvestorTier.ts`; the deal listing stays Professional.
The INSERT enforces the global allowance atomically. Investor list rows carry
`can_read` from the existing invited-or-committed reader for safe room links.

D1051 (#2902): `billing_checkout.ts` mounts `/checkout/quote`, `/checkout/start` and `/checkout/status` under `/api/billing`, before `billing.ts`. One checkout for a new plan or a change: an upgrade now and prorated, a downgrade scheduled for the period end, a saved card or a change behind TOTP and step-up. The old hosted checkouts stay until their callers move (#2905).
| File | Purpose |
| --- | --- |
| `deal_insights.ts` | D1151: NDA-gated per-deal Team, Market and Traction reads. |

D1319 (#3480, part 1 of #2400): `publish.ts` mounts `/api/publish`: founder publishing to an outside service — destinations and their per-company switches, drafts, a preview and check per destination, the confirm, the sent history, Retry, Check, Mark as not sent, Retract and Mark as removed. Only the venture's founder, through their own connection, never a support session; the team reads the history. The rules and the send's state machine are `../services/publishCore.ts`; the check is `../services/publishLint.ts`. Nothing sends unless the founder presses Send. D1333 (#3481, part 2): `POST /drafts` with no text is pre-filled by its module's builder (`../services/publishSources.ts`); `cycle_grow.ts`'s overview and module reads carry the Publish to… gate (`publish`, `parts.publish`), and `portfolio_updates.ts` adds `GET /:uid/publish` and `POST /:uid/publish-draft` for a sent update.

D1322 (#3483, part 4 of #2400): `publish.ts`'s `POST /drafts/from-proposal/:proposalUid` is Use this draft — the founder's own `draft:publish` proposal (`../services/railProposals.ts`) becomes one `publish_drafts` row with `origin = 'eadwyn'`, once per proposal. It never previews, confirms or sends; Discard is D780's decide.

D1350 (#3565): `linkedin.ts` also keeps the member's connection (`linkedin_connections`, with the scopes LinkedIn granted and never a token), reports its status, scopes and last import job on `GET /api/linkedin/status`, revokes and audits on `POST /api/linkedin/disconnect` (`delete_imported` deletes only the contacts LinkedIn alone gave), and reads the member's own import jobs on `GET /api/linkedin/imports[/:uid]`. Migration 651; `cloudflare-worker/src/services/linkedinConnections.ts`. See `documentation/architecture/decisions/D1350.md`.

D1351 (#3566): `contact_imports.ts` is mounted at `/api/contacts` ahead of `contacts.ts`, on `/import/*` and `/book/*`: LinkedIn's Connections.csv parsed on the server (`POST /import/linkedin-csv`, multipart, 5 MB; `?preview=1` writes nothing), the member's suggested duplicates (`GET /import/reviews`, `POST /import/reviews/:uid/merge|keep|dismiss`) and notes and follow-ups on a row of their book (`/book/:id/notes`, `/book/:id/tasks`). The rules are `../services/linkedinCsvImport.ts`; every statement binds the member, and a support session may preview but not write. See `documentation/architecture/decisions/D1351.md`.

#3626: `ai_modules.ts`, mounted by `ai.ts` at `/api/ai/modules`, lists the caller's module/model connections (`GET /?page=`), quotes (`POST /quote`) and runs (`POST /run`) bounded operations over supplied material. The authenticated member supplies the persona and charged account; no record ids or cross-user store reads. Every run uses the shared AI router, guard, switches and budget settlement. #3936 (D1478 task 2, part 2): a voice or transcription run may name its speech job (`job`), whose rules the router's `speechChoice` applies; a job of another kind is 400 `invalid_input`.

D1421 (#3699): `studio_layout.ts` is mounted at `/api/studio`: `GET /modules` (this profile's Studio modules, each with `locked_by_plan`), `GET`/`PUT /layout` and `POST /layout/reset` (the member's saved layout in `studio_layouts`, or the default when there is no row). The member is the session's; an admin names the previewed profile with `?profile=`. The registry and its derived locks are `../services/studioModules.ts`.

D901/D904/D1603: `deck_exports.ts` is mounted at `/api/decks` before `decks.ts`. It holds the HTML export (`POST /:id/export/html`), the Google Slides export (`POST /:id/export/google-slides`), the slides-suite export (`POST /:id/export/odp`, an OpenDocument Presentation from `../services/decks/odp.ts`, #3882), the export ledger read (`GET /:id/exports`), and the middleware that records the PDF and PowerPoint files `decks.ts` answers. Every format writes one `deck_exports` row (migration 537, widened by 754) before its file is handed out.
D1594 (#3863): `studio_layout.ts`'s layout reads carry `revision` (migration 750) and name every saved module that left in `dropped` (`not_offered` with its last known title from `RETIRED_TITLES`, or null; `plan` with its title and plan), so a locked module never blocks Done; `PUT /layout` requires `expected_revision` and answers 409 `stale_layout` to a stale copy, writing nothing. See `documentation/architecture/decisions/D1594.md`.

| File | Purpose |
| --- | --- |
| `work_board.ts` | D1614 W1 (#3969): a project's Work board, item and move routes, mounted by `agent_engine.ts` ahead of E1's handlers under the same gates (`AGENT_ENGINE`, `TEAM_AGENTS_ENABLED`). `GET /:scope/:id/work/board`, project `POST /:scope/:id/tasks`, `GET`/`PATCH /tasks/:uid`, `PATCH /tasks/:uid/move`, `PUT /tasks/:uid/deps`. Project scope only: a company board is 404, and a company task falls through to E1 unchanged. Migration 762. |
| `deck_model_presets.ts` | D1549 (#3796): a deck's preset per element group and the groups HQ locked (`/api/decks/:id/model-presets`), and HQ's org default and lock (`/api/admin/ai/deck-models`). |
| `work_items.ts` | D1614 W7 (#3993): a project task's timeline, comments, review, agent drafts, labels and milestones, mounted by `agent_engine.ts` beside W1's board under the same gates. Project scope only: every company path is 404. Migration 763. |
D1456 (#4014): the existing creator-only session bot read adds pattern-filtered failure detail codes from its selected run; its access and refusal behavior is unchanged.

#4420: `work_board.ts` also reads `GET /api/teams/project/:id/work/summary`, the project-only open/closed and column counts under the board’s flags and read gate.

`grow_ads.ts` (D4490) mounts `GET /api/grow/ads?project=&campaign=`: venture-gated campaign budget plans, monthly manual/Mercury spend and seven-day contact leads. Mercury remains team-only; no ad actions.
| `fund_lp_maintenance.ts` | D6237: GP-gated LP correction/removal; mounted before funds. |

D6703: `formation_cases.ts` mounts the HQ-only founder intake at `/api/formation/cases`: create/resume, read and append immutable answers. Project ownership or company edit access is checked on every call; live restricted-country matches hold the case with a generic founder message.
