import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// #9042: served the built SPA by the local Worker (`localWorkerTest`, _helpers.js), signed in as a synthetic founder by
// cookie, so CI runs this with no preview and no account. The `calendar-connect-google-btn` this spec once clicked is
// gone: connecting lives in the Connected calendars panel at /calendar/connected (CAL9, `CalendarConnected.jsx`), whose
// Connect calls POST /api/calendar/google/connect and sends the browser to the address it answers. The answer here is a
// synthetic Google address; the browser's request to it is seen and aborted (`controlledBrowser`), so nothing reaches
// Google. Whether the Worker builds the right address is its own tests' (calendar OAuth routes).
const test = localWorkerTest(base);

const OFF = { configured: true, connected: false, google_email: null, microsoft_email: null, last_synced_at: null, scope: null, sync_error: null, sync_error_read: true };
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=synthetic-9042&state=synthetic';

test.describe('Calendar > Google OAuth start (post-AO verification)', () => {
  test('Connect Google initiates the OAuth flow', async ({ page, context, localWorker, answers }) => {
    const started = [];
    answers(({ method, path }) => {
      if (path === '/api/calendar/google/status' || path === '/api/calendar/microsoft/status') return { json: OFF };
      if (path === '/api/connectors') return { json: { ok: true, items: [] } };
      if (path === '/api/calendar/google/connect' && method === 'POST') { started.push(path); return { json: { redirect_url: AUTH_URL } }; }
      return null;
    });
    await signInAs(context, localWorker, 'founder', CONSENT_VERSION);
    await page.goto('/calendar/connected');
    await expect(page.getByTestId('calendar-page')).toBeVisible();
    await expect(page.getByTestId('cal-conn-google-pill')).toHaveText('– Not connected');

    // Google's own host, read from the parsed URL, so a Google address in a
    // query string or a lookalike host does not count as the navigation.
    const isGoogleOAuth = (url) => url.hostname === 'accounts.google.com'
      || ((url.hostname === 'google.com' || url.hostname.endsWith('.google.com')) && url.pathname.startsWith('/o/oauth2'));
    const toGoogle = page.waitForRequest((r) => isGoogleOAuth(new URL(r.url())), { timeout: 10_000 });
    await page.getByTestId('cal-conn-google-connect').click();
    const nav = await toGoogle;
    expect(nav.url()).toBe(AUTH_URL);
    expect(started).toEqual(['/api/calendar/google/connect']);
  });
});
