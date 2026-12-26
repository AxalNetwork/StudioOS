# Dependency updates

How a Dependabot pull request is owned, repaired and closed (D10391, #10391). The decision is [`D10391.md`](../architecture/decisions/D10391.md); this page is what a session does.

## Who owns what

- **One entry per manifest.** Every dependency manifest the repository tracks is updated by exactly one entry in `.github/dependabot.yml` (twelve entries on 2026-12-15). A manifest no entry covers, or two entries covering one manifest, is a defect: fix `dependabot.yml`, do not add a second updater. #10420 adds the check that fails on either.
- **The bot owns its branch.** Dependabot rebases, force-pushes and closes its own pull requests. Do not leave work on a `dependabot/*` branch: it can be discarded.
- **The required checks do not change for dependencies.** A bump passes the same seven required checks as any other pull request. No dependency-specific check is required (D10391).

## A bump that passes

The owner lands it like any other pull request. Nothing here changes the landing rules, and auto-merge stays off for dependency pull requests.

## A bump that fails

1. **Find the cause.** Read the failing job (`red-ci-triage`). Tell a failure in the bumped dependency apart from one the base branch already has (`AGENTS.md` § "Red main and a backed-up queue").
2. **No code needed** (a lockfile regeneration, a rebase): ask Dependabot with `@dependabot rebase` or `@dependabot recreate`. Push nothing to its branch.
3. **Code needed** (an SDK adoption, a changed API, a test that must move):
   - Claim the repair as a task, under its own issue or the one that tracks the batch (#9543).
   - Branch `agent/<agent>/<issue>-<slug>` from main, and carry the same version change plus the repair there. That session branch is the **successor**.
   - Open the successor pull request: `Part of` or `Closes` its issue, with the bot pull request linked.
4. **Close the bot pull request only after naming its successor** (below).

## The adoption record

Before a bot pull request that needed human repair is closed, comment on it with:

```text
ADOPTED
dependency: <package> <old> -> <new>   manifest: <path>
repair commits: <sha>, <sha>
successor: <PR link>   owner: <slot>, <session>
```

Then close it. A bot pull request closed without this comment loses the link between the version and its repair.

## The compatibility check

An advisory job runs the contracts of the code that uses a changed manifest (D10421). It is not a required check, and it runs only once the owner has landed `dependency-compat.yml`.

- **Mapped:** the job summary lists each contract and its result. A failed one names what broke. Its full output is in the `dependency-compat` artifact.
- **Broad:** the change is too big for a shortcut, and the contracts job is skipped. Nothing was checked, so read the full suite.

Run it on your own branch, from a clean checkout. It installs packages into the working tree:

```sh
node scripts/ci/dependency-compat.mjs plan --base "$(git merge-base origin/main HEAD)" --head HEAD
node scripts/ci/dependency-compat.mjs run --base "$(git merge-base origin/main HEAD)" --head HEAD --evidence /tmp/dependency-compat
```

A new manifest needs a family in `scripts/lib/dependencyCompat.mjs`. Until it has one, its changes are broad.

## Evidence on a red run

- **Image scans:** the meeting-bot and compute image workflows keep the scan report. #10419 makes the compute image keep its report, SBOM and phase status when its gate fails.
- **How long:** not decided. The owner chose the recommended default, and no figure was ever recommended (D10391). Until Session 1 records one, the compute image's evidence is kept 7 days and ci.yml's artifacts 3 to 30 days. Download what a repair needs on the day.

## Images

The images built from main get a weekly scheduled scan, with one maintenance issue per image on a new blocking finding (#10422). Whether a base-image digest bump must be paired with the package it has to match is **open** (D10391).

## Open points

- The retention figure for red-run dependency evidence.
- Pairing a base-image digest with its matching package.
- Whether a transitive pre-1.0 or beta move should still make a change broad (D10421).
