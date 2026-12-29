# `scripts/qualification/` — role qualification

D8688 (#8688). A rerunnable, role-by-role qualification of the five client
roles (Admin, Founder, Investor, Advisor and Operating Partner) and a
pending-review control, run through the real Worker against synthetic
identities, a test-only territory and a second synthetic tenant. It prints a
pass/fail matrix.

| File | What it is |
| --- | --- |
| `role-matrix.mjs` | The command. Runs the scenarios, adds the build ids and prints the matrix as Markdown. It can also write JSON or merge a browser run's 390 px results. Plain `node`, no npm. |

The rules it applies (the target guard, synthetic addresses, build ids, row
results and what may be published) are in `../lib/roleQualification.mjs`. Its
tests are in `../lib/roleQualification.test.mjs`. The scenarios are in
`cloudflare-worker/test/_role_qualification_8688.ts`.
`cloudflare-worker/test/role_qualification_8688.test.ts` runs them on every PR.

## Run it

```
node scripts/build-generated.mjs                 # once, as before any Worker test
node scripts/qualification/role-matrix.mjs       # the matrix, as Markdown, on stdout
node scripts/qualification/role-matrix.mjs --json matrix.json --md matrix.md
node scripts/qualification/role-matrix.mjs --phone phone.json   # merge 390 px browser results
node scripts/qualification/role-matrix.mjs --strict --phone phone.json   # the acceptance gate
```

It takes about 20 seconds. The exit code is 0 when no row failed, 1 when a row
failed, and 2 when the run was refused or could not start. A row that is only
**incomplete** does not fail the run, for example when a step has no product
route or the 390 px check was not run.

A row with a failed step is **failed**, whatever its other steps hold. A
failure is never recorded as incomplete.

## Strict mode (D10244)

`--strict` prints the same matrix, then a verdict. It exits 1 unless all of
these hold, and prints every one that does not:

- the six rows (`admin`, `founder`, `investor`, `advisor`, `partner` and
  `pending`) are there once each, each run as the role itself;
- all 30 API steps pass;
- the pending row records a 403 refusal from while its membership was under
  review;
- the app and Worker source are committed, so the result names a real commit;
- no request left the process;
- `--phone` holds all six rows and no others, each passing, and names this
  run's `commit`, `app`, `worker` and `fixture`, and its `browser`. The browser
  run writes those fields.

The phone file names the source it ran against, not the age of `docs/`. Run
`npm run build` on the same commit first. Strict mode is not wired into CI:
that is the owner's step under #8688. A strict pass is **local** evidence. It
does not show that a hosted or production deployment behaves the same.

## What one row records

- **Build**: the commit, plus the app (`HEAD:frontend/src`) and Worker
  (`HEAD:cloudflare-worker/src`) source trees as separate ids. Either id is
  marked `+dirty` when the working tree differs from it.
- **Authenticated role**: what the session's own `GET /api/auth/me` returns.
  The **intended role** is the scenario's.
- **Workspace** and **scope**: the synthetic tenant the role acts in, and the
  second tenant it is checked against.
- **Steps**: `start`, `draft`, `reload` and `next_action` come from the issue.
  `scope` is the second-tenant check. Each step is pass, fail or missing, with
  one sentence of evidence.
- **390 px**: not run in this mode, because it has no browser. A browser run
  writes `{ "<row id>": { "result": "pass" | "fail", "evidence": "…" } }` and
  `--phone` merges it. The row ids are `admin`, `founder`, `investor`,
  `advisor`, `partner` and `pending`. The browser run is
  `frontend/tests/qualification/` (D8688 part 2): build `docs/`, run its
  Playwright config, then pass its `test-results/role-phone-390.json` here.
- **Preview only**: always `no` here. Every row runs as the role itself, never
  as an HQ preview. The role previews in #8689 cover navigation only and are
  not counted.
- **Missing steps**: what the product has no route for, or what the issue's
  limits keep out of scope.

Evidence contains no email address, link, bearer value or token-like string.
The command refuses to write a matrix that does.

## The scenarios

| Role | Workspace | Start → draft → reload → next action | Second tenant |
| --- | --- | --- | --- |
| Admin | Branch `qa8688a`, a test territory (`XQ`) | The board lists a local LP applicant → assign it to yourself and save a triage note (In review) → note and assignment history read back → Needs follow-up | Branch `qa8688b` refuses the session (401). HQ licence routes refuse it (403). No HQ account exists for it. |
| Founder | Company A, venture A | Build opens → a Backlog feature linked to an interview pain theme → listed after reload, then resumed → must-have, In Progress | Venture B refuses access (403). Tenant B's evidence cannot be linked (404). |
| Investor | Investor A: LP in one fund, GP of another | An invited deal is New for you → added at Screening with a private note → the note reads back. The funds list marks the LP position `lp` and the managed fund `gp`; the LP portal holds only the LP position → moved to Diligence | Investor B cannot open the deal (403), cannot read the note (404) and lists no fund. |
| Advisor | Advisor A, December cohort | The assigned cohort opens → session-preparation guidance saved as a draft → after reload, listed and resumed at the next version → published in-app | The unassigned cohort refuses access (403). Advisor B cannot reach the draft (404). |
| Operating Partner | Delivery Firm A | The fictional opportunity is an open lead → proposal draft saved → after reload, sent; the synthetic founder accepts; handed to delivery with a first-delivery milestone → milestone done | Firm B cannot reach the engagement or milestones and has no draft. |
| Pending review (control), then activation | none until activation | The member reads its own state as Exploring and role surfaces refuse it (403) → it chooses the Investor licence and saves its wizard draft while under review → after reload the wizard resumes with its answers, and HQ's review queue lists it with Investor suggested → HQ's role assignment is refused before an agreement and before signature (409); HQ sends the binding agreement (a synthetic specimen, nothing delivered), the member signs it as itself, HQ assigns Investor, and the draft survives activation | Before activation it lists no fund, deal or venture. Another account cannot sign its agreement (403). |

## Activation in the control (D8688 part 3)

The control ends with the product's normal activation, run on the local HQ
database only. HQ's library holds a **synthetic specimen** binding agreement
(seeded by the fixture, never the counsel-approved text). HQ sends it through
`POST /api/admin/exploring/users/:id/binding` with the native provider; no mail
binding exists, so the send records `email_sent: false` and delivers nothing.
The member signs through `POST /api/legal/esign/sign/:token` while signed in
as itself; the signed copy goes to an in-memory bucket. Only then does
`POST /api/admin/exploring/users/:id/assign-role` succeed. Nothing writes an
envelope's status or a role directly. `--target` stays refused, so this never
runs against a hosted database.

## The territory, and how the restricted Admin is provisioned

The Admin is the principal of a branch deployment, which is restricted by
construction: the branch has its own database and its own session key, and
every HQ-only route refuses it. The run provisions the branch the same way
production does:

1. The synthetic HQ Super Admin creates a **draft** territory licence through
   `POST /api/admin/licences` and sets its territory through
   `PUT /api/admin/licences/:uid/territories`. It uses user-assigned ISO codes
   (`XQ`, `XZ`), which no real country holds. The run creates no contract, no
   signature and no activation.
2. HQ's push runs in two halves: `assembleLicenceRecord` on HQ and
   `applyLicenceCopy` on the branch. The branch then holds HQ's copy.
3. The branch's one starting account comes from `seed-branch-principal.mjs`'s
   `principalSql`, the statement provisioning uses (D.3).

The run does not exercise HQ's appointment route,
`POST /api/admin/licences/:uid/admins`. That route makes the account an HQ
admin, and an HQ admin's reads are unscoped (`tenancyScope.ts`). See D8688.

## Where it may run (fail closed)

Before seeding, each database passes `assertIsolatedTarget`. The guard refuses
any of the following:

- `ENVIRONMENT` is `production`, unset or unknown. Both `wrangler.toml`'s top
  level and `[env.production]` say `production`.
- The database is production's D1, by name or by the id `wrangler.toml` binds.
- A hosted or `preview` target lacks an `isolated` preflight from
  `check-preview-isolation.mjs` that is under 24 hours old.
- The database already holds an account outside the synthetic domain.

Today the only target is `local`: three migrated SQLite databases inside the
process. No D1, no network and no delivery are involved, and every outside
`fetch` is refused and counted. `--target <name>` is refused with its reasons
until an isolated qualification environment exists (#7147, #7149).
