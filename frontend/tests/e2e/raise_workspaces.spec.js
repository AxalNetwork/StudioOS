import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// #9042: the one case of the former preview spec whose screen is still served. `/raise/legal-engine` and its
// Incorporation detail are routed in App.jsx, so the four cards and the Incorporation round trip run here against the
// built SPA and the local Worker (`localWorkerTest`, _helpers.js), signed in as a synthetic founder by cookie, with no
// preview and no account. The legacy redirects and the moved Pitch and Capital workspaces are covered elsewhere
// (see #9775). Every read the page makes gets the local Worker's signed-in `{}`; the assertions stay on the
// workspace chrome and the ungated Incorporation card, which render whatever the founder's tier.
const test = localWorkerTest(base);

test.describe('RAISE Legal Engine (Task #1)', () => {
  test.beforeEach(async ({ context, localWorker }) => { await signInAs(context, localWorker, 'founder', CONSENT_VERSION); });

  test('Legal Engine renders four cards and opens the ungated Incorporation detail', async ({ page }) => {
    await page.goto('/raise/legal-engine');

    await expect(page.getByTestId('legal-engine-workspace')).toBeVisible();
    await expect(page.getByTestId('legal-engine-jurisdiction')).toBeVisible();
    for (const id of ['incorporation', 'founders', 'compliance', 'equity']) {
      await expect(page.getByTestId(`legal-card-${id}`)).toBeVisible();
    }

    // Incorporation is ungated for founders: selecting it opens the embedded master-detail below the cards.
    await page.getByTestId('legal-card-incorporation').click();
    await page.waitForURL(/\/raise\/legal-engine\/incorporation$/, { timeout: 10_000 });
    await expect(page.getByTestId('legal-engine-detail')).toBeVisible();

    // Back returns to the card grid.
    await page.getByRole('button', { name: /Back to Legal Engine/i }).click();
    await page.waitForURL(/\/raise\/legal-engine$/, { timeout: 10_000 });
    await expect(page.getByTestId('legal-engine-detail')).toHaveCount(0);
  });
});
