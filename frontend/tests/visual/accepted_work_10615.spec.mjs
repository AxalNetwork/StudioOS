/**
 * D10615 (#10615, canvas HQA-01 to HQA-11): the Accepted work tab at 1440 and 390, light and dark, with axe, no page
 * wider than the screen, 44px targets on a phone, the tab keys and where focus goes. The read is answered here from
 * `test/_acceptedWork_10615.mjs`, whose shape the Node test holds to the Worker's. Every count is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs accepted_work_10615.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { accepted, followedUp, NEWER, OLDER } from '../../test/_acceptedWork_10615.mjs';

const operator = { id: 10615, name: 'Sample operator', role: 'admin', is_super_admin: 1 };
const PAGE = '[data-testid="hq-accepted-work-page"]';
const VIEW = '/admin/analytics?view=accepted-work';

async function open(page, { width, theme = 'light', answer = () => ({ json: { view: 'accepted-work', accepted_work: accepted() } }), path = VIEW }) {
  const asked = [];
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-analytics-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: operator, consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me' || url.pathname === '/api/me') return route.fulfill({ json: operator });
    if (url.pathname === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: '2026-12-01T00:00:00Z' } });
    if (url.pathname === '/api/settings/appearance') return route.fulfill({ json: { theme } });
    if (url.pathname === '/api/settings') return route.fulfill({ json: {} });
    if (url.pathname === '/api/admin/hq/analytics' && url.searchParams.get('view') === 'accepted-work') { asked.push(url.search); return route.fulfill(answer(asked.length)); }
    return route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto(path);
  return asked;
}
const good = async (page, phone) => {
  const found = await new AxeBuilder({ page }).include(PAGE).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (!phone) return;
  for (const el of await page.locator(`${PAGE} main button:visible, ${PAGE} [role="tabpanel"] :is(a, button, select):visible, ${PAGE} [role="tab"]:visible`).all()) {
    expect(Math.round((await el.boundingBox()).height), await el.innerText()).toBeGreaterThanOrEqual(44);
  }
};
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`the tab and its two details at ${width}px in ${theme}`, async ({ page }) => {
      const phone = width === 390;
      await open(page, { width, theme });
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
      const cards = page.getByTestId('aw-cohort').filter({ visible: true });
      await expect(cards).toHaveCount(phone ? 1 : 2);
      await expect(cards.first()).toContainText('Not mature yet');
      for (const i of [0, 1]) expect((await page.getByTestId(`aw-compare-${i}`).boundingBox()).width, 'the cohort name fits').toBeGreaterThan(150);
      await good(page, phone);
      await shoot(page, `accepted-${width}-${theme}`);
      if (phone) {
        await page.getByRole('button', { name: 'Week of 23 Nov 2026' }).click();
        await expect(cards).toContainText('4 of 8');
      }
      await page.getByRole('link', { name: 'Inspect exclusions · 2' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
      await expect(page.getByTestId('aw-revisions')).toContainText('5 of 8');
      await expect(page.getByRole('link', { name: 'AW1-2026-12-07' })).toHaveAttribute('href', /cutoff=2026-12-07/);
      await good(page, false);
      await shoot(page, `exclusions-${width}-${theme}`);
      await page.getByRole('link', { name: 'Back to Accepted work' }).click();
      await expect(page.locator('#aw-open-exclusions')).toBeFocused();
      await page.getByRole('link', { name: 'See purchase decisions' }).click();
      await expect(page.locator('#purchases')).toBeFocused();
      await expect(page.getByTestId('aw-purchase-decisions')).toContainText('Not recorded');
      await good(page, false);
      await shoot(page, `continuation-${width}-${theme}`);
    });

    test(`empty, stale, unreadable and refused at ${width}px in ${theme}`, async ({ page }) => {
      const phone = width === 390;
      const young = { ...NEWER, first_acceptance: { ...NEWER.first_acceptance, numerator: 0, denominator: 0, immature: 8 } };
      const answers = [
        { json: { accepted_work: { available: false, unreadable: true, reason: 'The dated verdicts could not be read from the database.', snapshot: accepted().snapshot } } },
        { json: { accepted_work: { available: false, unreadable: true, reason: 'The dated verdicts could not be read from the database.', snapshot: accepted().snapshot } } },
        { json: { accepted_work: accepted({ compared: [young], snapshot: { ...accepted().snapshot, id: 'AW1-2026-12-10', stale: true } }) } },
        { status: 403, json: { detail: 'Super admin required' } },
      ];
      await open(page, { width, theme, answer: (n) => answers[Math.min(n, answers.length) - 1] });
      const alert = page.locator(PAGE).getByRole('alert');
      await expect(alert).toContainText('The verdicts could not be read.');
      await good(page, phone);
      await page.getByRole('button', { name: 'Retry' }).click();
      await expect(alert).toContainText('Still unreadable after 2 tries.');
      await shoot(page, `unreadable-${width}-${theme}`);
      await page.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByTestId('aw-empty')).toContainText('No account in these cohorts has reached day 7 yet.');
      await expect(page.getByTestId('aw-stale')).toContainText('AW1-2026-12-15 is newer');
      await expect(page.getByTestId('aw-cohort')).toHaveCount(0);
      await good(page, phone);
      await shoot(page, `empty-${width}-${theme}`);
      await page.getByRole('link', { name: 'Open AW1-2026-12-15' }).click();
      await page.reload();
      await expect(page.locator(PAGE)).toContainText('Only a Super Admin can open HQ Analytics');
      await good(page, phone);
    });
  }
}

test('arrow keys move between the views, and a chosen cohort is what the read asks for', async ({ page }) => {
  const asked = await open(page, { width: 1440 });
  await expect(page.getByTestId('aw-snapshot')).toContainText('AW1-2026-12-15');
  await expect(page.locator('[aria-live="polite"]', { hasText: 'Comparing Week of 7 Dec 2026 and Week of 23 Nov 2026.' })).toHaveCount(1);
  await page.getByRole('tab', { name: 'Accepted work' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'Account activity' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Account activity' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Accepted work' })).toBeFocused();
  await page.goto(`${VIEW}&cohorts=2026-11-23,2026-12-07&cutoff=2026-12-10`);
  await expect(page.getByTestId('aw-snapshot')).toBeVisible();
  expect(asked.at(-1)).toContain('cutoff=2026-12-10');
  expect(new URLSearchParams(asked.at(-1)).get('cohorts')).toBe('2026-11-23,2026-12-07');
});

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`a stored snapshot with minutes and answers recorded at ${width}px in ${theme}`, async ({ page }) => {
      const phone = width === 390;
      const read = accepted({
        compared: [{ ...NEWER, continuation: followedUp(3, 1, 8) }, { ...OLDER, review: { ...OLDER.review, median_human_min: 34, human_missing: 1 }, continuation: followedUp(3, 2, 5) }],
        snapshot: { ...accepted().snapshot, stored_at: '2026-12-15T03:25:00.000Z' },
      });
      const asked = await open(page, { width, theme, answer: (n) => ({ json: { accepted_work: n === 1 ? accepted() : read } }) });
      await expect(page.getByTestId('aw-stored')).toContainText('Counted now and not stored');
      await good(page, phone);
      await page.getByRole('link', { name: 'Open AW1-2026-12-14, the latest stored' }).click();
      await expect(page.getByTestId('aw-stored')).toContainText('Stored on 15 Dec 2026');
      expect(new URLSearchParams(asked.at(-1)).get('cutoff')).toBe('2026-12-14');
      await expect(page.getByTestId('aw-review')).toContainText('34 min');
      await expect(page.getByTestId('aw-returning')).toContainText('Rate withheld for Week of 7 Dec 2026');
      await good(page, phone);
      await shoot(page, `stored-${width}-${theme}`);
    });
  }
}
