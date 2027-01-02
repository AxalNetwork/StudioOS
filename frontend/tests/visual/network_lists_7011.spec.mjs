/** D7011 (#7011, boards WS-01, 02, 03, 06, 07, 09): the Network hub, the Directory, Circles and Jobs in their four
 * states, at 1440, 768 and 390: nothing wider than the screen, 44px targets on a phone, no axe violation, the empty
 * directory's next step before any tool, and the pills by keyboard. `SHOTS_DIR` saves a picture of each state. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#c4b5fd"/><circle cx="300" cy="120" r="80" fill="#6d28d9"/></svg>';
const partner = (n, company, headline) => ({ slug: `p${n}`, name: `Sample Partner ${n}`, company, headline, categories: [], kyb_verified: false, featured: n === 1 });
const LOADED = {
  partners: { partners: [
    partner(1, 'Sample Counsel', 'Legal · company formation'), partner(2, 'Sample Ledger', 'Finance · fractional CFO'), partner(3, null, 'Product design'),
    partner(4, 'Sample Hiring', 'Recruiting · first hires'), partner(5, 'Sample Works', null), partner(6, 'Sample Growth', 'Legal, contracts'),
  ], total: 6 },
  events: { events: [] },
  circles: { circles: [
    { id: 1, name: 'Sample Circle A', type: 'founder', theme: 'First enterprise sale', access: 'public', region: 'Lisbon', tagline: 'Six founders compare notes every other week.', members: 6 },
    { id: 2, name: 'Sample Circle B', type: 'city', theme: null, access: 'private', region: null, tagline: null, members: 0 },
  ] },
  jobs: { jobs: [
    { id: 1, slug: 'r1', title: 'Sample Designer', startup_name: 'Sample Robotics', employment_type: 'full_time', seniority: 'senior', remote: true, location_text: 'Porto' },
    { id: 2, slug: 'r2', title: 'Sample Analyst', startup_name: 'Sample Foods', employment_type: 'contract', seniority: 'mid', remote: false, location_text: 'Montreal' },
  ], total: 2 },
  articles: { items: [1, 2, 3].map((n) => ({ id: n, slug: `a${n}`, title: `Sample essay ${n} on testing demand before building`, sector: 'fintech', author: 'Sample Author', published_at: `2026-10-0${n}T00:00:00Z`, cover_url: n < 3 ? `/api/articles/cover/${n}` : null })) },
  sectors: { sectors: [{ key: 'fintech', label: 'Fintech' }] },
  brief: { applications_open: true, zone: 'America/New_York', cohort: { name: 'December 2026', start_date: '2026-12-01T05:00:00Z', end_date: '2026-12-29T05:00:00Z', close_at: '2026-11-25T04:59:59Z', places: 12 } },
};
const EMPTY = {
  partners: { partners: [], total: 0 }, events: { events: [] }, circles: { circles: [] }, jobs: { jobs: [], total: 0 }, articles: { items: [] }, sectors: { sectors: [] },
  brief: { applications_open: false, zone: 'America/New_York', cohort: null },
};
const READS = [['partners', '/api/public/partners'], ['events', '/api/public/events'], ['circles', '/api/public/circles'], ['jobs', '/api/public/jobs'], ['sectors', '/api/articles/sectors'], ['articles', '/api/articles'], ['brief', '/api/spinout-lab/brief']];

async function visit(page, request, path, state, width) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  await page.route('**/api/articles/cover/*', (r) => r.fulfill({ contentType: 'image/svg+xml', body: SVG }));
  await page.route((url) => READS.some(([, p]) => url.pathname === p), (r) => {
    const url = new URL(r.request().url());
    const key = READS.find(([, p]) => url.pathname === p)[0];
    if (state === 'loading') return undefined;
    if (state === 'unavailable') return r.fulfill({ status: 503, json: { error: 'unreadable', message: 'Sample failure.' } });
    const body = (state === 'empty' ? EMPTY : LOADED)[key];
    if (key === 'partners' && url.searchParams.get('q')) return r.fulfill({ json: { partners: [], total: 0 } });
    return r.fulfill({ json: body });
  });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(path);
  await expect(page.locator('main h1')).toBeVisible();
  const mark = { loaded: '.ax-nl-cards, .ax-nl-rows, .ax-nl-arts', empty: '[data-list-state="empty"]', unavailable: '[data-list-state="unavailable"]', loading: '[data-list-state="loading"]' }[state];
  await expect(page.locator(mark).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
const shot = async (page, name) => { if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true }); };

for (const [name, path] of [['hub', '/resources'], ['directory', '/directory'], ['circles', '/circles'], ['jobs', '/jobs']]) {
  for (const width of name === 'hub' ? [1440, 768, 390] : [1440, 390]) {
    test(`${name} at ${width}: loaded, empty, unavailable and loading fit the screen and pass axe`, async ({ page, request }) => {
      for (const state of ['loaded', 'empty', 'unavailable', 'loading']) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await visit(page, request, path, state, width);
        await shot(page, `${name}-${state}-${width}`);
        const at = `${name} ${state} ${width}`;
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), at).toBeLessThanOrEqual(0);
        if (width === 390) {
          const small = await page.locator('.ax-nl a, .ax-nl button, .ax-nl select, .ax-nl input:not([type="checkbox"])')
            .evaluateAll((els) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.9; }).map((e) => `${e.textContent} ${e.getBoundingClientRect().height}`));
          expect(small, at).toEqual([]);
        }
        const axe = await new AxeBuilder({ page }).include('.ax-nl').analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), at).toEqual([]);
      }
    });
  }
}

test('on an empty directory the first stop after the sub-nav is the next step; no tool is drawn', async ({ page, request }) => {
  await visit(page, request, '/directory', 'empty', 390);
  await page.locator('.ax-subnav-link').last().focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'List your services →' })).toBeFocused();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
});

test('pills are one Tab stop, move by arrow keys and choose by Space; a search with no match keeps the query and clears', async ({ page, request }) => {
  await visit(page, request, '/directory', 'loaded', 1440);
  const all = page.getByRole('button', { name: 'All', exact: true });
  const legal = page.getByRole('button', { name: 'Legal', exact: true });
  await all.focus();
  await page.keyboard.press('ArrowRight');
  await expect(legal).toBeFocused();
  await expect(legal).toHaveCSS('outline-width', '2px');
  await expect(legal).toHaveCSS('border-top-left-radius', '99px');
  await expect(legal).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Space');
  await expect(legal).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ax-nl-card')).toHaveCount(2);
  await page.keyboard.press('Tab');
  const box = page.getByRole('searchbox', { name: 'Search the directory' });
  await expect(box).toBeFocused();
  await box.fill('zzz');
  await page.keyboard.press('Enter');
  await expect(page.getByText('No listing matches “zzz”.')).toBeVisible();
  await expect(box).toHaveValue('zzz');
  await shot(page, 'directory-no-match-1440');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await expect(page.locator('.ax-nl-card')).toHaveCount(6);
});

for (const width of [1440, 390]) {
  test(`a listing opened signed out is Members only at ${width}`, async ({ page, request }) => {
    await prepare(page, request);
    await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
    await page.route('**/api/public/p/p1', (r) => r.fulfill({ json: { name: 'Sample Partner 1', members_only: true } }));
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/partners/p1');
    await expect(page.getByRole('heading', { level: 1, name: 'Sample Partner 1' })).toBeVisible();
    await expect(page.locator('main').getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/login?next=%2Fpartners%2Fp1');
    await expect(page.getByText('No reviews yet.')).toHaveCount(0);
    await shot(page, `profile-members-only-${width}`);
  });
}
