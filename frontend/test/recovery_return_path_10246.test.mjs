/**
 * D10246 (#10246, owner answer B): after Account recovery the person returns to
 * the page they started from when a safe local `next` was kept, otherwise to
 * Account > Security. The browser journey is `tests/e2e/public_journey.spec.js`
 * ("Account recovery by email …"); the Worker half, the link and its rule, is
 * `cloudflare-worker/test/recovery_return_path_10246.test.ts`. This file pins
 * the page wiring and the path rule it relies on.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/recovery_return_path_10246.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sameOriginNextPath, sanitizeNextPath } from '../src/lib/pendingNext.js';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const recover = read('pages/RecoverPage.jsx');
const login = read('pages/LoginPage.jsx');
const ORIGIN = 'https://axal.vc';

test('every recovery method ends on the kept page, or on Account > Security', () => {
  assert.match(recover, /const keptNext = [^;]*sameOriginNextPath\(params\.get\('next'\), window\.location\.origin\)/);
  assert.match(recover, /const landing = keptNext \|\| '\/account#security';/);
  // The email link, the backup code and the SMS code: three redirects, all through `landing`.
  assert.equal((recover.match(/window\.location\.href = landing;/g) || []).length, 3);
  assert.doesNotMatch(recover, /window\.location\.href = '\/account#security'/);
});

test('the email layer sends `next` only when the page kept one', () => {
  assert.match(recover, /post\('\/email\/start', keptNext \? \{ email: email\.trim\(\), next: keptNext \} : \{ email: email\.trim\(\) \}\)/);
});

test('the sign-in page links recovery with its own kept `next`', () => {
  assert.match(login, /function recoverHref\(\) \{[\s\S]*?safeNextPath\(\)[\s\S]*?`\/auth\/recover\?next=\$\{encodeURIComponent\(next\)\}` : '\/auth\/recover';/);
  assert.equal((login.match(/<Link to=\{recoverHref\(\)\} className="signin-lk">/g) || []).length, 2);
  assert.doesNotMatch(login, /<Link to="\/auth\/recover"/);
});

test('the page keeps a local path and drops one that leaves the origin', () => {
  assert.equal(sameOriginNextPath('/grow/update', ORIGIN), '/grow/update');
  assert.equal(sameOriginNextPath('/grow/update?project_id=8537', ORIGIN), '/grow/update?project_id=8537');
  for (const bad of [null, '', 'https://example.com/x', '//example.com/x', '/\\example.com/x', '/\t/example.com', 'javascript:alert(1)']) {
    assert.equal(sameOriginNextPath(bad, ORIGIN), null, JSON.stringify(bad));
  }
});

// The same table as `cloudflare-worker/test/recovery_return_path_10246.test.ts` gives the Worker's
// `recoveryReturnPath`, so a path the page keeps is one the Worker puts in the link, and no other.
test('the page\'s path rule is the Worker\'s', () => {
  for (const ok of ['/grow/update', '/grow/update?project_id=8537', '/account#security', '/a', '/' + 'x'.repeat(199)]) {
    assert.equal(sanitizeNextPath(ok), ok, ok);
  }
  for (const bad of [
    undefined, null, 42, ['/grow'], '', 'grow/update', 'https://example.com/x', '//example.com/x', '/\\example.com/x',
    '/\texample.com', '/\nx', '/x\u0000', '/x\u007f', '/' + 'x'.repeat(200),
  ]) {
    assert.equal(sanitizeNextPath(bad), null, JSON.stringify(bad));
  }
});
