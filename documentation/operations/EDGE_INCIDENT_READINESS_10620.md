# Edge protection and incident readiness for the pilot

What protects the investor-shortlist pilot, who acts when something goes wrong, and what is still unknown
(#10620, [D10620](../architecture/decisions/D10620.md)).

**This page approves nothing.** It switches nothing on, and it is not a release decision. It was written from the
repository on 2026-12-22, at main `74254e2866`. No Cloudflare or GitHub setting was read. Read it again by 2027-01-22.

| State | Means |
| --- | --- |
| Pass | A named test in this repository holds it, on synthetic data. It says nothing about production. |
| Held | Known, and waiting on a named issue or person. |
| Unverified | It lives in a setting nobody read for this page. Unknown is not the same as safe. |

Do not add findings, credentials, addresses or account ids here. A security finding goes to a private advisory
([SECURITY.md](../../SECURITY.md)).

## Checklist

<!-- checklist:begin -->
| Surface | Check | State | Proof, or what it waits on |
| --- | --- | --- | --- |
| **Account recovery** | Regenerating codes replaces the old set in both stores | Pass | `recovery_codes_single_writer_d430.test.ts` |
|  | A recovery attempt on an unknown address is refused and recorded | Pass | `security_events_d200.test.ts` |
|  | An email change can be reverted once and ends every session | Pass | `authz_slots_headshot_email_change_d4570.test.ts` |
|  | The owner's review of the detailed recovery scope | Held | #4614 |
| **Privileged access** | Each admin document route checks the admin itself | Pass | `edge_and_download_controls_4571.test.ts` |
|  | A stale authenticator step is refused and changes nothing | Pass | `super_admin_exclusive_powers.test.ts` |
|  | The route list for Access, with the Worker mount and the Access path added together | Held | #5345 |
|  | Whether any Access application exists on the account | Unverified | the owner, in the dashboard |
| **Public intake** | A sign-up with no challenge answer creates nothing | Pass | `deck_share_signup_guards_d691.test.ts` |
|  | A honeypot answer stores and sends nothing | Pass | `contact.test.ts` |
|  | An enquiry keeps a hash of the IP, not the IP | Pass | `contact.test.ts` |
|  | Edge rules on the public forms | Unverified | the owner, in the dashboard |
| **File intake** | An undeclared type is served as a plain download | Pass | `upload_type_checks_9190.test.ts` |
|  | An image whose bytes do not match is refused | Pass | `upload_type_checks_9190.test.ts` |
|  | A download link works once | Pass | `edge_and_download_controls_4571.test.ts` |
|  | Whether the pilot accepts files with no malware scan, or scans them first | Held | no uploads in the pilot until files are scanned (owner, 2026-12-24); the block is not built. Privacy rules for files are #10619 |
| **API limits** | One address is stopped at its limit and no other bucket is touched | Pass | `auth_google_popup_d722.test.ts` |
|  | A stalled counter still answers in time | Pass | `auth_path_bounded.test.mjs` |
|  | Counters in KV are not exact; the detail is handled privately | Held | D10436, class RL-A |
|  | Edge rate limiting rules | Unverified | the owner, in the dashboard |
| **Callback verification** | No key, no handling | Pass | `connector_webhook_keys.test.ts` |
|  | An unsigned or mis-signed delivery is refused first | Pass | `bug_bounty_labels_d542.test.ts` |
|  | A replay after success is refused | Pass | `docusign_webhook_retry_8515.test.ts` |
| **Deployment permissions** | Every workflow meets the environment and permission rules | Pass | `workflow_environments_8069.test.mjs` |
|  | A cloud credential outside an environment is refused | Pass | `workflow_environments_8069.test.mjs` |
|  | The live reviewers, branch rules and secrets on each environment | Unverified | #8063 and #7145 |
| **Managed secrets** | The preview environment never reads the production token's name | Pass | `workflow_environments_8069.test.mjs` |
|  | Production refuses a download when its token store is absent | Pass | `edge_and_download_controls_4571.test.ts` |
|  | Splitting the shared Cloudflare token and recording each expiry date | Held | #7145 |
|  | Token scopes and last rotation dates | Unverified | the owner, privately |
<!-- checklist:end -->

## Sign-off

A person fills this in, in the JSON file, after reading the page and the settings marked Unverified.

<!-- signoff:begin -->
| Reviewer | Role | Date | Decision |
| --- | --- | --- | --- |
| _not signed_ | _not signed_ | _not signed_ | _not signed_ |
<!-- signoff:end -->

## Surfaces

<!-- surfaces:begin -->
### Account recovery

|  |  |
| --- | --- |
| Entry | Public |
| Owner | Security lead |
| Prevents | Recovery codes are stored in two places by one writer and work once. An email change can be reverted once by the old address, and that ends every session. |
| Signal | A recovery row in the security events HQ reads. |
| Privacy limit | The event may name the account. It must never hold the code or the new address. |
| Recovery | Sign the account out everywhere, then regenerate its codes with the person on a verified channel. |
| If the edge feature is missing | Without edge rules, the Worker's own sign-in and recovery limits still apply. |
| Edge options | WAF rate limiting rules, WAF custom rules |

### Privileged access

|  |  |
| --- | --- |
| Entry | Internal only |
| Owner | Security lead |
| Prevents | Every admin document route runs its own admin check. Exclusive powers need a recent authenticator step and a written reason. |
| Signal | An admin audit row with the reason and the target. |
| Privacy limit | Reasons are stored with the audit row. They must not hold customer details. |
| Recovery | Deactivate the admin. That ends their sessions and any support session they hold. |
| If the edge feature is missing | Cloudflare Access is not in force in production (GOTCHAS (h)). The Worker's admin check is the whole gate. |
| Edge options | Cloudflare Access, Access sign-in logs |

### Public intake

|  |  |
| --- | --- |
| Entry | Public |
| Owner | Eng lead |
| Prevents | Sign-up and contact forms check a Turnstile answer in the Worker and refuse when the check cannot run in production. The contact form also has a honeypot. |
| Signal | Refused submissions in the Worker's logs. |
| Privacy limit | The contact form stores a keyed hash of the address, never the IP. |
| Recovery | Turn off the form's route in a release, or raise the challenge at the edge. |
| If the edge feature is missing | If Turnstile cannot load, the page says so and the form is not sent. |
| Edge options | Turnstile, WAF rate limiting rules, WAF managed rules |

### File intake

|  |  |
| --- | --- |
| Entry | Public and internal |
| Owner | Eng lead |
| Prevents | A type outside the allow-list is stored and served as a plain download. Images are checked against their real bytes. A download link names one file, lasts at most 5 minutes and works once. |
| Signal | A 4xx answer that names the reason; a refused link answers one generic 403. |
| Privacy limit | File contents never go to logs. |
| Recovery | Revoke the grant, then delete the object if it should not exist. |
| If the edge feature is missing | Nothing here scans for malware. Treat an uploaded file as untrusted and open it only in an isolated viewer. |
| Edge options | Malicious upload scanning |

### API limits

|  |  |
| --- | --- |
| Entry | Public |
| Owner | Eng lead |
| Prevents | The Worker counts requests per person or address and per route. Limits that guard money, mail or sign-in refuse when the counter cannot be read. |
| Signal | 429 answers, and 503 where the counter is unreadable. |
| Privacy limit | A counter key holds an id or an address for its window only. |
| Recovery | Lower the limit in a release, or add an edge rule for the path. |
| If the edge feature is missing | Edge rate limiting is extra. Without it the Worker's limits still answer. |
| Edge options | WAF rate limiting rules, WAF custom rules, Security Events |

### Callback verification

|  |  |
| --- | --- |
| Entry | Public |
| Owner | Eng lead |
| Prevents | A provider's delivery is verified with that connection's own signing key before anything runs. A missing key, a bad signature and an inactive connection are refused. |
| Signal | A refused delivery, answered the same for every reason. |
| Privacy limit | A refused payload is not logged. |
| Recovery | Turn the connection off. Rotate its signing key with the provider. |
| If the edge feature is missing | If DocuSign cannot be reached, its delivery is answered 500 so that it is sent again. |
| Edge options | WAF custom rules |

### Deployment permissions

|  |  |
| --- | --- |
| Entry | Internal only |
| Owner | Eng lead |
| Prevents | Each job that holds a cloud credential names a protected environment and runs from main only. Preview and production use different credentials. |
| Signal | The run in Actions, and the weekly admin-drift check. |
| Privacy limit | Run logs are public. No job prints a secret or a customer record. |
| Recovery | Roll the Worker back to a kept version if every migration since is additive; otherwise fix forward (DEPLOY.md). |
| If the edge feature is missing | If GitHub is down, nothing deploys. The running version stays up. |
| Edge options | Account audit logs |

### Managed secrets

|  |  |
| --- | --- |
| Entry | Internal only |
| Owner | Security lead |
| Prevents | Secrets live in Worker secrets and GitHub environments. The repository holds their names only, in production-credential-inventory.json. |
| Signal | A failed secret scan on the pull request. |
| Privacy limit | Record a secret's name, purpose and rotation date. Never its value, length or prefix. |
| Recovery | Revoke at the provider first, then replace it, then check the one feature that uses it. |
| If the edge feature is missing | If a secret is missing in production, the feature refuses. It does not run unprotected. |
| Edge options | Account audit logs |
<!-- surfaces:end -->

## Cloudflare features and the plans that have them

Plan limits are from Cloudflare's documentation on 2026-12-22. Which plan the account is on, and which rules exist, was
not read.

<!-- edge:begin -->
| Feature | Plans | In use here | If it is not available |
| --- | --- | --- | --- |
| [Cloudflare Access](https://developers.cloudflare.com/changelog/post/2026-11-25-activate-pay-as-you-go-cli-mcp/) | Up to 50 users on the Zero Trust Free plan | Unverified | The Worker's own admin check |
| [Access sign-in logs](https://developers.cloudflare.com/cloudflare-one/insights/logs/) | 24 hours on Free, 30 days on Standard and Access, 180 days on Enterprise | Unverified | HQ's admin audit log |
| [WAF custom rules](https://developers.cloudflare.com/waf/custom-rules/) | 5 on Free, 20 on Pro, 100 on Business, 1,000 on Enterprise | Unverified | The Worker's route checks |
| [WAF rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/) | 1 on Free (10-second block), 2 on Pro, 5 on Business, 100 on Enterprise with the add-on | Unverified | The Worker's own limits |
| [WAF managed rules](https://developers.cloudflare.com/waf/managed-rules/) | The Free ruleset on every plan; the full Cloudflare and OWASP rulesets from Pro | Unverified | Input checks in each route |
| [Turnstile](https://developers.cloudflare.com/turnstile/plans/) | 20 widgets an account on Free. A token lasts 5 minutes and is meant for one check; reuse can be noticed late | Unverified | The honeypot and the Worker's limits |
| [Malicious upload scanning](https://developers.cloudflare.com/waf/detections/malicious-uploads/) | Enterprise with a paid add-on only | Unverified | Type and byte checks; no malware scan |
| [Security Events](https://developers.cloudflare.com/waf/analytics/security-events/) | Every plan, up to 31 days; sampled logs only on Free | Unverified | The Worker's security events in HQ |
| [Security Events alert](https://developers.cloudflare.com/notifications/notification-available/) | Business and Enterprise only | Unverified | Read Security Events by hand on the review date |
| [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) | Kept for at most 7 days | Unverified | The tail archive, if deployed (TAIL_ARCHIVE.md) |
| [Account audit logs](https://developers.cloudflare.com/fundamentals/account/account-security/audit-logs/) | 18 months on every plan | Unverified | None: this is the only record of dashboard changes |
<!-- edge:end -->

## Identities

Preview and production never share a credential. These are names, from
[PRODUCTION_CREDENTIALS.md](PRODUCTION_CREDENTIALS.md). Whether each one has the narrow permissions described there is
#7145's to confirm.

<!-- identities:begin -->
| Environment | What it may do | Credential name | Revoked by | Expiry review |
| --- | --- | --- | --- | --- |
| `preview` | Publish a pull request's preview Worker. No D1, KV or R2. | `PR_PREVIEW_CLOUDFLARE_API_TOKEN` | Owner | not recorded |
| `production` | Migrate D1 and deploy the production Workers, from main only. | `CLOUDFLARE_API_TOKEN (production)` | Owner | not recorded |
| `production-ops` | Restore, drill and other sensitive changes, with a reviewer. | `CLOUDFLARE_API_TOKEN (production-ops)` | Owner | not recorded |
| `production-backup` | Export D1 and write the backup bucket. Cannot restore or delete. | `CLOUDFLARE_API_TOKEN (production-backup)` | Owner | not recorded |
| `production-monitoring` | Read D1 only. | `CLOUDFLARE_API_TOKEN (production-monitoring)` | Owner | not recorded |
<!-- identities:end -->

**Prior versions.** Cloudflare keeps a Worker version for 30 days. Roll back with [DEPLOY.md](DEPLOY.md), and only when
every migration since that version is additive. If the data is wrong, use [D1_RECOVERY.md](D1_RECOVERY.md). Neither
step needs anyone to read or copy a credential.

## Rehearsal

This was the mechanical half of a tabletop, run locally on 2026-12-22. The containment steps ran as tests on fictional
records. No person took part. On 2026-12-24 the owner walked through the same four events, answering what they would do
first. What that changed is in [D10620 part 2](../architecture/decisions/D10620-p2.md). Nobody timed a real response.

One finding covers all four events: **the owner holds every role below, and there is no backup yet.**

<!-- rehearsal:begin -->
### A staff account is taken over

Rowan, a fictional HQ admin at Example Ventures, reports a sign-in they did not make.

| Decision | Who |
| --- | --- |
| Pause work | Any Super Admin |
| Preserve restricted evidence | Security lead |
| Assess communication duties | DPO and General Counsel, within the first hour |
| Authorize recovery | Security lead, after a verified call with Rowan |

1. Deactivate Rowan with a reason: `super_admin_exclusive_powers.test.ts`.
2. Rowan's support sessions end with the account: `session_containment_d4669.test.ts`.
3. A token from the same second no longer works: `session_revoke_d165.test.ts`.
4. A revoked session stays refused after the clean-up sweep: `auth_retention_revoked_9048.test.ts`.

**Found:**

- With one Super Admin, nobody else can contain that person's own account from inside the product. The fallback is the owner's Cloudflare access. Name a second person for it.
- The playbook had no steps for a taken-over staff account, or for the owner's own account. It has them now.

### Automation spend runs away

An agent at the fictional Juniper Robotics retries a paid task all night.

| Decision | Who |
| --- | --- |
| Pause work | Any platform admin for agents; a Super Admin for Eadwyn |
| Preserve restricted evidence | Eng lead |
| Assess communication duties | Finance, if a member was charged |
| Authorize recovery | Eng lead, once the cause is known and the cap is checked |

1. The gateway's cap trips the breaker and later runs are refused: `agent_accounts_7073.test.ts`.
2. A halt or breaker that cannot be read counts as a halt: `agent_tool_boundary_4572.test.ts`.
3. Two holds racing under one limit: one passes: `ai_spend_limit_d788.test.ts`.
4. The Eadwyn switch refuses the next request: `operator_switches_d203.test.ts`.

**Found:**

- A stop is not instant. A halt can take about 60 seconds to reach every location (#10559), so spend can continue for that long.
- An agent's 80% and 100% cap alerts go to its sponsor and team, not to HQ. The owner wants them at HQ before the pilot. Not built.

### A connected service is compromised

The fictional calendar provider used by Alder Labs says that its tokens leaked.

| Decision | Who |
| --- | --- |
| Pause work | The member for their own connection; Eng lead to switch a provider off |
| Preserve restricted evidence | Eng lead |
| Assess communication duties | DPO, if personal data was reachable |
| Authorize recovery | Eng lead, after the provider confirms new keys |

1. Disconnecting revokes at the provider before the saved token is deleted: `calendar.google-oauth.test.ts`.
2. A delivery for an inactive connection is refused, even when signed: `connector_webhook_keys.test.ts`.
3. An agent's tool access is checked again at each call: `agent_tool_boundary_4572.test.ts`.

**Found:**

- Nothing suspends one provider for everyone. Today that is a release. The owner decided on 2026-12-24 that the pilot needs a switch. Not built.

### A data room may have been seen by the wrong firm

The founder of the fictional Willow Health shared a room with the wrong investor.

| Decision | Who |
| --- | --- |
| Pause work | The founder for their own room; Security lead for the platform |
| Preserve restricted evidence | Security lead, in a restricted channel |
| Assess communication duties | DPO and General Counsel decide. The 72-hour GDPR clock starts at awareness |
| Authorize recovery | Security lead, with the DPO's agreement |

1. The revoked grant no longer opens the room or its files: `research_diligence_room.test.ts`.
2. A revoked link is refused, logs no open and names nothing: `authz_share_links_d4570.test.ts`.
3. A used download link cannot be used again: `edge_and_download_controls_4571.test.ts`.

**Found:**

- A download link made before the revoke can still be used once for up to 5 minutes (D10612). Count that window when you say what was reachable.
- Workers Logs last at most 7 days. Export what the case needs to the restricted channel on the first day.
- Only the room's founder can revoke a grant. HQ cannot: it can deactivate the investor's whole account, or ask the founder.
- General Counsel is to be appointed before the pilot.
<!-- rehearsal:end -->

## Keeping it true

`scripts/lib/edgeIncidentReadiness.test.mjs` runs on every pull request. It fails when a named test is gone, a field is
blank, a surface or event is dropped, or the page is behind its data.

```
node scripts/edge-incident-readiness.mjs          # list every problem
node scripts/edge-incident-readiness.mjs --write  # refresh this page after editing the JSON
```
