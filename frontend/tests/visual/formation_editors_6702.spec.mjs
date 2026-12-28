/**
 * D6702 part 2 (#6702): HQ's formation partners, one partner, catalogue, one form and rules at their real addresses, at
 * 1440 and 390, light and dark, with axe and no page wider than the screen. The reads are answered from the sample data
 * the unit tests use.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs formation_editors_6702.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { answerFor } from '../../test/_formationEditorsFixture.mjs';

const USER = { id: 7, name: 'Sample operator', role: 'admin', is_super_admin: 1 };
const PAGES = [
  ['partners', '/admin/formation/partners', 'formation-partner-row-pa', 'formation-tab-partners'],
  ['partner', '/admin/formation/partners/pa', 'formation-partner-suspend', 'formation-tab-partners'],
  ['catalogue', '/admin/formation/catalogue', 'formation-catalogue-edit-sg_pte', 'formation-tab-catalogue'],
  ['form', '/admin/formation/catalogue/4/sg_pte', 'formation-editor-head', 'formation-tab-catalogue'],
  ['rules', '/admin/formation/rules', 'formation-rules-bar', 'formation-tab-rules'],
];

async function open(page, path, { width, theme }) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: USER, consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    const p = new URL(url).pathname;
    const own = { '/api/auth/me': USER, '/api/me': USER, '/api/settings': {}, '/api/settings/appearance': { theme } }[p] || answerFor(url);
    return own ? route.fulfill({ json: own }) : route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto(path);
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`the five formation editors at ${width}px in ${theme}`, async ({ page }) => {
      for (const [name, path, ready, tab] of PAGES) {
        await open(page, path, { width, theme });
        await expect(page.getByTestId(ready)).toBeVisible();
        await expect(page.getByTestId(tab)).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId(tab)).toBeInViewport({ ratio: 0.9 });
        await expect(page.getByTestId('formation-tab-cases')).toContainText('14');
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        const found = await new AxeBuilder({ page }).include('[data-testid="formation-shell"]').analyze();
        expect.soft(found.violations.map((v) => `${name} ${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} is wider than the screen`).toBe(true);
        await page.screenshot({ path: test.info().outputPath(`${name}-${width}-${theme}.png`), fullPage: true });
      }
    });
  }
}

test('a partner opens from the directory and a form from the catalogue', async ({ page }) => {
  await open(page, '/admin/formation/partners', { width: 1440, theme: 'light' });
  await page.getByRole('link', { name: 'Sample Partner A' }).first().click();
  await expect(page).toHaveURL(/\/admin\/formation\/partners\/pa$/);
  await page.getByTestId('formation-tab-catalogue').click();
  await page.getByTestId('formation-catalogue-edit-sg_pte').click();
  await expect(page).toHaveURL(/\/admin\/formation\/catalogue\/4\/sg_pte$/);
  await expect(page.getByTestId('formation-editor-head')).toBeVisible();
});
