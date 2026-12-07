# cloudflare-worker/sql — the canonical schema

**D1 (`studioos-db`) is the production user store.** All production accounts
live there. The SQLite file the dev FastAPI uses (`backend/app.db`) is separate
and is not kept in sync.

| Path | What it is |
| --- | --- |
| `schema_baseline.sql` | The production-derived schema for bootstrapping a fresh database. |
| `migrations/` | **Forward-only, numbered (up to 799) or stamped `YYYYMMDDHHMM_` (D4106), and the thing that actually runs.** |
| `historical/` | Legacy one-off schema scripts, kept for archaeology only. Nothing builds from them. |
| `forward-fixes/` | The rehearsed forward fix a `manual` migration names (`-- forward-fix:`, D8532). Not migrations: nothing applies them on deploy. |
| `migrations/713_pitch_decks_unique_version.sql` | #3748: preserve and renumber duplicate deck versions, choose one current row per project, and enforce unique versions/current rows. |
| `migrations/716_deck_area_batches.sql` | D1502 (#3753): a deck generation run (`deck_area_batches`, one active per deck, `idem_key` unique) and its steps (`deck_area_batch_steps`), under one quote and one parent hold. |

| `migrations/728_agent_engine.sql` | D1528 (#3847, E3 of #3742): the agent engine's six tables (runs, duties, handoffs, memory notes, custom roles, scope settings). All new tables, re-runnable; the runtime that uses them follows. |
| `migrations/730_pitch_card_blobs.sql` | D1539 (#3789, deck v2 B13): `pitch_card_blobs(hash, json, created_at)`, each card's JSON once under the SHA-256 of its canonical JSON, and `pitch_decks.card_hashes`, a version's cards as an ordered hash list. Additive; nothing backfilled; `slides` is still written during the transition. |
| `migrations/737_deck_brand_kits.sql` | D1562 (#3809, deck v2 D1): `deck_brand_kits`, one row per venture (display and body fonts, palette roles, image style, reference image uids, a logo uid). Additive; number given on the issue. |
| `migrations/760_interview_processing_failed_stage.sql` | D1456 (#4014): nullable, constrained failed processing step; existing migration ledger prevents replay. |
| `migrations/202611041613_grow_campaigns.sql` | D4447 (#4447): campaign plans, channel budgets and same-venture item links; Part A of #3722. |
| `migrations/202611041438_team_allowlists.sql` | D4422 (#4422): per-company and standalone-project model/tool lists, with actor/time; company projects inherit their parent policy. |
| `migrations/202611042009_distribution_inbox_reads.sql` | D4494: per-member, per-message Inbox receipts. |
| `migrations/202611071531_licence_revisions.sql` | D4694 (#4694): a `revision` on `licence_terms` and `licence_fee_invoices` and a `terms_revision` on `territory_licences`, so a write from a stale snapshot is refused (409) instead of replacing a newer value. Additive, default 0. |
| `migrations/202611071547_advisor_engagement_events.sql` | D4695 (#4695): `advisor_engagement_events`, an engagement's append-only renewal history (`signed`, `renewed`, `ended`), with unique indexes that make a repeated decision on one term a no-op. New table, re-runnable. |
| `migrations/202611072219_security_events_support_actor.sql` | D4691 (#4691): nullable `security_events.support_user_id`, the operator behind a gate refusal or step-up made inside a support session (0 for a branch session). Additive, nothing backfilled. |
| `migrations/202611081919_skill_release_evidence.sql` | D4533 (#4533): the release evidence of Axal's skills: a draft's declared required models, the evidence hash a review and an eval result were given on, and an HQ version's manifest in its own row. Triggers keep versions, cases, results and decided reviews as written. Additive, nothing backfilled. |
| `migrations/202611082048_ticket_filing_snapshot.sql` | D5030 (#5030): `tickets.filed_persona`, `filed_role`, `filed_licence_uid`, `filed_branch_code`, the support context a ticket was filed in, written once by the INSERT. Additive, nothing backfilled. |
| `migrations/202611082049_support_sla_policy_version.sql` | D5032 (#5032): `support_sla_policy_state`, the version of the ticket SLA tiers on this database (HQ's own, or the copy a branch applied). New table, re-runnable, no seed. |
| `migrations/202611122048_5035_recent_escalation_decisions.sql` | D5035 adds the index used to read the 25 latest escalation decisions in decision order. Migration 259 stores the answer and migration 288 stores the latest delivery outcome. |
| `migrations/202611090932_shared_licences.sql` | D5057 (#5057): `licences`, the shared licence identity for the operator (territory, white_label, master_franchise) and user (founder, investor, operating_partner, advisor) families. One row per territory licence, under its own uid and ref, backfilled re-runnably and written by trigger on every new one; `licence_program_agreements` must name a shared licence. No territory, contract or invoice row changes. |
| `migrations/202611090953_meeting_bot_runtime_startup.sql` | D5153 (#5153): `meeting_bots.runtime_stage`, `runtime_stage_at`, `runtime_version`, `runtime_error_code`, `runtime_callback_seen_at`, `runtime_start_ms`, the operator's startup facts for a run (closed code lists, no meeting content). Additive, nothing backfilled. |
| `migrations/202611090834_intro_delivery_attempt.sql` | D4604 (#4604): nullable `relationship_interactions.delivery_op_uid`, the send operation that holds an accepted introduction's delivery, so a second composition cannot resend it and a delivered one is reconciled to made. Additive, nothing backfilled. |

| `migrations/202611301643_9459_public_fund_name.sql` | D9459: guarded in-place public-name correction for the canonical Fund I; no new fund, ID or slug. |

## Adding a change

1. Write a new file in `migrations/` named by the UTC minute you write it:
   YYYYMMDDHHMM_short_name.sql (D4106), for example
   202611021015_add_widgets.sql. No number to pick, so two parallel PRs never
   collide; it sorts after every numbered file (they stop at 799) and the
   ledger applies it once. `scripts/check-sql-migrations.mjs` refuses a
   malformed name and two files sharing a number or a stamp, naming both.
2. Prefer idempotent statements: `CREATE TABLE IF NOT EXISTS`,
   `CREATE INDEX IF NOT EXISTS`. `node scripts/migrate-d1.mjs --audit` reports
   which files are safely re-runnable. `ALTER TABLE ... ADD COLUMN` is not (SQLite
   has no `IF NOT EXISTS` for columns) and that is fine — the ledger stops the
   replay — but it must be a deliberate choice.
3. Update the production-derived baseline when a fresh database must match the
   migrated schema. The old one-off scripts live in `historical/` for archaeology
   only and are not build inputs.
4. Migrations apply automatically: `predeploy` runs `scripts/migrate-d1.mjs
   --remote` before `wrangler deploy`. This is why the deploy must go through
   `npm run deploy`.

## Conventions

- **Additive.** Nullable columns, no backfill of a fact nobody recorded. An
  older row with no value genuinely has no value; filling one in invents data.
- **Money is `*_cents INTEGER`.** Never a float, never a string.
- Every table gets a `uid TEXT NOT NULL UNIQUE` for external reference, and
  `created_at` / `updated_at` as `TEXT NOT NULL DEFAULT (datetime('now'))`.
- **A data correction deactivates; it does not delete.** When rows that should
  never have been shown must go, set them inactive and say why in the
  migration's header, so an audit can still see they existed. Migration 433
  (D643) does this for the sample wellbeing experts.
- Index what you filter on. The public-feed and per-owner lookups are the hot
  paths.

D1168 (#3081), migration 605, adds measured sizes and missing-object markers to
five existing record tables, profile-file metadata in `member_files`, and the
resumable discovery checkpoints in `member_file_size_backfill_state`. It leaves
legacy sizes NULL and adds no users column. The operator backfill measures R2
HEAD metadata after deployment; the migration never reads or deletes objects.

| `migrations/202611041900_grow_campaign_details.sql` | D4483 (#4483): nullable audience/channel budget details and plain creative text; ALTERs apply once through the ledger. |
| `migrations/202611072340_platform_capacity_history.sql` | D4559 (#4559) part 2: daily deployment-metric snapshots (NULL when unreadable, never 0) and capacity alert episodes with one open row per metric. No tenant data. |
| `migrations/202611090840_licence_agreement_policies.sql` | D5052 (#5052): versioned package/program agreement policies (strategy, legal gate, included programs, required schedules), the version each licence froze, and an append-only legal history. New tables, re-runnable, no seed. |
| `migrations/202611100929_financial_events.sql` | D5299 (#5299, revenue ledger 1/6 of #5038): `financial_events`, one append-only row per Stripe or HQ financial event, idempotent on (source, source event id) and on a refund's charge and cumulative total; rows immutable but for reconciliation (triggers); `financial_event_coverage` records each source's coverage start. New tables, re-runnable, no backfill. |
| `migrations/202611112356_4662_mail_conversation.sql` | D4662 (#4662): independent sent conversation association, known same-user draft backfill and stable-order index. |
| `migrations/202611122121_4557_compute_host.sql` | D4557 part 2: request/run snapshots, execution fences and private object metadata. |
| `migrations/202611151923_6637_intro_offer_history.sql` | D6637: preserve closed offers while constraining pending pairs and legacy matches. |

| `migrations/202611151450_6424_flow_attention.sql` | D6424: a per-firm optional stale threshold and its recorded writer; no default. |
| `migrations/202611151226_6562_agreement_revision.sql` | D6562: nullable rendered terms/schedule revisions and contractual input snapshot on licence contracts; legacy agreements remain unknown. |
| `migrations/202611151315_6272_ask_history_cleared.sql` | D6272 (#6272): `research_ask_sessions.cleared_at` — Ask's Clear history hides the caller's sessions and Restore sets it back to NULL; nothing is deleted. Additive, no backfill. |
| `migrations/202611161505_6195_commitment_route_preference.sql` | D6195 (#6195): `commitments.route_preference` (direct, syndicate, fund or NULL) — the investor's preference only; the studio sets the closing line's route. Additive, no backfill; NULL reads "No preference recorded". |
| `migrations/202611150148_5454_deal_preparations.sql` | D5454 (#5454, ADP-01): `deal_preparations` (issuer company and project scope, deployment scope, independent preparation and publication states, revision pointers) and immutable `deal_preparation_revisions` (triggers). A never-released draft owns no deal row (CHECK). New tables, re-runnable, no backfill. |
| `migrations/202611161619_6960_package_service_delivery.sql` | D6960 (#6960) adds an optional, versioned HQ service description to a package item. |
| `migrations/202611171541_7116_wellness_program.sql` | D7116 (#7116) registers the global Wellness program and its personal Wellbeing link. |
| `migrations/202611161338_6925_investor_cohort_readiness.sql` | D6925 corrects the build status and original purpose of the unopened global investor cohort program. |
| `migrations/202611181350_7325_verified_global_fund_managers.sql` | D7325 (#7325): source-backed worldwide manager additions, conservative identity guards and country facets; existing vehicles, references and source verdicts survive replay. Generated from the dated research manifest. |
| `migrations/202611181335_7326_research_global_funds.sql` | D7326: independently sourced worldwide manager records; additive import with served-manager deduplication, retired-UID preservation, source review/provenance, and the verified Malaysia HQ crosswalk. |
| `migrations/202611190015_7585_research_global_funds.sql` | D7585: the next verified worldwide manager batch, reconciled with pending imports; preserves historical records, source restrictions, original evidence dates and manual HQ pins. |
| `migrations/202611270508_7744_research_fund_size_currency_and_kind.sql` | D7744 (#7744): `fund_size_currency` on fund rows and report rows, `record_kind` on fund rows (checked by triggers), and `research_fund_list_defaults` (EuroTech vehicle/EUR, Shai Goldman vehicle/USD, three manager lists). It backfills listed lists where a size is present and stamps rows on insert, so a re-import cannot blank them. Additive; no size is converted. |
| `migrations/202611191414_7672_network_directory.sql` | D7672: source-backed person/organization identities, affiliations, private raw provenance, review candidates and import reconciliation; no account, membership, relationship or private-book backfill. |
