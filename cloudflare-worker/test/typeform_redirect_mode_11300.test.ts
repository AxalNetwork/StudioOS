/**
 * D11300 (#11300) — Typeform's requests must be ones the deployed Workers runtime will send.
 *
 * `redirect: 'error'` needs the `fetch_redirect_error` flag or a compatibility date of 2026-12-22; without either the
 * runtime refuses the call before sending it, and Node does not. The transport here applies the runtime's rule, read
 * from `wrangler.toml` (the pattern of `calendar_provider_redirect_5202.test.ts`).
 *
 *   1. Code exchange, refresh, form list, form read and response import are each sent once and answered.
 *   2. A redirect in any of them is refused under a code that is not a revoked grant, a deleted form or an empty
 *      account, is never followed, and its target is not repeated.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/typeform_redirect_mode_11300.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TypeformError, exchangeTypeformCode, getTypeformForm, listTypeformForms, refreshTypeformToken,
} from '../src/integrations/typeformOAuth.ts';
import { TypeformReadError, typeformRead } from '../src/services/typeform/api.ts';
import { sessionFailure, typeformImportDeps } from '../src/services/typeform/live.ts';

const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const date = /^compatibility_date\s*=\s*"([\d-]+)"/m.exec(TOML)![1];
const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(TOML)![1];
const allowsError = (date >= '2026-12-22' && !flags.includes('"no_fetch_redirect_error"')) || flags.includes('"fetch_redirect_error"');

const FORM = 'FrmRedirect1';
const TARGET = 'https://elsewhere.example.test/private-path';
const APP = { id: 'synthetic-client', secret: 'SYNTHETIC-CLIENT-SECRET' };
const TOKENS = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600 };

/** Each request, what a working Typeform answers, what the caller then gets, and the code a redirect becomes. */
const CALLS: Array<{ name: string; run: () => Promise<any>; answer: unknown; read: (r: any) => unknown; expect: unknown; refused: string }> = [
  { name: 'code exchange', run: () => exchangeTypeformCode('us', APP, 'synthetic-code', 'https://app.example.test/cb'),
    answer: TOKENS, read: (r) => r.access_token, expect: 'synthetic-access', refused: 'typeform_token_failed' },
  { name: 'token refresh', run: () => refreshTypeformToken('eu', APP, 'synthetic-refresh'),
    answer: TOKENS, read: (r) => r.access_token, expect: 'synthetic-access', refused: 'typeform_token_failed' },
  { name: 'form list', run: () => listTypeformForms('us', 'synthetic-access', 1),
    answer: { items: [{ id: FORM }], page_count: 1, total_items: 1 }, read: (r) => r.items.length, expect: 1, refused: 'typeform_unreachable' },
  { name: 'form read', run: () => getTypeformForm('us', 'synthetic-access', FORM),
    answer: { id: FORM, fields: [] }, read: (r) => r.id, expect: FORM, refused: 'typeform_unreachable' },
  // The importer's own default fetch: an injected one would not show what `live.ts` asks for.
  { name: 'response import', run: () => typeformRead(typeformImportDeps({} as any, { id: 1, uid: 'synthetic' } as any).fetch, { region: 'us', token: 'synthetic-access', formId: FORM }, 'responses.list'),
    answer: { items: [], total_items: 0 }, read: (r) => r.total_items, expect: 0, refused: 'unreadable' },
];

/** Runs `run` with the global fetch replaced by the deployed runtime's rule for the option, over `answer`. */
async function overWorkers<T>(answer: () => Response, run: (sent: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const mode = init.redirect ?? 'follow';
    if (mode !== 'follow' && mode !== 'manual' && !(mode === 'error' && allowsError)) {
      throw new TypeError('Invalid redirect value. Use "follow" or "manual".');
    }
    sent.push(String(input));
    const res = answer();
    if (res.status >= 300 && res.status < 400) {
      if (mode === 'error') throw new TypeError('Received a redirect response with redirect mode set to "error".');
      if (mode === 'follow') { sent.push(res.headers.get('location')!); return Response.json({ ...TOKENS, id: FORM, items: [] }); }
    }
    return res;
  }) as typeof fetch;
  try { return await run(sent); } finally { globalThis.fetch = real; }
}

test('1: every Typeform request is sent, and its answer is read', async () => {
  for (const c of CALLS) {
    await overWorkers(() => Response.json(c.answer), async (sent) => {
      assert.equal(c.read(await c.run()), c.expect, c.name);
      assert.equal(sent.length, 1, c.name);
    });
  }
});

test('2: a redirect is refused under a code of its own kind and never followed', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    for (const c of CALLS) {
      await overWorkers(() => new Response(null, { status, headers: { location: TARGET } }), async (sent) => {
        await assert.rejects(c.run, (e: any) => {
          assert.ok(e instanceof TypeformError || e instanceof TypeformReadError, `${c.name} ${status}: ${e}`);
          assert.equal(e.code, c.refused, `${c.name} ${status}`);
          assert.ok(!String(e.message).includes(TARGET), 'the redirect target escaped');
          return true;
        });
        assert.equal(sent.length, 1, `${c.name} ${status}: the request followed a redirect`);
      });
    }
  }
});

test('3: a redirected refresh reaches the importer as unreadable, not as a revoked grant', async () => {
  await overWorkers(() => new Response(null, { status: 302, headers: { location: TARGET } }), async () => {
    const e = await refreshTypeformToken('us', APP, 'synthetic-refresh').catch((x) => x);
    assert.equal((sessionFailure(e) as TypeformReadError).code, 'unreadable');
  });
});
