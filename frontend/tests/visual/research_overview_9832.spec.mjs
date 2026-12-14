/**
 * D9832 (#9832) — the advisor and partner Research Overview (RS-23 to RS-28)
 * in the built SPA at 1440 and 390, light and dark, with every `/api/` read
 * answered here by synthetic data (bracketed sample names). Nothing reaches a
 * network and nothing is written. Screenshots only when
 * `RESEARCH_OVERVIEW_EVIDENCE_DIR` is set; no baseline is committed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const observed = '2026-12-14T10:00:00Z';
const users = {
  advisor: { id: 98321, advisor_id: 98321, email: 'advisor@example.test', name: 'Synthetic Advisor', role: 'advisor', is_active: true, kyc_status: 'approved' },
  partner: { id: 98322, partner_id: 98322, email: 'partner@example.test', name: 'Synthetic Partner', role: 'partner', is_active: true, kyc_status: 'approved' },
};
const evidence = process.env.RESEARCH_OVERVIEW_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

const GRANTS = { items: [
  { grant_uid: 'g-1', project_uid: 'p-tern', project_name: '[Tern Freight]', scope_project: true, scope_data_room: false, scope_sessions: false, expires_at: null, created_at: '2026-11-18 10:00:00' },
  { grant_uid: 'g-2', project_uid: 'p-atlas', project_name: '[Atlas Orchard]', scope_project: true, scope_data_room: true, scope_sessions: true, expires_at: '2027-01-12T00:00:00Z', created_at: '2026-10-03 09:00:00' },
] };
const DOCS = { items: [
  { uid: 'd-1', title: '[Nordic cold-chain energy costs].pdf', kind: 'document', source: 'own', index_state: 'indexed', in_ask: true, created_at: '2026-11-25 08:00:00' },
  { uid: 'd-2', title: '[Pitch deck].pdf', kind: 'document', source: 'client', source_label: 'From [Tern Freight]', index_state: 'indexed', in_ask: false, read_only: true, created_at: '2026-11-17 08:00:00' },
], answerable: 1, not_answerable: 1, indexed: 2, not_indexed: 0, from_clients: 1, pending: 0, from_rooms: 0 };

async function install(page, role, { theme = 'light', grantsFail = 0, countsFail = 0 } = {}) {
  const reads = { grants: 0, counts: 0, documents: 0, writes: [] };
  const user = users[role];
  await page.clock.setFixedTime(new Date(observed));
  await page.addInitScript(({ user, theme, consent, role }) => {
    localStorage.setItem('token', 'synthetic-research-overview');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', role);
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
  }, { user, theme, consent: CONSENT_VERSION, role });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (request.method() !== 'GET') { reads.writes.push(`${request.method()} ${path}`); return send({ error: 'not in this spec' }, 405); }
    if (path === '/api/auth/me' || path === '/api/me') return send(user);
    if (path === '/api/settings/appearance') return send({ theme });
    if (path === '/api/onboarding/progress') return send({ completed_at: observed });
    if (path === '/api/advisor-grants/shared/list') {
      reads.grants += 1;
      return reads.grants <= grantsFail ? send({ detail: 'Synthetic unreadable' }, 500) : send(GRANTS);
    }
    if (path === '/api/research/brief-notes/open-counts') {
      reads.counts += 1;
      return reads.counts <= countsFail
        ? send({ error: 'brief_note_counts_unavailable', message: 'Open items could not be read just now. Nothing was counted; try again shortly.' }, 503)
        : send({ clients: [{ project: 'p-tern', open: 2 }, { project: 'p-atlas', open: 0 }], total: 2 });
    }
    if (path === '/api/research/ask/sessions') {
      const scope = searchParams.get('scope');
      if (scope === 'saved') return send({ scope, items: [{ uid: 'a-3', question: 'What churn did [retainer survey] show?', reason: 'answered', created_at: '2026-11-24 09:00:00', citations: [] }], totals: { saved: 7 } });
      return send({ scope, session: null, items: [{ uid: 'a-9', question: role === 'partner' ? 'What do [Nordic 3PLs] pay per pallet?' : 'Which [cold-chain operators] publish energy costs?', reason: role === 'partner' ? 'no_source' : 'answered', created_at: '2026-11-26 17:12:00', citations: [] }], totals: { asked: 1, saved: 0 } });
    }
    if (path === '/api/research/documents') { reads.documents += 1; return send(role === 'partner' ? { ...DOCS, items: [DOCS.items[0]], answerable: 1, not_answerable: 0, from_clients: 0 } : DOCS); }
    if (path === '/api/research/market-readings/summary') return send({ summary: { readings: 5 } });
    if (path === '/api/research/market-readings') return send({ items: [
      { uid: 'r-1', offering_uid: 'o-1', metric: '[Board-readiness review]', range_low_cents: 450000, range_high_cents: 700000, comparable_count: 9, ran_at: '2026-11-20' },
      { uid: null, offering_uid: 'o-2', metric: '[Pricing teardown]', range_low_cents: null, range_high_cents: null, comparable_count: null, ran_at: null },
    ] });
    if (path === '/api/competitors') return send({ analyses: [{ id: 7, title: '[Orchard robotics landscape]', status: 'complete', updated_at: '2026-11-26', subject_uid: 's-1', subject_name: '[Verdant Rows]', subject_state: 'ok' }], subject_names: 'ok' });
    return send({ error: 'unavailable' }, 503);
  });
  return reads;
}

async function capture(page, name) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true });
}

for (const role of ['advisor', 'partner']) {
  for (const width of [1440, 390]) {
    for (const theme of ['light', 'dark']) {
      test(`${role} ${width} ${theme}: the Overview, its primary and one Ask`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
        const reads = await install(page, role, { theme });
        await page.goto('/research');
        const overview = page.getByTestId('research-overview-9832');
        await expect(overview).toBeVisible();
        await expect(overview.getByTestId('overview-library-counts')).toContainText('1 answerable in Ask');
        if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
        else await expect(page.locator('html')).not.toHaveClass(/dark/);
        const add = page.getByTestId('research-add-document');
        await expect(add).toBeVisible();
        await expect(add).toHaveAttribute('href', '/research/library?upload=1');
        if (role === 'advisor') {
          await expect(overview.getByTestId('overview-client-row')).toHaveCount(2);
          await expect(overview.getByTestId('overview-open-items-total')).toHaveText('2');
          await expect(overview.getByTestId('overview-card-companies')).toBeVisible();
        } else {
          await expect(overview.getByTestId('overview-clients-partner')).toBeVisible();
          await expect(overview.getByTestId('overview-card-companies')).toHaveCount(0);
          await expect(overview.getByTestId('overview-continue-outcome')).toHaveText(/No passage to cite/);
          expect(reads.grants).toBe(0);
          expect(reads.counts).toBe(0);
        }
        await expect(page.getByRole('button', { name: /^Ask Eadwyn/ })).toHaveCount(1);
        await capture(page, `overview-${role}-${width}-${theme}`);
        expect(reads.writes).toEqual([]);
      });
    }
  }
}

test('advisor 1440: the client list fails alone, and Retry keeps the loaded cards', async ({ page }) => {
  const reads = await install(page, 'advisor', { grantsFail: 1 });
  await page.goto('/research');
  const clients = page.getByTestId('overview-card-clients');
  await expect(clients).toContainText('This is not a sign that no client opened their record.');
  await expect(page.getByTestId('overview-library-counts')).toContainText('1 answerable');
  expect(reads.counts).toBe(0);
  await capture(page, 'overview-advisor-1440-light-clients-unreadable');
  await clients.getByRole('button', { name: /Retry/ }).click();
  await expect(clients.getByTestId('overview-client-row')).toHaveCount(2);
  expect(reads.documents).toBe(1);
});

test('advisor 1440: a 503 count stays Unavailable beside the grants, never 0', async ({ page }) => {
  await install(page, 'advisor', { countsFail: 1 });
  await page.goto('/research');
  const items = page.getByTestId('overview-open-items');
  await expect(items).toContainText('Open items could not be counted');
  await expect(page.getByTestId('overview-client-row')).toHaveCount(2);
  await expect(page.getByTestId('overview-open-items-total')).toHaveCount(0);
  await capture(page, 'overview-advisor-1440-light-count-unavailable');
  await items.getByRole('button', { name: /Retry/ }).click();
  await expect(page.getByTestId('overview-open-items-total')).toHaveText('2');
});

for (const role of ['advisor', 'partner']) {
  test(`${role} 390: one 48px Ask opens the sheet, focuses the composer, closes on Escape, and writes nothing`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const reads = await install(page, role);
    await page.goto('/research');
    await expect(page.getByTestId('research-overview-9832')).toBeVisible();
    const ask = page.getByRole('button', { name: /^Ask Eadwyn/ });
    await expect(ask).toHaveCount(1);
    const box = await ask.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(48);
    await ask.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('textarea')).toBeFocused();
    await capture(page, `overview-${role}-390-ask-sheet`);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(reads.writes).toEqual([]);
  });
}

test('advisor: each destination opens its zone in the named state', async ({ page }) => {
  await install(page, 'advisor');
  await page.goto('/research');
  await page.getByTestId('overview-saved-link').click();
  await expect(page).toHaveURL(/\/research\/ask\?view=saved$/);
  await expect(page.getByTestId('ask-tab-saved')).toHaveAttribute('aria-selected', 'true');
  await page.goto('/research');
  await page.getByTestId('overview-continue-link').click();
  await expect(page).toHaveURL(/\/research\/ask\?view=all$/);
  await page.goto('/research');
  await page.getByTestId('overview-client-draft').click();
  await expect(page).toHaveURL(/\/research\/client-prep\?project=p-tern$/);
  await page.goto('/research');
  await page.getByTestId('research-add-document').click();
  await expect(page).toHaveURL(/\/research\/library\?upload=1$/);
  await expect(page.locator('input[type=file]').first()).toBeFocused();
});
