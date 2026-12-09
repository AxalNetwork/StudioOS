/** D6865 part 4 (#6865): Grow › Feedback's Who asked table, per-row Write email and theme counts, at 1440 and 390, light and dark.
 *
 * Local acceptance on invented data: each test seeds its own theme through the real Worker
 * (`POST /api/cycles/grow/feedback`), opens `/grow/product-improvement?theme=…` (the record view's Open theme)
 * and checks the weight and Close the loop as drawn. Emails use `.invalid`. No baseline is compared or committed.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);

async function seed(request, m, theme) {
  const headers = { Authorization: `Bearer ${m.token}`, 'Content-Type': 'application/json' };
  const add = async (body) => {
    const res = await request.post('/api/cycles/grow/feedback', { headers, data: { project: m.oneClick.projectId, source: 'customer', theme, ...body } });
    expect(res.status(), await res.text()).toBe(201);
  };
  await add({ body: 'A sample export every week', from_name: 'Avery Quill', from_email: 'avery@quill.invalid', from_company: 'Quill Yard', status: 'shipped', notify_on_ship: true });
  await add({ body: 'One file per site', from_name: 'Bo Lark', from_company: 'Lark Mill', status: 'shipped', notify_on_ship: true });
  await add({ body: 'A spreadsheet would do', from_name: 'Cy Tern', from_email: 'cy@tern.invalid', status: 'open' });
}

for (const width of [1440, 390]) {
  for (const scheme of ['light', 'dark']) {
    test(`Feedback: Who asked, Write email per row and the theme counts at ${width}px ${scheme}`, async ({ page, request }) => {
      const m = await prepare(page, request);
      const theme = `Sample export ${width} ${scheme}`;
      await seed(request, m, theme);
      const look = await request.put('/api/settings/appearance', { headers: { Authorization: `Bearer ${m.token}` }, data: { theme: scheme } });
      expect(look.ok(), await look.text()).toBe(true);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/grow/product-improvement?project_id=${m.oneClick.projectId}&theme=${encodeURIComponent(theme)}`);
      const panel = page.getByTestId('feedback-weight-panel');
      await expect(panel.getByTestId('feedback-weight')).toBeVisible({ timeout: 30_000 });
      if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      else await expect(page.locator('html')).not.toHaveClass(/dark/);

      // GR-23: the opened theme is the one selected, with its counts.
      await expect(panel.getByTestId('feedback-weight')).toContainText(`Who asked · ${theme}`);
      await expect(panel.getByTestId('feedback-weight')).toContainText('3 people asked · 1 open · 0 planned · 2 shipped');
      const table = panel.getByTestId('feedback-who-asked');
      const cards = panel.getByTestId('feedback-who-asked-cards');
      if (width >= 768) {
        await expect(table).toBeVisible();
        await expect(cards).toBeHidden();
        await expect(table.locator('tbody tr')).toHaveCount(3);
        await expect(table.locator('tbody tr').filter({ hasText: 'Cy Tern' })).toContainText('No company');
        await expect(table.locator('tbody tr').filter({ hasText: 'Avery Quill' })).toContainText('Not recorded');
      } else {
        await expect(table).toBeHidden();
        await expect(cards).toBeVisible();
        await expect(cards.locator('li')).toHaveCount(3);
        await expect(cards.locator('li').filter({ hasText: 'Cy Tern' })).toContainText('No company');
      }
      await expect(panel).not.toContainText('$0');
      await expect(panel.getByTestId('feedback-weight-unlinked')).toHaveText('1 open item · Not linked to a roadmap item');

      // GR-26: one Write email, on the Due row with an email; No email recorded on the other; N of M told; Choose all.
      await expect(panel.getByTestId('feedback-told-count')).toHaveText('Tell the people who asked · 0 of 2 told');
      const write = panel.getByTestId('feedback-loop-write-email');
      await expect(write).toHaveCount(1);
      await expect(write).toHaveAttribute('href', /^mailto:avery%40quill\.invalid\?subject=It%20shipped/);
      if (width < 640) expect((await write.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await expect(panel.getByTestId('feedback-loop-row').filter({ hasText: 'Bo Lark' })).toContainText('No email recorded');
      await panel.getByTestId('feedback-choose-all').check();
      await expect(panel.getByTestId('feedback-mark-told')).toHaveText('Mark 2 told');

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}
