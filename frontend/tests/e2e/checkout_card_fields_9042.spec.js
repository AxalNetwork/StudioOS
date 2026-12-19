import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// #9042 case 3, ported from checkout_embedded.spec.js: the PCI SAQ-A guard. Card details are typed only inside
// Stripe's own iframe, so no input the app itself renders may collect a card number. Settings › Billing is checked,
// because every subscription checkout starts there.
//
// The built SPA is served by the local Worker (`localWorkerTest`, _helpers.js) and signed in as a synthetic founder.
// Every off-origin request, Stripe's included, is aborted, so nothing is charged and no Stripe frame loads. What is
// left is the app's own DOM, which this guard is about. Cases 1 and 2 (the billing ladder and the incorporation
// funnel) describe redesigned screens and stay with S04's rewrite in checkout_embedded.spec.js.
const test = localWorkerTest(base);

const CARD_FIELDS = 'input[name*="card" i], input[autocomplete="cc-number"], input[autocomplete="cc-csc"], input[autocomplete="cc-exp"], input[name="cardnumber"]';

test.describe('Checkout · no raw card fields in the app (PCI SAQ-A)', () => {
  test.beforeEach(async ({ context, localWorker }) => { await signInAs(context, localWorker, 'founder', CONSENT_VERSION); });

  test('Settings › Billing renders its console for a founder and holds no app-owned card input', async ({ page }) => {
    await page.goto('/account/billing');
    const root = page.getByTestId('settings-page');
    await expect(root).toBeVisible();
    await expect(root).toHaveAttribute('data-active-section', 'billing');
    // A concrete signal that the billing surface itself rendered, so zero card fields is not a blank page's zero.
    await expect(page.getByTestId('billing-console')).toBeVisible();
    await expect(page.locator(CARD_FIELDS)).toHaveCount(0);
    // Nor in any frame the app renders: only Stripe's own (here blocked) iframe may hold one.
    for (const frame of page.frames()) await expect(frame.locator(CARD_FIELDS)).toHaveCount(0);
  });
});
