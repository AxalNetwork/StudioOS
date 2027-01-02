# Deal preparation: roll out, stop and recover

How the owner takes private deal preparation (`/admin/deals`) from deployed code to a first real release, and what to do when a step goes wrong. The contract is `documentation/architecture/decisions/D5454.md`; the evidence is `D5463.md` beside it.

**This runbook authorises nothing.** Each step marked **Owner** needs the owner's own go-ahead. No step here has been run.

## What is already on

Creating, editing, submitting, reviewing, publishing and withdrawing are enabled in code (`PREPARATION_MUTATIONS_ENABLED` in `cloudflare-worker/src/services/dealPreparation.ts`). There is no runtime switch: turning one off is a reviewed code change and a deploy. What holds a release back is the policy: a second admin approves the exact revision, and a Super Admin who did not write it publishes.

Publishing notifies nobody. A notice is its own press, and sending it is another.

## Order

1. **Schema.** The deploy workflow applies `202611150148_5454`, `202611271043_5456` and `202612042035_5458`. Confirm all three in the deploy log. Never apply one by hand.
2. **Guarded readers.** `node scripts/check-deal-preparation-readers.mjs` passes on the deployed commit, and no row in `D5454.md` §9 is still marked R4.
3. **Legacy deals. Owner.** Run `LEGACY_INVENTORY_SQL` on a copy of the database. It returns counts only. Nothing is backfilled or marked approved.
4. **Isolated run. Owner.** On an identity-verified isolated Worker and database, with synthetic accounts and email, AI and payments stubbed, walk the five journeys in `D5463.md` in the browser. Record the commit and each result as ISOLATED HOSTED.
5. **First private draft. Owner.** One admin creates one draft. Check from an investor account and from a partner account that nothing about it appears.
6. **First review.** A second admin requests a change, then approves. Read the preview for an invited reader with an NDA and one without. The preview lists no evidence, because its synthetic reader has no data-room grant.
7. **First release. Owner.** A Super Admin who did not write the revision publishes it. Check from a real invited account, then from an account that was not invited.
8. **First notice. Owner.** Press the notice for one recipient, send it, and read its delivery state before adding anyone.

## Stop conditions

Stop before the next step, and publish nothing, when any of these holds:

- The marketplace deal list still shows an invited-only release to investors it did not invite. The owner decided on 2026-12-23 that it must not (`D5463.md`, finding 1); #5458 builds it.
- The reader guard fails, or a reader shows a title, amount or file name it should not.
- Fewer than three eligible people exist: an author, a different admin to review, and a Super Admin who did not write the revision.
- A release check reads as unavailable or unreadable. It never means ready.
- The legal or counsel decision a release depends on is missing.

## Take a release down

A Super Admin withdraws it with a reason. It leaves every list but that of its invited and committed investors, whose invitations stay (D5458-p9), and the package stops being served on the next request. Commitments, signed documents and the round stage are kept and are not changed: withdrawing refunds nothing and reprices nothing. A withdrawn revision cannot be published again; a correction is a new revision with its own review.

If only one person or one document is the problem, revoke the data-room grant, move the file to Trash or revoke the NDA instead. Each takes effect on the reader's next request, without a new release.

## Roll back a deploy

- **Before the first withdrawal or archive**, any build that contains the D5454 guards is safe.
- **After it**, never deploy a build older than the one that guarded the last R4 reader: an older build lists a withdrawn release as an ordinary deal (`D5454.md` §7). To stop something sooner, fix forward.
- Never edit or reverse an applied migration. A private draft owns no deal row, so even an old build cannot list one.

## An action that may not have finished

Press again with the same operation key; the screen keeps it. The action is one transaction, so it either happened whole or not at all, and the retry says which. Do not start a second release to find out.

## A notice that failed or is unknown

The release is live either way. Open the preparation's review history and read each recipient's state:

| State | Meaning | Do |
|---|---|---|
| `queued` | Recorded, not sent | Send |
| `failed` | The notifier refused it | Fix the cause, then send again |
| `unknown` | It may have arrived | Ask the recipient first. Only then send with `retry_unknown`, which can deliver twice |
| `skipped` | The release ended, or the person no longer qualifies | Nothing |
| `accepted` | The notifier took it | Nothing. This is not proof that it was read |

Sending never publishes again, never changes the audience and never touches a commitment.
