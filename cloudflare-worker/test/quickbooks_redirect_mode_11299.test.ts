/**
 * D11299 (#11299) — QuickBooks requests must be ones the deployed Workers runtime will send.
 *
 * `redirect: 'error'` needs the `fetch_redirect_error` flag or a compatibility date of 2026-12-22; without either the
 * runtime refuses the call before sending it, and Node does not. The transport here applies the runtime's rule, read
 * from `wrangler.toml` (the pattern of `calendar_provider_redirect_5202.test.ts`).
 *
 *   1. Code exchange, refresh, revoke and both report reads are each sent once and answered.
 *   2. A redirect in any of them is refused under a code that is not a revoked grant, is never followed, and its target
 *      is not repeated. A redirected revoke fails: it does not count as revoked.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/quickbooks_redirect_mode_11299.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  QuickBooksAuthError, exchangeQuickBooksCode, refreshQuickBooksToken, revokeQuickBooksToken,
} from '../src/integrations/quickbooksOAuth.ts';
import { QuickBooksFailure, fetchReport } from '../src/services/financialStatements/quickbooksClient.ts';

const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const date = /^compatibility_date\s*=\s*"([\d-]+)"/m.exec(TOML)![1];
const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(TOML)![1];
const allowsError = (date >= '2026-12-22' && !flags.includes('"no_fetch_redirect_error"')) || flags.includes('"fetch_redirect_error"');

const TARGET = 'https://elsewhere.example.test/private-path';
const REALM = '9130350000000001';
const APP = { id: 'synthetic-client', secret: 'SYNTHETIC-CLIENT-SECRET' };
const TOKENS = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600 };
const read = (f: typeof fetch) => ({ fetch: f, accessToken: 'synthetic-access', environment: 'sandbox' as const });

/** Each request, what a working Intuit answers, what the caller then gets, and the code a redirect becomes. */
const CALLS: Array<{ name: string; run: (f: typeof fetch) => Promise<any>; answer: unknown; expect: unknown; refused: string }> = [
  { name: 'code exchange', run: async (f) => (await exchangeQuickBooksCode(f, APP, 'synthetic-code', 'https://app.example.test/cb')).access_token,
    answer: TOKENS, expect: 'synthetic-access', refused: 'quickbooks_token_failed' },
  { name: 'token refresh', run: async (f) => (await refreshQuickBooksToken(f, APP, 'synthetic-refresh')).access_token,
    answer: TOKENS, expect: 'synthetic-access', refused: 'quickbooks_token_failed' },
  { name: 'revoke', run: (f) => revokeQuickBooksToken(f, APP, 'synthetic-refresh'),
    answer: {}, expect: undefined, refused: 'quickbooks_revoke_failed' },
  { name: 'profit and loss', run: async (f) => (await fetchReport(read(f), REALM, 'profit_and_loss', { start: '2026-01-01', end: '2026-09-30' }, 'accrual')).ok,
    answer: { ok: 'pl' }, expect: 'pl', refused: 'quickbooks_refused' },
  { name: 'balance sheet', run: async (f) => (await fetchReport(read(f), REALM, 'balance_sheet', { as_of: '2026-09-30' }, 'accrual')).ok,
    answer: { ok: 'bs' }, expect: 'bs', refused: 'quickbooks_refused' },
];

/** The deployed runtime's rule for the option, over an Intuit that gives `answer`. */
function workersFetch(answer: () => Response) {
  const sent: string[] = [];
  const fetcher = (async (input: any, init: any = {}) => {
    const mode = init.redirect ?? 'follow';
    if (mode !== 'follow' && mode !== 'manual' && !(mode === 'error' && allowsError)) {
      throw new TypeError('Invalid redirect value. Use "follow" or "manual".');
    }
    sent.push(String(input));
    const res = answer();
    if (res.status >= 300 && res.status < 400) {
      if (mode === 'error') throw new TypeError('Received a redirect response with redirect mode set to "error".');
      if (mode === 'follow') { sent.push(res.headers.get('location')!); return Response.json(TOKENS); }
    }
    return res;
  }) as typeof fetch;
  return { sent, fetcher };
}

test('1: every QuickBooks request is sent, and its answer is read', async () => {
  for (const c of CALLS) {
    const w = workersFetch(() => Response.json(c.answer));
    assert.equal(await c.run(w.fetcher), c.expect, c.name);
    assert.equal(w.sent.length, 1, c.name);
  }
});

test('2: a redirect is refused under a code of its own kind and never followed; a redirected revoke fails', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    for (const c of CALLS) {
      const w = workersFetch(() => new Response(null, { status, headers: { location: TARGET } }));
      await assert.rejects(() => c.run(w.fetcher), (e: any) => {
        assert.ok(e instanceof QuickBooksAuthError || e instanceof QuickBooksFailure, `${c.name} ${status}: ${e}`);
        assert.equal(e.code, c.refused, `${c.name} ${status}`);
        assert.ok(!String(e.message).includes(TARGET), 'the redirect target escaped');
        return true;
      });
      assert.equal(w.sent.length, 1, `${c.name} ${status}: the request followed a redirect`);
    }
  }
});
