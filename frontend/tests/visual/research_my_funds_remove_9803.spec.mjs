/**
 * D9803 (#9803) — Remove from My funds in a real browser, from the list and
 * the dossier, at 1440 and 390, light and dark (canvas D7033-p3, FND-S20 to
 * FND-S25). Each test names the board state it holds. The bar is keyboard
 * focus: the confirm opens with Cancel focused, Tab stays inside it, Escape
 * returns focus to the ⋯ that opened it, and after a remove focus lands on the
 * next row's fund link, or the list heading when none is left.
 *
 * Every `/api/` read is answered here with sample content (bracketed funds);
 * nothing reaches the Worker's data and nothing leaves 127.0.0.1. The
 * remove's answer (200, 404, 500) is set per test.
 *
 * Screenshots are written only when `D9803_SHOTS` names a folder; they are not
 * baselines and are never committed (frontend/tests/visual/README.md).
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-11-29T12:00:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.D9803_SHOTS || '';

const FUND_A = {
  uid: 'f_A1Q7', name: '[Fund A I]', catalogue_uid: 'fund-a-i', identity: 'linked', status: 'passed', pass_reason: null,
  thesis: '[Series B and later, climate hardware.]', note: '[Met at the October dinner.]',
  stage_fit: 'wrong', path: 'warm', cheque_min_cents: 200000000, cheque_max_cents: 800000000,
  source_url: '[fund-a.example/thesis]', intended_allocation_cents: null, updated_at: '2026-08-14T09:00:00Z',
};
const FUND_B = {
  uid: 'f_B2R4', name: '[Fund B II]', catalogue_uid: null, identity: 'own', status: 'passed', pass_reason: '[Strategic terms.]',
  thesis: null, note: '[Corporate fund.]', stage_fit: null, path: null, cheque_min_cents: null, cheque_max_cents: null,
  source_url: null, intended_allocation_cents: null, updated_at: '2026-07-02T09:00:00Z',
};
const FUND_C = {
  uid: 'f_C3S5', name: '[Fund C III]', catalogue_uid: null, identity: 'own', status: 'researching', pass_reason: null,
  thesis: '[Seed, fintech.]', note: null, stage_fit: 'right', path: 'cold', cheque_min_cents: 50000000, cheque_max_cents: null,
  source_url: null, intended_allocation_cents: null, updated_at: '2026-11-20T09:00:00Z',
};
const REPORTS = { f_A1Q7: [{ uid: 'r1', period: '[2026 Q1]' }, { uid: 'r2', period: '[2026 Q2]' }], f_B2R4: [], f_C3S5: [] };

/**
 * Answers every `/api/` request. `rows` is the live list, so a successful
 * remove takes the row out and the re-read shows the Worker's new counts.
 * `del(uid)` gives the remove's status; `reports(uid)` may return 500.
 */
async function install(page, { rows, del = () => 200, reports = () => 200, log = [], theme = 'light' }) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, ADMIN);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const x = new URL(req.url());
    const path = x.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(ADMIN);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/research/funds/sheet/status') return json({ spreadsheet_id: null });
    const rep = /^\/api\/research\/funds\/([^/]+)\/reports$/.exec(path);
    if (rep) {
      const s = reports(rep[1]);
      return s === 200 ? json({ items: REPORTS[rep[1]] || [] }) : json({ detail: 'Unavailable' }, s);
    }
    const one = /^\/api\/research\/funds\/([^/]+)$/.exec(path);
    if (one) {
      const uid = decodeURIComponent(one[1]);
      if (req.method() === 'DELETE') {
        log.push(`DELETE ${uid}`);
        const s = del(uid);
        if (s === 200) { const i = rows.findIndex((r) => r.uid === uid); if (i >= 0) rows.splice(i, 1); return json({ ok: true }); }
        return json(s === 404 ? { detail: 'Not found' } : { detail: 'Unavailable' }, s);
      }
      const row = rows.find((r) => r.uid === uid);
      return row ? json(row) : json({ detail: 'Not found' }, 404);
    }
    if (path === '/api/research/funds') {
      const passed = rows.filter((r) => r.status === 'passed');
      const items = x.searchParams.get('filter') === 'passed' ? passed : rows;
      return json({
        items, total: items.length, limit: 50, offset: 0, counts_scope: 'all_saved',
        saved_count: rows.length, passed_count: passed.length,
        right_stage_count: rows.filter((r) => r.stage_fit === 'right').length,
        warm_path_count: rows.filter((r) => r.path === 'warm').length, legacy_count: 0,
      });
    }
    if (req.method() !== 'GET') return json({ ok: true });
    return json({ items: [], total: 0 });
  });
}

async function open(page, request, path, { viewport = DESK, dark = false, ...opts }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await install(page, { ...opts, theme });
  await page.goto(path);
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

const focusedTestId = (page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') || document.activeElement?.textContent?.trim() || '');

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;

    test(`FND-S20/S21 ${tag}: ⋯ → Remove opens the confirm with Cancel focused; Escape returns to ⋯`, async ({ page, request }) => {
      const rows = [FUND_C, FUND_A, FUND_B].map((r) => ({ ...r }));
      await open(page, request, '/research/funds', { viewport, dark, rows });
      await expect(page.getByTestId('fund-removal-proposal')).toBeVisible();
      await shot(page, `FNDS20-${tag}`);
      const more = page.getByTestId('fund-row-more').nth(1);
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('End');
      await expect(page.getByTestId('fund-remove-item')).toBeFocused();
      await page.keyboard.press('Enter');
      const dlg = page.getByTestId('fund-remove-confirm');
      await expect(dlg).toBeVisible();
      await expect(page.getByTestId('fund-remove-cancel')).toBeFocused();
      await expect(dlg).toContainText('Remove [Fund A I] from My funds?');
      await expect(page.getByTestId('fund-goes-reports')).toHaveAttribute('data-kind', 'some');
      await expect(dlg).toContainText('[2026 Q2]');
      await expect(dlg).toContainText('stays in the Funds directory');
      await shot(page, `${viewport === PHONE ? 'FNDS24A' : 'FNDS21'}-${tag}`);
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="fund-remove-confirm"]')))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(dlg).toBeHidden();
      await expect(more).toBeFocused();
    });

    test(`FND-S22/S23 ${tag}: a confirmed remove re-reads the counts and moves focus to the next row`, async ({ page, request }) => {
      const rows = [FUND_C, FUND_A, FUND_B].map((r) => ({ ...r }));
      const log = [];
      await open(page, request, '/research/funds', { viewport, dark, rows, log });
      await page.getByTestId('fund-row-more').nth(1).click();
      await page.getByTestId('fund-remove-item').click();
      await page.getByTestId('fund-remove-submit').click();
      await expect(page.getByTestId('fund-removed-toast')).toContainText('[Fund A I] removed from My funds.');
      await expect(page.locator('[data-fund-link]')).toHaveCount(2);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('[Fund B II]');
      expect(log).toEqual(['DELETE f_A1Q7']);
      await shot(page, `${viewport === PHONE ? 'FNDS24C' : 'FNDS22'}-${tag}`);
    });

    test(`FND-S25B ${tag}: a failed remove keeps the row, says nothing changed and focuses Try again`, async ({ page, request }) => {
      const rows = [FUND_C, FUND_A, FUND_B].map((r) => ({ ...r }));
      let calls = 0;
      const log = [];
      await open(page, request, '/research/funds', { viewport, dark, rows, log, del: () => (calls++ === 0 ? 500 : 200) });
      await page.getByTestId('fund-row-more').nth(1).click();
      await page.getByTestId('fund-remove-item').click();
      await page.getByTestId('fund-remove-submit').click();
      await expect(page.getByTestId('fund-remove-failed')).toContainText('[Fund A I] was not removed. It is still on your list.');
      await expect(page.getByTestId('fund-remove-submit')).toBeFocused();
      await shot(page, `FNDS25B-${tag}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('fund-removed-toast')).toBeVisible();
      expect(log).toEqual(['DELETE f_A1Q7', 'DELETE f_A1Q7']);
    });

    test(`FND-S23 gone ${tag}: an entry already removed elsewhere reads as gone, and Back returns to the list`, async ({ page, request }) => {
      const rows = [FUND_C, FUND_A, FUND_B].map((r) => ({ ...r }));
      await open(page, request, '/research/funds', { viewport, dark, rows, del: () => 404, reports: () => 500 });
      await page.getByTestId('fund-row-more').nth(1).click();
      await page.getByTestId('fund-remove-item').click();
      await expect(page.getByTestId('fund-goes-reports')).toHaveAttribute('data-kind', 'unreadable');
      await expect(page.getByTestId('fund-remove-submit')).toBeEnabled();
      await page.getByTestId('fund-remove-submit').click();
      await expect(page.getByTestId('fund-remove-confirm')).toContainText('This fund is not on your list any more.');
      await expect(page.getByTestId('fund-remove-back')).toBeFocused();
      await shot(page, `FNDS23-gone-${tag}`);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('fund-remove-confirm')).toBeHidden();
    });

    test(`FND-S25 ${tag}: the dossier asks about the unsaved note first, then confirms and returns to My funds`, async ({ page, request }) => {
      const rows = [FUND_C, FUND_A, FUND_B].map((r) => ({ ...r }));
      const log = [];
      await open(page, request, '/research/funds/f_A1Q7', { viewport, dark, rows, log });
      const note = page.locator('textarea').first();
      await expect(note).toBeVisible();
      await note.fill('[An unsaved line.]');
      await page.getByTestId('fund-dossier-more').click();
      await page.getByTestId('fund-remove-item').click();
      await expect(page.getByTestId('fund-remove-unsaved')).toBeVisible();
      await expect.poll(() => focusedTestId(page)).toBe('Keep editing');
      await shot(page, `FNDS25-guard-${tag}`);
      await page.getByTestId('fund-remove-anyway').click();
      await expect(page.getByTestId('fund-remove-cancel')).toBeFocused();
      await shot(page, `${viewport === PHONE ? 'FNDS24B' : 'FNDS25'}-${tag}`);
      await page.getByTestId('fund-remove-submit').click();
      await expect(page).toHaveURL(/\/research\/funds$/);
      await expect(page.getByTestId('fund-removed-toast')).toContainText('[Fund A I] removed from My funds.');
      expect(log).toEqual(['DELETE f_A1Q7']);
    });
  }
}

test('FND-S20 empty: the last entry removed leaves the empty list and focus on its heading', async ({ page, request }) => {
  const rows = [{ ...FUND_C }];
  await open(page, request, '/research/funds', { rows });
  await page.getByTestId('fund-row-more').first().click();
  await page.getByTestId('fund-remove-item').click();
  await expect(page.getByTestId('fund-goes-reports')).toHaveAttribute('data-kind', 'none');
  await page.getByTestId('fund-remove-submit').click();
  await expect(page.locator('[data-fund-link]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toMatch(/^H[23]$/);
  await shot(page, 'FNDS20-empty-1440-light');
});
