/**
 * D6000 (#6000, V3, VA03m, V13) — the Customer research index in a real browser on the real Worker (`server.ts`,
 * seeded by `_research_index_seed.ts`). The page's counts are compared with the Worker's own read, and each queue
 * chip with the rows the table then shows: Needs review, Booked and Failed. A failed transcription is retried from
 * its row through `POST /api/founder/validate/sessions/:id/process`, and the row, its chip and the Worker's count all
 * move together. Then the empty venture, and a table the Worker could not read, at 1440 (light and dark) and 390.
 *
 * No production account, no network: every request off 127.0.0.1 is aborted. The retry changes the seeded venture,
 * so the file runs in order and the retry comes last.
 *
 *   npm run build                                                   (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs research_index_6000
 *
 * From frontend/tests/visual/README.md: D6000 (#6000): the Customer research index's counts against the Worker's
 * read and the rows each chip shows, Retry on a failed transcription, the empty and unavailable states
 */
import { test, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

test.describe.configure({ mode: 'serial' });

const NOW = new Date('2026-10-20T10:00:00Z');
let seeded = null;
async function seed(request) {
  if (!seeded) seeded = (await (await request.get('/__visual/manifest')).json()).researchIndex;
  return seeded;
}

// #10424 (as #7247): a handler here awaits `route.fetch()` on a page this file opens itself. Closing its context
// while that request is in flight fails the handler, so every context is closed through releaseContext(): it unroutes
// each page and the context first with `ignoreErrors`, which stops waiting on running handlers and silently drops what
// they throw afterwards. The afterEach releases a context a failed test left open.
const opened = new Set();
async function releaseContext(context) {
  opened.delete(context);
  for (const p of context.pages()) if (!p.isClosed()) await p.unrouteAll({ behavior: 'ignoreErrors' });
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
}
test.afterEach(async () => {
  for (const context of [...opened]) await releaseContext(context);
});

/** A page signed in as the seeded founder, dark when asked, with every outside request aborted. */
async function open(browser, s, width, { dark = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, baseURL: test.info().project.use.baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' });
  opened.add(context);
  await context.addInitScript(({ token, user, consentVersion }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-10-20T00:00:00Z', categories: { essential: true } }));
  }, { token: s.token, user: s.user, consentVersion: CONSENT_VERSION });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  if (dark) await context.route('**/api/settings/appearance', (route) => route.fulfill({ json: { theme: 'dark' } }));
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  return { context, page };
}

/** The Worker's own module read, sent with the page's session. */
async function workerRead(page, project, filter = '') {
  return page.evaluate(async ({ project, filter }) => {
    const r = await fetch(`/api/cycles/validate/modules/customer-research?project=${project}${filter ? `&filter=${filter}` : ''}`, { headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });
    return r.json();
  }, { project, filter });
}

const tile = (page, key) => page.locator(`[data-testid="research-index-count"][data-key="${key}"]`);
const chip = (page, key) => page.locator(`[data-testid="research-index-chip"][data-key="${key}"]`);
/** The table's data rows at 1440 (the header row has no cells). */
const dataRows = (page) => page.locator('[data-testid="cycle-records"] [role="row"]:has([role="cell"])');

/** The app scrolls inside its own column, so a full-page shot stops above the table: the index and the table, each whole. */
async function shotParts(page, testInfo, base) {
  for (const [id, part] of [['research-index', 'index'], ['cycle-records', 'table']]) {
    const el = page.getByTestId(id).first();
    if (await el.count()) { await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: testInfo.outputPath(`${base}-${part}.png`) }); }
  }
}

async function index(page, project) {
  await page.goto(`/validate/customer-research?project_id=${project}`);
  await expect(page.getByTestId('research-index')).toBeVisible({ timeout: 20_000 });
}

test('V3 at 1440: each count is the Worker\'s, and each queue chip shows exactly the rows it counts', async ({ browser, request }, testInfo) => {
  const s = await seed(request);
  const { context, page } = await open(browser, s, 1440);
  await index(page, s.project);
  const stats = (await workerRead(page, s.project)).parts.stats;
  expect(stats).toMatchObject({ awaiting_review: 2, failed: 1, booked: 1, segment: { assigned: 2, held: 5 },
    held_this_month: { value: 3, from: '2026-10-01', to: '2026-10-20' }, held_last_30d: { value: 4, from: '2026-09-21', to: '2026-10-20' } });
  await expect(tile(page, 'month')).toContainText(`${stats.held_this_month.value}`);
  await expect(tile(page, 'month')).toContainText('1 Oct 2026 – 20 Oct 2026');
  await expect(tile(page, 'last30')).toContainText(`${stats.held_last_30d.value}`);
  await expect(tile(page, 'last30')).toContainText('21 Sep 2026 – 20 Oct 2026');
  await expect(tile(page, 'review')).toContainText(`${stats.awaiting_review}`);
  await expect(tile(page, 'segment')).toContainText(`${stats.segment.assigned} of ${stats.segment.held}`);
  await expect(dataRows(page)).toHaveCount(7);
  // Every value stays in its own column: nothing reaches past the 10px gap into the next one (the shot before
  // this check drew "Needs review" over the Informed links and the fit chip over the consent pill).
  const spill = await page.evaluate(() => [...document.querySelectorAll('[data-testid="cycle-records"] [role="row"] [role="cell"]')].map((c) => {
    const r = c.getBoundingClientRect(); let over = 0;
    for (const k of c.querySelectorAll('*')) over = Math.max(over, k.getBoundingClientRect().right - r.right);
    return { cell: c.innerText.slice(0, 24).replace(/\n/g, ' '), over: Math.round(over) };
  }).filter((x) => x.over >= 10));
  expect(spill, 'a value drawn over the next column').toEqual([]);
  // What each row informed: the theme and both hypotheses link to their records.
  await expect(page.locator('[data-testid="cell-links"] a[href="/validate/problem-discovery/60021"]')).toHaveText('Invoice matching →');
  await expect(page.locator('[data-testid="cell-links"] a[href="/validate/experiments/60031"]')).toHaveText('H1 →');
  await expect(page.locator('[data-testid="cell-links"] a[href="/validate/experiments/60032"]')).toHaveText('H2 →');
  await page.screenshot({ path: testInfo.outputPath('va03-1440-light.png'), fullPage: true });
  await shotParts(page, testInfo, 'va03-1440-light');

  for (const [key, count, filter] of [['needs_review', stats.awaiting_review, 'review:needs_review'], ['booked', stats.booked, 'stage:booked'], ['failed', stats.failed, 'review:failed']]) {
    await expect(chip(page, key)).toContainText(String(count));
    await chip(page, key).click();
    await expect(chip(page, key)).toHaveAttribute('aria-pressed', 'true');
    await expect(dataRows(page)).toHaveCount(count);
    const worker = await workerRead(page, s.project, filter);
    expect(worker.records.total, `${key}: the Worker's total`).toBe(count);
    // Each visible row's first cell, the interviewee.
    const shown = await dataRows(page).evaluateAll((rows) => rows.map((r) => r.querySelector('[role="cell"]')?.innerText ?? ''));
    expect(shown.map((t) => t.trim()).sort(), key).toEqual(worker.records.rows.map((r) => r.interviewee).sort());
  }
  await expect(dataRows(page).first()).toContainText('Failed');
  await expect(dataRows(page).first().getByTestId('records-row-action')).toHaveText('Retry');
  await page.screenshot({ path: testInfo.outputPath('va03-1440-failed.png'), fullPage: true });
  await shotParts(page, testInfo, 'va03-1440-failed');
  await releaseContext(context);
});

test('V3 at 1440 in dark', async ({ browser, request }, testInfo) => {
  const s = await seed(request);
  const { context, page } = await open(browser, s, 1440, { dark: true });
  await index(page, s.project);
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(chip(page, 'needs_review')).toContainText('2');
  await page.screenshot({ path: testInfo.outputPath('va03-1440-dark.png'), fullPage: true });
  await shotParts(page, testInfo, 'va03-1440-dark');
  await releaseContext(context);
});

test('VA03m at 390: the counts, the chips and a failed row whose tap says Retry', async ({ browser, request }, testInfo) => {
  const s = await seed(request);
  const { context, page } = await open(browser, s, 390);
  await index(page, s.project);
  await expect(tile(page, 'review')).toContainText('2');
  const failed = page.locator('button[data-testid="phone-module-row"]', { hasText: 'Sam Made-up' });
  await expect(failed).toContainText('Retry');
  for (const box of await page.getByTestId('research-index-chip').all()) expect((await box.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('va03m-390.png'), fullPage: true });
  await shotParts(page, testInfo, 'va03m-390');
  await releaseContext(context);
});

test('V13: the empty venture counts zeros with their windows; an unreadable table says Unavailable, never 0', async ({ browser, request }, testInfo) => {
  const s = await seed(request);
  const { context, page } = await open(browser, s, 1440);
  await index(page, s.empty);
  const empty = (await workerRead(page, s.empty)).parts.stats;
  expect(empty).toMatchObject({ awaiting_review: 0, failed: 0, booked: 0, segment: { assigned: 0, held: 0 } });
  await expect(tile(page, 'segment')).toContainText('0 of 0');
  await expect(tile(page, 'month')).toContainText('1 Oct 2026 – 20 Oct 2026');
  await page.screenshot({ path: testInfo.outputPath('v13-empty-1440.png'), fullPage: true });
  await shotParts(page, testInfo, 'v13-empty-1440');
  // The Worker's own unreadable shape (validate_research_index_6000: a store it reads failed), on this read only.
  await page.route('**/api/cycles/validate/modules/customer-research?*', async (route) => {
    const body = await (await route.fetch()).json();
    const { stats: _stats, ...parts } = body.parts || {};
    await route.fulfill({ json: { ...body, parts, records: { state: 'unreadable', reason: 'Customer research records could not be read', cols: [], rows: [], total: null, page: 1, page_size: null } } });
  });
  await index(page, s.project);
  await expect(page.getByTestId('research-index')).toHaveAttribute('data-state', 'unreadable');
  await expect(page.getByTestId('research-index')).toContainText('Unavailable');
  await expect(page.getByTestId('research-index-count')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('v13-unavailable-1440.png'), fullPage: true });
  await shotParts(page, testInfo, 'v13-unavailable-1440');
  await releaseContext(context);
});

test('failed transcription → Retry → the row, its chip and the Worker\'s count move together', async ({ browser, request }, testInfo) => {
  const s = await seed(request);
  const { context, page } = await open(browser, s, 1440);
  await index(page, s.project);
  await chip(page, 'failed').click();
  await expect(dataRows(page)).toHaveCount(1);
  const retried = page.waitForResponse((r) => r.url().endsWith(`/api/founder/validate/sessions/${s.failedSession}/process`) && r.request().method() === 'POST');
  await dataRows(page).first().getByTestId('records-row-action').click();
  expect((await retried).status()).toBe(202);
  await expect(dataRows(page)).toHaveCount(0);
  await expect(page.getByTestId('records-empty')).toHaveText('Nothing matches this search.');
  await expect(chip(page, 'failed')).toContainText('0');
  expect((await workerRead(page, s.project)).parts.stats.failed).toBe(0);
  await chip(page, 'all').click();
  const sam = dataRows(page).filter({ hasText: 'Sam Made-up' });
  await expect(sam).toContainText('Processing');
  await expect(sam.getByTestId('records-row-action')).toHaveText('Move stage');
  await page.screenshot({ path: testInfo.outputPath('va03-1440-after-retry.png'), fullPage: true });
  await shotParts(page, testInfo, 'va03-1440-after-retry');
  await releaseContext(context);
});
