# cloudflare-worker/sql/forward-fixes — rehearsed recovery for manual migrations

Some migrations the release-window rollback classifier calls `manual`: a trigger, a drop, a rename, a unique index on
an existing table. Each must name its forward fix in its own text as `-- forward-fix: <repo path>.sql`
(D8532, `documentation/operations/DEPLOY.md` §3). The fix is the SQL that puts a database back in working order when
the Worker is rolled back, or a recovery is done by hand, while D1 keeps the migration. The rehearsal runs each fix on
the migrated database and on a clean build (`scripts/lib/releaseWindow.mjs`, step 5).

**These files are not migrations.** Nothing applies them on deploy, and the migration ledger never records them. An
operator runs one only during a recovery the runbook calls for. Name a fix after its migration,
`<migration stem>.fix.sql`, and make it idempotent (`IF EXISTS`, `IF NOT EXISTS`), because a recovery may run it more
than once. A fix never deletes rows.

| File | Fixes |
| --- | --- |
| `202611260837_5585_release_render_ceiling.fix.sql` | D5585-p15: drops the render ceiling pairing trigger, so a rolled-back Worker can record render approvals again. |
| `202611260840_5585_swarm_admission_events_render_codes.fix.sql` | D5585-p15: re-creates the rebuilt audit table's index and append-only triggers. |
| `202611260844_7927_census_cbp_source.fix.sql` | D7927: keeps the `census-cbp` source disabled, so a rolled-back Worker that has no importer for it imports nothing. |
| `202611270510_6706_formation_case_documents.fix.sql` | D6706: drops the consent-to-act filing trigger, so a rolled-back Worker, which cannot record consents, can submit incorporation filings again. |
| `202611270508_7744_research_fund_size_currency_and_kind.fix.sql` | D7744: puts back the fund list defaults table and the currency and kind triggers if a hand recovery dropped them; a rolled-back Worker needs nothing else. |
| `202611261004_5585_release_line_names.fix.sql` | D5585-p16: re-creates the line names table's index and its four triggers. |
| `202611271037_7746_research_source_record_links.fix.sql` | D7746: re-creates the mapping history's two append-only triggers; the old Worker names neither new table, so a rollback needs nothing else. |
| `202611270444_7928_bls_ce_source.fix.sql` | D7928: keeps the `bls-ce` source disabled, so a rolled-back Worker that has no importer for it imports nothing. |
| `202611272117_9034_cf_dlq_mirror_once.fix.sql` | D9034: skips a duplicate `cf_dlq_mirror` insert without an error, so a rolled-back Worker's plain INSERT of an already mirrored dead letter is acknowledged, not retried. |
| `202611272324_5585_release_site_origins.fix.sql` | D5585-p18: re-creates the site origins table's index and its three triggers. |
| `202611271256_7928_bls_ce_verified_terms.fix.sql` | D7928-p2: keeps the `bls-ce` source disabled, so a rolled-back Worker that still expects the guessed table layout imports nothing. |
| `202611281133_5585_release_webhooks.fix.sql` | D5585-p20: re-creates the webhook tables' indexes and five triggers. |
| `202611281123_7929_sec_edgar_facts_source.fix.sql` | D7929: keeps the `sec-edgar-facts` source disabled, so a rolled-back Worker that has no importer for it imports nothing. |
| `202611281314_9277_eadwyn_space.fix.sql` | D9277: re-runs the company-scope backfill and re-creates the space index and the four company-XOR-project triggers; a rolled-back Worker needs nothing else. |
| `202611290048_9290_eadwyn_turn_run.fix.sql` | D9290: re-creates the partial unique index that holds one member turn and one reply per run id; a rolled-back Worker needs nothing else. |
| `202611291048_7827_research_manager_organizations.fix.sql` | D7827: re-creates the organization link, role, name and domain indexes the manager import's idempotence rests on; the import adds rows only, so a rolled-back Worker needs nothing else. |
| `202611291230_9029_research_company_facts_first.fix.sql` | D9029: re-creates the company facts index and the never-edited trigger the first manifest's inserts rely on; a rolled-back Worker needs nothing else. |
| `202611291209_8399_eurostat_sbs_export_allowed.fix.sql` | D8399: sets the `eurostat-sbs` export flag back to unset, so a rolled-back Worker exports what it did before. |
| `202611291210_7721_research_study_refs.fix.sql` | D7721: re-creates the study references' indexes, live-limit trigger and the link index; a rolled-back Worker needs nothing else, since its links (target `finding`, no `ref_id`) pass the new CHECK. |
| `202611301643_9459_public_fund_name.fix.sql` | D9459: restores the legacy writer's exact default name on the same canonical fund ID during owner-approved recovery; never creates, deletes or reassigns a fund. |
| `202612021828_9044_users_email_normalise.fix.sql` | D9044: re-creates the unique index on `lower(email)`; the backfill stays, since a rolled-back Worker already normalises and matches addresses that way (D9043). |
| `202612010140_9602_run_context_project.fix.sql` | D9602 part 2 (`D9602-p2.md`): re-creates the trigger that stamps a run's project on insert; a rolled-back Worker needs nothing else, and the backfill is not re-run. |
| `202701011201_11265_account_move_followup.fix.sql` | D11265: repeats the migration's two repairs on account moves (an invitation's end, a source that never answered) for rows a rolled-back Worker wrote; that Worker names neither new column and needs nothing itself. |
| `202612031326_5461_deal_preparation_assist_compare_revisions.fix.sql` | D5461 part 2 (`D5461-p2.md`): re-creates the rebuilt assist ledger's index and its two triggers; a rolled-back Worker needs nothing else, since it writes only the three older tasks, which the wider CHECK accepts. |
| `202612051050_9805_research_fund_passed_at.fix.sql` | D9805: re-creates the three triggers that stamp `research_funds.passed_at` when an entry becomes Passed and clear it when the entry leaves Passed; a rolled-back Worker never names the column, so it needs nothing else. |
| `202612091256_7711_market_intel_row_identity.fix.sql` | D7711: re-creates the partial unique index that keeps one current row per stored observation; a rolled-back Worker needs nothing else, since every row it writes has no observation key. |
| `202612191438_10457_portfolio_money_minor_units.fix.sql` | D10457: re-runs the minor-unit and currency backfill for rows still NULL and re-creates the two supersedes indexes and six bridge and immutability triggers; a rolled-back Worker needs nothing else. |
| `202612151019_10501_agent_authz_rev_company_role.fix.sql` | D10501: re-creates the three triggers that advance the agent authorization revision on a company role, primary admin, project owner or project company change; a rolled-back Worker needs nothing else, since a higher revision only refuses older grants. |
| `202612221343_10653_fund_close_rehearsal.fix.sql` | D10653 part 2 (`D10653-p2.md`): re-creates the two triggers that refuse to issue a rehearsal fund's period outside its close checklist, so a rolled-back Worker, which does not know a rehearsal, cannot issue one and send its notices. |
| `202612221430_7751_research_source_promotion_origins.fix.sql` | D7751: re-creates the promotion trail's two append-only triggers; the old Worker names neither new table, so a rollback needs nothing else. |
| `202612221327_6076_raise_prospect_commitment.fix.sql` | D6076: re-creates the trigger that withdraws a matched bank receipt when a saved commitment changes; a rolled-back Worker needs nothing else, since it names none of the new columns and counts the check as before. |
| `202612221109_10434_job_operation_key.fix.sql` | D10434: re-creates the partial unique index that makes one operation key one job; a rolled-back Worker needs nothing else, since every job it writes has no key. |
| `202612231647_10622_research_source_fields.fix.sql` | D10622-p1: re-creates the column rule versions' two append-only triggers and the trigger that clears a withdrawn list's field readings; the old Worker names none of the new tables, so a rollback needs nothing else. |
| `202612231603_10630_agent_reassignments.fix.sql` | D10630 part 2: re-creates the trigger that raises an agent's assignment revision when its sponsor changes or it is removed, and the request table's three indexes; a rolled-back Worker needs nothing else, since it names neither the column nor the table. |
| `202701010659_11250_advisor_held_session_decision.fix.sql` | D11250: repeats the fill of the advisor's missing answer on held and missed sessions, for rows a rolled-back Worker completed without one; that Worker needs nothing itself. |
