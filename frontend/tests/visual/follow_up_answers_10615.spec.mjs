/**
 * D10615 part 5 (#10615, canvas HQA-12 to HQA-18): the Follow-up answers list and one account at 1440 and 390, light and
 * dark, with axe, no page wider than the screen, 44px targets on a phone, the keyboard and where focus goes. The reads
 * are answered here from `test/_followUps_10615.mjs`. Every person, venture and count is invented.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs follow_up_answers_10615.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { list, one, said } from '../../test/_followUps_10615.mjs';

const operator = { id: 10615, name: 'Sample operator', role: 'admin', is_super_admin: 1 };
const LIST = '[data-testid="hq-follow-ups-page"]';
const ONE = '[data-testid="hq-follow-up-account-page"]';
const AT = '/admin/analytics/follow-ups';

async function open(page, { width, theme = 'light', path = AT, serve = {} }) {
  const writes = [];
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-follow-up-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: operator, consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/api/auth/me' || url.pathname === '/api/me') return route.fulfill({ json: operator });
    if (url.pathname === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: '2026-12-01T00:00:00Z' } });
    if (url.pathname === '/api/settings/appearance') return route.fulfill({ json: { theme } });
    if (url.pathname === '/api/settings') return route.fulfill({ json: {} });
    const under = url.pathname.split('/api/admin/hq/analytics/follow-ups')[1];
    if (under !== undefined) {
      const body = method === 'POST' ? route.request().postDataJSON() : null;
      if (body) writes.push([under, body]);
      const pick = body ? (under.endsWith('/draft') ? serve.draft : serve.save) : under ? serve.one : serve.list;
      return route.fulfill(pick ? pick(body, writes) : { json: body ? (under.endsWith('/draft') ? (body.estimate ? { estimate: { hold_microusd: 900, model: 'sample' } } : { draft: { text: 'Hello Sample founder 1, have you come back since? A yes or no is enough.', proposal: true } }) : { recorded: true, answer: body.answer }) : under ? one() : list() });
    }
    return route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto(path);
  return writes;
}
const good = async (page, root, phone) => {
  const found = await new AxeBuilder({ page }).include(root).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (!phone) return;
  for (const el of await page.locator(`${root} :is([data-testid^="fu-"], [role="tablist"]) :is(a, button, label:not(.sr-only)):visible`).all()) {
    expect(Math.round((await el.boundingBox()).height), await el.innerText()).toBeGreaterThanOrEqual(44);
  }
};
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`the list and one account at ${width}px in ${theme}`, async ({ page }) => {
      const phone = width === 390;
      const writes = await open(page, { width, theme });
      await expect(page.getByRole('heading', { level: 1, name: 'Did these founders come back?' })).toBeFocused();
      await expect(page.getByTestId('fu-row')).toHaveCount(3);
      await good(page, LIST, phone);
      const row = page.locator('[data-account="1"]');
      await row.getByText('Yes', { exact: true }).click();
      expect(writes, 'choosing never saves').toEqual([]);
      await shoot(page, `list-${width}-${theme}`);
      await row.getByRole('button', { name: /^Save/ }).click();
      await expect(page.locator(LIST).getByRole('status').first()).toContainText('Yes recorded for Sample founder 1. It counts from the next snapshot, 21 Dec 2026.');
      await expect(row.getByRole('button', { name: 'Change answer for Sample founder 1' })).toBeFocused();
      await expect(page.getByTestId('fu-progress').first()).toContainText('2 of 3 answered');
      expect(writes).toEqual([['', { account_user_id: 1, answer: 'yes' }]]);
      await good(page, LIST, phone);
      await page.getByRole('tab', { name: /Not yet|Before day 14/ }).click();
      await expect(page.getByTestId('fu-row')).toHaveCount(1);
      await expect(page.getByTestId('fu-row')).toContainText('Follow-up starts on 22 Dec 2026');
      await good(page, LIST, phone);
      await page.getByRole('link', { name: 'Sample founder 4' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Sample founder 1' })).toBeVisible();
      await expect(page.getByTestId('fu-history')).toContainText('an account that was deleted');
      await page.getByRole('button', { name: 'Ask Eadwyn for a draft question' }).click();
      await expect(page.getByTestId('fu-draft')).toContainText('Holds up to $0.0009');
      await good(page, ONE, phone);
      await page.getByRole('button', { name: 'Draft the question' }).click();
      await expect(page.getByRole('textbox', { name: 'Draft question to Sample founder 1' })).toBeFocused();
      await good(page, ONE, phone);
      await shoot(page, `account-${width}-${theme}`);
      await page.getByRole('button', { name: 'Discard' }).click();
      await expect(page.getByRole('button', { name: 'Ask Eadwyn for a draft question' })).toBeFocused();
      expect(writes.length, 'a draft records nothing').toBe(3);
    });

    test(`unreadable, empty, refused, missing and support at ${width}px in ${theme}`, async ({ page }) => {
      const phone = width === 390;
      let n = 0;
      const answers = [{ status: 503, json: { error: 'follow_ups_unreadable', message: 'x' } }, { json: list({ cohorts: [list().cohorts[0]] }) }, { status: 403, json: { detail: 'Super admin required' } }, { json: list({ can_record: false }) }];
      await open(page, { width, theme, serve: { list: () => answers[Math.min(n++, 3)], one: () => ({ status: 404, json: { error: 'follow_up_account_not_found', message: 'x' } }) } });
      await expect(page.locator(LIST).getByRole('alert')).toContainText('The accounts could not be read.');
      await good(page, LIST, phone);
      await page.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByTestId('fu-empty')).toContainText('The first account reaches day 14 on 22 Dec 2026');
      await good(page, LIST, phone);
      await page.reload();
      await expect(page.locator(LIST)).toContainText('Only a Super Admin can open this page');
      await good(page, LIST, phone);
      await page.reload();
      await expect(page.locator(LIST)).toContainText('You are in a support session');
      await good(page, LIST, phone);
      await shoot(page, `support-${width}-${theme}`);
      await page.goto(`${AT}/999`);
      await expect(page.getByTestId('fu-missing')).toContainText('This account was not found');
      await good(page, ONE, phone);
    });
  }
}

test('by keyboard: Tab enters the answers once, arrows choose, and a failed save keeps the choice', async ({ page }) => {
  let fail = true;
  await open(page, { width: 1440, serve: { save: (b) => (fail ? { status: 503, json: { error: 'x', message: 'The answer could not be stored.' } } : { json: { recorded: true, answer: b.answer } }) } });
  const row = page.locator('[data-account="1"]');
  await row.getByRole('link').focus();
  await page.keyboard.press('Tab');
  await expect(row.getByRole('radio', { name: 'Yes' })).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(row.getByRole('radio', { name: 'No', exact: true })).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(row.getByRole('alert')).toContainText('No was not recorded. The answer could not be stored.');
  await expect(row.getByRole('radio', { name: 'No', exact: true })).toBeChecked();
  fail = false;
  await row.getByRole('button', { name: /^Save again/ }).click();
  await expect(row.getByRole('button', { name: /^Change answer/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('radio', { name: 'No', exact: true })).toBeFocused();
  const tabs = page.getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /^Answered/ })).toBeFocused();
  await expect(page).toHaveURL(/show=answered/);
});

test('someone else recorded the same answer first; on one account the history is read back', async ({ page }) => {
  const theirs = said('yes', '2026-12-15T09:00:00.000Z', { by: 'Second operator', by_you: false });
  let reads = 0;
  await open(page, { width: 1440, serve: {
    save: (b) => ({ json: { recorded: b.account_user_id !== 1, answer: b.answer } }),
    one: () => ({ json: one({ account: { ...one().account, latest: theirs }, answers: reads++ ? [{ ...theirs, counts: { first: '2026-12-21', last: null } }] : [] }) }),
  } });
  const row = page.locator('[data-account="1"]');
  await row.getByText('Yes', { exact: true }).click();
  await row.getByRole('button', { name: /^Save/ }).click();
  await expect(page.locator(LIST)).toContainText('Yes was already recorded for Sample founder 1 by Second operator. Your answer was the same, so nothing was added.');
  await expect(row).toContainText('15 Dec 2026 · Second operator');
  await row.getByRole('link').click();
  await expect(page.getByTestId('fu-history')).toContainText('1 recorded');
  await page.getByRole('button', { name: /^Change answer/ }).click();
  await page.getByTestId('fu-answer').getByText('No', { exact: true }).click();
  await page.getByTestId('fu-answer').getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByRole('button', { name: /^Change answer/ })).toBeFocused();
});
