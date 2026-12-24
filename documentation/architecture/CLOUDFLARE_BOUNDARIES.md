# Cloudflare boundaries

Where each step of the ten business journeys keeps its record, who decides access, who pays, and what happens when it
stops half way (#10612, [D10612](decisions/D10612.md)). The matrix is
[`CLOUDFLARE_BOUNDARIES.json`](CLOUDFLARE_BOUNDARIES.json). This page explains it and shows its journey table.

It holds logical names only: no account, resource id, address or secret.

## What has been checked

Each step carries one of four states. They are never merged.

| State | Means |
| --- | --- |
| Declared | Read in the source or `wrangler.toml` |
| Exercised locally | A named test runs it on synthetic data |
| Verified in preview | Seen on a named preview build |
| Verified in production | Seen on a named production build |

**Nothing here is verified in preview or production.** The matrix was written from source and local tests at main
`74254e28`. No Cloudflare account was read.

## The rules

**Read from the current record, every time.** Who may read or change a venture, deal, fund or case is the D1 row, on the
request itself. So are consent to record or quote an interview, a data-room grant and its NDA when a link is made, an AI
hold, an agent's admission, and an assistant's access on every tool call.

**May be behind.** Search results (up to an hour), a dashboard (60 seconds), public counts (5 minutes), market data, the
price catalogue and feature flags. Request counts and spend estimates in KV can lose an update. The D1 ledger is the
charge.

**Pinned to a version.** A market-sizing version, a shared readiness snapshot, a sent investor report, a diligence
report version and a signed envelope.

**Never grants access.** A cached page, a search hit or a model's answer.

Five KV families do carry a short-lived proof, such as a one-time download link or an assistant's grant. Each names what
it is checked against. One is worth knowing: a download link stays usable for up to 5 minutes after a data-room grant is
revoked, because the grant is checked when the link is made.

**External models.** Every task's fallback chain stays on Workers AI. Another provider is reached only through a path
the matrix names, behind its own switch.

## The journeys

The shortlist is the first executable slice: `cloudflare-worker/test/cloudflare_boundaries_10612.test.ts` sends one
founder's requests at another founder's venture and shows that no fund, count, link, write or billable call results. The
other journeys name the test that already covers the step.

<!-- journeys:begin -->
| Journey | Step | Authoritative record | Access decision | Cost owner | Recovery | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| **Shortlist investors for a round** | read the directory<br>`GET /api/cycles/raise/capital-relationships/match` | research_fund_directory, with mandates in research_fund_observations | the venture is read, then the caller's standing on it (capRelStanding); staff need a reasoned support read | none: no model or paid service | an unreadable mandate store is refused by name; the member tries again | Exercised locally, `cloudflare_boundaries_10612.test.ts` |
|  | rank<br>`POST /api/cycles/raise/capital-relationships/match/rank` | the ranking is not stored; its charge is in ai_usage_logs | the same check, before any model call | the member who pressed; held before the first model call | nothing to resume; a refused run charges nothing | Exercised locally, `cloudflare_boundaries_10612.test.ts` |
|  | save funds to research<br>`POST /api/research/fund-shortlist` | the member's saved funds | the signed-in member owns the list; no venture is named | none: no model or paid service | the request id says whether a lost save landed | Exercised locally, `research_fund_shortlist_7845.test.ts` |
| **Compare competitors** | analyse<br>`POST /api/competitors/analyze` | competitor_analyses | the venture, when one is named, through canAccessProject; the analysis belongs to its creator | the member who pressed; held before the first model call | run again; the earlier version is kept | Exercised locally, `validate_writes_d690.test.ts` |
|  | open an analysis<br>`GET /api/competitors/:id` | competitor_analyses | creator only; anyone else gets not found | none: no model or paid service | read again | Exercised locally, `authz_founder_records_d4570.test.ts` |
| **Judge readiness to raise** | score<br>`POST /api/cycles/raise/readiness/rescore` | the raise readiness rows | the founder's own write check on the venture | none: no model or paid service | score again | Exercised locally, `cycle_raise_d663.test.ts` |
|  | share a snapshot<br>`POST /api/cycles/raise/readiness/share-links` | the snapshot, fixed when the link is made | founder only; the public page checks the link's token, expiry and revocation | none: no model or paid service | revoke the link and make another | Exercised locally, `readiness_share_6897.test.ts` |
| **Size a market** | save a version<br>`POST /api/market-sizing/projects/:projectId/versions` | market_sizing_versions and its inputs, in one batch | canEditProjectData on the venture | none: no model or paid service | all or nothing; save again | Exercised locally, `market_sizing_7704.test.ts` |
|  | open a version<br>`GET /api/market-sizing/projects/:projectId/versions/:uid` | market_sizing_versions | the same check; another project's uid is not found | none: no model or paid service | read again | Exercised locally, `market_sizing_7704.test.ts` |
| **Estimate runway** | read the model<br>`GET /api/financials/:projectId` | financial_models | the founder of the venture in the active company, or an admin; a partner has no blanket access | none: no model or paid service | read again | Exercised locally, `financial_access_2460.test.ts` |
|  | save assumptions<br>`PUT /api/financials/:projectId` | financial_models | the edit rule on the same venture | none: no model or paid service | save again; the last save wins | Exercised locally, `financial_integrity_2462.test.ts` |
| **Record and read an interview** | open a session<br>`POST /api/founder/validate/sessions` | interview_sessions, with its consent | the interview's owner | none: no model or paid service | the same request resumes an incomplete setup | Exercised locally, `interview_sessions_d657.test.ts` |
|  | store audio<br>`PUT /api/founder/validate/sessions/:id/chunks/:seq` | the chunk row; bytes under validate-audio/ in FILES | the session's owner, with consent recorded | the member's storage allowance | a chunk is safe to send again by its number | Exercised locally, `interview_sessions_d657.test.ts` |
|  | transcribe and summarise<br>`POST /api/founder/validate/sessions/:id/process` | the transcript segments and digest | another member gets not found; no consent, no processing | the member who pressed; held before the first model call | resumes from the stage it reached; a chunk is not billed twice | Exercised locally, `interview_sessions_d657.test.ts` |
| **Review a venture's technology**. There is no route of its own. It is the "Product & Technology Risk" section of a diligence case. | record a section verdict<br>`POST /api/dd/cases/:uid/sections/:sectionId/verdict` | dd_sections | an admin, the case's lead, or a reviewer who works that section; never the founder under review | none: no model or paid service | record it again; the case audit keeps both | Exercised locally, `dd_signoff.test.ts` |
| **Follow a prospect** | list prospects<br>`GET /api/grow/prospects` | the venture's contacts | canAccessProject on the venture | none: no model or paid service | read again | Exercised locally, `grow_prospects_4492.test.ts` |
|  | record consent<br>`PUT /api/grow/prospects/:contactUid/consent/:channel` | the consent row, with its basis and actor | canAccessProject with write | none: no model or paid service | record it again | Exercised locally, `grow_prospects_4492.test.ts` |
| **Send a board pack**. There is no board-pack route (#10652 plans one). An investor report is the nearest thing that ships. | draft<br>`POST /api/reporting/periods/:uid/draft` | portfolio_updates | the venture's founder team | none: no model or paid service | drafting twice opens the same draft | Exercised locally, `report_figures_d1059.test.ts` |
|  | send<br>`POST /api/reporting/reports/:uid/send` | portfolio_updates and update_recipients | the founder team, with the digest of the figures they saw | none: no model or paid service | refused when a figure changed; a sent report is corrected as a new revision | Exercised locally, `report_figures_d1059.test.ts` |
| **Run a diligence case** | open a case<br>`GET /api/dd/cases/:uid` | dd_cases, dd_sections, dd_findings | an admin, the case's lead or opener, or an assigned reviewer; never the founder under review | none: no model or paid service | read again | Exercised locally, `dd_case_lifecycle_d1246.test.ts` |
|  | build the report<br>`POST /api/dd/cases/:uid/report` | dd_reports, and an encrypted file under dd-reports/ in FILES | a case writer: an admin, the lead or opener, or a reviewer | none: no model or paid service | build another version | Exercised locally, `dd_report_contents_6296.test.ts` |
|  | open a data-room file<br>`POST /api/data-room/shared/:projectUid/files/:uid/download` | data_room_files, the grant and the NDA | the investor's live grant, and a signed NDA for an NDA file | none: no model or paid service | the link works once; ask for another | Exercised locally, `data_room_access_d1107.test.ts` |
<!-- journeys:end -->

## What is not settled

- **Region review:** not done for any copy. Every row says so. The reviewers in
  [the retention register](../operations/PROCESSING_AND_RETENTION_5510.md) §7 are not designated yet.
- **R2 retention:** many prefixes say "not recorded" in [`R2_INVENTORY.json`](../operations/R2_INVENTORY.json).
- **Queue jobs that trust their sender:** nine jobs act on the ids they were given and do not check the member's access
  again. The matrix says which. `capital_call` also changes a money column. #10616 owns current authority during a task.
- **Five bindings are read and not bound:** `AI_SPEND` (its counters go to `TOKENS`), `DATAROOM_INDEX` (data-room
  search is off), and the coding host's `WORKSPACE_BROKER_STATE`,
  `WORKSPACE_GIT_SIGNER` and `WORKSPACE_HOST` (#5566, off).
- **Two journeys have no route of their own:** a technology review is a section of a diligence case, and a board pack is
  an investor report until #10652.

Connector isolation is #10507 and module-level caches are #10509. This page does not repeat them.

## Keeping it true

`scripts/lib/cloudflareBoundaries.test.mjs` runs on every pull request. It fails when the Worker gains a binding, a KV or
vector writer, a Durable Object caller, a queue job, a Workflow step or an external model host that has no row, when a
row loses its scope or owner, and when a journey's route is gone or its gate changed.

```
node scripts/cloudflare-boundaries.mjs          # list every disagreement
node scripts/cloudflare-boundaries.mjs --write  # refresh the table above after editing the JSON
```

To add a copy, add its row with all of its fields. If the region has not been reviewed, write "not reviewed". To raise a
step to "verified", name the build it was seen on.
