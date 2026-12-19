# GitHub Actions workflows

The inventory is generated from the workflow YAML. Run
`node scripts/workflow-inventory.mjs --write` after changing triggers, jobs or
`permissions:`. `--check` verifies that both the table and the merge queue
listener list match the YAML. A conditional job can run when its expressions and
dependencies allow it. Required and shadow contexts use the merge queue ruleset
test. The **Token permissions** column (#9054) is the `GITHUB_TOKEN` grant: the
workflow-level `permissions:`, then each job whose own block grants a write
scope (a job's block replaces the workflow's). It is generated, so no
hand-written text below repeats it.

The table right after the generated block is the one place a workflow's purpose,
triggers and secrets are written by hand. Every workflow file has exactly one
row there, and `--check` (and `frontend/test/workflows_readme_rows.test.mjs`)
fails on a workflow with no row, a row for a file that does not exist, or two
rows for one file. Add the row in the same change that adds the workflow.

<!-- workflow-inventory:start -->

| Workflow file | Workflow | pull_request | pull_request_target | merge_group | push to main | schedule | Other events | Token permissions |
|---|---|---|---|---|---|---|---|---|
| `admin-drift.yml` | Admin drift | — | — | — | — | read the live admin settings and diff the baseline (advisory, conditional)<br>file or update one issue per drift (advisory, conditional) | `workflow_dispatch` · read the live admin settings and diff the baseline (advisory, conditional)<br>file or update one issue per drift (advisory, conditional) | workflow: read only<br>`file` write: issues |
| `agent-compute-image.yml` | General compute image | image (advisory) | — | — | — | — | — | workflow: read only |
| `agent-compute-preview.yml` | General compute preview (owner gated) | — | — | — | — | — | `workflow_dispatch` · gate (advisory, conditional)<br>deploy_disabled_host (advisory) | workflow: read only |
| `agent-gateway-keys.yml` | Agent gateway keys | — | — | — | — | — | `workflow_dispatch` · Verify, store and link the account keys (advisory, conditional) | workflow: none (`{}`) |
| `agent-provenance.yml` | Agent provenance | provenance (advisory, conditional) | — | provenance (advisory, conditional) | — | — | — | workflow: read only |
| `agent-stage-a.yml` | Agent Stage A (hosted lifecycle, stubbed inference) | — | — | — | — | — | `workflow_dispatch` · one hosted lifecycle per path, then teardown (advisory, conditional)<br>sweep this run's Stage A resources (advisory, conditional) | workflow: read only |
| `archive-observer-deploy.yml` | Archive observer deploy | — | — | — | deploy (advisory, conditional) | — | `workflow_dispatch` · deploy (advisory, conditional) | workflow: none (`{}`) |
| `backup-d1.yml` | Daily D1 Backup → R2 | — | — | — | — | backup (advisory, conditional) | `workflow_dispatch` · backup (advisory, conditional) | workflow: none (`{}`) |
| `beta-readiness-reaudit.yml` | Beta Readiness Re-audit Reminder | — | — | — | — | open-tracking-issue (advisory) | `workflow_dispatch` · open-tracking-issue (advisory) | workflow: write: issues |
| `billing-webhook-contracts.yml` | Billing webhook contracts | Stripe webhook fulfilment (real Worker, local D1) (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `branch-provision.yml` | Provision a branch | — | — | — | — | — | `workflow_dispatch` · provision ${{ inputs.code }} (advisory) | workflow: none (`{}`)<br>`provision` write: contents, pull-requests |
| `build-worker-contracts.yml` | Build Worker contracts | Build connector and mapping contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `capacity-planner.yml` | Capacity pilot planner | — | — | — | — | — | `workflow_call` · submit (advisory, conditional) | workflow: read only<br>`submit` write: id-token |
| `changelog-gate.yml` | CHANGELOG gate | CHANGELOG.md untouched (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `channel-worker-contracts.yml` | Channel Worker contracts | Channel messaging contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `ci-scorecard.yml` | Daily CI scorecard | — | — | — | — | scorecard (advisory) | `workflow_dispatch` · scorecard (advisory) | workflow: none (`{}`)<br>`scorecard` write: issues |
| `ci.yml` | CI | frontend (build) (required context)<br>worker (typecheck) (required context)<br>suite plan (advisory, conditional)<br>capacity pilot submission (advisory, conditional)<br>capacity route submission (advisory, conditional)<br>capacity route (advisory, conditional)<br>suite (${{ matrix.part }}) (advisory, conditional)<br>test deps (advisory, conditional)<br>ci / fast (advisory)<br>landing gate (shadow, conditional)<br>${{ github.event_name == 'pull_request' && github.event.pull_request.draft && 'test:drift (draft fast tier)' &#124;&#124; 'test:drift (full suite)' }} (advisory, conditional)<br>selection (shadow) (advisory, conditional)<br>why CI failed (D5398) (advisory, conditional)<br>editor visual regression and axe (advisory, conditional)<br>editor visual regression and axe (part 2) (advisory, conditional)<br>api ↔ worker drift (required context)<br>open graph metadata (advisory, conditional)<br>dev backend (import smoke) (advisory, conditional)<br>CI failure digest (#5619) (advisory, conditional) | — | frontend (build) (required context)<br>worker (typecheck) (required context)<br>suite plan (advisory, conditional)<br>capacity pilot submission (advisory, conditional)<br>capacity route submission (advisory, conditional)<br>capacity route (advisory, conditional)<br>suite (${{ matrix.part }}) (advisory, conditional)<br>test deps (advisory, conditional)<br>ci / fast (advisory)<br>landing gate (shadow, conditional)<br>${{ github.event_name == 'pull_request' && github.event.pull_request.draft && 'test:drift (draft fast tier)' &#124;&#124; 'test:drift (full suite)' }} (advisory, conditional)<br>selection (shadow) (advisory, conditional)<br>why CI failed (D5398) (advisory, conditional)<br>editor visual regression and axe (advisory, conditional)<br>editor visual regression and axe (part 2) (advisory, conditional)<br>api ↔ worker drift (required context)<br>open graph metadata (advisory, conditional)<br>dev backend (import smoke) (advisory, conditional)<br>CI failure digest (#5619) (advisory, conditional) | frontend (build) (required context)<br>worker (typecheck) (required context)<br>merge-queue run lookup (advisory)<br>suite plan (advisory, conditional)<br>capacity pilot submission (advisory, conditional)<br>capacity route submission (advisory, conditional)<br>capacity route (advisory, conditional)<br>suite (${{ matrix.part }}) (advisory, conditional)<br>test deps (advisory, conditional)<br>ci / fast (advisory)<br>landing gate (shadow, conditional)<br>${{ github.event_name == 'pull_request' && github.event.pull_request.draft && 'test:drift (draft fast tier)' &#124;&#124; 'test:drift (full suite)' }} (advisory, conditional)<br>selection (shadow) (advisory, conditional)<br>why CI failed (D5398) (advisory, conditional)<br>editor visual regression and axe (advisory, conditional)<br>editor visual regression and axe (part 2) (advisory, conditional)<br>api ↔ worker drift (required context)<br>open graph metadata (advisory, conditional)<br>dev backend (import smoke) (advisory, conditional)<br>CI failure digest (#5619) (advisory, conditional) | — | — | workflow: read only<br>`capacity-submit` write: id-token<br>`capacity-route` write: id-token<br>`suite` write: actions<br>`digest` write: pull-requests |
| `claims-reaper.yml` | Expired task claims | — | — | — | — | reap (advisory) | `workflow_dispatch` · reap (advisory) | workflow: write: issues |
| `claude-code.yml` | Claude Code | — | — | — | — | — | `issue_comment` · admit (advisory, conditional)<br>claude (advisory, conditional)<br>`pull_request_review_comment` · admit (advisory, conditional)<br>claude (advisory, conditional)<br>`pull_request_review` · admit (advisory, conditional)<br>claude (advisory, conditional)<br>`issues` · admit (advisory, conditional)<br>claude (advisory, conditional)<br>`workflow_dispatch` · admit (advisory, conditional)<br>claude (advisory, conditional) | workflow: none (`{}`)<br>`claude` write: id-token |
| `claude-review.yml` | Claude review | claude review (self-test) (advisory, conditional)<br>claude review (advisory) (advisory, conditional)<br>claude review (alert needed?) (advisory, conditional)<br>claude review (alert) (advisory, conditional) | — | — | — | — | — | workflow: none (`{}`)<br>`review` write: id-token<br>`alert` write: issues |
| `cloudflare-heartbeat-5671.yml` | Cloudflare notification heartbeat | — | — | — | — | — | `workflow_dispatch` · observe (advisory, conditional) | workflow: read only |
| `cloudflare-worker-deploy.yml` | Cloudflare Worker deploy | — | — | — | Verify the exact main candidate (advisory, conditional)<br>build and deploy studioos Worker (advisory, conditional)<br>live current and previous lazy chunks (advisory)<br>automatic rollback decision (advisory, conditional)<br>repo can still rebuild production's schema (advisory)<br>production queues have their consumers attached (advisory)<br>redeploy every provisioned branch (advisory) | — | `workflow_dispatch` · Verify the exact main candidate (advisory, conditional)<br>build and deploy studioos Worker (advisory, conditional)<br>live current and previous lazy chunks (advisory)<br>automatic rollback decision (advisory, conditional)<br>repo can still rebuild production's schema (advisory)<br>production queues have their consumers attached (advisory)<br>redeploy every provisioned branch (advisory) | workflow: none (`{}`) |
| `codeql.yml` | CodeQL | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>analyze (${{ matrix.language }}) (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | — | — | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>analyze (${{ matrix.language }}) (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>analyze (${{ matrix.language }}) (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | — | workflow: read only<br>`analyze` write: security-events<br>`findings` write: issues<br>`remediate` write: actions |
| `coordinator-lifecycle-report.yml` | Coordinator lifecycle report | — | — | — | — | report (advisory, conditional) | `issues` · report (advisory, conditional)<br>`issue_comment` · report (advisory, conditional) | workflow: read only |
| `d1-migrate.yml` | D1 migrations | — | — | — | — | — | `workflow_dispatch` · ${{ inputs.mode }} against ${{ inputs.branch && format('studioos-{0}', inputs.branch) &#124;&#124; 'studioos-db' }} (advisory, conditional) | workflow: read only |
| `deck-visual.yml` | deck-visual | Deck editor visual regression and axe (Playwright, pinned container) (advisory, conditional) | — | — | — | — | `workflow_dispatch` · Deck editor visual regression and axe (Playwright, pinned container) (advisory, conditional) | workflow: none (`{}`) |
| `dependency-review.yml` | Dependency Review | Dependency Review (required context) | — | Dependency Review (required context) | — | — | — | workflow: read only |
| `dr-drill.yml` | Monthly DR Drill | — | — | — | — | drill (advisory, conditional)<br>Synthetic outside file restore (advisory, conditional) | `workflow_dispatch` · drill (advisory, conditional)<br>Synthetic outside file restore (advisory, conditional) | workflow: none (`{}`) |
| `file-recovery.yml` | Approved file recovery snapshot | — | — | — | — | snapshot (advisory, conditional)<br>synthetic-proof (advisory, conditional)<br>suppression-drill (advisory, conditional) | `workflow_dispatch` · snapshot (advisory, conditional)<br>synthetic-proof (advisory, conditional)<br>suppression-drill (advisory, conditional) | workflow: none (`{}`) |
| `form-lightbox-contracts.yml` | Form lightbox contracts | D695 form and page contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `gateway-live-check.yml` | Gateway live check (#4870, one synthetic call) | — | — | — | — | — | `workflow_dispatch` · one synthetic gateway call, then teardown (advisory) | workflow: read only |
| `github-alerts.yml` | GitHub alerts | — | — | — | — | Report workflow failures to Issues (advisory, conditional)<br>Merge queue stalled (advisory, conditional)<br>main is red (advisory, conditional)<br>Actions queue (advisory, conditional)<br>suite plan (advisory, conditional)<br>future clock (${{ matrix.part }}) (advisory, conditional)<br>future clock (report) (advisory, conditional)<br>File recovery heartbeat (advisory, conditional)<br>Scheduled production operations (advisory, conditional)<br>Merge queue deadline warning (advisory, conditional) | `workflow_dispatch` · Report workflow failures to Issues (advisory, conditional)<br>Merge queue stalled (advisory, conditional)<br>main is red (advisory, conditional)<br>Actions queue (advisory, conditional)<br>suite plan (advisory, conditional)<br>future clock (${{ matrix.part }}) (advisory, conditional)<br>future clock (report) (advisory, conditional)<br>File recovery heartbeat (advisory, conditional)<br>Scheduled production operations (advisory, conditional)<br>Merge queue deadline warning (advisory, conditional) | workflow: none (`{}`)<br>`workflow-failures` write: issues<br>`queue-stalled` write: issues<br>`main-red` write: issues<br>`queue` write: issues<br>`future-clock` write: issues<br>`file-backup` write: issues<br>`ops-schedules` write: issues<br>`queue-deadline` write: issues |
| `gitleaks.yml` | gitleaks | scan (required context) | — | scan (required context) | scan (required context) | — | — | workflow: read only |
| `included-compute-canary.yml` | Included compute canary | — | — | — | — | — | `workflow_dispatch` · pin source and plan (advisory, conditional)<br>canary (${{ matrix.lane }}) (advisory)<br>canary report (advisory, conditional) | workflow: read only |
| `labels-sync.yml` | Labels sync | — | — | — | create or update every declared label (advisory) | — | `workflow_dispatch` · create or update every declared label (advisory) | workflow: write: issues |
| `landing-bot-conflict.yml` | Landing bot conflict resolver | — | — | — | — | — | `workflow_dispatch` · Check the rules and stage the merge (advisory, conditional)<br>Resolve with a model (advisory, conditional)<br>Check the resolution and push it (advisory, conditional) | workflow: none (`{}`)<br>`resolve` write: id-token |
| `landing-bot-ejection.yml` | Landing bot ejection handler | — | — | — | — | — | `workflow_dispatch` · Classify and handle ejections (advisory, conditional)<br>Ask the keeper or red-PR repair (advisory, conditional) | workflow: none (`{}`)<br>`dispatch` write: actions |
| `landing-bot-keeper.yml` | Landing bot branch keeper | — | — | — | Merge main into conflicted branches (advisory, conditional)<br>Ask the conflict resolver (advisory, conditional) | — | `workflow_dispatch` · Merge main into conflicted branches (advisory, conditional)<br>Ask the conflict resolver (advisory, conditional) | workflow: none (`{}`)<br>`resolver` write: actions |
| `landing-bot-main-repair.yml` | Landing bot main repair | — | — | — | — | — | `workflow_dispatch` · Confirm main is red and find who owns the repair (advisory, conditional)<br>Comment once, or claim the repair issue (advisory, conditional)<br>Fix main with a model (advisory, conditional)<br>Check the patch or revert, and open one repair PR (advisory, conditional) | workflow: none (`{}`)<br>`repair` write: id-token |
| `landing-bot-model-round.yml` | Landing bot model round | — | — | — | — | — | `workflow_call` · Edit (round ${{ inputs.round }}) (advisory)<br>Verify (round ${{ inputs.round }}) (advisory, conditional) | workflow: none (`{}`)<br>`edit` write: id-token |
| `landing-bot-model.yml` | Landing bot model runner | — | — | — | — | — | `workflow_call` · Validate the task (advisory, conditional)<br>round1 (advisory)<br>round2 (advisory, conditional)<br>round3 (advisory, conditional)<br>Publish the passing patch (advisory, conditional)<br>`workflow_dispatch` · Validate the task (advisory, conditional)<br>round1 (advisory)<br>round2 (advisory, conditional)<br>round3 (advisory, conditional)<br>Publish the passing patch (advisory, conditional) | workflow: none (`{}`)<br>`round1` write: id-token<br>`round2` write: id-token<br>`round3` write: id-token |
| `landing-bot-red-pr.yml` | Landing bot red-PR repair | — | — | — | — | — | `workflow_dispatch` · Recompute the verdict and check every rule (advisory, conditional)<br>Fix the pull request with a model (advisory, conditional)<br>Check the patch with main's code and commit it (advisory, conditional) | workflow: none (`{}`)<br>`repair` write: id-token |
| `landing-bot-refresh.yml` | Landing bot serial refresh | — | — | — | — | — | `workflow_dispatch` · Refresh inherited-red branches (advisory, conditional) | workflow: none (`{}`) |
| `landing-conflict-indicator.yml` | Landing conflict indicator | — | — | — | Label confirmed conflicts (advisory, conditional) | — | `workflow_dispatch` · Label confirmed conflicts (advisory, conditional) | workflow: none (`{}`)<br>`indicate` write: issues, pull-requests |
| `landing-feeder.yml` | Feed the merge queue | — | — | — | — | — | `workflow_dispatch` · Feed the merge queue (advisory, conditional) | workflow: none (`{}`) |
| `landing-policy.yml` | Landing policy | landing policy (advisory)<br>privileged label (advisory, conditional) | — | — | — | — | — | workflow: read only<br>`label` write: pull-requests |
| `lfs-budget.yml` | LFS budget | — | — | — | — | Check LFS bandwidth vs 250 GB plan (advisory) | `workflow_dispatch` · Check LFS bandwidth vs 250 GB plan (advisory) | workflow: read only |
| `macbook-worker.yml` | MacBook Worker | — | — | — | — | — | `workflow_dispatch` · Worker shard on MacBook (advisory, conditional) | workflow: read only |
| `magic-link-insert-probe.yml` | magic-link insert probe | — | — | — | — | magic-link insert (advisory, conditional) | `workflow_dispatch` · magic-link insert (advisory, conditional) | workflow: read only |
| `magic-link-probe.yml` | magic-link round-trip probe | — | — | — | — | magic-link round trip (advisory) | `workflow_dispatch` · magic-link round trip (advisory) | workflow: read only |
| `mcp-worker-contracts.yml` | MCP Worker contracts | MCP OAuth and deployment contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `meeting-bot-deploy.yml` | Meeting bot deploy | — | — | — | deploy (advisory, conditional) | — | `workflow_dispatch` · deploy (advisory, conditional) | workflow: none (`{}`) |
| `meeting-bot-image.yml` | Meeting bot image | validate (advisory)<br>publish (advisory, conditional) | — | — | — | — | `workflow_dispatch` · validate (advisory)<br>publish (advisory, conditional) | workflow: read only<br>`publish` write: packages |
| `meeting-worker-contracts.yml` | Meeting Worker contracts | Meeting reliability contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `merge-control-deploy.yml` | Merge Control deploy | — | — | — | deploy (advisory, conditional) | — | `workflow_dispatch` · deploy (advisory, conditional) | workflow: none (`{}`) |
| `migration-immutability.yml` | Migration immutability | applied migrations unchanged (required context) | — | applied migrations unchanged (required context) | applied migrations unchanged (required context) | — | — | workflow: read only |
| `ossf-scorecard.yml` | OpenSSF Scorecard | — | — | — | — | OpenSSF Scorecard (advisory) (advisory, conditional) | `workflow_dispatch` · OpenSSF Scorecard (advisory) (advisory, conditional) | workflow: none (`{}`)<br>`analysis` write: security-events |
| `ownership.yml` | Ownership | ownership (advisory) | — | — | — | — | — | workflow: read only |
| `post-deploy-smoke.yml` | post-deploy SPA smoke | — | — | — | — | live SPA smoke (advisory) | `workflow_dispatch` · live SPA smoke (advisory) | workflow: none (`{}`) |
| `pr-lane-shadow.yml` | PR lane (shadow) | lane (shadow) (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `pr-overlap.yml` | Advisory PR overlap | — | — | — | — | report (advisory, conditional) | `workflow_dispatch` · report (advisory, conditional) | workflow: none (`{}`)<br>`report` write: issues, pull-requests |
| `pr-preview-deploy.yml` | PR preview deploy | — | — | — | — | — | `workflow_run` · resolve the pull request (advisory, conditional)<br>deploy the preview Worker (advisory, conditional)<br>delete the preview Worker (advisory, conditional) | workflow: none (`{}`)<br>`deploy` write: pull-requests |
| `pr-preview.yml` | PR preview | Delete the merged PR branch (advisory, conditional)<br>build the preview (advisory, conditional)<br>/login Google window (Playwright) (advisory) | — | — | — | — | — | workflow: read only<br>`delete-merged-branch` write: contents |
| `pr-repair.yml` | Red-PR repair trigger | — | — | — | — | — | `workflow_run` · Recompute the repair verdict (advisory, conditional)<br>Dispatch approved repair (advisory, conditional) | workflow: none (`{}`)<br>`dispatch` write: actions |
| `prompt-eval-gate.yml` | Prompt eval gate | deck prompts match their eval (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `queue-stalled.yml` | Merge queue stalled | — | — | — | — | — | `workflow_run` · Merge queue stalled (advisory, conditional)<br>Merge queue deadline warning (advisory, conditional) | workflow: none (`{}`)<br>`queue-stalled` write: issues<br>`queue-deadline` write: issues |
| `record-page-contracts.yml` | Record page contracts | D696 record and persona contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `release-alpha-rename.yml` | Release alpha rename | — | — | — | — | — | `workflow_dispatch` · add the stage suffix to unsuffixed releases (advisory) | workflow: none (`{}`)<br>`rename` write: contents |
| `release-draft.yml` | Release draft | — | — | — | update the release draft (advisory) | — | `workflow_dispatch` · update the release draft (advisory) | workflow: none (`{}`)<br>`draft` write: contents |
| `release-published.yml` | Release published | — | — | — | — | — | `release` · redeploy main with the new release (advisory) | workflow: none (`{}`)<br>`redeploy` write: actions |
| `release-rehearsal.yml` | Isolated Worker release rehearsal | Which rehearsals this change needs (advisory, conditional)<br>Isolated release rehearsal (advisory, conditional)<br>Release window rehearsal (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `research-import.yml` | Research data import | — | — | — | — | — | `workflow_dispatch` · import (${{ inputs.source &#124;&#124; github.event.client_payload.source }}) (advisory)<br>`repository_dispatch` · import (${{ inputs.source &#124;&#124; github.event.client_payload.source }}) (advisory) | workflow: none (`{}`)<br>`import` write: contents |
| `round-call-worker-contracts.yml` | Round call Worker contracts | Round call policy and Worker contracts (advisory, conditional) | — | — | — | — | — | workflow: read only |
| `runner-benchmark.yml` | Runner benchmark | — | — | — | other refs only | — | — | workflow: read only |
| `runner-executor.yml` | Trusted Worker executor | — | — | — | — | — | `workflow_call` · Admitted Worker shard (advisory, conditional)<br>`workflow_dispatch` · Admitted Worker shard (advisory, conditional) | workflow: read only<br>`worker` write: id-token |
| `scan-remediation.yml` | Remediate code scanning alerts | — | — | — | — | reconcile (advisory, conditional) | `workflow_dispatch` · reconcile (advisory, conditional) | workflow: none (`{}`)<br>`reconcile` write: issues |
| `schema-rehearsal.yml` | Schema rehearsal (hosted provisioning and restore) | — | — | — | — | — | `workflow_dispatch` · provision, seed, export, restore, compare (advisory) | workflow: read only |
| `section-draft-fix.yml` | Section draft fix | — | — | — | — | — | `workflow_dispatch` · Ask the gate and reserve the attempt (advisory, conditional)<br>Confirm the regression test fails on the base commit (advisory, conditional)<br>Prepare a fix with the model runner (advisory, conditional)<br>Ask the gate again and open one draft PR (advisory, conditional) | workflow: none (`{}`)<br>`draft` write: id-token |
| `semgrep.yml` | Semgrep | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>Scan (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | — | — | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>Scan (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | security scan scope (advisory)<br>code scanning takes uploads? (advisory, conditional)<br>Scan (advisory, conditional)<br>main scan findings (advisory, conditional)<br>Request alert reconciliation (advisory, conditional) | — | workflow: read only<br>`scan` write: security-events<br>`findings` write: issues<br>`remediate` write: actions |
| `workspace-image.yml` | Workspace image candidate | validate (advisory, conditional) | — | — | — | — | — | workflow: read only |

Workflows that listen for `merge_group` (5): `agent-provenance.yml`, `ci.yml`, `dependency-review.yml`, `gitleaks.yml`, `migration-immutability.yml`.

### Jobs shared across events

These jobs share a YAML definition across the listed events. Workflow filters, matrix expansion and step conditions still apply. This list proposes no removals.

- `agent-provenance.yml` / provenance · pull_request, merge_group (conditional on pull_request, merge_group; steps reference event data)
- `ci.yml` / frontend (build) · pull_request, merge_group, push (steps reference event data)
- `ci.yml` / worker (typecheck) · pull_request, merge_group, push (steps reference event data)
- `ci.yml` / suite plan · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / capacity pilot submission · pull_request, merge_group, push (conditional on pull_request, merge_group, push; reusable workflow)
- `ci.yml` / capacity route submission · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / capacity route · pull_request, merge_group, push (conditional on pull_request, merge_group, push; reusable workflow)
- `ci.yml` / suite (${{ matrix.part }}) · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / test deps · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / ci / fast · pull_request, merge_group, push (steps reference event data)
- `ci.yml` / landing gate · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / ${{ github.event_name == 'pull_request' && github.event.pull_request.draft && 'test:drift (draft fast tier)' &#124;&#124; 'test:drift (full suite)' }} · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / selection (shadow) · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / why CI failed (D5398) · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `ci.yml` / editor visual regression and axe · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / editor visual regression and axe (part 2) · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / api ↔ worker drift · pull_request, merge_group, push (steps reference event data)
- `ci.yml` / open graph metadata · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / dev backend (import smoke) · pull_request, merge_group, push (conditional on pull_request, merge_group, push)
- `ci.yml` / CI failure digest (#5619) · pull_request, merge_group, push (conditional on pull_request, merge_group, push; steps reference event data)
- `codeql.yml` / security scan scope · pull_request, push
- `codeql.yml` / code scanning takes uploads? · pull_request, push (conditional on pull_request, push)
- `codeql.yml` / analyze (${{ matrix.language }}) · pull_request, push (conditional on pull_request, push; steps reference event data)
- `codeql.yml` / main scan findings · pull_request, push (conditional on pull_request, push)
- `codeql.yml` / Request alert reconciliation · pull_request, push (conditional on pull_request, push)
- `dependency-review.yml` / Dependency Review · pull_request, merge_group (steps reference event data)
- `gitleaks.yml` / scan · pull_request, merge_group, push (steps reference event data)
- `migration-immutability.yml` / applied migrations unchanged · pull_request, merge_group, push (steps reference event data)
- `semgrep.yml` / security scan scope · pull_request, push
- `semgrep.yml` / code scanning takes uploads? · pull_request, push (conditional on pull_request, push)
- `semgrep.yml` / Scan · pull_request, push (conditional on pull_request, push; steps reference event data)
- `semgrep.yml` / main scan findings · pull_request, push (conditional on pull_request, push)
- `semgrep.yml` / Request alert reconciliation · pull_request, push (conditional on pull_request, push)

<!-- workflow-inventory:end -->
| Workflow file | What it does | Triggers | Secrets, variables and environments |
|---|---|---|---|
| `ci-scorecard.yml` | D5603: report the last 24 hours of CI and queue metrics in the job summary and update one comment on #5600. D5973: upload one classified row per merge-group candidate as the `ci-scorecard-candidates` artifact. D6479: a landing section in the same comment. | Daily cron and manual dispatch | none |
| `channel-worker-contracts.yml` | Focused D684 messaging, foundation and frontend reply contracts with mocked provider I/O; supplements the root build and full drift gate | PR to `main` touching channel Worker contracts | none |
| `github-alerts.yml` | D5974 adds a five-minute `queue-deadline` warning (also run on each completed merge-queue CI run by `queue-stalled.yml`, #10269) with live-rule deadline, `QUEUE_DEADLINE_WARN_SHARE`/source-default hysteresis and named pending checks (see D5974 below). D6387 uses a five-minute schedule and exact-attempt dispatches to open or update GitHub repair issues. The scheduled checkpoint lives on the issue selected by `WORKFLOW_FAILURE_STATE_ISSUE` (#10270). See [workflow failure reporting](../../documentation/operations/WORKFLOW_FAILURE_ISSUES_6387.md). Other checks send GitHub health alerts to one Slack channel (`scripts/github-alerts.mjs`, rules in `scripts/lib/githubAlerts.mjs`). `main-red`: every 15 minutes, the latest finished CI run on a push to `main` failed (a poll: WF-4 keeps `workflow_run` out). `queue`: the Actions queue backed up (default 40 queued runs or the oldest waiting 45 min). `queue-stalled`: when a `merge_group` CI run completes (`queue-stalled.yml`) and every 15 minutes as the fallback (D7125-p2), the same setup step failed on the two newest queue runs (D5604), or one failure identity (a `ci-failure-id` annotation from `scripts/test-drift-parts.mjs`, else the job and failed step) failed in queue candidates of two different queue chains and on three heads since the last green queue run; the alert names the PR it starts at or the base sha (D7125). When the check itself fails twice in a row (it crashed, timed out or never ran), the job's next step opens `[alert] merge queue stall check failing`, which closes no landing gate; the next good check closes it (D7125-p2). `future-clock`: nightly, the eight CI test parts run with every test process's clock 7 days ahead: libfaketime moves the operating system's clock, so `Date`, SQLite's `datetime('now')` and a script's `date` agree, `scripts/future-clock.mjs` carries it into children started with their own env, and `scripts/future-clock-check.mjs` fails the job first if any of the three did not move (D5398; moving `Date` alone gave 817 false failures on 2026-11-10), so a date-bound test (D5052, D5039) is reported before its date breaks `main`. Each of `main-red` and `queue` is one open issue titled `[alert] ...`: Slack hears only when it opens and when it closes. A reporter error fails its job | cron `2-57/5 * * * *` (workflow failures), cron `*/15 * * * *` (main red), hourly cron `7 * * * *` (queue), nightly cron `23 2 * * *` (future clock), manual dispatch with `check` | `SLACK_GITHUB_WEBHOOK_URL` (a Slack incoming webhook; without it the issues still open and close and the job warns). Optional variables `QUEUE_ALERT_QUEUED`, `QUEUE_ALERT_OLDEST_MIN`, and `QUEUE_ALERT_IGNORE_BEFORE` (an ISO date: queued runs created before it are left out of the count and the oldest age, and the open alert issue says how many and the cutoff; an invalid date fails the job and ignores nothing; #6463). The queue-stalled job reads each failed queue job's `ci-failure-id` annotations and the possible repairs (D7125) |
| `round-call-worker-contracts.yml` | Focused D653/D686 round-call policy, real request/mutation and Raise history contracts with local SQLite and in-app fixture notices; supplements root build and full drift | PR to `main` touching round-call Worker contracts | none |
| `mcp-worker-contracts.yml` | Focused D666/D669 MCP OAuth, real local request/mutation and D681 deployment/branch-isolation contracts; supplements root build and full drift | PR to `main` touching MCP or deployment contracts | none (local SQLite/KV fixtures) |
| `record-page-contracts.yml` | D696 renderer, action dispatch and persona export with mutation/restoration, static guards, root build then full drift with explicit exit code | PR to `main` touching record/persona contracts | none |
| `form-lightbox-contracts.yml` | D695 canonical/legacy form and responsive page contracts with modal effects and mutation/restoration; guards, root build then full drift | PR to `main` touching form/lightbox contracts | none |
| `release-draft.yml` | Maintains daily drafts from the complete first-parent history of main; active month totals, monthly zero-based week (0–4) and active day (1–31) counters, UTC. Published daily tags/releases stay fixed; missing days are backfilled and only matching drafts refresh | push to `main`; manual dispatch | none |
| `release-alpha-rename.yml` | One-off: gives the releases #2655 left without a stage suffix (v1.0.1 to v8.3.26) their `-alpha` tag on the same commit and moves each release onto it; drafts change name only. Dry run by default; old tags kept unless asked | manual dispatch only | none |
| `release-rehearsal.yml` | D5501: validates release-admission fixtures against synthetic queue responses, builds the frontend, and checks the prepared Worker on an isolated workerd runner; uploads rehearsal evidence without production access. D8532: rehearses the release window locally (pending migrations applied, the base commit's Worker on the migrated schema, then the retry and the candidate Worker) over synthetic data and uploads its report. | Ready (non-draft) PR to `main` touching release admission, deployment preflight, a D1 migration, the Worker, or its workflow/tests (a first job picks which of the two jobs runs; #9056: a draft starts no job, marking it ready runs it, and both jobs cache npm) | none (no production credentials) |
| `release-published.yml` | When the owner publishes a release, dispatches `cloudflare-worker-deploy.yml` on `main`, so the build picks up the new tag and the version beside the logo shows it; never deploys the tag's own commit | release published | none |
| `meeting-bot-deploy.yml` | D886 B8: builds the runtime image, then deploys only the private preview and production bot hosts; never site migrations | bot/shared-helper changes in a push to `main`; manual main dispatch; `MEETING_BOT_DEPLOY_ENABLED=true` required | `production` environment. `MEETING_BOT_CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| `meeting-bot-image.yml` | D886 B8 (#2586): tests the image helper/deployment isolation, validates config, builds/boots the real image without publishing and runs its Chromium fixture tests offline (#10242); an owner-triggered run on `main` publishes to GHCR (see "Meeting bot image" below) | PR to `main` touching the meeting bot or its helper; manual dispatch | none (the manual run publishes to GHCR with the job's own token) |
| `deck-visual.yml` | D1511 (#3762): visual regression (17 structures × every served theme × 2 aspects, and the accepted one-click deck) and axe (zero serious violations; light, dark, the keyboard path, the Ask dialog, phone and tablet) on the Pitch deck editor, in the pinned `mcr.microsoft.com/playwright:v1.65.1-noble` container with the fonts pinned in `frontend/package.json`. A missing baseline is written by the run, uploaded as the `deck-visual-new-baselines` artifact, and fails the run naming each file; the PR's author looks at every PNG and commits them (D1434: the run no longer commits them itself). Every later run compares | PR to `main` touching the deck editor, its suite or the deck services; manual dispatch | none |
| `meeting-bot-image.yml` | D886 B8 (#2586): tests the image helper/deployment isolation, validates config and builds/boots the real image without publishing; an owner-triggered run on `main` publishes to GHCR (see "Meeting bot image" below) | PR to `main` touching the meeting bot or its helper; manual dispatch | none (the manual run publishes to GHCR with the job's own token) |
| `deck-visual.yml` | D1511 (#3762): visual regression (17 structures × every served theme × 2 aspects, and the accepted one-click deck) and axe (zero serious violations; light, dark, the keyboard path, the Ask dialog, phone and tablet) on the Pitch deck editor, in the pinned `mcr.microsoft.com/playwright:v1.65.1-noble` container with the fonts pinned in `frontend/package.json`. A missing baseline is written by the run, uploaded as the `deck-visual-new-baselines` artifact, and fails the run naming each file; the PR's author looks at every PNG and commits them (D1434: the run no longer commits them itself). Every later run compares | PR to `main` touching the deck editor, the files its harness imports (#10280), its suite or the deck services, but not a top-level `tests/visual/*.spec.mjs` alone; manual dispatch | none |
| `ci.yml` | Frontend build, Worker typecheck, API drift the full suite and dev-backend import smoke. D5619 publishes one failure digest per same-repository PR using scripts from the base SHA and job-only pull-requests write permission. D5606 shadows the required checks with `ci / fast` and `landing gate`. The fast job also runs npm and pip audits and generates the routing docs on PRs and pushes. The `suite (<part>)` matrix runs in parallel and is reused on a push only when the merge queue passed the exact commit (D4130) | push/PR to `main`; `merge_group` | none |
| `meeting-worker-contracts.yml` | Mocked meeting reliability, mutation/restoration and hosted-attach contracts, alongside the full drift gate | PR to `main` touching meeting Worker code or tests | none |
| `build-worker-contracts.yml` | Focused D686 connector, Workspace mapping and local Wrangler D1 tests with mocked provider I/O; supplements the root build and full drift gate | PR to `main` touching the Build Worker contracts | none (local scratch D1 only) |
| `billing-webhook-contracts.yml` | #9165: boots the real Worker on a local D1 and replays Stripe events through `billing_webhook_fulfilment.test.mjs` (no double grant on replay, out-of-order subscription events, a delete scoped to one subscription), with `RUN_BILLING_WEBHOOK_TEST` set; `billing_webhook_ci_9165.test.mjs` fails if no workflow sets it | PR to `main` touching the billing routes, Stripe services, plan subscription, financial events or the webhook tests | none (local scratch D1 only) |
| `claude-code.yml` | Runs the Claude Code GitHub Action against an `@claude` mention written by an owner, member or collaborator of the repository (#4571 SC-02: anyone can comment on a public repository), or a manual dispatch carrying an optional one-shot `prompt`. D8505 (#8505): a read-only `admit` job decides first, from the requester's real permission (write or admin, read with the collaborator permission API; optionally the owner's `CLAUDE_CODE_ALLOWED_ACTORS` list), and binds the run to the issue or pull request and its head SHA (`scripts/claude-code-admission.mjs`); a refusal ends there with one summary line. The `claude` job holds `contents: read`, `pull-requests: read` and `id-token: write` only, keeps no checkout credential, and stops if the pull request's head moved since admission. Authenticates by workload identity federation, with no stored key (D5530), and short-circuits with a readable error if its variables are missing or malformed rather than a generic 401 | `issue_comment` [created], `pull_request_review_comment` [created], `pull_request_review` [submitted], `issues` [opened, assigned], manual dispatch | The variables `CLAUDE_CODE_FEDERATION_RULE_ID` and `CLAUDE_CODE_ORGANIZATION_ID`, optionally `CLAUDE_CODE_SERVICE_ACCOUNT_ID` and `CLAUDE_CODE_WORKSPACE_ID` (its own rule, `documentation/operations/CLAUDE_REVIEW.md` §4b). Bills Console API credits, never a Claude.ai subscription (the org has subscription access to Claude Code disabled) |
| `claude-review.yml` | **Advisory** pull-request review through the Anthropic Messages API, meant to replace GitHub Code Quality's AI findings and Copilot Autofix with a measured, capped spend (`documentation/operations/CLAUDE_REVIEW.md`). `selftest` runs the reviewer's tests on every PR with no secrets. `review` is **skipped until `vars.CLAUDE_REVIEW_ENABLED == 'true'`**, and skipped for forks and Dependabot. It runs the BASE commit's reviewer (`scripts/claude-review/review.mjs`) over the PR head checked out as data. It sends only the diff and bounded excerpts, validates the JSON answer against the diff, writes the job summary (findings, tokens, estimated cost), adds annotations only if `CLAUDE_REVIEW_ANNOTATIONS=true`, and records each review as an artifact whose name carries its month, cost and input key (the monthly budget and duplicate check read the artifact list). Not a required check; never approves, pushes or fails on a finding. `alert` opens the issue `[alert] the PR reviewer is not reviewing` and posts to Slack when the review called no model (`budget_refused`, `configuration_error`), and closes it on the next `reviewed` or `duplicate` (`scripts/github-alerts.mjs review-blocked`, `issues: write`, secret `SLACK_GITHUB_WEBHOOK_URL`) | PR to `main` [opened, reopened, synchronize, ready_for_review] | A credential: preferably workload identity federation, as the variables `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID` (runbook §4a: no stored key; the job's OIDC token is exchanged per run), else the secret `ANTHROPIC_API_KEY`. Either bills Console API credits, never a Claude subscription. Also the variable `ANTHROPIC_MODEL`; optional `ANTHROPIC_MODEL_HIGH_RISK` and `CLAUDE_REVIEW_*` (runbook §3) |
| `codeql.yml` | CodeQL static analysis for TypeScript + Python. **Uploads to code scanning (D718)**, so its alerts are in the Security tab and routed to S21 for reviewed fixes; D7899 disables GitHub AI remediation. `scripts/sarif-summary.py` also lists the findings in the job summary, for the agents that cannot read the code-scanning API. Findings never fail the job | main push and weekly; PR security-sensitive paths or `security-scan` (D5602) | Main-push fingerprints retain a baseline and update one redacted scan incident (D5602). Owner confirms scan checks are not required on all PRs. None. Keep the "Default setup" CodeQL toggled OFF in Settings → Code security & analysis (otherwise GitHub auto-runs a second "Code Quality: Push on main" CodeQL that conflicts). If the repository becomes private, reassess free eligibility before enabling any paid license; do not turn on a paid product to repair an upload failure. |
| `dependency-review.yml` | D7899 checks new high/critical vulnerable dependencies in runtime, development and unknown scopes; immutable event SHAs, no candidate execution, comments or fixes | Every PR to main, including drafts; merge-group checks requested | none |
| `ossf-scorecard.yml` | D7899 weekly advisory supply-chain posture on trusted public main; successful SARIF only, no external publication or AI | Saturday 04:23 UTC and manual dispatch on main | none |
| `migration-immutability.yml` | Fails when a migration already on the base is edited, deleted, renamed or retyped — the runner never re-runs an applied file, so such an edit reaches only databases built from the files afterwards, and they then disagree with production. Eight applied migrations drifted this way before it existed (D269). Runs `scripts/migration-immutability-gate.mjs` against a pull request's base branch, and on a push to main against the commit main pointed at before the push, because six of the eight arrived by direct push, and in the merge queue against the main commit the queue built the entry on (`merge_group.base_sha`, #4107). Its own workflow rather than a `ci.yml` job: `ci.yml` cancels an in-progress run on main when the next push lands, and a cancelled push's range would never be checked, so here only pull-request runs cancel. There is no bypass | push/PR to `main`; `merge_group` | none |
| `changelog-gate.yml` | Fails a pull request that edits `CHANGELOG.md`, unless it carries the `changelog` label. Task PRs never edit the file: every one that added an entry at the top conflicted with every other open PR on the same lines, so Session 1 writes it from merged PRs in its own labelled PR (AGENTS.md, "CHANGELOG.md is Session 1's"; the owner, 2026-10-19). Runs `scripts/changelog-gate.mjs` against the PR's own base branch, whatever it is, so a PR stacked on another PR is held to the same rule. `labeled` and `unlabeled` re-run it | every PR (opened, synchronize, reopened, labeled, unlabeled) | none |
| `landing-bot-conflict.yml` | The conflict resolver (#6475), dispatched by the branch keeper with one PR: `plan` checks every rule and stages the merge with a read-only token and no model; `resolve` is the model runner in merge mode, with no GitHub write; `apply` holds the App token and no model key, re-checks that every line both sides added survives, and pushes a normal merge commit, never forced. The owner lands every model-resolved PR. `scripts/landing-bot/README.md`. #7109: Merge Control's "Fix conflicts" check dispatches it too, held by `LANDING_BOT_MANUAL_CONFLICT` | manual dispatch with one PR, sent by the keeper or Merge Control (`LANDING_BOT_ENABLED` `true`, or `dispatch` for the named PR) | The landing bot App (`LANDING_BOT_APP_ID`, `LANDING_BOT_APP_PRIVATE_KEY`) in the `landing-bot` environment for `plan` and `apply`; `resolve` gets the model credentials through `landing-bot-model.yml`. Variables `LANDING_BOT_DAILY_MODEL_RUNS`, `LANDING_BOT_DAILY_PUSHES`, `LANDING_BOT_MAX_CONFLICT_FILES`, `LANDING_BOT_MAX_CONFLICT_LINES`, `LANDING_BOT_MANUAL_CONFLICT` |
| `landing-bot-ejection.yml` | The queue ejection handler (#6476): classifies each merge-queue ejection (conflict, cascade, flake, infrastructure, timeout, own failure, manual, unknown), labels it `ejected`, and restores the entry with `enqueuePullRequest` on the same head only when a person queued it, no model commit followed, every check is green on that head, and the per-PR (2 a day), repo-wide (`LANDING_BOT_DAILY_REQUEUES`) and failure-share (`LANDING_BOT_QUEUE_FAIL_BREAKER`) limits and the breakers allow. Conflicts go to the branch keeper first. No `workflow_run` trigger (#4571 WF-4), so it sweeps instead; its 10-minute schedule was removed while it is off (D9051) | Manual dispatch with one PR (`LANDING_BOT_ENABLED` `true`, or `dispatch` for the named PR) | The landing bot App's installation token in the `landing-bot` environment |
| `landing-bot-keeper.yml` | The branch keeper (#6474): merges main into conflicted PR branches on a runner, with hooks, filters and LFS off and main's merge rules only, so README-only conflicts (GitHub ignores `README.md merge=union`) clear without a session. Pushes a normal merge commit to the PR's own branch, never forced; labels a real conflict `conflict` and `bot:keeper-tried` and asks the resolver (`landing-bot-conflict.yml`) with `GITHUB_TOKEN`; at most three attempts per PR (D6476-p6); hands protected files back with `needs-session`. Skips queued, recently pushed, fork, `bot:off` and handed-back PRs. [Rules](../../scripts/landing-bot/README.md#the-branch-keeper) | Push to `main` or manual dispatch (the 15-minute schedule was removed while it is off, D9051) with one PR (`LANDING_BOT_ENABLED` `true`, or `dispatch` for the named PR) | The landing bot App's installation token in the `landing-bot` environment (contents, pull requests and issues write) |
| `landing-bot-main-repair.yml` | Main repair (#6477, D6477): when main's newest push run of CI is red and not an infrastructure failure, it finds the repair issue (`[alert] main is red`, else D6387's CI-on-main issue). A claim, `state:in-progress`, a linked open PR or any open `main-repair` PR means one comment and nothing more (D5398). Otherwise `claim` takes the issue with `scripts/claim.mjs`; `repair` is the model runner on main, with no GitHub write, verified with the failing command and the typecheck; `apply` holds the App token and no model key, re-checks the patch with main's `pathGuard()` and `merge-policy.mjs`, refuses any change to an existing test, guard, baseline, allowlist or migration, or falls back to a plain revert of the first red commit, and opens ONE PR labelled `main-repair` from its own `repair/main-*` branch. Never pushes to main, never queues or merges. No `workflow_run` trigger (#4571 WF-4), so it sweeps instead; its 10-minute schedule was removed while it is off (D9051). [Rules](../../scripts/landing-bot/README.md#main-repair) | Manual dispatch (`LANDING_BOT_ENABLED` `true`, or `dispatch` for a manual run) | The landing bot App's installation token in the `landing-bot` environment (contents and issues write in `claim`; contents, pull requests and issues write in `apply`). Variables `LANDING_BOT_DAILY_MODEL_RUNS`, `LANDING_BOT_DAILY_PUSHES` (repair PRs a day) |
| `section-draft-fix.yml` | Section draft fix (#5986, D5986): for ONE operator-reproduced section defect the gate approves (`scripts/lib/sectionDraftGate.mjs`, D5985), prepares ONE draft PR. `plan` asks the gate with the dispatch's fixed fields (every one an env var, checked by `scripts/lib/sectionDraftFix.mjs`; no issue, comment, Slack or report text is read) and GitHub's state for the issue, and reserves the attempt as an artifact before anything runs, so a failed attempt counts; `reproduce` runs the case's regression test on the base commit with no secret and stops unless it fails; `draft` is the landing bot's model runner (#6473), allowed only the case's source file and verified by that test; `apply` asks the gate again, re-checks the patch with main's code and opens one draft PR from `section-draft/<issue>` (Refs, never Closes). A second dispatch for the same issue finds the branch, PR or attempt and opens nothing. Never marks ready, queues, merges, deploys or marks recovery; posts nothing to Slack. Guarded by `frontend/test/section_draft_fix_workflow_5986.test.mjs`. **Stop:** set `SECTION_DRAFT_FIX_ENABLED` to anything but `true` (every job is skipped and the gate answers `stopped`). **Roll back:** close each open PR whose head is `section-draft/*` and delete its branch; nothing else is written | Manual dispatch on `main` by a person, with `SECTION_DRAFT_FIX_ENABLED` `true`; no push, pull request or `workflow_run` trigger, so its own pushes and PRs cannot start it | Variable `SECTION_DRAFT_FIX_ENABLED`. `apply`: the landing bot App's installation token in the `landing-bot` environment (contents and pull requests write). `draft`: the model runner's `repair` environment, as for main repair. No deploy, migration or Slack credential |
| `landing-bot-model.yml` | The landing bot's one model runner (#6473): Claude, then Codex, then Gemini (`LANDING_BOT_PROVIDERS`), moving on only when a provider is unavailable. Validates and clamps the task, then up to three rounds of `landing-bot-model-round.yml`, and publishes the first patch whose verify passed as the artifact `landing-bot-model-patch`. Pushes, comments and labels nothing. [Design and caps](../../scripts/landing-bot/model/README.md) | `workflow_call` from the bot's workflows; manual dispatch for the smoke test | none itself |
| `landing-bot-model-round.yml` | One round of the model runner. `edit` runs main's runner with the model credentials, `contents: read` and `id-token: write`, and runs no repository code; `verify` applies the patch and runs the task's verify commands with no secret, no environment and a scrubbed process environment | `workflow_call` from `landing-bot-model.yml` only | `edit`: the `repair` environment (`main` only): `ANTHROPIC_API_KEY` or the four `ANTHROPIC_*_ID` federation variables, `OPENAI_API_KEY`, `GEMINI_API_KEY`; `LANDING_BOT_CLAUDE_MODEL`, `LANDING_BOT_OPENAI_MODEL`, `LANDING_BOT_GEMINI_MODEL` (else `GEMINI_MODEL`). `verify`: none |
| `landing-bot-refresh.yml` | The serial refresh (#6478): once main's newest CI push run is green after a red one, merges main into PRs that went red only because main was (`inherited_main_failure` from `scripts/lib/ciClassify.mjs`), through GitHub's update-branch, one at a time at `LANDING_BOT_REFRESH_PER_WINDOW` per `LANDING_BOT_REFRESH_WINDOW_MIN` minutes, re-reading the mode, `bot:off`, the head and `breakers('refresh')` before each and stopping at once if one opens. If update-branch refuses the App token it uses the branch keeper's runner merge; a conflict is labelled `conflict`. Polls because the #4571 guard forbids `workflow_run`. Amends D5398's no-bulk-refresh rule (owner, 2026-11-16) | Manual dispatch with one PR (the 10-minute schedule was removed while it is off, D9051) (`LANDING_BOT_ENABLED` `true`, or `dispatch` for the named PR) | The landing bot App's installation token in the `landing-bot` environment |
| `landing-feeder.yml` | Queue eligible T0/T1 pull requests on the exact passing commit. [Configuration and rollout](../../scripts/landing-bot/README.md#automatic-queue-entry). | Manual dispatch on main (the 10-minute schedule was removed while it is off, D9051) | Short-lived installation token in the `landing-bot` environment. |
| `landing-policy.yml` | Advisory T0/T1/T2 classification from the exact PR diff using the base commit’s classifier; reports head SHA and auto-merge activation | PR to `main` | none |
| `gitleaks.yml` | Full-history secret scan with project allowlist. Gives the required check `scan`; in the merge queue it scans `merge_group.base_sha..head_sha` (#4107) | push/PR to `main`; `merge_group` | none. Uses the free OSS CLI, not the paid `gitleaks/gitleaks-action`. |
| `prompt-eval-gate.yml` | D1519 (#3771): fails a pull request that changes a deck prompt (`cloudflare-worker/src/services/decks/prompts/`) unless `documentation/product/ELEMENT_EVAL.md` records the new prompts hash (the element eval was re-run, D1518) or the PR carries the owner's `prompt-eval-waiver` label. Runs `scripts/check-prompt-eval.mjs`; `labeled` and `unlabeled` re-run it | every PR (opened, synchronize, reopened, labeled, unlabeled) | none |
| `semgrep.yml` | Static analysis with public OSS rule packs (`p/default`, `p/security-audit`, `p/secrets`). **Findings do not fail this job** — the stripped SARIF is uploaded to code scanning (D718) and `scripts/sarif-summary.py` lists them in the job summary (D672), and ~40 stand. A scanner that could not run *does* fail it, and then nothing is reported, because a crashed semgrep still writes a resultless SARIF that would read as a clean scan (D170). Scanner pinned by digest; the rule packs are still fetched live | main push and weekly; PR security-sensitive paths or `security-scan` (D5602) | Main-push fingerprints retain a baseline and update one redacted scan incident (D5602). Owner confirms scan checks are not required on all PRs. None. To switch on Semgrep AppSec Platform integration (paid), set `SEMGREP_APP_TOKEN` and change `semgrep scan` to `semgrep ci`. |
| `backup-d1.yml` | Daily D1 export to R2 backup bucket, with its manifest; and, when `vars.DR_SECOND_COPY_ENABLED` is `true`, the independent encrypted copy (D4558) | daily cron | `production-ops` supplies `CLOUDFLARE_API_TOKEN` and, for the optional encrypted copy, `DR_COPY_ACCESS_KEY_ID` and `DR_COPY_SECRET_ACCESS_KEY`. The job also reads `CLOUDFLARE_ACCOUNT_ID`. See the [credential runbook](../../documentation/operations/PRODUCTION_CREDENTIALS.md) and D1_RECOVERY.md §7. |
| `dr-drill.yml` | Monthly disaster-recovery dry-run | monthly cron | `production-ops` supplies `CLOUDFLARE_API_TOKEN`. The job reads `CLOUDFLARE_ACCOUNT_ID` and the copy heartbeat. |
| `schema-rehearsal.yml` | #4591: provision a throwaway EU D1 from the committed files, seed synthetic fixtures, export and restore it into a second throwaway D1, compare, and delete both. Never reads or writes production. `documentation/operations/SCHEMA_DRIFT.md` §5 | manual dispatch only | `production-ops` supplies `CLOUDFLARE_API_TOKEN` for creation and deletion of scratch D1 databases. Also reads `CLOUDFLARE_ACCOUNT_ID`. |
| `scan-remediation.yml` | D7899 reconciles default-branch Code Scanning alerts into S21 issue trackers, links existing PRs, and closes only after main confirms resolution. No generated fixes, AI calls or branch/PR writes | Two-hourly schedule, successful main-scan dispatch, or manual run on main | Optional installation token in the `scan-remediation` environment; otherwise the job's own token |
| `beta-readiness-reaudit.yml` | Monthly beta-readiness checklist re-audit | monthly cron | none. |
| `lfs-budget.yml` | Projects month-end Git LFS bandwidth from the account's shared-storage billing API and posts a Slack alert if the projection exceeds a threshold percent of the 250 GB plan | daily cron `0 9 * * *`, manual dispatch with an optional `budget_threshold_pct` (default `80`) | `SLACK_OPS_WEBHOOK_URL` (alert only fires if set; its absence over threshold is a warning, not a failure). The job's own token reads the billing API. |
| `post-deploy-smoke.yml` | Live SPA smoke check — key routes on both Worker custom domains, `axal.vc` + `app.axal.vc`, return the rendered SPA shell (200 + `<div id="root">` + `/assets/*.js`) **with the static security headers `docs/_headers` sets** (HSTS, nosniff, `X-Frame-Options`, `Referrer-Policy`), not a blank page or JSON 404. This probe is the evidence a host updated, and its header checks are the live answer to `documentation/architecture/UNRESOLVED_ITEMS.md` U10. A second, warning-only step runs `scripts/check-ai-credits-live.mjs` (D755): the public plans-and-packs read and `/plans-and-pricing` | manual dispatch, 6-hourly cron | none (plain public HTTPS). |
| `magic-link-insert-probe.yml` | Checks four verdicts for production magic links — `start_latency`, `endpoint_accepted`, `token_row_written`, and `mail_send_recorded`. A private HQ Worker cron requests one link at 03:45 UTC and every four hours thereafter. Actions reads the current receipt and verifies its exact token and send rows in D1. A pass covers the Worker and provider acceptance. Inbox arrival and session creation belong to the round-trip probe. A manual public-edge check still shows what GitHub-hosted traffic experiences. | 4-hourly read at :00 UTC and manual dispatch | `production-ops` supplies `CLOUDFLARE_API_TOKEN` for the D1 read. The job also needs `CLOUDFLARE_ACCOUNT_ID` and `MAGIC_PROBE_EMAIL`, a mailbox the operator controls. A missing setting produces COULD NOT RUN. |
| `cloudflare-worker-deploy.yml` | Builds the production SPA, applies pending D1 migrations through `scripts/migrate-d1.mjs`, then deploys the `studioos` Worker — the API plus its `[assets]` copy of `docs/` — that serves **both** `axal.vc` and `app.axal.vc` as whole-host Workers Custom Domains, on every push to `main`. The run's closing `Deployed studioos triggers: axal.vc (custom domain), app.axal.vc (custom domain)` line is what settles who serves the hosts; a run that fails before `wrangler deploy` leaves both hosts on the previous build | push to `main`, manual dispatch | `production` supplies the release token to deploy, schema-drift, queue-consumers and branches. Admission has no Cloudflare credential. See the [credential runbook](../../documentation/operations/PRODUCTION_CREDENTIALS.md) for permissions and the subsidiary rollout constraint. |
| `d1-migrate.yml` | Operator access to the same migration runner: `dry-run`, `adopt-and-baseline` (a foreign-shaped `schema_migrations` is renamed aside, then baselined), `verify-marked`, `apply` — every mode bracketed by a read-only plan. Against production by default; a `branch` code targets that subsidiary's database instead, generating its Worker config first (the config is gitignored, and `adopt-and-baseline` is refused for a branch). See `documentation/operations/DEPLOY.md` §1.2 and §4(d) | manual dispatch | `production` supplies `CLOUDFLARE_API_TOKEN` for D1. Also reads `CLOUDFLARE_ACCOUNT_ID`. Subsidiary targets need separate authorization. |
| `branch-provision.yml` | Makes a subsidiary exist (D109): creates its D1, KV, R2, queues and Vectorize index, writes `infra/branches/<code>.json`, generates and checks the branch Worker config, builds the database from the baseline, puts the secrets, seeds the licence principal, deploys `studioos-<code>` to `<code>.axal.vc`, smokes it, and opens the PR carrying HQ's `BRANCH_<CODE>` service binding. **Has never run** — it needs a separate subsidiary publishing identity, and HQ's Deploy button needs `GITHUB_ACCESS_TOKEN` (a token that can dispatch it, `DECISIONS.md` D.11) to start it; the first run should use a throwaway code. Every dispatched value reaches the job as an env var and is charset-validated before use, and every wrangler call names the generated config so none can fall through to HQ's apex routes. See `documentation/operations/DEPLOY.md` §6 | manual dispatch | `production-ops` for `BRANCH_SECRET_BUNDLE`, `HQ_RPC_SECRET` and `CLOUDFLARE_API_TOKEN`. Hold dispatch until subsidiary provisioning has a separate publishing identity. See the [credential runbook](../../documentation/operations/PRODUCTION_CREDENTIALS.md). |
| `pr-preview.yml` | The credential-free half of the pull-request preview (D7146, #7146). Its `build` job builds the PR's SPA and uploads `docs/` as the `pr-preview-docs` artifact (without `_headers` and build bookkeeping); it deploys nothing. Its `login-e2e` job then runs `frontend/tests/e2e/google_popup_signin.spec.js` (D722, "Continue with Google" through Google's window on /login) and `frontend/tests/e2e/integrations.spec.js` (D753, #1992: the Connectors hub, its filter menu, one connector's page and the 390px check) in Playwright's Chromium against that build, served locally by `wrangler dev` from `wrangler.pr-preview.toml` and its preview script; both specs stub every `/api/*` call, so the job holds no secret and a read-only token. Same-repository PRs only, never Dependabot. Why not Workers preview URLs: none exist for a Worker that implements a Durable Object (`documentation/architecture/DECISIONS.md` D36) | PR opened / synchronize / reopened / ready_for_review / closed. Drafts get no preview: the first build is when the PR is marked ready (D4130). A separate job deletes the same-repository source branch on merges into `main` if its tip still matches the merged PR and no open PR uses it. Protected, default, task-claim, and merge-queue branches are kept. | none: it reads no secret |
| `magic-link-probe.yml` | Times magic-link start, reads a fresh link from the dedicated inbox and verifies the resulting session belongs to the test account. The summary distinguishes an edge challenge, mailbox access, delivery, verification and runner failures. Only a measured end-to-end pass is green. Both magic-link probes share a concurrency group. Owner follow-up for the authenticated synthetic journey is [#5345](https://github.com/AxalNetwork/StudioOS/issues/5345). | manual dispatch, 4-hourly cron at :30 | `MAGIC_PROBE_EMAIL` (dedicated production test account), `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` (read access to the receiving mailbox with `gmail.readonly`). |
| `pr-preview-deploy.yml` | The trusted half of the pull-request preview (D7146, #7146). A `workflow_run` workflow, so GitHub runs `main`'s copy of it. `resolve` takes the PR number and head commit from the event payload and checks them against the API (same repository, same branch, not Dependabot, open, not a draft, still the PR's head) and checks that the `preview` environment admits `main` only. `deploy` fetches the artifact zip as data, checks and unpacks it with `scripts/check-preview-artifact.mjs` (static files only, file-count and size caps, no symlink or path traversal, no configuration files), adds main's `_headers`, deploys `studioos-pr-<number>` from main's `wrangler.pr-preview.toml` (no bindings), waits for `/login` and keeps the one sticky `<!-- pr-preview -->` comment. `delete` removes the Worker when the PR closes. No PR checkout, no install, no cache | When a `PR preview` run completes | `PR_PREVIEW_CLOUDFLARE_API_TOKEN` in the `preview` environment (restricted to `main`; Workers edit only, no D1, KV, R2, queue or route permission), `CLOUDFLARE_ACCOUNT_ID` |
| `queue-stalled.yml` | D7125-p2 (#7125): runs `github-alerts.yml`'s `queue-stalled` job, the same steps, when a `CI` run completes, only for `merge_group` runs of this repository that were not cancelled or skipped. A `workflow_run` workflow admitted by WF-4 (`TRUSTED_WORKFLOW_RUN`, event `merge_group`): main's copy runs, nothing of the run is read but its event, repository and conclusion. Shares the concurrency group `github-alerts-queue-stalled` with the scheduled job, so a burst of completions runs one check and keeps one waiting. Its watchdog step opens `[alert] merge queue stall check failing` after two failed checks in a row. #10269: a second job runs `github-alerts.yml`'s `queue-deadline` job, the same steps (less the checkout ref WF-4 forbids) and permissions, on the same completions, sharing its concurrency group `github-health-queue-deadline`; the 5-minute cron stays as the fallback (D10269). | `workflow_run` on `CI` (completed `merge_group` runs) | `SLACK_GITHUB_WEBHOOK_URL` |
| `labels-sync.yml` | Creates or updates every label `.github/labels.yml` declares, with `gh label create --force`: the four `state:*` labels, `needs-decision` and `slot:S01`–`slot:S37`, which the agents' task protocol in `AGENTS.md` runs on (D503). Every entry is checked before the first write, so a malformed one changes nothing. It **never deletes** a label: an entry taken out of the file leaves its label as it was. No third-party action — yq reads the file and gh writes the labels, both preinstalled on `ubuntu-latest`; the token and repository arrive through `env:`, and no `${{ }}` expression sits inside `run:` | push to `main` touching `.github/labels.yml`, manual dispatch | none |
| `research-import.yml` | Runs one research importer (`wikidata`, `sec-edgar`, `companies-house`), or fetches a short list of public pages (`urls`), on a GitHub-hosted runner, because the agents' sandboxes cannot reach those data hosts, and pushes what it wrote to a new branch, `data/<source>-<run id>`. It never writes to a database, never touches `main` and opens no pull request: the branch is reviewed like any other, and the deploy applies a migration only after its PR merges. It refuses a migration number already taken. Every dispatched value reaches the job as an env var and is checked before use, no `${{ }}` sits inside `run:`, and a URL's host must be on its `ALLOWED_HOSTS` list. A fetched page is kept as its text plus the links that may lead to its terms; a CSV is kept as it came; `fetch-log.txt` records each URL, its time and its outcome. Guarded by `frontend/test/research_import_workflow.test.mjs` | manual dispatch, or a `research-import` `repository_dispatch` event whose `client_payload` carries the same three fields: an agent whose GitHub access cannot start a workflow, as the Claude GitHub App cannot, can still send one, because it needs write access to the repository's contents only | none (the job's own token pushes the branch) |
| `runner-benchmark.yml` | D5611: branch-only suite benchmark. GitHub is the default. The [CodeBuild runner guide](../../documentation/operations/CODEBUILD_RUNNER_6724.md) covers the optional AWS trials, budget and readiness flags. | push to a `bench/runners-**` branch | none. Variables `RUNNER_BENCHMARK_SPENDING_CAP_VERIFIED`, `RUNNER_BENCHMARK_GITHUB8_READY`, `RUNNER_BENCHMARK_EPHEMERAL_READY`, `RUNNER_BENCHMARK_CODEBUILD_READY`, `MACBOOK_WORKER_ENABLED` |
| `gateway-live-check.yml` | D4870 part 2 (#4870 items 1 and 2): deploys a throwaway Worker `studioos-s4870-<run>` (workers.dev, the AI binding only), makes one synthetic `openai/gpt-5-mini` call through the owner's AI Gateway as production would, reads that call's log with `logCarriesNoPayload`, compares the log's cost to D851's settled charge, counts the rows that would be marked for reconciliation, and deletes the Worker. Never sets the production switch. `scripts/gateway-live-check.mjs` | manual dispatch only, with the gateway id and the owner's ZDR confirmation as inputs | `production-ops`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Hold dispatch pending an isolated publishing identity for the throwaway Worker. |
| `agent-stage-a.yml` | D4594 parts 2 and 3 (#4594): hosted Stage A. Creates a throwaway Worker `studioos-s4594-<run>` (workers.dev, no route, no cron) over its own D1, KV, queues, Workflow and R2, runs the #4566 preflight (must be `isolated`), drives one Workflow-path and one manual sponsor-run lifecycle with stubbed inference, reconciles holds, usage and proposals, and deletes everything. Never touches production. `scripts/agent-stage-a.mjs`. D8507 (#8507): it writes a per-resource receipt, and a second job, `sweep` (`if: always()`, or dispatched alone with `sweep_run_id`), deletes only that run's Stage A names and fails unless zero are left (`scripts/agent-stage-a-sweep.mjs`) | manual dispatch only | `production-ops`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Hold dispatch pending an isolated publishing identity for the throwaway Worker. |
| `agent-gateway-keys.yml` | D7073 part 2 (#7073): stores the agent model accounts' provider keys on the `agents` AI Gateway by alias — primary Claude, Claude 2, Claude 3, OpenAI/Codex — from the existing Actions secrets. Verifies each key with a free models call (the primary must belong to `ANTHROPIC_ORGANIZATION_ID`), upserts the Secrets Store secret `agents_<provider>_<alias>`, links the provider config, and re-reads the aliases. Safe to rerun after a rotation. `plan` writes nothing. Prints no key. `scripts/agent-gateway-keys.mjs` | manual dispatch only, from `main` | `AGENT_GATEWAY_ADMIN_TOKEN` or `CLOUDFLARE_API_TOKEN` (needs **AI Gateway:Edit, Secrets Store:Write**), `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY_2`, `ANTHROPIC_API_KEY_3`, `OPENAI_API_KEY`; vars `ANTHROPIC_ORGANIZATION_ID`, optional `AGENT_SECRETS_STORE_ID` and alias vars. |
| `admin-drift.yml` | D8082: weekly read-only diff of the live GitHub admin settings (rulesets, environments, Actions permissions, Apps, runner groups) against `documentation/operations/GITHUB_ADMIN_BASELINE.md`; `file` files or updates one `slot:chatgptpro` issue per drifted setting. Changes no setting | Monday 04:47 UTC and manual dispatch on main | `check`: `ADMIN_DRIFT_READ_TOKEN` (read only, GET only) in the `production-monitoring` environment; `file`: no secret |
| `agent-compute-image.yml` | D4557: read-only PR image validation; no publishing, credentials or deployment | PR touching `agent-compute/**`, its Wrangler config, scripts or this workflow | none |
| `agent-compute-preview.yml` | D4557: owner-dispatched, independently protected, exact-main disabled preview host deployment; no broker enablement | manual dispatch, behind `COMPUTE_PREVIEW_GATE_ENABLED` | `CLOUDFLARE_API_TOKEN` (preview-only) in the required `agent-compute-preview` environment. Variables `CLOUDFLARE_ACCOUNT_ID` and the `COMPUTE_PREVIEW_*` image, host, broker and policy settings |
| `agent-provenance.yml` | D8068: every commit an `agent/**` pull request adds carries the identity chain (AGENTS.md § "Identity trailers"), checked by `scripts/ci/agent-provenance.mjs`; other branches report `skipped`. Advisory (`continue-on-error`) until the owner requires `provenance`; keeps the verdict as an artifact | PR [opened, synchronize, reopened, ready_for_review]; `merge_group` | none |
| `archive-observer-deploy.yml` | D5676: type-checks, packages and deploys the isolated archive observer once enabled | push to `main` touching the observer or tail source; manual dispatch; `ARCHIVE_OBSERVER_DEPLOY_ENABLED` | `ARCHIVE_OBSERVER_CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` in the `production` environment |
| `capacity-planner.yml` | D7909/D8626: the trusted capacity-pilot planner, called by `ci.yml`'s `capacity-submit` (main push) and `capacity-route` (merge queue) at a pinned main commit (D8335). Resolves its own pinned SHA from OIDC, checks the submission and plan artifact with that commit's `scripts/ci/capacity-planner.mjs`, submits once and returns `accepted`. Ordinary CI never waits for it unless queue routing is on | `workflow_call` from `ci.yml` only; runs only with `CI_CAPACITY_ENABLED` (and `CI_CAPACITY_QUEUE_ROUTING` in the queue) | none; variables `CI_CAPACITY_URL`, `CI_CAPACITY_AUDIENCE` (the coordinator verifies the job's OIDC token) |
| `claims-reaper.yml` | D5617: comments once per expired atomic task claim, never deletes refs | hourly and manual dispatch | none |
| `coordinator-lifecycle-report.yml` | Runs `scripts/coordinator.mjs report` on `main` and writes the lifecycle report to the job summary and the `coordinator-lifecycle-report` artifact (14 days); reads only | Cron every 12 hours (:41): the full sweep. An issue closed or reopened reports it and the open issues that name it as a dependency; an issue edited, or a member's own issue comment carrying a STATUS block (before or after an edit), reports that one issue only. Other comments, and edits that leave a comment unchanged, read nothing (coordinator-audit comments excluded). Concurrency is per job: the sweep and each issue have their own group | `github.token` (contents, issues and pull requests read) |
| `cloudflare-heartbeat-5671.yml` | D5671: disabled-by-default fixed-period fallback check; no PR secrets or per-event job | every 5 minutes and manual dispatch, behind `CF_HEARTBEAT_ENABLED` | `CF_OBSERVER_SECRET`; variables `CF_STATUS_URL`, `CF_HEARTBEAT_MAINTENANCE` |
| `file-recovery.yml` | D6428/D6653: gated approved-class R2 archive, optional encrypted outside-account copy, per-run heartbeat and an isolated outside-preview restore drill. Disabled until counsel/#6650/configuration approval. D6654 adds the `suppression-drill` dispatch mode: synthetic objects against the preview D1 suppression ledger only (`FILE_RECOVERY_PREVIEW_DRILL_ENABLED`, `FILE_RECOVERY_PREVIEW_D1_ID`, preview-only `FILE_RECOVERY_PREVIEW_D1_TOKEN`). The D6653 notes further down cover the `snapshot` and `synthetic-proof` modes | Daily 02:30 UTC and manual dispatch, only with `FILE_RECOVERY_ENABLED=true` | `production-ops` for `snapshot` and `synthetic-proof`: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, separate `FILE_RECOVERY_SOURCE_ACCESS_KEY_ID`/`FILE_RECOVERY_SOURCE_SECRET_ACCESS_KEY` and `FILE_RECOVERY_DESTINATION_ACCESS_KEY_ID`/`FILE_RECOVERY_DESTINATION_SECRET_ACCESS_KEY`, the `FILE_DR_COPY_*` and `FILE_DR_PREVIEW_*` keys; nonsecret `FILE_RECOVERY_REGISTRY` variable |
| `included-compute-canary.yml` | D7907: one pinned Worker shard of a commit already on `main`, once on the GitHub-hosted 8-core included-compute runner (group 6) and once on standard hosted, against one equal-weights plan; reports both timings and says "Not recorded" for overage. Changes no routing, required check or variable | manual dispatch from `main` only | none |
| `landing-conflict-indicator.yml` | D6476-p5: labels a confirmed merge conflict `conflict` and clears it only when GitHub says the current head merges with current main. Metadata only: never merges, runs a model, enqueues or uses the landing App | push to `main`, manual dispatch (the schedule was removed while it is off, D9051) | none; variable `LANDING_CONFLICT_LABELS` (`true` to act) |
| `macbook-worker.yml` | D7881: one trusted native Mac Worker shard, delegated by CI. Verifies the exact parent run and source with the trusted admission script, rebuilds the same equal-weight plan and runs that one part on the self-hosted `StudioOS MacBook` group | manual dispatch from `main` with the parent run, attempt, source and part, only with `MACBOOK_WORKER_ENABLED` | none |
| `merge-control-deploy.yml` | D5618: independent SQLite DO/Queue control Worker; main only and disabled until explicitly enabled | push to `main` touching Merge Control; manual dispatch; `MERGE_CONTROL_DEPLOY_ENABLED` | `MERGE_CONTROL_CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` in the `production` environment |
| `ownership.yml` | D8075: reports coordination overlaps (issues and files another open task already owns) with the base commit's `scripts/ci/ownership-check.mjs`, after testing its parser; advisory unless `LANDING_OWNERSHIP_CHECK` says otherwise | PR [opened, synchronize, reopened, ready_for_review, edited], drafts included | none; variable `LANDING_OWNERSHIP_CHECK` |
| `pr-lane-shadow.yml` | D10059: names the CI lanes a pull request touches (docs, guards, side Worker, backend dev, frontend, Worker, agents, or full) from its changed paths, and what those lanes would run, with the base commit's `scripts/ci/pr-lane.mjs`. Shadow only: a job summary and one artifact; skips nothing, not required, cannot fail | PR [opened, synchronize, reopened, ready_for_review] | none |
| `pr-overlap.yml` | D5616: advisory overlap comments and parent summary; no PR code executes. D5580: hunk risk classes, per-PR evidence and a dated 30-day snapshot artifact. D6469: the owner's landing list, one sticky issue body edited in place (`scripts/landing-list.mjs --sticky`) | hourly and manual dispatch | `WORKGRAPH_INGEST_TOKEN` in the `production-monitoring` environment |
| `runner-executor.yml` | D7886: staged trusted reusable Worker executor for one admitted shard of a capacity request (lease generation, part, capability profile). No caller cutover or live authority is enabled | `workflow_call`; manual dispatch, only with `RUNNER_EXECUTOR_ENABLED` | none; variables `CI_CAPACITY_EXECUTOR_SHA`, `CI_CAPACITY_CHILD_WORKFLOW_SHA`, `CI_CAPACITY_URL`, `CI_CAPACITY_AUDIENCE` |
| `workspace-image.yml` | Checks the workspace engine's preview host types and controller refusals, dry-runs its preview Wrangler config, builds the candidate container image without publishing, runs the synthetic coding and teardown journeys, and fails on a high or critical vulnerability in its SBOM; keeps bounded evidence | PR touching `workspace-engine/**`, the Worker's workspace services or tests, or this workflow | none |
| `landing-bot-red-pr.yml` | Red-PR repair (#5622, D5622-p2), dispatched with one PR by `pr-repair.yml` or the ejection handler. `plan` (read-only token, no model) recomputes the verdict with main's `scripts/lib/ciClassify.mjs` from the API, never the PR's artifact or digest, acts only on `pr_failure`, and checks `eligible()`, the 30-minute quiet rule, two attempts per PR for its whole life, one try per head and the daily caps, reserving each as an artifact before the model is called; `repair` is the model runner on the PR's branch with no GitHub write; `apply` holds the App token and no model key, runs no PR code, re-checks the patch with `pathGuard()`, `merge-control/src/lib/patchGuard.mjs` and `merge-policy.mjs`, and pushes one normal commit on the planned head to the PR's own branch, never forced and never main, or labels the PR `needs-session`. The commit's `Landing-Bot-Kind: red-pr` keeps it for a person's sign-off. Closed by default. [Rules](../../scripts/landing-bot/README.md#red-pr-repair) | Manual dispatch with one PR (`LANDING_BOT_ENABLED` `true`, or `dispatch`) and both limit variables set | The landing bot App's installation token in the `landing-bot` environment (contents, pull requests and issues write in `apply`); `GITHUB_TOKEN` read-only. Variables `LANDING_BOT_RED_PR_MAX_FILES`, `LANDING_BOT_RED_PR_MAX_LINES` (unset refuses everything), `LANDING_BOT_DAILY_MODEL_RUNS`, `LANDING_BOT_DAILY_PUSHES` |
| `pr-repair.yml` | Red-PR repair's trigger (#5622, D5622-p2), a reviewed #4571 WF-4 `TRUSTED_WORKFLOW_RUN` entry: GitHub runs `main`'s copy. It reads the completed CI run by id and its open PR from the API, with no checkout of the branch, no artifact and no secret, recomputes the verdict with main's `ciClassify`, and asks `landing-bot-red-pr.yml` once with `GITHUB_TOKEN` only for `pr_failure` on an open, ready `agent/` or `claude/` branch from this repository, not bot-authored, quiet for 30 minutes, not `bot:off` or `needs-session` | When a `CI` run completes, only a failed `pull_request` run from this repository, with `LANDING_BOT_ENABLED` `true` and both `LANDING_BOT_RED_PR_MAX_*` variables set | none (its `GITHUB_TOKEN` scopes are in the generated table above) |

## Free security baseline (D7899)

[The free security runbook](../../documentation/operations/FREE_SECURITY_7899.md)
covers the live settings, alert handling and rollout. Dependency Review checks
new vulnerable dependencies on every PR and combined merge-group candidate.
It becomes required only after deployment and real queue verification; the
existing required-context maps stay unchanged until that step. OpenSSF
Scorecard remains a weekly advisory and adds no merge-queue wait.

GitHub Copilot setup automation is retired. CodeQL, Semgrep, Gitleaks and
Dependabot remain available without GitHub AI. Scan remediation retains the
S21 task/claim workflow and can write issues only; code and PR access are read-only.

## The merge queue (#4107)

`main` merges through GitHub's merge queue. A queued pull request is tested
on a temporary `gh-readonly-queue/main/…` branch, which is main plus every PR
ahead of it in the queue, through the `merge_group` event, and it merges only
when main's required checks pass there. A PR that no longer merges cleanly
with the ones ahead of it is taken out of the queue with the reason.

| Required check | Workflow | Under `merge_group` |
|---|---|---|
| test:drift (full suite) | `ci.yml` | runs, with the `suite (<part>)` jobs it needs; the parts run in parallel (D4130) |
| worker (typecheck) | `ci.yml` | runs |
| frontend (build) | `ci.yml` | runs |
| api ↔ worker drift | `ci.yml` | runs |
| applied migrations unchanged | `migration-immutability.yml` | diffs against `merge_group.base_sha` |
| scan | `gitleaks.yml` | scans `merge_group.base_sha..head_sha` |

The generated inventory above lists the workflows that listen for `merge_group`.
Previews, reviews, comments and deployment stay outside the queue. The deploy starts on a push
to `main`. During the D5606 shadow phase, `ci / fast` and `landing gate` also
run in the queue. There the fast job runs only the migration and drift
checkers loaded from the trusted base. Its gitleaks, typecheck and build
steps are skipped in the queue, because the required `scan`,
`worker (typecheck)` and `frontend (build)` jobs run the same commands on the
same candidate (D7108). So in the queue, `ci / fast` and `landing gate` do
not reflect typecheck, build or secret-scan results, and the D5606 shadow
comparison covers only migrations, drift and the suite there. Before the
D5606 cutover makes either check required, or the `frontend`, `worker` or
`scan` jobs are deleted, those six skips and the verdict's `merge_group`
skip branch must be reverted; `landing_gate_5606.test.mjs` fails otherwise.
On PRs and pushes, fast runs every step. Dependency
audits and routing docs run on PRs and pushes, and the LFS check runs on PRs.
The `worker-*` suite parts skip the frontend install and the SPA build, which
only the `frontend-*` parts and `rest` need (D7108).

The two aggregators run on `always()` so a failing dependency cannot make
either check report as skipped. `landing gate` requires a passing fast
verdict and follows the same suite rule as `test:drift (full suite)`.
Advisory step failures can make the fast job red while its required
verdict passes. `frontend/test/merge_queue_ci_4107.test.mjs` tracks the
active ruleset in `REQUIRED` and the shadow check in `SHADOW`.

The queue was switched on on 2026-11-02 (#4107). The ruleset lets the Admin
role bypass it, so an admin's plain Merge skips the queue and its checks: use
**Merge when ready**, which adds the pull request to the queue.

## Scheduled cadence (D9051)

GitHub does not deliver schedules at their cron rate. Between 2026-11-24 and
2026-11-27 `github-alerts.yml` (crons every 5 and 15 minutes) saw 35 scheduled
runs in 88 hours, a median gap of 2.55 hours, and the other monitors fared no
better (#9051). Read every "every N minutes" in this file as the rate asked
for, not the rate delivered.

D9051 (#9051, the owner's "C then A") removed the schedules whose jobs were
skipped by a variable on every recent run: the six landing-bot workflows
(`landing-bot-ejection`, `-keeper`, `-main-repair`, `-refresh`,
`landing-conflict-indicator`, `landing-feeder`) and
`cloudflare-heartbeat-5671.yml`. Each keeps `workflow_dispatch`, and the keeper
and the conflict indicator keep their push to `main`. The cron lines to restore
are in D9051. The time-critical monitors (`github-alerts.yml`, the magic-link
probes, the post-deploy smoke, the claims reaper) keep their schedules until
option A gives them a Cloudflare Cron Trigger on `merge-control` that dispatches
them, with the GitHub cron kept as a fallback.

## The landing bot (#6480)

The landing bot is the set of workflows below, acting as one GitHub App. They
share one rule file, `scripts/landing-bot/rules.mjs`, and its defaults are
closed: with no variable set, nothing acts. What a session does about each
label is in `AGENTS.md` § "What the landing bot does to your PR"; how the owner
turns it off, changes a cap, reads the sticky comment and rotates the App key
is in [the landing bot runbook](../../documentation/operations/LANDING_BOT.md).
The detailed rules of each automation are in `scripts/landing-bot/README.md`.
Every scheduled workflow polls: the #4571 guard forbids `workflow_run`.

| Workflow | What it does | Triggers | Switch |
|---|---|---|---|
| `landing-feeder.yml` | Puts an eligible T0/T1 PR in the merge queue, once, on its exact head (#6481) | manual dispatch with one `pr` (the schedule was removed while it is off, D9051) | `LANDING_AUTO` `true` and `LANDING_BOT_FEEDER_ENABLED` (its own switch, D6481-p2) |
| `landing-bot-keeper.yml` | Merges main into conflicted PRs that are not queued, with no model (#6474) | push to `main`, manual dispatch with one `pr` (the schedule was removed while it is off, D9051) | `LANDING_BOT_ENABLED` |
| `landing-bot-conflict.yml` | Resolves the conflicted files with a model, keeping both sides (#6475) | manual dispatch with one `pr`, sent by the keeper | `LANDING_BOT_ENABLED` `true` or `dispatch` |
| `landing-bot-ejection.yml` | Classifies merge-queue ejections; restores an entry, asks the keeper, or labels `ejected` (#6476) | manual dispatch with one `pr` (the schedule was removed while it is off, D9051) | `LANDING_BOT_ENABLED` |
| `landing-bot-refresh.yml` | Updates inherited-red PRs one at a time after main recovers (#6478) | manual dispatch with one `pr` (the schedule was removed while it is off, D9051) | `LANDING_BOT_ENABLED` |
| `landing-bot-main-repair.yml` | Claims the repair issue for a red main and opens one `main-repair` PR, or steps aside (#6477) | manual dispatch (the schedule was removed while it is off, D9051) | `LANDING_BOT_ENABLED` |
| `landing-bot-red-pr.yml` | Repairs one red PR's own failure with a model inside the file and line limits, or says why not (#5622, D5622-p2) | manual dispatch with one `pr`, sent by `pr-repair.yml` or the ejection handler | `LANDING_BOT_ENABLED` `true` or `dispatch` |
| `landing-bot-model.yml` | The one model runner the resolver and main repair call (#6473) | `workflow_call`, manual dispatch for a smoke test | its caller's |
| `landing-bot-model-round.yml` | One round of the model runner | `workflow_call` from `landing-bot-model.yml` | its caller's |
| `landing-conflict-indicator.yml` | Labels a confirmed conflict `conflict` and clears it on a fresh clean read; labels only (D6476-p5) | push to `main`, manual dispatch (the schedule was removed while it is off, D9051) | `LANDING_CONFLICT_LABELS` `true` |
| `landing-policy.yml` | Reports a PR's T0/T1/T2 tier and `LANDING_AUTO` for its exact head; acts on nothing | pull request to `main` | none |

**`LANDING_BOT_ENABLED` has three values** (`mode()` in `rules.mjs`):

- `true`: every trigger of every bot workflow acts.
- `dispatch`: only a manual run acts, on the one PR it names (main repair: one
  manual run). Scheduled and push runs are skipped.
- anything else, unset included: off. The jobs are skipped.

**Breakers.** Every bot but the conflict indicator also stops while main's
newest completed CI push run failed, or `[alert] main is red`, `[alert] the
Actions queue is backed up` or `[alert] merge queue stalled` is open. Main
repair runs only while main is red, and stops on the Actions-queue alert. The
refresh also stops above `LANDING_BOT_MAX_QUEUED_RUNS` queued CI runs.

| Actions variable | Read by | Unset means |
|---|---|---|
| `LANDING_AUTO` | the feeder, `landing-policy.yml` | no automatic queue entry |
| `LANDING_BOT_ENABLED` | every bot workflow above but the indicator and the feeder | off |
| `LANDING_BOT_FEEDER_ENABLED` | the feeder only (D6481-p2): `true` or `dispatch`, as `LANDING_BOT_ENABLED`; scheduled sweeps also wait until #6480 is closed | off |
| `LANDING_CONFLICT_LABELS` | the conflict indicator | skipped |
| `LANDING_BOT_LOGIN` | the feeder: the App's `<slug>[bot]` login | the keeper's merges count as unattributed, so the feeder holds those PRs |
| `LANDING_BOT_FEED_PER_SWEEP` | the feeder | 0 |
| `LANDING_BOT_DAILY_FEEDS` | the feeder | 0 |
| `LANDING_BOT_QUEUE_FAIL_BREAKER` | the feeder, the ejection handler: the most failed share of the last 20 merge-group runs | no entry and no re-queue |
| `LANDING_BOT_KEEPER_PER_SWEEP` | the keeper (a dispatch always takes its one PR) | 0 |
| `LANDING_BOT_QUIET_MIN` | the keeper | 30 minutes |
| `LANDING_BOT_DAILY_PUSHES` | the keeper, the resolver, red-PR repair; main repair counts repair PRs | 0 |
| `LANDING_BOT_DAILY_MODEL_RUNS` | the resolver, main repair, red-PR repair | 0 (main repair: revert only) |
| `LANDING_BOT_MAX_CONFLICT_FILES`, `LANDING_BOT_MAX_CONFLICT_LINES` | the resolver | 0: no model call |
| `LANDING_BOT_MANUAL_CONFLICT` | the resolver, on a manual "Fix conflicts" request (#7109) | the request stops in `plan`, quietly |
| `LANDING_BOT_RED_PR_MAX_FILES`, `LANDING_BOT_RED_PR_MAX_LINES` | red-PR repair: the most files and changed lines one repair may touch | 0: every repair is refused |
| `LANDING_BOT_DAILY_REQUEUES` | the ejection handler | 0 |
| `LANDING_BOT_REFRESH_PER_WINDOW`, `LANDING_BOT_REFRESH_WINDOW_MIN` | the refresh | 0: nothing refreshed |
| `LANDING_BOT_MAX_QUEUED_RUNS`, `QUEUE_ALERT_IGNORE_BEFORE` | the refresh's queued-runs breaker | 0, and every queued run counts: one queued CI run opens the breaker |
| `LANDING_BOT_PROVIDERS`, `LANDING_BOT_CLAUDE_MODEL`, `LANDING_BOT_OPENAI_MODEL`, `LANDING_BOT_GEMINI_MODEL` | the model round | the runner's defaults ([its README](../../scripts/landing-bot/model/README.md)) |

**Credentials.** The `landing-bot` environment holds the App's
`LANDING_BOT_APP_ID` and `LANDING_BOT_APP_PRIVATE_KEY`; each bot job that
writes as the App mints a short-lived installation token from them. The
conflict indicator writes labels with its own `GITHUB_TOKEN` and no App. The `repair`
environment holds the model keys (`ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY_2`,
`ANTHROPIC_API_KEY_3` or the `ANTHROPIC_*_ID` federation variables,
`OPENAI_API_KEY`, `GEMINI_API_KEY`), read only by the model round's `edit`
job. No job holds both.

**From ready to merged.** A draft runs the fast tier. `gh pr ready` starts the
full suite on the head, and `landing-policy.yml` reports its tier. A T2 PR, or
one a model changed, is the owner's to queue. A T0/T1 PR is queued by the
feeder, by its session through the `land-pr` skill, or by the owner. In the
queue, the required checks run on the `merge_group` candidate. A PR the queue
ejects stays open; the ejection handler classifies it, sends a conflict to the
keeper, and restores the entry or labels it `ejected` for the owner.

## When a workflow starts failing

1. Open the failing run in the GitHub UI **immediately** — the per-job
   log API only retains blobs for ~15 minutes; after that you only have
   the in-browser log view.
2. If the job died in 1-3 seconds with empty step logs, the cause is
   usually one of:
   - A required secret is missing from the job’s environment or repository settings (see the table above).
   - The repo or org disabled GitHub Actions, or hit a billing/spending limit.
   - An "Allowed actions" policy blocks a referenced action.
   - The runner image is broken (rare, GitHub status page will say so).
3. If the job ran but a step failed, look at the first `##[error]` line.
4. **`backup-d1.yml` / `dr-drill.yml` — missing or wrong Cloudflare secret**
   The "Preflight — assert required secrets are set" step fails immediately
   with:
   ```
   Required secret(s) are missing or empty: CLOUDFLARE_API_TOKEN
   ```
   or (if the secret is set but wrangler still rejects it mid-run):
   ```
   ✘ [ERROR] In a non-interactive environment, it's necessary to set a
   CLOUDFLARE_API_TOKEN environment variable for wrangler to work.
   ```
   Set `CLOUDFLARE_API_TOKEN` under **Settings → Environments → production-ops**.
   Check the account ID and the token’s D1 and R2 permissions against the
   [production credential runbook](../../documentation/operations/PRODUCTION_CREDENTIALS.md).
5. For dependency-audit failures, run `npm audit --omit=dev --audit-level=critical`
   locally in `frontend/` or `cloudflare-worker/`, and
   `pip-audit -r requirements.txt` for Python.
6. For gitleaks failures, run `gitleaks detect --config=.gitleaks.toml --source=.`
   locally and either fix the leak or add it to the allowlist in
   `.gitleaks.toml`.

## Job limits (#9055)

Every job that runs steps declares `timeout-minutes` (a reusable-workflow call
takes the called jobs' limits), and every workflow declares top-level
`permissions:` (`{}` when its jobs grant their own); `frontend/test/workflow_job_limits.test.mjs`
fails on a job or a file that does not.

## Action version pinning policy

Every action is pinned to a **full commit SHA with a trailing `# vN`
comment**, regardless of publisher — `actions/checkout@3d3c42e5… # v7`,
`github/codeql-action/analyze@cdf488f5… # v4`. (This paragraph used to say
major-version tags for GitHub-published actions; that had not been the
practice here for some time.) The comment says which release the SHA is,
the SHA says what actually runs.

**Container images under `container:` follow the same rule, by digest plus
a trailing `# <version>` comment** — `mirror.gcr.io/semgrep/semgrep@sha256:34ab619b… #
1.176.1`. A moving tag is a floating ref: `:latest` is banned here for the
same reason `@main` is, and it had already changed a Semgrep finding count
with no repo change twice before it was pinned (D170). The registry may
change and the digest may not: Semgrep's image is pulled through
`mirror.gcr.io` because Docker Hub rate-limited the shared runners
(GOTCHAS.md, "Static analysis").

Do NOT use floating refs like `@main`, `:latest`, or unreleased majors
(e.g. `@v5` for `actions/checkout` doesn't exist as of 2026-05-21).

## Meeting bot image (#2586, D886 B8)

`meeting-bot-image.yml` tests image naming/deployment isolation, builds a labelled
scratch fixture, dry-runs the independent host configuration, then builds and
boots the real runtime without provider network access. The native SDK must
load. The same image then runs the five Chromium fixture test files with
`--network none` and `MEETING_BOT_BROWSER_REQUIRED=1`, so a missing browser
fails instead of skipping, and every case must match
`meeting-bot/test/browser-cases.json` as passed (#10242, D10242); the results
are kept as an artifact named for the event. PR jobs never log into a registry. A manual main run can publish a
commit-tagged GHCR image with the job-scoped `GITHUB_TOKEN`; its digest is
recorded in the job summary. The bot deploy workflow builds its own image for
Wrangler's registry and never runs site D1 migrations.

## Independent meeting bot release (D886 B8)

`meeting-bot-deploy.yml` handles main bot changes and manual main dispatch,
behind the owner-set `MEETING_BOT_DEPLOY_ENABLED` Actions variable. It uses
`MEETING_BOT_CLOUDFLARE_API_TOKEN` and deploys only the preview and production bot hosts, in that order.
`meeting-bot-image.yml` validates the real image/native load and bot config
dry runs on PRs. Site deployment never builds or publishes a bot image.

D1165 (#3072, PR #3230): the form/lightbox workflow keeps all focused checks,
guards, the root build and full drift. Its job has the same 60-minute bound as
the main CI gate: the prior 30-minute limit cancelled a run during final lint.
No trigger, permission, secret or check changes.

D5609 (#5609): `ci.yml` and `github-alerts.yml` consume generated suite-plan
artifacts and compact name outputs. Missing main timings use equal weights.
D7108 part 2: in the merge queue `ci.yml` runs no `plan` job; each suite part
writes the equal-weight plan itself (`--plan --equal-weights`) from its commit.
D8693: off the queue, `ci.yml`'s `plan` job (and the runner benchmark's copy of
it) writes that same equal-weight plan, so a push's `suite-plan` artifact holds
the files of each hosted part of the same name. Only the future-clock plan in
`github-alerts.yml` still reads main timings.

D5675: the meeting-bot deploy verifies the exact deployed preview revision and signed synthetic callback before normal production promotion; missing preflight stops promotion.
`release-rehearsal.yml` (D5501) checks release admission fixtures and profiles
its exact Worker candidate on a disposable Linux runner using isolated workerd.
It uses synthetic queue responses and has no production credentials. Its
`release-window` job (D8532) runs `scripts/release-window-rehearsal.mjs`: the
base commit's Worker on the candidate's migrated schema, then the retry, all on
node:sqlite with synthetic data (documentation/operations/DEPLOY.md §3.1).

D6653 extends `file-recovery.yml` with `snapshot` and `synthetic-proof` dispatch
modes. The proof and monthly `dr-drill.yml` file job use only
`FILE_DR_PREVIEW_*` bucket/credential configuration and an ephemeral age key.
The `github-alerts.yml` hourly `file-backup` job uses only
`FILE_RECOVERY_HEALTH_*` metadata-reader credentials and GitHub/Slack health
reporting scopes. Production outside copying uses separate `FILE_DR_COPY_*`
writer credentials and the D1-style `DR_COPY_*` variables. Unconfigured copying
skips with a notice; an explicitly enabled incomplete configuration fails.
See the D6653 runbook section for approval, retention and role details.

D5974 adds `check: queue-deadline` to `github-alerts.yml`, on the existing
five-minute `2-57/5 * * * *` poll or a main-only manual dispatch. It reads the
live main-rule response deadline (no second 90-minute constant), uses
`QUEUE_DEADLINE_DEFAULTS` warning/clear shares in `scripts/lib/githubAlerts.mjs`
(default 80%/70%), and accepts `QUEUE_DEADLINE_WARN_SHARE` as the warning-share
override. It names pending required checks for current native queue heads;
removed/completed/superseded candidates are excluded, unreadable checks are
unknown. One issue/Slack open and one recovery use the existing health
framework; the opening snapshot links its reporter run, and every poll emits
current evidence in its job summary. Evidence reads are normally 9/poll for
five built candidates, capped at 30 (108/hour normally, 360/hour capped), plus
existing paginated issue/persistence costs. No live rollout or settings change
is performed. See [D5974](../../documentation/architecture/decisions/D5974.md).

D5974 configuration: `QUEUE_DEADLINE_WARN_SHARE` is optional, finite and in
`0 < share <= 1`; blank/unset uses 0.8. Invalid values fail explicitly before
reading evidence. The clear share is 0.875 times that warning share.

### Draft suite feedback (D10250)

On a draft pull request, the suite runner writes its result in its final always-run step to the job summary and a notice. This is diagnostic only: permissions, exit status, landing gate and required full-suite contexts are unchanged. The scorecard reports last prerequisite completion to landing runner start by event/tier, with p50 and p95; p95 under two minutes is a capacity target to watch, not a promise from this step.
