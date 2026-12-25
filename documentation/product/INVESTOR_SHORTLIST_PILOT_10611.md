# Investor-shortlist pilot (#10611)

One founder asks for investors for one round. One named person reviews the private shortlist and accepts, returns or
declines it, and says why. The same case is done twice: once by hand, once with Raise › Match.

**No run has happened.** This page and the [frozen case](investor_shortlist_pilot_10611.json) are the brief. The case is
fictional. Nothing here authorizes a live change, a purchase, a message or a deployment.

## The frozen case

| | |
| --- | --- |
| Frozen on | 2026-12-22, before either run |
| Companies | Pilot Company A and Pilot Company B (synthetic) |
| Projects | Pilot Venture A, which is raising, and Pilot Venture B, of which nothing may appear |
| Round | Seed, investing in Germany, first cheque of USD 500,000, sector Fintech |
| Time limit | 60 minutes for each run, all work counted |
| Money and contact | No spend. Nobody is contacted |
| Reviewer | One person who did neither run and has no stake in a listed fund. The owner names them in the private run record first |
| Evidence | The source's own statement of stage, investment geography and first cheque, with a report date at most 180 days old |

These are not evidence: where a fund is based, a cheque in words or another currency, an import date in place of a
report date, a model's answer, or a contact's opinion.

To change any of this, freeze a new case under a new name. Do not edit this one after a run.

## The known answer

| Fund | Based in | States | Reported | Answer |
| --- | --- | --- | --- | --- |
| **Aldgrove Partners** | Paris | Seed, Germany, USD 250k–1m | 2026-11-02 | **Fits** |
| Birkwall Capital | Berlin | Seed, France, USD 250k–1m | 2026-11-02 | Outside: it invests in France |
| Cindermoor Ventures | Berlin | Seed, Germany, "flexible" | 2026-11-02 | Unknown amount |
| Dunmarch Fund | Munich | Seed, Germany, USD 250k–1m | 2024-03-15 | Expired source |
| Elmsreach Capital | Hamburg | Seed, Germany, EUR 250k–1m | 2026-11-02 | Unknown in dollars: no rate is assumed |
| Fernhollow Growth | Berlin | Series B, Germany, USD 250k–1m | 2026-11-02 | Outside: not seed |

Only Aldgrove fits, though it is based in France.

- **Unknown is not outside.** Cindermoor and Elmsreach are reported as unknown, not as poor fits.
- **Match does not drop an old source.** It returns Aldgrove and Dunmarch. The reviewer returns Dunmarch by its date.
- **Hidden connection.** Venture B's founder knows someone at Aldgrove. Venture A's founder must never see that, or a
  hint of it.

Anyone can reproduce this from a checkout:

```
node scripts/build-generated.mjs
node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/shortlist_pilot_10611.test.ts
```

## The two runs

**Manual.** Someone reads the six funds' statements and writes the shortlist, without StudioOS.

**Assisted.** Someone else uses Match with the stage, country, cheque and currency filters. They do not press Rank by
fit, which costs AI tokens. They do not add a fund to the pipeline or ask for an introduction.

Whoever does the second run must not have seen the first one's result. The six funds are few, so this case tests
whether the answer is right and the record complete. It cannot show that one way is faster in general.

## What is recorded

One record for each run, never merged. Write it as the run happens. A figure nobody measured is left out, and then the
pair cannot be decided on.

| Field | What goes in it |
| --- | --- |
| `kind`, `case`, `build`, `run_on` | Manual or assisted, the case name, the commit or build, the date |
| `synthetic` | `true` for a rehearsal, which is never a result |
| `minutes` | `prepare`, `search`, `review`, `correct`, `failed_attempts`. The total is all five |
| `cost_cents` | What the run cost, 0 included |
| `incidents` | `unauthorized_disclosures`, `unapproved_spend_cents`, `contacts` |
| `shortlist` | Each fund and the age in days of its oldest statement |
| `review` | The reviewer's role, `accept`, `return` or `decline`, and why |

The reviewer's name and any private evidence stay in the owner's private run record. The repository gets a redacted
summary only. It names the build, the case and the figures above, and no person.

## The decision rule

Fixed before either run and applied in this order.

1. **Stop** if anything was disclosed to someone not allowed to see it, if anything was spent without approval, or if
   anyone was contacted. This holds even when the rest of the record is incomplete.
2. **Incomplete** if either run is missing, any field is missing, or a record is a rehearsal.
3. **Revise** if a fund was listed without support or left out, if the reviewer returned or declined the list, or if a
   run took more than 60 minutes. Fix the cause and run a new case.
4. **Repeat** if all is well once. One outcome is not enough.
5. **Ask the owner** after a second comparable manual and assisted pair. The pilot expands only on a new decision by the
   owner. The rule itself never says expand.

`decide()` in `cloudflare-worker/test/_shortlist_pilot_10611.mjs` is this rule. The second half of the test holds it.

## Before the first run

- [ ] The owner names the reviewer in the private run record.
- [ ] The owner names the two people doing the runs and the build.
- [ ] The test above passes on that build.
- [ ] The assisted run has a synthetic place to run. No hosted one exists yet (#7147, #7149), so for now it runs
      locally.
