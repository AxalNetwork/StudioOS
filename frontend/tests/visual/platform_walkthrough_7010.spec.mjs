/** D7010 (#7010, boards SITE-01 to SITE-08): /platform, /intelligence and /demo signed out, at desktop, tablet and phone widths. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const REQUEST = '**/api/public/demo-request';

async function visit(page, request, path, width = 1440) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  await expect(page.locator('main h1')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const path of ['/platform', '/intelligence', '/demo']) {
  test(`${path} fits its width, has 44px controls on a phone and passes axe`, async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await visit(page, request, path);
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}px`).toBeLessThanOrEqual(0);
      const axe = await new AxeBuilder({ page }).include('main').analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), `${width}px`).toEqual([]);
      if (process.env.SHOTS) {
        await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
        await page.screenshot({ path: `${process.env.SHOTS}/${path.slice(1)}-${width}.png`, fullPage: true });
      }
    }
    const small = await page.locator('main a, main button').evaluateAll((els) => els
      .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.9; }).map((e) => e.textContent));
    expect(small).toEqual([]);
  });
}

test('a tool card says how to open it on focus, and does not navigate', async ({ page, request }) => {
  await visit(page, request, '/platform');
  const card = page.locator('.fx-tool').first();
  const tip = card.getByRole('tooltip', { includeHidden: true });
  await expect(tip).toBeHidden();
  await card.focus();
  await expect(tip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/platform$/);
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
});

test('the Eadwyn links land on the example and the model list; a failed read says so and can be tried again', async ({ page, request }) => {
  let down = true;
  await page.route('**/api/public/ai-models', (r) => (down ? r.fulfill({ status: 500, json: { detail: 'x' } })
    : r.fulfill({ json: { models: [{ feature: 'Feature A', model: '@x/model-a', name: 'Model A' }] } })));
  await visit(page, request, '/intelligence');
  await page.getByRole('link', { name: 'See the model list' }).click();
  await expect(page.locator('#ei-models')).toBeInViewport();
  await expect(page.getByText('We could not load the model list.')).toBeVisible();
  down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('row', { name: /Feature A/ })).toBeVisible();
  await page.getByRole('link', { name: 'See an example' }).click();
  await expect(page.locator('#ei-example')).toBeInViewport();
});

test('arrow keys move between the subjects and Tab moves on to the form', async ({ page, request }) => {
  await visit(page, request, '/demo');
  await page.getByRole('radio', { name: /Product walkthrough/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: /Investor conversation/ })).toBeChecked();
  await expect(page).toHaveURL(/topic=investor/);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
});

test('the Research words are drawn above their picture and its veil', async ({ page, request }) => {
  await visit(page, request, '/intelligence');
  const words = page.getByRole('heading', { name: 'A research base for the decisions that matter.' });
  await words.scrollIntoViewIfNeeded();
  const top = await words.evaluate((e) => { const b = e.getBoundingClientRect(); return document.elementFromPoint(b.left + 5, b.top + b.height / 2) === e; });
  expect(top).toBe(true);
});

async function fill(page) {
  await page.getByLabel('Name', { exact: true }).fill('Test Person');
  await page.getByLabel('Email', { exact: true }).first().fill('person@example.test');
  await page.getByLabel('A short message').fill('Tuesday suits me');
}

test('a request is sent once, reads Sending, then Sent, and focus follows', async ({ page, request }) => {
  const bodies = [];
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route(REQUEST, async (r) => { bodies.push(r.request().postDataJSON()); await held; await r.fulfill({ json: { ok: true, id: 1 } }); });
  await visit(page, request, '/demo?topic=partnership', 390);
  await fill(page);
  await page.getByRole('button', { name: 'Request a time' }).click();
  const sending = page.getByRole('button', { name: 'Sending…' });
  await expect(sending).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByLabel('Name', { exact: true })).toHaveAttribute('readonly', '');
  await sending.click({ force: true });
  release();
  const thanks = page.getByText('Thanks. We will reply by email to arrange a time.');
  await expect(thanks).toBeFocused();
  expect(bodies).toEqual([{ topic: 'partnership', name: 'Test Person', email: 'person@example.test', message: 'Tuesday suits me' }]);
  await page.getByRole('button', { name: 'Send another request' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('');
});

test('a failed request keeps the entries; a repeat the server dropped is not called sent', async ({ page, request }) => {
  let answer = (r) => r.abort();
  await page.route(REQUEST, (r) => answer(r));
  await visit(page, request, '/demo');
  await fill(page);
  await page.getByRole('button', { name: 'Request a time' }).click();
  await expect(page.locator('form [role=alert]')).toHaveText(/Your request was not sent\. We could not reach our server\. Your entries are still here\./);
  await expect(page.getByLabel('A short message')).toHaveValue('Tuesday suits me');
  answer = (r) => r.fulfill({ json: { ok: true, id: 1, deduped: true } });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('We already have your request on this subject, so this one was not added.')).toBeVisible();
  await expect(page.getByText('Thanks. We will reply')).toHaveCount(0);
});
