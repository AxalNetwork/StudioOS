/**
 * D5202 part 2 (#5202): the Google and Outlook event reads must be a request the Workers runtime will send.
 *
 * `redirect: 'error'` needs the `fetch_redirect_error` compatibility flag or a compatibility date of 2026-12-22.
 * Without either, the runtime refuses the call before it sends anything. Node accepts the option, so every other
 * calendar test passed while production answered `network` for both providers. The transport here refuses what the
 * deployed runtime refuses, read from `wrangler.toml` itself.
 *
 *   1. Both readers get an answer from that transport.
 *   2. A redirect is refused as `redirected`, is never followed, and its target is not repeated.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { googleEvents, microsoftEvents, ExternalReadError } from '../src/services/calendar/externalReaders.ts';

const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const date = /^compatibility_date\s*=\s*"([\d-]+)"/m.exec(TOML)![1];
const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(TOML)![1];
const allowsError = (date >= '2026-12-22' && !flags.includes('"no_fetch_redirect_error"')) || flags.includes('"fetch_redirect_error"');

const FROM = '2026-11-01T00:00:00.000Z';
const TO = '2026-12-01T00:00:00.000Z';
const TARGET = 'https://elsewhere.example.test/private-path';
const READERS = [['google', googleEvents, { items: [] }], ['microsoft', microsoftEvents, { value: [] }]] as const;

/** The deployed runtime's rule for the option, over a provider that gives `answer`. */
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
      if (mode === 'follow') { sent.push(res.headers.get('location')!); return Response.json({ items: [], value: [] }); }
    }
    return res;
  }) as unknown as typeof fetch;
  return { sent, deps: { fetcher, token: async () => ({ access: 'synthetic-access', address: null }) } };
}

test('1: both providers are actually asked, and their answer is read', async () => {
  for (const [name, read, body] of READERS) {
    const w = workersFetch(() => Response.json(body));
    assert.deepEqual([...await read({} as any, 1, FROM, TO, w.deps)], [], name);
    assert.equal(w.sent.length, 1, `${name}: the runtime refused the request before sending it`);
  }
});

test('2: a redirect is refused by name and never followed', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    for (const [name, read] of READERS) {
      const w = workersFetch(() => new Response(null, { status, headers: { location: TARGET } }));
      await assert.rejects(() => read({} as any, 1, FROM, TO, w.deps), (e: any) => {
        assert.ok(e instanceof ExternalReadError);
        assert.deepEqual([e.code, e.reason], ['unreadable', 'redirected'], `${name} ${status}`);
        assert.ok(!e.message.includes(TARGET), 'the redirect target escaped');
        return true;
      });
      assert.equal(w.sent.length, 1, `${name} ${status}: the member's token followed a redirect`);
    }
  }
});
