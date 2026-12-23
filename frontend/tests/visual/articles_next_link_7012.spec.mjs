/**
 * D7012 (#7012): the articles list, an essay's end and the author page in a real browser at 1440, 768 and 390
 * (boards WS-04, WS-05, WS-08). The public site is light only. Every read is answered here with bracketed sample essays; no
 * baseline is drawn. Set SHOTS_DIR to keep screenshots.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);
const essay = (id, sector, tags) => ({ id, slug: `essay-${id}`, title: `[Essay title ${id}, long enough to wrap on a phone]`, sector, tags, author: '[Author name A]', author_user_id: 41, excerpt: '[The first sentence of the essay.]', read_minutes: 6, published_at: `2026-11-${String(10 + id)}T09:00:00Z`, cover_url: id === 1 ? '/cover-1.png' : null });
const ESSAYS = [essay(1, 'saas', ['security']), essay(2, 'ai', ['AI']), essay(3, 'fintech', []), essay(4, 'saas', ['conviction'])];
const SECTORS = [['ai', 'AI / Machine learning', 1], ['fintech', 'Fintech', 1], ['saas', 'SaaS', 2], ['quantum', 'Quantum', 0]].map(([key, label, published]) => ({ key, label, published }));

async function open(page, request, path, { width = 1440, essays = ESSAYS } = {}) {
  await page.setViewportSize({ width, height: 900 });
  await prepare(page, request);
  await page.addInitScript(() => { try { localStorage.removeItem('token'); localStorage.removeItem('user'); } catch { /* storage off */ } });
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), (route) => {
    const u = new URL(route.request().url());
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (u.pathname === '/api/auth/me') return send({ error: 'Unauthorized' }, 401);
    if (u.pathname === '/api/articles/sectors') return send({ sectors: SECTORS });
    if (u.pathname === '/api/articles') {
      const rows = u.searchParams.get('featured') ? essays.slice(0, 1) : essays.filter((a) => !u.searchParams.get('sector') || a.sector === u.searchParams.get('sector'));
      return send({ items: rows, total: rows.length });
    }
    if (u.pathname.startsWith('/api/articles/by-author/')) return send({ items: essays });
    if (u.pathname.startsWith('/api/public/authors/')) return send({ author: { id: 41, slug: 'author-name-a', name: '[Author name A]', headline: '[Headline]', bio: '[Bio]' }, items: essays });
    if (u.pathname.startsWith('/api/articles/essay-')) return send({ ...essays.find((a) => u.pathname.endsWith(a.slug)), body_html: '<h2>[Heading]</h2><p>[The essay’s last paragraph.]</p>' });
    return send({ publications: [], items: [] });
  });
  await page.route((u) => u.pathname === '/cover-1.png', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="300"><rect width="560" height="300" fill="#c9c2e6"/></svg>' }));
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}
const fits = async (page, width, what) => expect(await page.evaluate(() => document.documentElement.scrollWidth), what).toBeLessThanOrEqual(width);
const serious = async (page, include) => (await new AxeBuilder({ page }).include(include).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
const shot = (page, name) => (process.env.SHOTS_DIR ? page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true }) : null);

for (const width of [1440, 768, 390]) {
  test(`${width}: the list draws each essay once, and pills only for sectors with an article`, async ({ page, request }) => {
    await open(page, request, '/articles', { width });
    await expect(page.getByTestId('articles-featured')).toHaveCount(1);
    await shot(page, `list-${width}`);
    const hrefs = await page.locator('main a[href^="/articles/essay-"], .ax-nw a[href^="/articles/essay-"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')));
    expect([...hrefs].sort()).toEqual(ESSAYS.map((a) => `/articles/${a.slug}`).sort());
    const pills = page.getByRole('group', { name: 'Article categories' }).getByRole('button');
    await expect(pills).toHaveText(['✓ All', 'AI / Machine learning', 'Fintech', 'SaaS']);
    const cols = await page.locator('.ax-art-latest').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
    expect(cols).toBe({ 1440: 3, 768: 2, 390: 1 }[width]);
    await fits(page, width, 'list');
    expect(await serious(page, '.ax-nw')).toEqual([]);
    await pills.nth(1).click();
    await expect(page.getByTestId('articles-featured')).toHaveCount(0);
    await expect(page.locator('.ax-art-latest .ax-art-card')).toHaveCount(1);
  });

  test(`${width}: the end of an essay and the author page`, async ({ page, request }) => {
    await open(page, request, '/articles/essay-1', { width });
    await expect(page.getByTestId('article-next').getByRole('link')).toHaveCount(1);
    await expect(page.getByTestId('article-next').getByRole('link')).toHaveAttribute('href', '/trust');
    await expect(page.getByTestId('article-more').getByRole('link')).toHaveCount(2);
    await shot(page, `end-${width}`);
    await fits(page, width, 'essay');
    for (const part of ['article-share', 'article-next', 'article-more']) expect(await serious(page, `[data-testid="${part}"]`), part).toEqual([]);
    const low = await page.getByTestId('article-share').locator('a, button').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).length);
    expect(low, '44 px targets').toBe(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await open(page, request, '/authors/41', { width });
    await expect(page).toHaveURL(/\/authors\/author-name-a$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('[Author name A]');
    await expect(page.locator('.ax-au')).not.toContainText('[Headline]');
    await shot(page, `author-${width}`);
    await fits(page, width, 'author');
    expect(await serious(page, '.ax-au')).toEqual([]);
  });
}

test('with one published essay it is featured and there is no Latest heading', async ({ page, request }) => {
  await open(page, request, '/articles', { essays: ESSAYS.slice(0, 1) });
  await expect(page.getByTestId('articles-featured')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Latest' })).toHaveCount(0);
});
