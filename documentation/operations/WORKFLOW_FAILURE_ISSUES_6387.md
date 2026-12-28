# GitHub Actions repair issues

After this change lands on `main`, the existing **GitHub alerts** workflow checks for actionable completed runs every five minutes. GitHub supplies the job's token. The repository's label sync workflow provisions `workflow-failure` from `.github/labels.yml`. The reporter checks that the label exists before creating a new generic issue and retries on a later sweep if label sync is still queued. The reporter uses Actions, Checks and Contents read access plus Issues write access. It operates independently of Slack.

New repair issues get `bug`, `ci`, `workflow-failure`, `state:ready` and an owner slot. A failure on an open pull request's current head goes to the slot label of the task the PR links with `Closes`, `Fixes`, `Resolves` or `Part of`, when every linked task carries the same one. Anything else enters the S01 triage queue: main, the merge queue, other branches, a superseded head, no linked task, a task without exactly one slot label, or tasks on different slots. The issue's **Owner** line says which rule applied (D6387 part 2). Main-branch and startup failures receive `priority:high`; other failures receive `priority:medium`. Repeated failures are recorded in compact, dated comments on the open issue.

A failure, timeout, startup failure or action-required conclusion is eligible. For a known operational failure, the reporter adds evidence to the matching open repair issue. A verified queue invalidation or superseded release does not open a repair. Older attempts without the required evidence remain available for triage. Any other failing producer or an inconclusive lookup keeps the attempt actionable. Normal skips, cancellations, successes and neutral results generate no bug. Security finding details stay with the existing security-reporting path. An operator who confirms critical production impact can promote the repair to `priority:P0`.

## Verified workflow outcomes

A queue-ref loss notice identifies the run, attempt, candidate and ref. The
reporter corroborates it with the exact queue ref lookup and the workflow and
probe blobs on the verified main base. A failed build or test in the same
attempt still reaches triage.

The production admission and ownership checks identify the stage, run, attempt
and candidate in their supersession notice. A failed source-map or publication
step still reaches triage. Historical notices that lack the required identity
remain actionable. Before changing an existing repair issue, review every
recorded attempt in its body and recurrence comments.

The reporting job summary links verified benign attempts and gives separate
queue invalidation and build or test producer-failure rates. Its denominator
is the distinct terminal queue attempts observed in that pass. A dispatched
batch usually contains failures only, so use a scheduled sweep for rates across
observed successes and failures.

## Enable the signed event path

1. On the Axal VC Cloudflare account, create the queues `studioos-workflow-failures` and `studioos-workflow-failures-dead`. Deploy only the independent Worker described by `engineering-notifications/wrangler.workflow-failures.jsonc`. Its rate limit, queues and credentials are separate from the production app and Slack.
2. Set `WEBHOOK_SECRET` to a new private signing secret on the Worker. Set `WORKFLOW_DISPATCH_TOKEN` through Cloudflare's private secret configuration to an expiring credential scoped to this repository with Actions write access. It is used only for dispatching `github-alerts.yml` on `main`. Rotate it before expiry. Do not put either credential in the repository, issues or logs.
3. Create a JSON repository webhook subscribed to **Workflow runs**. Use the Worker's HTTPS URL ending in `/github`, the same signing secret and SSL verification. Confirm the ping succeeds. The signature and immutable repository ID must match before queuing anything.
4. For a naturally failed workflow, verify a webhook delivery returned HTTP 202, a `GitHub alerts` dispatch ran on `main`, and a new or existing issue contains the exact run/attempt link. A 202 confirms queue admission only. Replay the same attempt and confirm it creates no second issue. Benign completions return HTTP 204. Keep webhook, queue and GitHub timestamps separate when measuring time to issue.

## Recover or pause

Use a manual dispatch with an actual run and attempt to replay a missed failure, including a rerun of an old workflow. The reporter fetches the evidence again from GitHub. This example uses shell variables populated from the attempt URL:

```sh
gh workflow run github-alerts.yml --repo AxalNetwork/StudioOS --ref main \
  -f check=workflow-failures -f run_id="$RUN_ID" -f run_attempt="$ATTEMPT"
```

Check failed reporter runs, GitHub queue health, cache availability and the Cloudflare dead-letter queue if an issue is missing. A failed collector, revoked credential or failed write can delay reporting. The scheduled reporter restores the bot-owned marker comment on the issue selected by `WORKFLOW_FAILURE_STATE_ISSUE`. Before landing, the owner must set this repository variable to the number of a dedicated state issue. Keep the issue and its bot marker available. The cache is a migration fallback when the issue has no marker, and seeding from it also requires `WORKFLOW_FAILURE_ACTIVATION`, whose value replaces the cache's activation (D10270). Once the marker exists, a different `WORKFLOW_FAILURE_ACTIVATION` fails the job rather than moving activation. Successful scans write the durable cursor before refreshing the cache. An unreadable or malformed checkpoint fails the job and records the unverified coverage in the log and step summary. If both copies are absent, the scheduled run requires `WORKFLOW_FAILURE_ACTIVATION`, the owner-reviewed original rollout instant in UTC (`YYYY-MM-DDTHH:mm:ssZ`). Set it before landing the recovery change. A missing or invalid value fails the cold run without advancing state. Never reset this value to the current time. The run opens or reuses one alert and logs the missing coverage. Recovery scans up to 24 hours of creations, keeps the rollout floor fixed and records any potentially uncovered completion interval. The history sweep still considers older creations whose exact attempts completed within coverage.

GitHub indexes runs by creation time. Each complete pass also revisits unfinished runs and scans two hours of older creations within the 30-day rerun period. At the ideal five-minute cadence the historical sweep takes about 30 hours. Exact-attempt webhook delivery or an authorized manual replay can avoid that delay. Confirm the final issue link after recovering a delivery.

For a rollback, disable the repository webhook and revert the workflow-failure job/timer without disabling the existing queue, main-CI or security alerts.
