/**
 * D10248 (#10248) — the small Firefox and WebKit run: sign-in, the four sign-up lanes, recovery and one dashboard.
 *
 * Exactly two projects, each on the engine this repository's Playwright was built for (`npx playwright install
 * firefox webkit`). There is no `executablePath` and no reading of PW_CHROMIUM_PATH: a Chromium behind either name would
 * pass and prove nothing. The Chromium suites (`playwright.config.js`, `tests/visual/`) are not changed by this one.
 *
 *   npm run build                                                          (repo root: the run serves docs/)
 *   cd frontend && npx playwright install --with-deps firefox webkit
 *   npx playwright test -c tests/engines/playwright.config.mjs
 *
 * No screenshots and no pixel assertions. `.github/workflows/browser-engines.yml` runs it on pushes to main, daily and
 * by hand; no pull request runs it (owner answer C on #10248).
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  outputDir: '../../test-results/engines',
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  // A retry would turn an engine-only race into a pass nobody sees.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
    serviceWorkers: 'block',
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
  projects: [
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
});
