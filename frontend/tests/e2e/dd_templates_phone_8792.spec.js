/**
 * #8792 (D8792-p4, the canvas DDL30 to DDL38): Due diligence › Templates at
 * 320, 390 and 768 px. The page itself never scrolls sideways; the one
 * horizontal scroller is the template table's labelled region, which takes a
 * tab stop and says how many columns are in view only while it overflows.
 * The blocking switch is a 104 × 44 cell and a Weight input 64 × 44.
 *
 * NO PREVIEW, NO ACCOUNT. Like licences_console_5933.spec.js, the spec serves
 * the built SPA (`docs/`, from `npm run build` at the repo root) with the
 * Workers SPA fallback and answers every `/api/*` call with invented
 * fixtures; the signed-in Super Admin is a fixture too.
 *
 *   npm run build                                   (repo root)
 *   cd frontend && npx playwright test -c playwright.config.js tests/e2e/dd_templates_phone_8792.spec.js --retries=0 --trace off
 */
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const DOCS = resolve(fileURLToPath(new URL('../../../docs', import.meta.url)));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain',
};

let server; let origin;
test.beforeAll(async () => {
  if (!existsSync(join(DOCS, 'index.html'))) throw new Error('docs/index.html is missing: run `npm run build` at the repo root first.');
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = join(DOCS, path);
    if (!(file === DOCS || file.startsWith(DOCS + sep)) || !existsSync(file) || statSync(file).isDirectory()) file = join(DOCS, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((r) => (server ? server.close(r) : r())));

// ── invented fixtures, in the Worker's shape (routes/dd.ts GET /api/dd/templates) ──
const operator = { id: 8792, name: 'Synthetic HQ operator', email: 'hq@example.test', role: 'admin', is_super_admin: 1 };
const LONG = 'Founders, team composition and the history of every co-founder departure';
const SECTIONS = [
  { key: 'team', title: LONG, weight: 1.5, blocking: true, by_depth: { lite: 2, standard: 5, deep: 9 } },
  { key: 'legal', title: 'Corporate & Legal', weight: 1.5, blocking: true, by_depth: { lite: 2, standard: 5, deep: 9 } },
  { key: 'market', title: 'Market', weight: 1, blocking: false, by_depth: { lite: 2, standard: 5, deep: 8 } },
];
const TEMPLATES = (canEdit) => ({
  can_edit: canEdit,
  templates: ['lite', 'standard', 'deep'].map((depth) => ({
    depth,
    current: { depth, version: 2, built_in: false, created_by_name: '[Iris Chen]', sections: SECTIONS, item_count: 18 },
    versions: [{ version: 2, created_by_name: '[Iris Chen]' }, { version: 1 }, { version: 0, built_in: true }],
  })),
});

const REVIEWS = [{
  case_uid: 'c0ffee00-8792-4000-8000-000000000001', section_id: 'team', section_title: LONG,
  subject_label: '[Northwind Synthetic Robotics Holdings]', role: 'reviewer', invited_at: '2026-12-01T09:00:00Z',
  nda_signed_at: null, items_pending: 4, verdict: null, conflicts: null, case_status: 'in_progress',
}];

async function visit(page, canEdit, path = '/admin/due-diligence/templates', testId = 'dd-templates') {
  const writes = [];
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-dd-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: operator, consentVersion: CONSENT_VERSION });
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== origin, (route) => route.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (req.method() !== 'GET') { writes.push(`${req.method()} ${p}`); return route.fulfill({ status: 500, json: { error: 'unexpected_write' } }); }
    if (p === '/api/auth/me' || p === '/api/me') return route.fulfill({ json: operator });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: '2026-12-04T12:00:00Z' } });
    if (p === '/api/dd/templates') return route.fulfill({ json: TEMPLATES(canEdit) });
    if (p === '/api/dd/my-reviews') return route.fulfill({ json: { items: REVIEWS } });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto(`${origin}${path}`);
  await expect(page.getByTestId(testId)).toBeVisible();
  return { writes };
}

/** How far the page itself scrolls sideways: 0 when nothing is wider than the window. */
const sideways = (page) => page.evaluate(() => {
  const el = document.scrollingElement || document.documentElement;
  return Math.max(0, el.scrollWidth - el.clientWidth, document.body.scrollWidth - document.documentElement.clientWidth);
});

for (const width of [320, 390, 768]) {
  test.describe(`Diligence Templates at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test('a Super Admin: the page fits, the region scrolls itself, the targets are 44 px', async ({ page }) => {
      const { writes } = await visit(page, true);
      expect(await sideways(page)).toBe(0);
      const region = page.getByRole('region', { name: 'Standard sections' });
      await expect(region).toBeVisible();
      // #10241: the region itself ends inside the window and inside its card. An ancestor clips sideways overflow,
      // so a region wider than the screen is cut off without widening the document, and `sideways` alone stays 0.
      const edges = await region.evaluate((el) => ({ region: el.getBoundingClientRect().right, card: el.closest('section').getBoundingClientRect().right }));
      expect(edges.region, 'the region ends inside the window').toBeLessThanOrEqual(width);
      expect(edges.region, 'the region ends inside its card').toBeLessThanOrEqual(edges.card);
      const overflows = await region.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(overflows, 'the 720 px table is wider than the region below 768').toBe(true);
      await expect(region).toHaveAttribute('tabindex', '0');
      await expect(page.getByTestId('dd-template-scroll-line')).toHaveText(/^Scrolls sideways · [0-6] of 6 columns in view beside Section$/);
      // The Section column stays put while the region scrolls.
      const head = page.getByRole('rowheader', { name: 'Market' });
      const before = await head.boundingBox();
      await region.evaluate((el) => { el.scrollLeft = 200; });
      await page.waitForTimeout(100);
      const after = await head.boundingBox();
      expect(Math.round(after.x)).toBe(Math.round(before.x));
      expect(await sideways(page)).toBe(0);
      for (const key of ['team', 'legal', 'market']) {
        const cell = await page.getByTestId(`dd-template-switch-${key}`).boundingBox();
        expect(cell.height).toBeGreaterThanOrEqual(44);
        expect(cell.width).toBeGreaterThanOrEqual(100);
      }
      await expect(page.getByRole('switch', { name: `${LONG} blocks` })).toBeChecked();
      const weight = await page.getByRole('textbox', { name: 'Weight of Market' }).boundingBox();
      expect(weight.height).toBeGreaterThanOrEqual(44);
      const save = page.getByTestId('dd-template-save-open');
      const box = await save.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(writes).toEqual([]);
      const shot = await page.screenshot({ fullPage: true });
      const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.scrollHeight }));
      await test.info().attach(`templates-${width}x${size.height}.png`, { body: shot, contentType: 'image/png' });
      expect(size.width).toBe(width);
    });

    test('the keyboard: a depth is chosen, the region takes focus, a switch is operated', async ({ page }) => {
      const { writes } = await visit(page, true);
      const deep = page.getByTestId('dd-template-card-deep');
      await deep.focus();
      await page.keyboard.press('Enter');
      await expect(deep).toHaveAttribute('aria-pressed', 'true');
      const region = page.getByRole('region', { name: 'Deep sections' });
      await expect(region).toBeVisible();
      await region.focus();
      await expect(region).toBeFocused();
      await page.keyboard.press('ArrowRight');
      const sw = page.getByRole('switch', { name: 'Market blocks' });
      await sw.focus();
      await expect(sw).toBeFocused();
      await expect(sw).not.toBeChecked();
      await page.keyboard.press('Space');
      await expect(sw).toBeChecked();
      // The focused switch's whole ringed cell is inside the region and the window: reachable without
      // scrolling the page sideways (DDL30C).
      const box = await page.getByTestId('dd-template-switch-market').boundingBox();
      const view = await region.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(view.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(Math.min(view.x + view.width, width) + 1);
      expect(await sideways(page)).toBe(0);
      expect(writes).toEqual([]);
    });

    test('a restricted reader: the page fits and no control is drawn', async ({ page }) => {
      await visit(page, false);
      expect(await sideways(page)).toBe(0);
      await expect(page.getByRole('switch')).toHaveCount(0);
      await expect(page.getByTestId('dd-templates-readonly')).toBeVisible();
    });

    test('My reviews still fits, with a long section name', async ({ page }) => {
      await visit(page, false, '/admin/due-diligence/my-reviews', 'dd-list-my-reviews');
      expect(await sideways(page)).toBe(0);
      await expect(page.getByTestId('dd-tab-templates')).toBeVisible();
      const card = page.getByTestId(width < 768 ? 'dd-my-review-card-c0ffee00-8792-4000-8000-000000000001:team' : 'dd-my-review-c0ffee00-8792-4000-8000-000000000001:team');
      await expect(card).toContainText(LONG);
      const box = await card.boundingBox();
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    });
  });
}
