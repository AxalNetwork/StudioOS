/** #8817 (D8817): Grow's From X part in the built SPA at 1440 and 390, light and dark. The module read's `parts.from_x` is synthetic; nothing reaches X. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
import { DIST, REV } from '../../test/_fromXFixture.mjs';

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

async function open(page, request, slug, state, { width, dark }) {
  const m = await prepare(page, request);
  const project = m.oneClick.projectId;
  if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await page.route(`**/api/cycles/grow/modules/${slug}?*`, async (route) => {
    let response; let data;
    try { response = await route.fetch(); data = await response.json(); } catch { await route.fallback().catch(() => {}); return; }
    data.parts = { ...data.parts, from_x: state.part };
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width, height: 900 });
  // D6106 (#6106): Distribution draws the part on its Channels tab.
  await page.goto(`/grow/${slug}${slug === 'distribution' ? '/channels' : ''}?project_id=${project}`);
  const part = page.getByTestId(`cycle-part-x-${slug}`);
  await expect(part).toBeVisible({ timeout: 60_000 });
  if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
  await part.scrollIntoViewIfNeeded();
  return { part, project };
}
const axe = async (page) => {
  const { violations } = await new AxeBuilder({ page }).include('#from-x').analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};

for (const width of [1440, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`Distribution lists posts, deletes one and has no axe violation at ${tag}`, async ({ page, request }, info) => {
    const state = { part: DIST };
    const { part } = await open(page, request, 'distribution', state, { width, dark });
    const deletes = [];
    await page.route('**/api/cycles/grow/x/facts/**', (route) => { deletes.push(new URL(route.request().url()).search); state.part = { ...DIST, posts: DIST.posts.filter((p) => p.id !== 43) }; return route.fulfill({ json: { ok: true } }); });
    await expect(part.getByTestId('x-followers')).toContainText('4,210');
    await axe(page);
    await part.screenshot({ path: info.outputPath(`x-distribution-${tag}.png`) });
    const row = part.getByTestId(width < 768 ? 'x-post-card-43' : 'x-post-43');
    const del = row.getByRole('button', { name: 'Delete the post of 2026-12-05' });
    if (width < 768) expect((await del.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await del.click();
    const dialog = page.getByRole('dialog', { name: 'Delete the post of 2026-12-05?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await axe(page);
    await page.screenshot({ path: info.outputPath(`x-delete-${tag}.png`) });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(del).toBeFocused();
    await del.click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(part.getByTestId('x-deleted')).toContainText('It stays deleted through later syncs.');
    await expect(row).toHaveCount(0);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('kind=post');
    await part.getByTestId('x-show-all').click();
    await expect(part.getByTestId('x-posts-shown')).toContainText('6 of 6 shown');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
  test(`Revenue and traction keeps the X audience apart, and a refused sync keeps it, at ${tag}`, async ({ page, request }, info) => {
    const { part } = await open(page, request, 'revenue-and-traction', { part: REV }, { width, dark });
    await page.route('**/api/cycles/grow/x/sync', (route) => route.fulfill({ status: 409, json: { error: 'sign_in_again', detail: 'X asked you to sign in again.' } }));
    await expect(part).toContainText('Not counted in MRR, KPIs or the ledger.');
    await expect(part.getByTestId('x-posts')).toHaveCount(0);
    await part.getByTestId('x-sync').click();
    await expect(part.getByRole('alert')).toContainText('X asked you to sign in again.');
    await expect(part.getByRole('link', { name: 'Reconnect X' })).toHaveAttribute('href', '/account/connectors/x');
    await expect(part.getByTestId('x-followers')).toContainText('4,210');
    await axe(page);
    await part.screenshot({ path: info.outputPath(`x-revenue-${tag}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
