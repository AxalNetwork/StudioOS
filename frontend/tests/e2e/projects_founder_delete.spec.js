import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// `/projects` retired in task #101. The startups LIST did not — it is now
// `components/StartupList.jsx`, embedded in the execution workspace, which is
// where this spec now finds it. The `projects-page` testid was kept precisely
// so this file only had to change address, not assertions.
//
// #9042: served the built SPA by the local Worker (`localWorkerTest`, _helpers.js), signed in as a synthetic founder by
// cookie, so CI runs this with no preview and no account. The ventures are this spec's own store: DELETE removes the
// row, as the Worker's soft-delete hides it from the Active list. A founder reaches the list at
// `/execution?mode=workspace` (App.jsx sends a bare `/execution` to `/build`). The Worker's own delete is proved by its
// tests; this proves what the SPA does with the answers.
const test = localWorkerTest(base);

function ventures() {
  const rows = [
    { id: 9042, uid: 'p9042a', name: 'Synthetic Venture One', status: 'tier_3', is_owner: true, role: 'owner', created_at: '2026-11-01 09:00:00' },
    { id: 9043, uid: 'p9042b', name: 'Synthetic Venture Two', status: 'tier_3', is_owner: true, role: 'owner', created_at: '2026-11-02 09:00:00' },
  ];
  const deleted = [];
  const handle = ({ method, path }) => {
    if (path === '/api/projects' && method === 'GET') return { json: rows };
    // The detail page's side reads: no scores and no documents yet (lists, as the Worker answers them).
    if (path.startsWith('/api/scoring/scores/') || path === '/api/legal/documents') return { json: [] };
    const m = /^\/api\/projects\/(\d+)(\/members)?$/.exec(path);
    if (!m) return null;
    const row = rows.find((r) => r.id === Number(m[1]));
    if (!row) return { status: 404, json: { detail: 'Not found' } };
    if (m[2]) return { json: { can_manage: true, members: [] } };
    if (method === 'GET') return { json: row };
    if (method === 'DELETE') { rows.splice(rows.indexOf(row), 1); deleted.push(row.id); return { json: { ok: true } }; }
    return null;
  };
  return { rows, deleted, handle };
}

test.describe('Startups list > founder DELETE (post-AO verification)', () => {
  test('founder can soft-delete an owned project', async ({ page, context, localWorker, answers }) => {
    const store = ventures();
    answers(store.handle);
    await signInAs(context, localWorker, 'founder', CONSENT_VERSION);
    await page.goto('/execution?mode=workspace');
    await expect(page.getByTestId('projects-page')).toBeVisible();
    const firstLink = page.locator('a[href^="/projects/"]').first();
    await expect(firstLink).toBeVisible();
    const projectName = (await firstLink.innerText()).trim();
    expect(projectName).not.toBe('');
    await firstLink.click();
    await expect(page.getByTestId('project-detail')).toBeVisible();

    // ProjectDetail uses window.confirm for the delete prompt — auto-accept.
    page.once('dialog', async (d) => { await d.accept(); });

    // Capture the DELETE so the test can assert it succeeded even if the
    // post-delete navigation is fast.
    const delResp = page.waitForResponse(r => r.request().method() === 'DELETE' && /\/api\/projects\//.test(r.url()));
    await page.getByTestId('project-delete-btn').click();
    const r = await delResp;
    expect([200, 204]).toContain(r.status());
    expect(store.deleted).toHaveLength(1);

    // After delete ProjectDetail navigates to /build; walk back to the list to
    // verify the row is gone (soft-delete: the Active list excludes deleted
    // rows by default).
    await page.waitForURL(/\/build(\?|$)/, { timeout: 10_000 });
    await page.goto('/execution?mode=workspace');
    await expect(page.getByTestId('projects-page')).toBeVisible();
    await expect(page.locator('a[href^="/projects/"]').first()).toBeVisible();
    await expect(page.locator('a[href^="/projects/"]', { hasText: projectName })).toHaveCount(0);
  });
});
