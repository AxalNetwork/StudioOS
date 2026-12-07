/**
 * #8926 (D8926): the investor's closing room (the #6188 v2 canvas, DE35 "Sign is now") over the built app, at
 * 1440 and 390, light and dark. The viewer is an investor; the deal, the closing, its envelopes and the firm's
 * committee conditions answer from fixtures (the same synthetic sample as closing_investor_room_v2_8926.test.mjs).
 * Each run checks the page never scrolls sideways, the step that is now carries aria-current, Review and sign is
 * the one primary action, and another deal's condition is not drawn. It writes one screenshot per case to the
 * test's output folder (evidence, no baseline).
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs closing_investor_room_8926
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
// Evidence for people to read, so drawn at device scale 2; no baseline is compared.
test.use({ deviceScaleFactor: 2 });

const stage = (position, role, state, extra = {}) => ({ position, role, name: null, state, sent_at: '2026-10-08', signed_at: null, ...extra });
const ENVELOPES = [{ uid: 's1', title: 'SAFE', complete: false, countersign: false, voided: false,
  stages: [stage(1, 'investor', 'sent', { name: 'Sample Ventures' }), stage(2, 'company', 'waiting', { name: 'Founder A' }), stage(3, 'axal', 'waiting')] }];
const LINE = { uid: 'l2', commitment_id: 12, prospect_id: null, investor_name: 'Sample Ventures', route: 'direct', amount_cents: 10000000, currency: 'USD', status: 'open', vehicle_ref: null, evidence: [] };
const CLOSING = {
  uid: 'c7', deal_id: 7, project_id: 5, round_label: 'Seed', instrument: 'SAFE', currency: 'USD', status: 'open', deadline: '2026-11-20', created_at: '2026-10-08 10:00:00',
  reach: 'own', total_cents: 72000000, line_count: 4, captable: { state: 'not_ready', decided_at: null }, lines: [LINE], events: null, closed_at: null,
  for_investor: { project_uid: 'proj-sample', conditions: { waiting_on_you: [{ line_uid: 'l2', step: 'sign' }], rest: { your_lines: 0, other_lines: 2, round: 1 }, rest_count: 3 }, summary: [], reporting: { state: 'not_closed', duties: [] } },
};
const ENTRY = { uid: 'c7', deal_id: 7, project_id: 5, project_name: 'Sample Robotics', round_label: 'Seed', instrument: 'SAFE', status: 'open', reach: 'own' };
const DEAL = { id: 7, project_name: 'Sample Robotics', instrument: 'SAFE', currency: 'USD', status: 'closing' };
const CONDITIONS = { items: [
  { uid: 'k1', deal_id: 7, decision_title: 'Sample Ventures · decision of 10 Oct 2026', body: 'Confirm the option pool top-up is inside the cap', status: 'open', created_at: '2026-10-10 09:00:00', resolved_at: null },
  { uid: 'k2', deal_id: 7, decision_title: 'Sample Ventures · decision of 10 Oct 2026', body: 'Reference calls with two pilot customers', status: 'met', created_at: '2026-10-10', resolved_at: '2026-10-12 12:00:00' },
  { uid: 'k9', deal_id: 9, decision_title: 'Another deal', body: 'Not this deal', status: 'open', created_at: '2026-10-01', resolved_at: null },
] };
const INVESTOR = { id: 41, role: 'investor', name: 'Sample Investor', email: 'investor@example.com', kyc_status: 'approved' };

async function open(page, request, { width, dark }) {
  const m = await prepare(page, request);
  await page.addInitScript((user) => { try { localStorage.setItem('user', JSON.stringify(user)); } catch { /* the spec fails on the role */ } }, INVESTOR);
  await page.setViewportSize({ width, height: 900 });
  if (dark) await page.route(/\/api\/settings\/appearance/, (route) => route.fulfill({ status: 200, json: { theme: 'dark' } }));
  const json = (body) => (route) => route.fulfill({ status: 200, json: body });
  await page.route(/\/api\/auth\/me(\?|$)/, json({ ...m.user, ...INVESTOR }));
  await page.route(/\/api\/closings(\?|$)/, json({ closings: [ENTRY] }));
  await page.route(/\/api\/closings\/c7(\?|$)/, json(CLOSING));
  await page.route(/\/api\/legal\/esign\/staged\/line\/12(\?|$)/, json({ envelopes: ENVELOPES }));
  await page.route(/\/api\/mercury\/investor\/proposals(\?|$)/, json({ proposals: [] }));
  await page.route(/\/api\/ic\/conditions(\?|$)/, json(CONDITIONS));
  await page.route(/\/api\/deals\/7\/commitments(\?|$)/, json([{ id: 12, uid: 'k-12', amount_cents: 10000000, status: 'confirmed' }]));
  await page.route(/\/api\/deals\/7\/stage(\?|$)/, json({ stage: 'closing' }));
  await page.route(/\/api\/deals\/7(\?|$)/, json(DEAL));
}

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    test(`DE35 Sign is now at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await open(page, request, { width, dark });
      await page.goto('/deals/7/closing');
      await expect(page.getByTestId('closing-review-sign')).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByTestId('closing-review-sign')).toHaveText('Review and sign');
      if (width === 1440) {
        await expect(page.getByTestId('closing-why')).toContainText('Sign is now. Your signature is next on your SAFE.');
        await expect(page.getByTestId('closing-step-2')).toHaveAttribute('aria-current', 'step');
      } else {
        // The phone (DE41): one step line, Review and sign in the sticky foot, the conditions behind their row.
        await expect(page.getByTestId('closing-steps')).toContainText('Step 2 of 7 · Sign');
        await expect(page.getByTestId('closing-sticky')).toContainText('Who signs next: you');
        await page.getByTestId('closing-conditions-toggle').click();
      }
      await expect(page.getByTestId('closing-condition-k1')).toBeVisible();
      await expect(page.getByTestId('closing-condition-k9')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`closing-room-de35-${width}${dark ? '-dark' : ''}.png`), fullPage: true });
    });
  }
}
