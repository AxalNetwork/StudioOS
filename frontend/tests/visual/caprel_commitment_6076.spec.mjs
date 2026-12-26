/** #6076 (CRL6): a move to Committed records the commitment, at desktop, 390 and dark, from the built page. */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

const SHOTS = process.env.CAPREL_SHOTS;
const PROSPECTS = [
  { id: 41, name: 'Synthetic Bluefern', stage: 'meeting', amount: 50000, currency: 'USD', commitment_revision: 0, commitment_token: '0:meeting::5000000', updated_at: '2026-10-10' },
  { id: 43, name: 'Synthetic Kite', stage: 'committed', commit_status: 'signed', amount: 200000, currency: 'USD', commitment_revision: 0, commitment_token: '0:committed:signed:20000000', updated_at: '2026-10-10' },
];

for (const [mode, width, dark] of [['desktop', 1440, false], ['phone', 390, false], ['dark', 1440, true], ['phone dark', 390, true]]) test(`commitment dialog, ${mode}`, async ({ page, request }) => {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, kyc_status: 'approved' };
  await page.addInitScript((user) => {
    localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('viewMode', 'founder');
  }, user);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const items = structuredClone(PROSPECTS); const writes = [];
  await page.route('**/api/**', async (route) => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (path === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (path === '/api/projects') return route.fulfill({ json: [{ id: 3, uid: 'p3', name: 'Synthetic Venture' }] });
    if (path === '/api/projects/3') return route.fulfill({ json: { id: 3, uid: 'p3', name: 'Synthetic Venture' } });
    if (path === '/api/data-room/p3') return route.fulfill({ json: { files: [{ id: 71, name: 'Synthetic signed SAFE.pdf' }] } });
    if (path === '/api/contacts/raise-prospects') return route.fulfill({ json: { items, signals: 'ok', round_calls: false } });
    if (path === '/api/contacts/raise-round') return route.fulfill({ json: { round: { name: 'Seed', currency: 'USD' } } });
    if (req.method() === 'PATCH' && path === '/api/cycles/raise/prospects/41') {
      const body = req.postDataJSON(); writes.push(body);
      Object.assign(items[0], { stage: 'committed', commit_status: body.commit_status, commitment_minor: body.commitment_minor, commitment_currency: body.commitment_currency, commitment_revision: 1, commitment_token: '1' });
      return route.fulfill({ json: { ok: true } });
    }
    if (path.includes('/cycles/raise/modules/')) return route.fulfill({ json: { module: { slug: 'capital-relationships', name: 'Capital relationships' }, card: { state: 'empty' }, records: { cols: [], rows: [], total: 0 }, parts: {} } });
    return route.fulfill({ json: { items: [], views: [] } });
  });
  await page.goto('/raise/capital-relationships/pipeline?project_id=3&view=list&investor=43');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${mode.replace(' ', '-')}-${name}.png` }) : null);

  if (dark) await expect(page.locator('html')).toHaveClass(/dark/);

  // A committed investor whose commitment was never recorded: the check is named as the check.
  await expect(page.getByTestId('caprel-investor')).toContainText('$200,000 check · commitment not recorded');
  await page.getByTestId('caprel-investor-status').click();
  await expect(page.getByTestId('caprel-commitment-from-check')).toContainText('The round counts $200,000 from this investor today');
  await expect(page.getByTestId('caprel-commitment-amount')).toHaveValue('');
  await expect(page.getByTestId('caprel-commitment-file')).toBeEnabled();
  expect(await fits()).toBe(true);
  await shot('status');
  await page.getByTestId('caprel-status-leave').click();

  // Moving a card to Committed asks for the commitment and saves both at once.
  await page.goto('/raise/capital-relationships/pipeline?project_id=3&view=list&investor=41');
  await page.getByTestId('caprel-investor-move').click();
  await page.getByTestId('caprel-move-to').selectOption('committed');
  await page.getByTestId('caprel-commitment-amount').fill('250000');
  await page.getByTestId('caprel-status-wired').check();
  await page.getByTestId('caprel-commitment-received').fill('2026-10-12');
  await expect(page.getByTestId('caprel-move-go')).toBeVisible();
  expect(await fits()).toBe(true);
  await shot('move');
  await page.getByTestId('caprel-move-go').click();
  await expect(page.getByTestId('caprel-move-dialog')).toHaveCount(0);
  expect(writes).toEqual([{ stage: 'committed', commit_status: 'wired', commitment_minor: 25000000, commitment_currency: 'USD', signed_file_id: null, received_on: '2026-10-12', expected_commitment: '0:meeting::5000000' }]);
  await expect(page.getByTestId('caprel-investor')).toContainText('Wired · $250,000');
});
