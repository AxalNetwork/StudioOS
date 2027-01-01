/** NIE23–NIE33 on the full SPA. Fixtures exercise UI only; Worker auth has its own tests. */
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const origin = () => test.info().project.use.baseURL;
const path = '/hq/network/access';
const grantsPath = '/api/intro-requests/operator/grants';
const root = { id: 101, name: 'Synthetic Admin', role: 'admin', is_super_admin: 1, kyc_status: 'approved', email_verified: true };
const grantee = { id: 102, name: 'Synthetic Holder', hq_admin: true };
const row = { uid: 'synthetic-operator', user: grantee, kind: 'operator', reason: 'Handle incoming cases.',
  granted_at: '2026-12-05 10:00:00', granted_by: root.id, granted_by_name: root.name };

async function visit(page, { user = root, theme = 'light', serveGrants, serveStepUp, initialPath = path } = {}) {
  const calls = [];
  await page.addInitScript(({ user, theme, consent }) => {
    if (user) {
      localStorage.setItem('token', 'synthetic-network-session');
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('hqView', '1');
    }
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
  }, { user, theme, consent: CONSENT_VERSION });
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== new URL(origin()).origin, (forward) => forward.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), async (forward) => {
    const request = forward.request();
    const p = new URL(request.url()).pathname;
    const respond = (json, status = 200) => forward.fulfill({ json, status });
    if (p === '/api/auth/me' || p === '/api/me') return user ? respond(user) : respond({ error: 'Signed out' }, 401);
    if (p === '/api/settings/appearance') return respond({ theme });
    if (p === '/api/admin/hq/admins') return respond({ items: [
      { user_id: grantee.id, name: grantee.name, is_active: 1, branch: null },
      { user_id: 103, name: 'Synthetic Former', is_active: 0, branch: null },
      { user_id: 104, name: 'Synthetic Branch', is_active: 1, branch: 'test' },
    ] });
    if (p === '/api/auth/step-up' && serveStepUp) return respond(await serveStepUp(request.postDataJSON()));
    if (p === grantsPath || p.startsWith(grantsPath + '/')) {
      const method = request.method();
      const body = method === 'GET' ? null : request.postDataJSON();
      calls.push({ method, path: p, body });
      if (serveGrants) return serveGrants({ method, body, respond, path: p });
      if (method === 'GET') return respond({ grants: [] });
    }
    if (p === '/api/intro-requests/operator/queue' || p === '/api/intro-requests/operator/readiness') return respond({ error: 'Desk refused' }, 403);
    if (p === '/api/notifications/unread-count') return respond({ count: 0 });
    return respond({ error: 'Synthetic route unavailable' }, 404);
  });
  await page.goto(new URL(initialPath, origin()).href);
  return calls;
}

async function reviewGrant(page) {
  await page.getByRole('button', { name: /grant access/i }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Grant access' });
  await sheet.getByRole('searchbox').fill('Synthetic');
  await expect(sheet.getByText('Synthetic Former')).toHaveCount(0);
  await expect(sheet.getByText('Synthetic Branch')).toHaveCount(0);
  await sheet.getByRole('radio', { name: 'Synthetic Holder' }).check();
  await expect(sheet.getByRole('button', { name: 'Continue to review' })).toBeDisabled();
  await sheet.getByLabel('Reason (required)').fill('  Handle incoming cases.  ');
  await sheet.getByRole('button', { name: 'Continue to review' }).click();
  return page.getByRole('dialog', { name: 'Review the grant' });
}

for (const width of [390, 768, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`grants and lapsed holders at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await visit(page, { theme, serveGrants: ({ respond }) => respond({ grants: [
        row, { ...row, uid: 'synthetic-reviewer', kind: 'reviewer', user: { id: 108, name: null, hq_admin: false }, granted_by_name: null },
      ] }) });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('heading', { name: 'Network access', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Operators 1' }).getByText(grantee.name, { exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Reviewers 1' }).getByText(/Not an HQ admin$/)).toBeVisible();
      await expect(page.getByText(/Name not recorded$/)).toBeVisible();
      await expect(page.getByText('HQ admin #108', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const revoke = page.getByRole('button', { name: /revoke HQ admin #108’s reviewer access/i });
      if (width === 390) expect((await revoke.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await revoke.click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog.getByText(/cases assigned to them stay assigned/i)).toBeVisible();
      if (width === 390) expect((await dialog.boundingBox()).width).toBe(width);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(revoke).toBeFocused();
    });
  }
}

for (const [label, user, refusal] of [
  ['signed out', null, 'Sign in to see network access.'],
  ['member', { ...root, role: 'founder', is_super_admin: 0 }, 'This page is for HQ admins.'],
  ['plain admin', { ...root, is_super_admin: 0 }, 'Only a Super Admin manages network access.'],
  ['branch admin', { ...root, branch: { code: 'synthetic' } }, 'HQ only'],
]) {
  test(`refuses ${label} before reading grants`, async ({ page }) => {
    const calls = await visit(page, { user });
    await expect(page.getByText(refusal, { exact: false }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /grant access/i })).toHaveCount(0);
    expect(calls).toEqual([]);
  });
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`503 and empty at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      let available = false;
      await visit(page, { theme, serveGrants: ({ respond }) => available
        ? respond({ grants: [] }) : respond({ code: 'grants_unavailable', error: 'Grants unavailable' }, 503) });
      await expect(page.getByRole('main').getByText('Unavailable', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /grant access/i })).toBeDisabled();
      await expect(page.getByText('No one holds a grant.')).toHaveCount(0);
      available = true;
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByText('No one holds a grant.')).toBeVisible();
      await expect(page.getByRole('button', { name: /grant access/i })).toBeEnabled();
    });

    test(`step-up, grant and revoke with audit receipts at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      let verified = false;
      let rows = [];
      const calls = await visit(page, {
        theme,
        serveStepUp: (body) => { expect(body.totp_code).toBe('123456'); verified = true; return { ok: true }; },
        serveGrants: async ({ method, body, respond }) => {
          if (method === 'GET') return respond({ grants: rows });
          if (!verified) return respond({ code: 'step_up_required', error: 'Step-up required' }, 403);
          if (method === 'POST') {
            expect(body).toMatchObject({ kind: 'operator', reason: row.reason });
            rows = [row];
            return respond({ grant: row, already: false });
          }
          expect(body).toEqual({ reason: 'Change rotation.' });
          rows = [];
          return respond({ grant: { ...row, revoked_at: '2026-12-06 10:00:00', revoked_by: root.id, revoked_by_name: root.name }, already: false });
        },
      });
      const review = await reviewGrant(page);
      const submit = review.getByRole('button', { name: 'Grant access' });
      await submit.click();
      const verify = page.getByRole('dialog', { name: "Confirm it's you" });
      const code = verify.getByLabel('Authenticator code');
      await expect(code).toBeFocused();
      const prompt = await verify.locator('> div').boundingBox();
      if (width === 390) expect(prompt.width).toBe(width);
      else expect(prompt.width).toBeLessThan(width);
      await page.keyboard.press('Tab');
      await expect(verify.getByRole('button', { name: 'Cancel', exact: true }).last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(verify).toBeHidden();
      await expect(review.getByText(row.reason)).toBeVisible();
      await expect(submit).toBeFocused();
      await page.keyboard.press('Enter');
      await code.fill('123456');
      await verify.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByRole('strong').filter({ hasText: 'Synthetic Holder is now an operator.' })).toBeVisible();
      expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(3);
      await expect(page.getByRole('link', { name: 'Open the audit log' }).first()).toHaveAttribute('href', '/admin/security?tab=events');
      await page.getByRole('button', { name: /revoke Synthetic Holder’s operator access/i }).click();
      const revoke = page.getByRole('alertdialog');
      await expect(revoke.getByRole('button', { name: 'Revoke operator access' })).toBeDisabled();
      await revoke.getByLabel('Reason (required)').fill('Change rotation.');
      await revoke.getByRole('button', { name: 'Revoke operator access' }).click();
      await expect(page.getByText('Revoked 6 Dec 2026 by Synthetic Admin.', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Operators 0' })).toBeFocused();
    });
  }
}

for (const width of [390, 1440]) {
  test(`#11368: a step-up asked for before its prompt has loaded still opens it, focused, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    // Hold the lazy prompt's file until the app has asked for the prompt once and nothing answered.
    let release;
    const missed = new Promise((resolve) => { release = resolve; });
    let held = 0;
    const answered = [];
    await page.exposeFunction('stepUpAsked', (ack) => { answered.push(ack); release(); });
    await page.addInitScript(() => window.addEventListener('studioos:step_up_required', (event) => {
      queueMicrotask(() => window.stepUpAsked(event.detail.ack));
    }));
    await page.route(/\/assets\/StepUpModal-[^/]+\.js$/, async (forward) => { held += 1; await missed; await forward.continue(); });
    let verified = false;
    const calls = await visit(page, {
      serveStepUp: () => { verified = true; return { ok: true }; },
      serveGrants: ({ method, respond }) => {
        if (method === 'GET') return respond({ grants: [] });
        return verified ? respond({ grant: row, already: false }) : respond({ code: 'step_up_required', error: 'Step-up required' }, 403);
      },
    });
    const review = await reviewGrant(page);
    await review.getByRole('button', { name: 'Grant access' }).click();
    const verify = page.getByRole('dialog', { name: "Confirm it's you" });
    const code = verify.getByLabel('Authenticator code');
    await expect(code).toBeFocused();
    expect(held).toBe(1);
    expect(answered[0]).toBe(false);
    await code.fill('123456');
    await verify.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByRole('strong').filter({ hasText: 'Synthetic Holder is now an operator.' })).toBeVisible();
    expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(2);
  });
}

test('an uncertain save rereads before any retry and reconciles without writing again', async ({ page }) => {
  let attempted = false;
  let recovered = false;
  const calls = await visit(page, { serveGrants: ({ method, respond }) => {
    if (method === 'POST') { attempted = true; return respond({ error: 'Lost response' }, 503); }
    if (attempted && !recovered) return respond({ error: 'Grants unavailable' }, 503);
    return respond({ grants: recovered ? [row] : [] });
  } });
  const review = await reviewGrant(page);
  await review.getByRole('button', { name: 'Grant access' }).click();
  await expect(review.getByRole('alert')).toContainText('Not saved — or we could not tell.');
  await expect(review.getByRole('button', { name: 'Try again', exact: true })).toBeDisabled();
  recovered = true;
  await review.getByRole('button', { name: 'Try reading grants again' }).click();
  await expect(page.getByText('Synthetic Holder now holds the operator grant.', { exact: false }).first()).toBeVisible();
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});

for (const desk of ['/hq/network/introductions', '/hq/network/requester-reviews']) {
  test(`only HQ Super Admins can open Network access from ${desk}`, async ({ browser }) => {
    for (const elevation of [0, 1]) {
      const page = await browser.newPage();
      try {
        await visit(page, { user: { ...root, is_super_admin: elevation }, initialPath: desk });
        const link = page.getByRole('link', { name: 'Grant access in Network access' });
        if (elevation) {
          await expect(link).toBeVisible();
          await link.click();
          await expect(page).toHaveURL(new URL(path, origin()).href);
        } else {
          await expect(page.getByRole('main')).toContainText(/refus|grant/i);
          await expect(link).toHaveCount(0);
        }
      } finally { await page.close(); }
    }
  });
}

test('a second step-up refusal retains the reviewed reason and stops the automatic retry', async ({ page }) => {
  let confirmations = 0;
  const calls = await visit(page, {
    serveStepUp: () => { confirmations++; return { ok: true }; },
    serveGrants: ({ method, respond }) => method === 'GET' ? respond({ grants: [] })
      : respond({ error: 'Step-up required', code: 'step_up_required' }, 403),
  });
  const review = await reviewGrant(page);
  await review.getByRole('button', { name: 'Grant access' }).click();
  await page.getByLabel('Authenticator code').fill('123456');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(review.getByRole('alert')).toContainText('Confirm it’s you again to change access.');
  await expect(review.getByText(row.reason)).toBeVisible();
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(2);
  expect(confirmations).toBe(1);
});

test('the HQ Team row opens Network access', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(page, { initialPath: '/admin/hq-team' });
  const link = page.getByRole('link', { name: 'Network access', exact: true });
  await expect(link).toHaveAttribute('href', path);
  await link.click();
  await expect(page).toHaveURL(new URL(path, origin()).href);
  await expect(page.getByRole('heading', { name: 'Network access', exact: true })).toBeVisible();
});
