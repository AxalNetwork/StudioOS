// D9443 (#9443): the 390px account journey's step 3 failed twice, with "Open project" not found within 60 s.
// Both runs tested the spec from before D8785 (#8785), which wrote B's session into localStorage while
// /login was live. AuthScreen then signed B out, and B reached the invitation signed out. D8785 moved the write
// onto a page no app runs on. This pins that order, and the named wait after it, so the race cannot come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const spec = readFileSync(new URL('../tests/visual/account_journey_8529.spec.mjs', import.meta.url), 'utf8');
const step3 = (() => {
  const start = spec.indexOf('// 3. B opens the link signed out');
  const end = spec.indexOf('// 4. A changes the project');
  assert.ok(start > 0 && end > start, 'step 3 is marked in the spec');
  return spec.slice(start, end);
})();

function at(re, what) {
  const m = re.exec(step3);
  assert.ok(m, `step 3 has ${what}`);
  return m.index;
}

test("B's session is written off the live sign-in page, then B goes to the invitation", () => {
  const onLogin = at(/await expect\(B\.page\)\.toHaveURL\(\/\\\/login\\\?\/\);/, 'the sign-in URL check');
  const manifest = at(/await B\.page\.goto\('\/__visual\/manifest'\);/, 'the move to the manifest page');
  const write = at(/localStorage\.setItem\('token', token\)/, 'the session write');
  const next = at(/await B\.page\.goto\(next\);/, 'the move to the invitation');
  assert.ok(onLogin < manifest, 'B leaves /login only after the address shows it');
  assert.ok(manifest < write, 'the session is written after B has left /login, never on it');
  assert.ok(write < next, 'B reaches the invitation with the session in place');
  // Exactly one session write in step 3, so no second write can land on a live page.
  assert.equal(step3.match(/localStorage\.setItem\('token'/g).length, 1);
});

test('the invitation step waits on what the page draws, and fails by name on a signed-out or refused page', () => {
  const settle = at(/await expect\(open\.or\(signedOut\)\.or\(refused\)\)\.toBeVisible\(\{ timeout: 60_000 \}\);/, 'one wait on the three outcomes');
  const notSignedOut = at(/await expect\(signedOut, 'B arrives at the invitation signed in'\)\.toHaveCount\(0\);/, 'the signed-out check');
  const notRefused = at(/await expect\(refused, 'the invitation is accepted, not refused'\)\.toHaveCount\(0\);/, 'the refused check');
  const visible = at(/await expect\(open\)\.toBeVisible\(\);/, 'the Open button check');
  assert.ok(at(/await B\.page\.goto\(next\);/, 'the move to the invitation') < settle);
  assert.ok(settle < notSignedOut && notSignedOut < notRefused && notRefused < visible);
  // No retry wrapper, no skip and no longer wait than the 60 s the step has always had.
  assert.doesNotMatch(step3, /toPass\(|test\.skip|test\.fixme|retries/);
  assert.doesNotMatch(step3, /timeout: (?!60_000)\d/);
});
