# Journey evidence

D10667 (#10667). One record of what ten venture journeys and thirty isolation cases show on one build, and whether to
continue, hold or revert. It gives advice. No release, merge or deploy step reads it.

| File | What it is |
| --- | --- |
| `JOURNEY_EVIDENCE.json` | The index, kept by hand: each journey's role, result, decision, side effects and cost, and the test that shows each case |
| `scripts/journey-evidence.mjs` | Runs those tests and writes the record |
| `scripts/lib/journeyEvidence.mjs` | The rules: what counts, and the recommendation |
| `documentation/audits/JOURNEY_EVIDENCE_<date>.md` | A record as it stood on its date |

## Run it

Commit first. A run with uncommitted changes counts for nothing.

```
node scripts/build-generated.mjs
node scripts/journey-evidence.mjs --browser --served --md record.md --json record.json
```

`--browser` builds the site and opens it in Chromium. Set `PW_CHROMIUM_PATH` when the pinned build is not installed; a
browser that cannot open reads "Did not run". `--served` sends one public GET to each host. Without them, those
rows read "Did not run" and "not read". Nothing else uses the network, and no model is called.

## What counts

- **Pass**: every named test finished and passed, on the same product code as the candidate.
- **Part**: they passed, and a named gap is still open. It does not count.
- **Failed, Cancelled, Skipped, Stale, Did not run, No test**: none of them counts. Stale means other product code.
- The newest run on the candidate decides, so an earlier pass never hides a later failure.
- A hosted or human result comes in with `--runs <file>` and needs an `authorisation` naming who allowed it.

## What it recommends

| Choice | When |
| --- | --- |
| Continue | Nothing is open: every case, defect, approval, browser, host version, recovery evidence and rollback owner |
| Revert | A named test failed on the product code the hosts are serving now |
| Hold | Anything else |

## Add or change evidence

Edit `JOURNEY_EVIDENCE.json`. Name the test by its file and title; end the title with `…` to match its start. Write a `gap`
for what the test does not show, with the issue that owns it. A renamed test reads "Did not run" until the index follows.

This repository is public. A security defect goes in the index as one line that says it was reported privately, with no
detail of how it works (`SECURITY.md`).
