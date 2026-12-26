/** D7008 (#7008, boards AXW-05, AXW-07 and AXW-10): /administrators signed out, at desktop, tablet and phone widths, and the pages that share its styles. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

async function visit(page, request, path = '/administrators', width = 1440) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  await expect(page.locator('main h1')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const setup = (page) => page.locator('.fx-dns-box');

for (const colorScheme of ['light', 'dark']) {
  test(`fits its width and passes axe with Technical setup closed and open, ${colorScheme}`, async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
    await visit(page, request);
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const open of [false, true]) {
        await setup(page).evaluate((d, o) => { d.open = o; }, open);
        expect(await overflow(page), `${width}px`).toBeLessThanOrEqual(0);
        const axe = await new AxeBuilder({ page }).include('main').analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), `${width}px open=${open}`).toEqual([]);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/adm-${width}-${colorScheme}-${open ? 'open' : 'closed'}.png`, fullPage: true });
      }
    }
    const small = await page.locator('main a, main button, main summary').evaluateAll((els) => els
      .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.9; }).map((e) => e.textContent));
    expect(small).toEqual([]);
    // The public site has one theme: a dark device sees the same page.
    expect(await page.locator('.ax-site').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(255, 255, 255)');
  });
}

test('Technical setup opens and closes from the keyboard and keeps focus', async ({ page, request }) => {
  await visit(page, request);
  const summary = setup(page).locator('summary');
  const table = page.getByTestId('dns-records');
  await expect(table).toBeHidden();
  await page.getByRole('main').getByRole('link', { name: /Request a licence/ }).last().focus();
  await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  expect(await summary.evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(table).toBeVisible();
  await expect(summary).toBeFocused();
  await expect(page.getByRole('row')).toHaveCount(3);
  await page.keyboard.press('Space');
  await expect(table).toBeHidden();
  await expect(summary).toBeFocused();
});

test('a phone reads the DNS records as two cards, not a table', async ({ page, request }) => {
  await visit(page, request, '/administrators', 390);
  await setup(page).locator('summary').click();
  await expect(page.getByTestId('dns-records')).toBeHidden();
  await expect(page.locator('.fx-dns-card')).toHaveCount(2);
  await expect(page.locator('.fx-dns-card').nth(1)).toBeVisible();
  await expect(page.locator('.fx-dns-card').nth(1)).toContainText('axal-verify=[your licence’s token]');
});

test('See the console moves there, and the next Tab goes on from it', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit(page, request);
  await page.getByRole('link', { name: 'See the console' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#fx-console-h')).toBeFocused();
  await expect(page.locator('#fx-console-h')).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('main').getByRole('link', { name: /Request a licence/ }).last()).toBeFocused();
});

test('Request a licence opens the enquiry on the licence topic', async ({ page, request }) => {
  await visit(page, request);
  await page.getByRole('main').getByRole('link', { name: /Request a licence/ }).first().click();
  await expect(page).toHaveURL(/\/contact\?topic=licence$/);
});

for (const path of ['/about', '/team', '/platform']) {
  test(`${path}, which shares these styles, still fits its width`, async ({ page, request }) => {
    await visit(page, request, path);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await overflow(page), `${width}px`).toBeLessThanOrEqual(0);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/shared${path.replace('/', '-')}-${width}.png`, fullPage: true });
    }
  });
}
