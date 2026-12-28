# `frontend/tests/engines/`

D10248 (#10248). Sign-in by the email link, sign-up in the founder, investor,
partner and advisor lanes, recovery by email and one signed-in dashboard, each
in Playwright's Firefox and WebKit. **Desktop engine emulation:** WebKit here
is the engine Safari uses, not Safari, and nothing here is a phone.

| File | What it is |
| --- | --- |
| `playwright.config.mjs` | Exactly two projects, `firefox` and `webkit`; no `executablePath`, no retries, no screenshots |
| `sign_in_engines_10248.spec.mjs` | The cases, on the synthetic local Worker and outbox of `../e2e/_helpers.js` |
| `versions.mjs` | Fails unless both engines are installed and start; prints their versions |

## Run it

```
npm run build                                   # repo root: the run serves docs/
cd frontend
npx playwright install --with-deps firefox webkit
node tests/engines/versions.mjs
npx playwright test -c tests/engines/playwright.config.mjs
```

`.github/workflows/browser-engines.yml` runs it on pushes to `main` that touch
`frontend/`, daily and by hand. No pull request runs it.

## Rules

- Fixtures only: no real account, mailbox, provider or deployed host.
- Keep it small. A check that does not depend on the engine belongs in the
  Chromium suites (`../e2e/`, `../visual/`).
- No screenshots and no pixel assertions.
