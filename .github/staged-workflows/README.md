# `.github/staged-workflows/` — reviewed workflows that GitHub does not load

GitHub runs only the YAML in `.github/workflows/`. A file here is a workflow
that has been reviewed and tested and is **disabled by where it is**. It
cannot run, be dispatched or be called until a reviewed PR moves it into
`.github/workflows/`.

| File | What it is | Moves when |
| --- | --- | --- |
| `staging-shadow-release.yml` | The staging release in shadow (D7148, #7148). It migrates `studioos-db-preview` and publishes the verified candidate to `studioos-preview`. | #7147's staging resources are verified. The steps are in D7148 §6. |

**The rule for adding one:**

- Its decision file says why it waits here, and names the PR or issue that releases it.
- A test checks it in place. For this file that test is `scripts/lib/stagingShadow.test.mjs`, which runs `scripts/staging-shadow.mjs check`'s rules.
- The repository's workflow guards do not read this folder, so its own test checks for pinned actions and least privilege.
