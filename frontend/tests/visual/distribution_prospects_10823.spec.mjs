/** #10823 (D10823): Distribution Prospects in the built SPA at 1440, 768 and 390, light and dark: seven columns, the sequence, the sheet, empty, unreadable. Synthetic people. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const STATUSES = ['new', 'invited', 'contacted', 'replied', 'qualified', 'active', 'passed'];
const card = (uid, status, over = {}) => ({ uid, name: `Prospect ${uid.toUpperCase()}`, company: 'Synthetic Freight', title: null, source: 'import', status, utm: { utm_campaign: 'ops-leads' }, due_date: null, replied_at: null, step_sent: null, ...over });
const CARDS = [card('a', 'new'), card('b', 'invited', { source: 'website', utm: null }), card('c', 'contacted', { step_sent: { step: 1, at: '2026-12-07T10:00:00Z' } }),
  card('f', 'replied', { replied_at: '2026-12-09 10:00:00', step_sent: { step: 1, at: '2026-12-07T10:00:00Z' } }), card('g', 'qualified'), card('h', 'active', { company: 'Synthetic International Forwarding Association' }), card('i', 'passed')];
const pipeline = (cards) => ({ available: true, total: cards.length, columns: STATUSES.map((status) => { const own = cards.filter((c) => c.status === status); return { status, count: own.length, cards: own, more: 0, next_cursor: null }; }) });
const DETAIL = { ...CARDS[3], email: 'prospect-f@example.test', country: null, created_at: '2026-12-01 09:00:00', steps_sent: [{ step: 1, at: '2026-12-07T10:00:00Z' }], tasks: [],
  replies: [{ direction: 'inbound', created_at: '2026-12-09 10:00:00' }], consents: [{ channel: 'email', basis: 'opted_in', proof: 'Form', recorded_at: '2026-10-03' }], sequences: [{ uid: 's', name: 'Ops leads outreach', state: 'stopped_replied', reason: null, step: 2 }] };
const STEP = { subject: 'Late shipments', body: 'You said a late shipment costs a day a week.', recording_seconds: null, updated_at: '2026-12-01 09:00:00' };
const SEQUENCE = { sequence: { uid: 's', name: 'Ops leads outreach', state: 'active' }, steps: [{ ...STEP, position: 1, channel: 'email', wait_days: 0 }, { ...STEP, position: 2, channel: 'email', wait_days: 3 }], enrolments: [], counts: { enrolled: 2 }, quiet_hours: { quiet_from: '20:00', quiet_to: '08:00' }, suppressions: 12 };

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Prospects state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let list = { json: pipeline(CARDS) }, detail = { json: DETAIL };
    await page.route('**/api/grow/prospects**', (route) => {
      const path = new URL(route.request().url()).pathname.split('/grow/prospects')[1];
      if (path.startsWith('/settings')) return route.fulfill({ json: { settings: { quiet_from: '20:00', quiet_to: '08:00' } } });
      if (path.startsWith('/suppressions')) return route.fulfill({ json: { count: 12, entries: [] } });
      return route.fulfill(path.length > 1 ? detail : list);
    });
    await page.route('**/api/grow/sequences**', (route) => {
      const path = new URL(route.request().url()).pathname.split('/grow/sequences')[1];
      if (path.startsWith('/due')) return route.fulfill({ json: { rows: [], due: 0, quiet_hours: null } });
      return route.fulfill({ json: path.length > 1 ? SEQUENCE : { sequences: [SEQUENCE.sequence] } });
    });
    await page.setViewportSize({ width, height: 1000 });
    const open = async () => {
      await page.goto(`/grow/distribution/prospects?project_id=${m.oneClick.projectId}`);
      await expect(page.getByTestId('sequence-builder')).toBeVisible({ timeout: 20_000 });
      if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    };
    const check = async (name, scope = '.ds-body') => {
      await page.waitForTimeout(250);
      const { violations } = await new AxeBuilder({ page }).include(scope).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    await open();
    const columns = page.getByTestId('prospect-pipeline-columns');
    await expect(columns).toContainText('Step 1 sent 7 Dec');
    await expect(columns).toContainText('Replied 9 Dec');
    await expect(columns).not.toContainText('Title');
    const tops = await columns.locator(':scope > section').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size, 'seven side by side at 1440, one above the other on a phone').toBe(width === 1440 ? 1 : width === 768 ? 4 : 7);
    const [grid, sequence] = [await columns.boundingBox(), await page.getByTestId('sequence-builder').boundingBox()];
    expect(sequence.y).toBeGreaterThan(grid.y + grid.height);
    const clipped = await columns.getByTestId('prospect-card').evaluateAll((cards) => cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length);
    expect(clipped, 'no card is wider than its column').toBe(0);
    await check('pipeline');
    await columns.getByRole('button', { name: /Prospect F/ }).click();
    const sheet = page.getByTestId('prospect-sheet');
    await expect(sheet.getByTestId('prospect-sequence')).toContainText('Paused at step 2 · they replied');
    await expect(sheet.getByRole('link', { name: 'Book a demo' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Move to Qualified' })).toBeVisible();
    await check('sheet', '[data-testid="prospect-sheet"]');
    detail = { json: { ...DETAIL, sequences: null } };
    await open();
    await page.getByRole('button', { name: /Prospect F/ }).click();
    await expect(sheet.getByTestId('prospect-sequence')).toContainText('Unreadable');
    list = { json: pipeline([]) };
    await open();
    await expect(page.getByText('No prospects yet.')).toBeVisible();
    await check('empty');
    list = { status: 503, json: { detail: 'synthetic' } };
    await open();
    await expect(page.getByTestId('distribution-prospects')).toContainText('The pipeline could not be read.');
    await check('unreadable');
  });
}
