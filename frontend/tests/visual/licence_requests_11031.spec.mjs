/** #11031: HQ's "Requests from the Administrator" card in the built SPA, light and dark: every state passes axe, and Try again is named by its own words. Synthetic Worker answers. */
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const uid = 'lic-11031-sample';
const admin = { id: 110310, role: 'admin', is_super_admin: 1, is_superadmin: true, name: 'Synthetic HQ', email: 'hq@example.test', kyc_status: 'approved', is_active: true };
const licence = { uid, id: 11031, licence_ref: 'HQ-TEST-31', kind: 'subsidiary', legal_entity_name: 'Fern Studio', brand_name: 'Fern Studio', name: 'Fern Studio', status: 'active', currency: 'CAD', country_code: 'CA', territory: ['CA'], countries: ['CA'], created_at: '2026-01-01', annual_fee_cents: 2400000, seats: [], administrators: [], admins: [] };
const item = (id, sla) => ({ uid: id, kind: 'delegate', sla, due_at: '2026-12-20', created_at: '2026-12-01', raised_by_name: 'Synthetic admin', request: { name: 'Mira Fern', email: 'mira@example.test' } });
const page1 = (over) => ({ available: true, items: [], total: 0, next_cursor: null, branch_readable: true, ...over });
const STATES = {
  'licence-requests-unreadable': null,
  'licence-requests-partial': page1({ total: 3 }),
  'licence-requests-branch-unread': page1({ branch_readable: false }),
  'licence-requests': page1({ items: [item('a', 'past'), item('b', 'due_soon'), item('c', 'ok')], total: 3 }),
};

for (const theme of ['light', 'dark']) {
  test(`the requests card reads in every state in ${theme}`, async ({ page }) => {
    let answer = null; let reads = 0;
    await page.addInitScript(({ operator, consentVersion, color }) => {
      localStorage.setItem('token', 'synthetic-licence-requests');
      localStorage.setItem('user', JSON.stringify(operator));
      localStorage.setItem('viewMode', 'admin'); localStorage.setItem('hqView', '1');
      localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-01T00:00:00Z', categories: { essential: true } }));
    }, { operator: admin, consentVersion: CONSENT_VERSION, color: theme });
    await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
    await page.route('**/api/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (path === '/api/auth/me' || path === '/api/me') return json(admin);
      if (path === '/api/settings/appearance') return json({ theme });
      if (path === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
      if (path === `/api/admin/licences/${uid}/requests`) { reads += 1; return answer ? json(answer) : json({ detail: 'synthetic' }, 500); }
      if (path === '/api/admin/licences') return json({ items: [licence], total: 1, next_cursor: null, limit: 50 });
      if (path === `/api/admin/licences/${uid}`) return json(licence);
      if (path === `/api/admin/licences/${uid}/terms`) return json({ licence_uid: uid, terms: null, sections: {}, revision: 0 });
      return json({});
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const panel = page.getByTestId('licence-requests-panel');
    for (const [testId, next] of Object.entries(STATES)) {
      answer = next;
      await page.goto(`/admin/licences?licence=${uid}`);
      await expect(panel.getByTestId(testId)).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="licence-requests-panel"]')
        .options({ rules: { 'label-content-name-mismatch': { enabled: true } } }).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), testId).toEqual([]);
    }
    answer = null;
    await page.goto(`/admin/licences?licence=${uid}`);
    const again = panel.getByRole('button', { name: 'Try again: read the requests', exact: true });
    await expect(again).toHaveText('Try again');
    const before = reads; answer = STATES['licence-requests'];
    await again.click();
    await expect(panel.getByTestId('licence-requests')).toBeVisible();
    expect(reads).toBe(before + 1);
  });
}
