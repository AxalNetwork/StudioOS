# Journey evidence, 2026-12-22

A snapshot, true on its date and not kept up. Written by `scripts/journey-evidence.mjs --browser --served` for #10667
(D10667). `JOURNEY_EVIDENCE_2026-12-22.json` holds each test's commit, event, attempt, environment and time.

**Local simulation with stubbed inference and synthetic people.** The only contact with production was one public
version read per host. Browser checks used the Chromium installed on the test machine, which is older than the version
the project pins.

**Recommendation: hold.** This is advice. Nothing reads it to act, and the release and merge gates are unchanged.

- 10 of 10 journeys are not fully shown.
- 22 of 30 isolation cases are not fully shown.
- 1 unresolved defect.
- Not tested in Firefox or WebKit.
- No recovery evidence for this candidate.
- 3 approvals are outstanding.
- No rollback owner is named.

## Versions

| | Commit | Worker version |
| --- | --- | --- |
| Candidate | `74254e2866` | not deployed by this task |
| axal.vc | `74254e2866`, the same product code as the candidate | `cff8e72d-e353-49e9-b350-881343013590` |
| app.axal.vc | `74254e2866`, the same product code as the candidate | `cff8e72d-e353-49e9-b350-881343013590` |

- **Tests ran on:** `76ad0ae30b`, whose product code is the candidate's.
- **Data compatibility:** the candidate adds no migration to what is served (1107 files, the latest `767_research_market_global_data.sql`). The production ledger was not read.
- **Recovery evidence:** None for this candidate. The monthly restore drill (`documentation/operations/D1_RECOVERY.md` §5) writes its result where this task cannot read it, and the venture packet restore is #10666.
- **Rollback owner:** not named
- **Outstanding approvals:** 
  - The owner's release decision on this record.
  - Authorisation for the two hosted preview cases, T22 and T29.
  - The owner's answer on #10665 (the hosted test envelope).

## Journeys

| Journey | Expected result | Missing input | Withdrawn permission | Desktop | Phone | Keyboard | Defects |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Investor shortlist | Part | Pass | Pass | Pass | Pass | Part | 0 |
| Competitor comparison | Pass | Pass | Pass | Pass | Pass | No test | 0 |
| Readiness checklist | Pass | Pass | Pass | No test | No test | No test | 0 |
| Market sizing | Pass | Pass | Pass | No test | No test | No test | 0 |
| Runway | Part | Pass | Pass | No test | No test | No test | 0 |
| Interview themes | Pass | Pass | Part | No test | No test | No test | 0 |
| Technology review | Pass | Pass | Pass | No test | No test | No test | 1 |
| Sales next actions | Part | Pass | Pass | Part | Part | No test | 0 |
| Board pack | No test | No test | No test | No test | No test | No test | 0 |
| Diligence memo | Part | Pass | Pass | No test | No test | No test | 0 |

Only "Pass" counts. "Part" means the tests passed and a named gap is still open.

Browsers: Chromium run, Firefox not run, WebKit not run.

### Investor shortlist

- **Role:** Founder
- **Result:** Selected funds saved to the founder's private shortlist, each with its source link.
- **Decision:** The founder chooses the funds. A reviewer accepting one version is not on main.
- **Side effects:** Private shortlist rows and one request record. No message is sent.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Part. `cloudflare-worker/test/research_fund_shortlist_7845.test.ts`. The report a reviewer accepts is #10632.
- **Missing input:** Pass. `cloudflare-worker/test/research_fund_shortlist_7845.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/research_fund_shortlist_7845.test.ts`
- **Desktop:** Pass. `frontend/tests/visual/research_fund_selection_7856.spec.mjs`
- **Phone:** Pass. `frontend/tests/visual/research_fund_selection_7856.spec.mjs`
- **Keyboard:** Part. `frontend/tests/visual/research_project_shortlist_7850.spec.mjs`. Editing a shortlist note works by keyboard. Selecting and saving funds is not tested by keyboard.
- **Waits on:** #10632
- **Unresolved defects:** none found

### Competitor comparison

- **Role:** Founder
- **Result:** A saved, versioned comparison that can be exported.
- **Decision:** The founder ticks which proposed changes to keep.
- **Side effects:** One new version per save. A rerun writes nothing until it is applied.
- **Cost:** The model is a stub, so no AI cost is measured. Cost per accepted result is not measured (#10664).
- **Expected result:** Pass. `cloudflare-worker/test/competitor_saved_versions_7176.test.ts`
- **Missing input:** Pass. `cloudflare-worker/test/competitor_run_steps_7175.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/competitor_saved_versions_7176.test.ts`, `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** Pass. `frontend/tests/visual/study_competition_7734.spec.mjs`
- **Phone:** Pass. `frontend/tests/visual/study_competition_7734.spec.mjs`
- **Keyboard:** No test. none. No browser check uses the comparison by keyboard.
- **Waits on:** nothing
- **Unresolved defects:** none found

### Readiness checklist

- **Role:** Founder
- **Result:** Each readiness item with its score, its proof and its next step.
- **Decision:** The founder decides which gap to close next.
- **Side effects:** A shared snapshot link, only when the founder makes one.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Pass. `cloudflare-worker/test/readiness_share_6897.test.ts`
- **Missing input:** Pass. `cloudflare-worker/test/raise_readiness_truth_5071.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/readiness_share_6897.test.ts`, `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** nothing
- **Unresolved defects:** none found

### Market sizing

- **Role:** Founder or co-founder
- **Result:** A saved sizing version with its inputs, figures and assumptions.
- **Decision:** The founder saves the version, or overrides a figure with a reason.
- **Side effects:** One version and its figure history.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Pass. `cloudflare-worker/test/market_sizing_7704.test.ts`
- **Missing input:** Pass. `cloudflare-worker/test/market_sizing_7704.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** nothing
- **Unresolved defects:** none found

### Runway

- **Role:** Founder or co-founder
- **Result:** Months of runway with the date of its cash and burn figures.
- **Decision:** The founder revises the plan. Comparing hiring scenarios is #10639.
- **Side effects:** None. It is a read.
- **Cost:** The model is a stub, so no AI cost is measured. Cost per accepted result is not measured (#10664).
- **Expected result:** Part. `cloudflare-worker/test/runway_one_rule.test.ts`. Obligations, reserves and hiring scenarios are #10639.
- **Missing input:** Pass. `cloudflare-worker/test/agent_go_live_cases_8518.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** #10639
- **Unresolved defects:** none found

### Interview themes

- **Role:** Founder
- **Result:** A summary that quotes only what the person said.
- **Decision:** The founder accepts or edits each suggested finding.
- **Side effects:** Accepted findings are written. Withdrawing consent deletes answers, transcript and summary.
- **Cost:** The model is a stub, so no AI cost is measured. Cost per accepted result is not measured (#10664).
- **Expected result:** Pass. `cloudflare-worker/test/interview_journey_8521.test.ts`
- **Missing input:** Pass. `cloudflare-worker/test/interview_journey_8521.test.ts`
- **Withdrawn permission:** Part. `cloudflare-worker/test/interview_journey_8521.test.ts`. Marking a conclusion for review after a quote is withdrawn is #10635.
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** #10635
- **Unresolved defects:** none found

### Technology review

- **Role:** Assigned diligence reviewer
- **Result:** The product and technology section signed off with a verdict.
- **Decision:** The reviewer records the verdict. The case lead decides what follows.
- **Side effects:** The verdict, an audit row, a new risk score and a notice to the case owner.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Missing input:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** #10650
- **Unresolved defects:** A reviewer's evidence file counts as a signed NDA: uploading any file to a checklist item in the section lets the verdict through (`routes/dd.ts`, the `dd_attachments` check). Reproduced locally on 2026-12-22. It has no issue yet.

### Sales next actions

- **Role:** Founder
- **Result:** A buyer on the pipeline with the date of the next follow-up.
- **Decision:** The founder sets the next action and its date.
- **Side effects:** One follow-up row. No message is sent.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Part. `cloudflare-worker/test/journey_permissions_10667.test.ts`. An owner for the action and the buyer's criterion are #10640.
- **Missing input:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** Part. `frontend/tests/visual/prospect_paging_6316.spec.mjs`. It pages through the pipeline and does not check the next date.
- **Phone:** Part. `frontend/tests/visual/prospect_paging_6316.spec.mjs`. It pages through the pipeline and does not check the next date.
- **Keyboard:** No test. none. No browser check uses the pipeline by keyboard.
- **Waits on:** #10640
- **Unresolved defects:** none found

### Board pack

- **Role:** Founder
- **Result:** A reviewed pack for one reporting period. Not on main.
- **Decision:** The founder issues it. Not on main.
- **Side effects:** Not on main.
- **Cost:** Not on main.
- **Expected result:** No test. none. There is no board pack on main; it is #10652.
- **Missing input:** No test. none. There is no board pack on main; it is #10652.
- **Withdrawn permission:** No test. none. There is no board pack on main; it is #10652.
- **Desktop:** No test. none. There is no board pack on main; it is #10652.
- **Phone:** No test. none. There is no board pack on main; it is #10652.
- **Keyboard:** No test. none. There is no board pack on main; it is #10652.
- **Waits on:** #10652
- **Unresolved defects:** none found

### Diligence memo

- **Role:** Case lead
- **Result:** The case memo, encrypted at rest and carried into the case report.
- **Decision:** The case lead or an Admin decides on the case.
- **Side effects:** The memo row and an audit row.
- **Cost:** No model call and no charge in these tests. Cost per accepted result is not measured (#10664).
- **Expected result:** Part. `cloudflare-worker/test/dd_case_lifecycle_d1246.test.ts`, `cloudflare-worker/test/dd_report_contents_6296.test.ts`. Binding the memo to one committee decision is #10650.
- **Missing input:** Pass. `cloudflare-worker/test/dd_report_contents_6296.test.ts`
- **Withdrawn permission:** Pass. `cloudflare-worker/test/dd_rail_6884.test.ts`, `cloudflare-worker/test/journey_permissions_10667.test.ts`
- **Desktop:** No test. none. No browser check opens this result.
- **Phone:** No test. none. No browser check opens this result.
- **Keyboard:** No test. none. No browser check opens this result.
- **Waits on:** #10650
- **Unresolved defects:** none found

## Isolation cases

| Case | Tier | Status | Still open | Evidence |
| --- | --- | --- | --- | --- |
| T01 Cross-company project access | local | Part | The boundary matrix for every venture journey is #10612. | `cloudflare-worker/test/agent_lifecycle_4594.test.ts` |
| T02 Project identity on tool requests | local | Part | Binding each tool request to current authority is #10616. | `cloudflare-worker/test/agent_engine_d1528.test.ts` |
| T03 Membership revoked while queued | local | Pass |  | `cloudflare-worker/test/agent_tool_boundary_4572.test.ts` |
| T04 Delegation to a broader agent | local | Part | No test hands work to an agent with wider tools than the sender. | `cloudflare-worker/test/agent_duties_handoffs_d1530.test.ts` |
| T05 Untrusted instructions in tool output | local | Pass |  | `cloudflare-worker/test/agent_tool_boundary_4572.test.ts`, `cloudflare-worker/test/agent_engine_d1528.test.ts` |
| T06 Fresh execution state per attempt | local | No test | The coding workspace is disabled on main, so there is no execution state to test. | none |
| T07 Derived data and private files | local | Part | Uploaded files, retrieval and agent memory under one rule is #10619. | `cloudflare-worker/test/deal_release_5458.test.ts` |
| T08 Duplicate callbacks and tenant binding | local | Pass |  | `cloudflare-worker/test/byoc_runner_5572.test.ts`, `cloudflare-worker/test/agent_dispatch_7077.test.ts` |
| T09 Retry preserves identity and scope | local | Pass |  | `cloudflare-worker/test/agent_engine_d1528.test.ts` |
| T10 Cancellation, expiry and late results | local | Pass |  | `cloudflare-worker/test/agent_lifecycle_4594.test.ts` |
| T11 Removed project member with a current session | local | Pass |  | `cloudflare-worker/test/journey_permissions_10667.test.ts` |
| T12 Visibility of logs, exports and support tools | local | Part | Time-limited support access is #10618. | `cloudflare-worker/test/agent_duties_handoffs_d1530.test.ts` |
| T13 Connector installation, rotation and use | local | Part | Installing a connector and using it after its owner leaves is #10616. | `cloudflare-worker/test/byoc_runner_5572.test.ts`, `cloudflare-worker/test/column_cipher_rotation_10506.test.ts` |
| T14 Unreviewed project content | local | Part | No test follows unreviewed content into retrieval; that is #10619. | `cloudflare-worker/test/byoc_runner_5572.test.ts` |
| T15 Permission and deletion races | local | Part | Deletion racing a restore is #10666. | `cloudflare-worker/test/agent_lifecycle_4594.test.ts` |
| T16 Sponsor downgrade and regrant | local | Part | No test regrants a sponsor and checks what resumes; that is #10630. | `cloudflare-worker/test/agent_tool_boundary_4572.test.ts` |
| T17 Ownership changes and unassigned projects | local | Part | Reassigning the paused work is #10630. | `cloudflare-worker/test/company_lifecycle_d1137.test.ts`, `cloudflare-worker/test/companyScope.test.ts` |
| T18 Roles in sibling projects | local | Part | One person holding different roles in two projects of a company is #10612. | `cloudflare-worker/test/comarketing_founder_read.test.ts`, `cloudflare-worker/test/agent_duties_handoffs_d1530.test.ts` |
| T19 MCP consent and per-turn limits | local | Part | A limit for each turn is #10616. | `cloudflare-worker/test/custom_mcp_d852.test.ts` |
| T20 Atomic single-use grants and private broker | local | Part | The private broker is not on main. | `cloudflare-worker/test/agent_compute_4557.test.ts` |
| T21 Separate deterministic and coding workloads | local | No test | Coding workloads are disabled on main, so there is nothing to separate yet. | none |
| T22 Provider eligibility and containment evidence | preview | No test | It needs a hosted preview and its own authorisation. | none |
| T23 Global capacity and fair scheduling | local | Pass |  | `cloudflare-worker/test/agent_dispatch_7077.test.ts`, `cloudflare-worker/test/agent_capacity_7074.test.ts` |
| T24 Cost units, ceilings and settlement | local | Part | One hold across concurrent deliveries is #10617. | `cloudflare-worker/test/agent_lifecycle_4594.test.ts` |
| T25 Resource ceilings and back-pressure | local | Part | Worker CPU and memory are only measured on a hosted run. | `cloudflare-worker/test/agent_engine_d1528.test.ts`, `cloudflare-worker/test/agent_dispatch_7077.test.ts` |
| T26 Research owner privacy | local | Pass |  | `cloudflare-worker/test/research_fund_shortlist_7845.test.ts` |
| T27 Archive, retention and deletion | local | Part | Keeping a deletion after a restore is #10666. | `cloudflare-worker/test/account_data_erasure_9045.test.ts`, `cloudflare-worker/test/agent_duties_handoffs_d1530.test.ts` |
| T28 Forward migration and compatibility | local | Part | It covers one feature. The general rehearsal is #10666. | `cloudflare-worker/test/deal_preparation_5454.test.ts` |
| T29 Rollback while jobs are active | preview | No test | It needs a hosted preview and its own authorisation. | none |
| T30 Human approval and release decision | human | No test | A person has not reviewed this record. | none |
