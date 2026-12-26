/**
 * D10636 part 4 (#10636, canvas BWR-01, BWR-05 to BWR-08): Build › This week's plan at 1440 and 390, light and dark: axe, no page
 * wider than the screen, 44px targets on a phone, the keyboard, and a read that fails and is tried again. Every answer is
 * made up here, dated in the week the test runs.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs week_plan_10636.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { weekOf } from '../../src/pages/founder/weekPlanModel.js';

const founder = { id: 10636, uid: 'u-1', name: 'Sample founder', role: 'founder', founder_id: 1, subscription_tier: 'growth', subscription_status: 'active' };
const project = { id: 7, uid: 'p-7', name: 'Sample venture', founder_id: 1, company_id: null, company: null, sector: 'Software' };
const PAT = { kind: 'person', uid: 'u-1', name: 'Sample founder' }, MAX = { kind: 'person', uid: 'u-2', name: 'Sample contributor' }, BOT = { kind: 'agent', uid: 'a-1', name: 'Sample builder agent' };
const { start, end } = weekOf(), before = new Date(Date.parse(start) - 86_400_000 * 3).toISOString().slice(0, 10);
const LONG = 'Ten separate teams have each paid for one full calendar month, read from billing and not from sign-ups, with no refunds among them.';
const m = (uid, title, over = {}) => ({ uid, title, description: null, due_on: '2027-01-31', state: 'open', closed_at: null, owner: PAT, outcome_metric: 'Paid team accounts, target ten', acceptance_condition: LONG, revision: 3, revised_at: '2026-12-02 12:00:00', evidence: [], ...over });
const card = (uid, title, over = {}) => ({ uid, title, state: 'open', close_reason: null, column: 'ready', blocked: false, blockers: [], due: end, scheduled: null, assignee: PAT, drafted_by: null, estimate_points: 3, review_state: null, milestone: { uid: 'm1', title: 'First ten paying team accounts' }, needs_reassignment: false, ...over });
const items = [
  card('t1', 'Team plan checkout', { state: 'closed', close_reason: 'completed', column: 'done', review_state: 'approved', drafted_by: BOT }),
  card('t2', 'Billing webhook that keeps every paid team in step with what billing says', { assignee: MAX, blocked: true, blockers: [{ uid: 't9', title: 'Test billing keys' }], estimate_points: 8 }),
  card('t3', 'Onboarding email for teams', { assignee: BOT, column: 'in_review', milestone: null, estimate_points: null }),
  card('t4', 'Five customer calls', { column: 'in_progress', scheduled: { start: `${start} 09:00:00`, end: `${start} 10:00:00` } }),
  card('t5', 'Pricing page copy', { assignee: { kind: 'none' }, milestone: { uid: 'm2', title: 'Self-serve onboarding' } }),
  card('t6', 'Partner webinar', { state: 'closed', close_reason: 'not_planned', column: 'done' }), card('t7', 'Old release notes', { due: before })];
const row = (who, planned, capacity) => ({ person: who, capacity: { available: true, value: capacity }, unscheduled: [], weeks: [{ week_start: start, items: [], estimate_points: planned, unestimated: 0, over_capacity: planned > capacity }] });
const workload = { weeks: [start], people: [row(MAX, 14, 10), row(PAT, 6, 12)], agents: [] };
const evidence = { can_edit: true, milestones: [m('m1', 'First ten paying team accounts'), m('m2', 'Self-serve onboarding', { owner: MAX, outcome_metric: null })], sources: { releases: { state: 'connected', items: [], more: false }, reviewed_work: { items: [], more: false } } };

async function open(page, { width, theme = 'light', answer = () => null }) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-session'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: founder, consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const at = new URL(route.request().url()).pathname, json = (body) => route.fulfill({ json: body });
    const own = answer(at); if (own) return route.fulfill(own);
    if (at === '/api/auth/me' || at === '/api/me') return json(founder);
    if (at === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (at === '/api/settings/appearance') return json({ theme });
    if (at === '/api/settings') return json({});
    if (at === '/api/projects' || at === '/api/projects/') return json([project]);
    if (at === '/api/projects/7') return json(project);
    if (at === '/api/teams/project/7/work/board') return json({ project: { id: 7, name: project.name }, items, columns: [], count: items.length, viewer: { can_manage: true, user_uid: 'u-1' } });
    if (at === '/api/teams/project/7/work/workload') return json(workload);
    if (at === '/api/teams/project/7/work/milestone-evidence') return json(evidence);
    if (at.startsWith('/api/progress/')) return json({ okrs: [], weeks: [], ever_committed: [], last_four: [], carried: [], week_start: start, history_since: null });
    return route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto('/build/this-week?project_id=7');
}
const AREA = '[data-testid="build-week-plan"]';
async function good(page, phone, area = AREA) {
  const found = await new AxeBuilder({ page }).include(area).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (phone) for (const el of await page.locator(`${area} :is(button, select, a):visible`).all()) expect(Math.round((await el.boundingBox()).height), await el.evaluate((n) => n.outerHTML.slice(0, 160))).toBeGreaterThanOrEqual(44);
}

const release = (tag, day) => ({ ref: tag, detail: { repository: 'sample/venture-app', tag, published_at: `${day}T10:00:00Z`, url: `https://example.test/${tag}`, prerelease: false } });
for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const phone = width === 390;
  test(`the week's plan at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, { width, theme });
    const area = page.locator(AREA);
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
    await expect(area.getByTestId('week-milestone')).toContainText('First ten paying team accounts');
    await expect(area.getByTestId('week-warning')).toContainText('Over-allocated: Sample contributor has 14 points planned against 10.');
    await expect(area.getByTestId('week-warning')).toContainText('waits on “Test billing keys”');
    await expect(area.getByRole('table')).toHaveCount(phone ? 0 : 1);
    await expect(area.getByTestId('week-actuals')).toContainText('Planned 6 · done 1 · in review 1 · blocked 1 · unfinished 2 · stopped 1');
    await expect(area.getByTestId('week-earlier')).toContainText('Old release notes');
    // On a desktop the whole table is in view: nothing is cut at its right edge.
    if (!phone) expect(await area.locator('.fb-wp-wrap').evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    // No cell's words run into the next column.
    expect(await area.locator('td, th').evaluateAll((cells) => cells.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent))).toEqual([]);
    // A status never breaks inside a word: its chip is as wide as its longest one.
    expect(await area.locator('.fb-wp-tag').evaluateAll((tags) => tags.filter((t) => t.scrollWidth > t.clientWidth || t.getBoundingClientRect().right > t.parentElement.getBoundingClientRect().right + 1).map((t) => t.textContent))).toEqual([]);
    await good(page, phone); await page.setViewportSize({ width, height: phone ? 3400 : 2000 }); await area.screenshot({ path: test.info().outputPath(`week-${width}-${theme}.png`) }); await page.setViewportSize({ width, height: 900 });
    // The keyboard: pick another milestone, reach an item, and hear why it cannot move.
    const pick = area.getByLabel('Plan against', { exact: true }); await pick.focus(); await pick.selectOption('m2');
    await expect(area.getByRole('heading', { name: 'Self-serve onboarding' })).toBeVisible(); await expect(pick).toBeFocused();
    await expect(area.getByTestId('week-plan')).toContainText('Serves the milestone');
    const move = area.getByRole('button', { name: /^Move to next week.*Five customer calls$/ }); await move.focus();
    await expect(move).toBeFocused(); await expect(move).toHaveAttribute('aria-disabled', 'true'); await expect(move).toHaveAccessibleDescription(/how often an item has moved is not recorded/);
    await expect(area.getByRole('link', { name: 'Five customer calls' })).toHaveAttribute('href', '/projects/7/work?item=t4');
  });

  test(`a plan that could not be read at ${width}px in ${theme}`, async ({ page }) => {
    let bad = true;
    await open(page, { width, theme, answer: (at) => (bad && at.endsWith('/work/board') ? { status: 500, json: { error: 'server_error' } } : null) });
    const plan = page.getByTestId('week-plan');
    await expect(plan).toContainText('not a sign that nothing is planned');
    await expect(page.getByTestId('week-milestone')).toContainText('First ten paying team accounts'); await expect(page.getByTestId('week-actuals')).toHaveCount(0);
    await good(page, phone);
    bad = false; await plan.getByRole('button', { name: 'Retry' }).press('Enter');
    await expect(plan).toContainText('Five customer calls');
  });

  test(`the technology review at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, { width, theme, answer: (at) => (at.endsWith('/milestone-evidence') ? { json: { ...evidence, sources: { ...evidence.sources, releases: { state: 'connected', items: [release('v1.4.0', start), release('v1.3.0', before)], more: false } } } } : null) });
    const opener = page.getByRole('button', { name: 'Technology review' }); await opener.focus(); await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Technology review' });
    await expect(sheet.getByTestId('review-releases')).toContainText('1 release'); await expect(sheet.getByRole('link', { name: 'Release v1.4.0' })).toHaveAttribute('href', 'https://example.test/v1.4.0');
    await expect(sheet).toContainText('No build results are kept for a venture yet.');
    // Tab stays in the sheet, and Escape gives focus back to the button that opened it.
    for (let i = 0; i < 6; i += 1) { await page.keyboard.press('Tab'); expect(await sheet.evaluate((n) => n.contains(document.activeElement) || !!document.activeElement.closest('[data-sheet-keep]'))).toBe(true); }
    await good(page, phone, '[data-testid="technology-review"]'); await page.screenshot({ path: test.info().outputPath(`review-${width}-${theme}.png`) });
    await page.keyboard.press('Escape'); await expect(sheet).toHaveCount(0); await expect(opener).toBeFocused();
  });
}
