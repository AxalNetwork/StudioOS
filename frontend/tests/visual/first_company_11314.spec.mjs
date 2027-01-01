/**
 * D11314 (#11314): in a browser with no saved company, a page waits for the first memberships answer, then mounts
 * once with that company. It used to mount with no company and again when the answer came, which lost typed text and
 * asked every read twice, first for all the member's companies together.
 *
 * Every answer is invented here. Every person and company is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs first_company_11314.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const NOW = '2026-11-18T12:00:00Z';
const STAMP = '2026-11-10 09:00:00';
const USER = { id: 11314, name: 'Synthetic Advisor', email: 'advisor@example.test', role: 'advisor', roles: ['advisor'], licences: ['advisor'], is_super_admin: 0, kyc_status: 'approved' };
const PROFILE = {
  id: 31, uid: 'adv-11314', user_id: 11314, display_name: 'Synthetic Advisor', email: 'advisor@example.test', bio: 'Helps seed founders.',
  expertise: ['Pricing'], sectors: ['SaaS'], linkedin_url: null, hourly_rate_usd: null, is_active: true, created_at: STAMP, updated_at: STAMP,
  headline: 'Go-to-market for seed SaaS', stages: ['seed'], languages: ['English'], country: 'GB', timezone: 'Europe/London', availability_note: null, headshot_url: null,
};
const company = (id, name) => ({ id, uid: `co-${id}`, company_name: name, created_at: STAMP, archived_at: null, my_role: 'admin', is_primary_admin: true, cycles_active: 0, last_opened: null });
const ONE = company(41, 'Example Ventures');
const TWO = company(42, 'Second Example');
const PAGE = '[data-app-main]';
const WAIT = '[data-testid="page-waits-for-company"]';

/** Signs the advisor in and opens a page. The memberships read waits until `answer(…)` is called. */
async function open(page, baseURL, { saved = null, path = '/expertise' } = {}) {
  let answer;
  const membership = new Promise((resolve) => { answer = resolve; });
  const reads = [];
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, consentVersion, savedId }) => {
    localStorage.setItem('token', 'synthetic-shell-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'advisor');
    if (savedId) localStorage.setItem('active_company_id', String(savedId));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: USER, consentVersion: CONSENT_VERSION, savedId: saved });
  // Every page area that ever held a page rather than the wait: a second one is a second mount, however quick.
  await page.addInitScript(({ area, wait }) => {
    const seen = new Set();
    window.__pageAreas = () => seen.size;
    new MutationObserver(() => {
      const el = document.querySelector(area);
      if (el && !el.querySelector(wait)) seen.add(el);
    }).observe(document, { childList: true, subtree: true });
  }, { area: PAGE, wait: WAIT });
  await page.route((u) => u.origin !== new URL(baseURL).origin, (route) => route.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (p === '/api/auth/me' || p === '/api/me') return route.fulfill({ json: USER });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'advisor', completed_at: NOW } });
    if (p === '/api/company/memberships') return route.fulfill(await membership);
    if (p === '/api/advisors/me') { reads.push(req.headers()['x-company-id'] || null); return route.fulfill({ json: PROFILE }); }
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto(path);
  return { reads, answer: (rows, status = 200) => answer({ status, json: rows }) };
}
/** Marks the page area's own node, so a page mounted again shows as a node without the mark. */
const mark = (page) => page.locator(PAGE).evaluate((el) => { el.dataset.mark = 'first'; });
const heading = (page) => page.locator(`${PAGE} h1`).first();

for (const width of [1440, 390]) {
  test(`with no saved company the page waits and mounts once, at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    const s = await open(page, baseURL);
    await expect(page.locator(WAIT)).toBeVisible();
    await expect(page.locator(WAIT)).toHaveAttribute('role', 'status');
    await expect(heading(page)).toHaveCount(0);
    expect(s.reads, 'no page asks for rows before the company is known').toEqual([]);
    s.answer([ONE, TWO]);
    await expect(heading(page)).toBeVisible();
    await expect(page.locator(WAIT)).toHaveCount(0);
    await expect(page.getByTestId('switcher-trigger')).toContainText('Example Ventures');
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => window.__pageAreas()), 'the page mounts once').toBe(1);
    expect(s.reads, 'one mount asks once, naming the company').toEqual(['41']);
  });
}

test('a saved company shows its page at once, and the answer does not mount it again', async ({ page, baseURL }) => {
  const s = await open(page, baseURL, { saved: 42 });
  await expect(heading(page)).toBeVisible();
  await expect(page.locator(WAIT)).toHaveCount(0);
  await mark(page);
  s.answer([ONE, TWO]);
  await expect(page.getByTestId('switcher-trigger')).toContainText('Second Example');
  await expect(page.locator(PAGE)).toHaveAttribute('data-mark', 'first');
});

test('switching to another company still mounts the page again', async ({ page, baseURL }) => {
  const s = await open(page, baseURL);
  s.answer([ONE, TWO]);
  await expect(heading(page)).toBeVisible();
  await mark(page);
  await page.getByTestId('switcher-trigger').click();
  await page.getByRole('button', { name: /Second Example/ }).click();
  await expect(page.getByTestId('switcher-trigger')).toContainText('Second Example');
  await expect(page.locator(PAGE)).not.toHaveAttribute('data-mark', 'first');
  await expect(heading(page)).toBeVisible();
});

for (const [what, rows, status, label] of [['no company', [], 200, 'No company'], ['a failed read', { error: 'unavailable' }, 500, 'Unavailable']]) {
  test(`${what} opens the page too`, async ({ page, baseURL }) => {
    const s = await open(page, baseURL);
    await expect(page.locator(WAIT)).toBeVisible();
    s.answer(rows, status);
    await expect(heading(page)).toBeVisible();
    await expect(page.locator(WAIT)).toHaveCount(0);
    await expect(page.getByTestId('switcher-trigger')).toContainText(label);
  });
}
