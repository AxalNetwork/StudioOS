/** D7005 (#7005, board HP-03): the public header on one 64px line at every phone width, with normal and enlarged text;
 * 44px targets; the skip link; Escape and focus from the open menu; the two ways to sign in. */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

async function visit(page, request, { width, text = 16, path = '/for-founders' }) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  // The reader's own text size, as the browser setting changes it: rem and em media queries both follow.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: text } });
  await page.setViewportSize({ width, height: 844 });
  await page.goto(path);
  await expect(page.locator('.ax-navbar-row')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const text of [16, 20, 24]) {
  test(`the bar fits on one line at 320 to 1440 with ${text}px text`, async ({ page, request }) => {
    await visit(page, request, { width: 1440, text });
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))).toBe(text);
    for (const width of [320, 360, 384, 390, 768, 1060, 1061, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const m = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.ax-navbar-logo, .ax-navlinks > *, .ax-signin, .ax-nav-cta, .ax-burger')]
          .map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0).sort((a, b) => a.left - b.left);
        return {
          bar: document.querySelector('.ax-navbar').getBoundingClientRect().height,
          left: boxes[0].left, right: innerWidth - boxes.at(-1).right,
          overlaps: boxes.slice(1).filter((b, i) => b.left < boxes[i].right).length,
          tallest: Math.max(...boxes.map((b) => b.height)),
          sideways: document.documentElement.scrollWidth - innerWidth,
        };
      });
      const at = `${width}px ${JSON.stringify(m)}`;
      expect(m.bar, at).toBe(64);
      expect(m.tallest, at).toBeLessThanOrEqual(63);
      expect(m.left, at).toBeGreaterThanOrEqual(16);
      expect(m.right, at).toBeGreaterThanOrEqual(16);
      expect(m.overlaps, at).toBe(0);
      expect(m.sideways, at).toBeLessThanOrEqual(0);
    }
  });
}

test('on a phone every header, menu and footer control is 44px tall', async ({ page, request }) => {
  await visit(page, request, { width: 390 });
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  const small = await page.locator('.ax-navbar-row a, .ax-navbar-row button, .ax-mobilemenu a, .ax-foot-grid a, .ax-foot-legal a, .ax-foot-legal button')
    .evaluateAll((els) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.9; }).map((e) => e.textContent));
  expect(small).toEqual([]);
});

test('the skip link is the first stop, shows itself and moves focus into the page', async ({ page, request }) => {
  await visit(page, request, { width: 390 });
  const skip = page.getByRole('link', { name: 'Skip to main content', exact: true });
  const first = await page.evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex="0"]')]
    .find((e) => e.getClientRects().length)?.textContent);
  expect(first).toBe('Skip to main content');
  await skip.focus();
  await expect(skip).toBeInViewport();
  await expect(skip).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.querySelector('main').contains(document.activeElement))).toBe(true);
});

test('Escape from a menu row closes the menu and returns focus with a visible ring; both sign-ins are there', async ({ page, request }) => {
  await visit(page, request, { width: 390 });
  const open = page.getByRole('button', { name: 'Open menu', exact: true });
  await open.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('navigation', { name: 'Menu', exact: true });
  await expect(menu.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/login');
  await expect(menu.getByRole('link', { name: 'Already an LP? LP sign in', exact: true })).toHaveAttribute('href', '/lp-portal');
  await menu.getByRole('link', { name: 'Investors', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(open).toHaveCSS('outline-width', '2px');
});
