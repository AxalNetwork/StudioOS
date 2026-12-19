/**
 * D8687 (#8687): email sign-in waits for the verification check, says who has to act, and recovers when the check
 * stalls (canvas EML-00 to EML-11; owner answers D8687-p2, Q1 A and Q2 A).
 *
 * The state rules are `frontend/src/lib/signInReadiness.js`; the page's wiring is read from LoginPage.jsx. The real
 * browser half (announcements, focus, one request per press, at 1440 and 390) is
 * `frontend/tests/visual/email_link_readiness_8687.spec.mjs`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/email_readiness_8687.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  OFF, CHECKING, AGAIN, CONFIRMING, ASK, READY, VERIFIED, UNAVAILABLE, NOLOAD, STALL_MS, SLOW_MS, SAY,
  nextReadiness, canSend, readinessLine,
} from '../src/lib/signInReadiness.js';

const LOGIN = readFileSync(new URL('../src/pages/LoginPage.jsx', import.meta.url), 'utf8');

test('each Turnstile signal maps to one state (EML-00)', () => {
  assert.equal(nextReadiness(UNAVAILABLE, 'render'), CHECKING, 'a remount starts a fresh check');
  assert.equal(nextReadiness(CHECKING, 'token'), READY);
  assert.equal(nextReadiness(AGAIN, 'token'), READY);
  assert.equal(nextReadiness(CHECKING, 'before'), ASK);
  assert.equal(nextReadiness(ASK, 'after'), CONFIRMING);
  assert.equal(nextReadiness(CONFIRMING, 'token'), VERIFIED, 'a passed challenge is Verified, so focus moves to Send');
  assert.equal(nextReadiness(ASK, 'token'), VERIFIED);
  for (const s of [CHECKING, AGAIN, ASK, CONFIRMING, READY]) assert.equal(nextReadiness(s, 'error'), UNAVAILABLE, s);
  assert.equal(nextReadiness(READY, 'expired'), AGAIN);
  assert.equal(nextReadiness(CHECKING, 'noload'), NOLOAD);
  assert.equal(nextReadiness(READY, 'nonsense'), READY);
});

test('a stall is Unavailable only while the check is running; the visitor acting is never a stall', () => {
  for (const s of [CHECKING, AGAIN, CONFIRMING]) assert.equal(nextReadiness(s, 'stall'), UNAVAILABLE, s);
  for (const s of [ASK, READY, VERIFIED, NOLOAD, UNAVAILABLE]) assert.equal(nextReadiness(s, 'stall'), s, s);
  assert.equal(STALL_MS, 15_000);
  assert.equal(SLOW_MS, 3_000);
});

test('Send sends only with a passed check; a failed check never falls through to a send (Q1 A, Q2 A)', () => {
  for (const step of ['link', 'code']) {
    assert.equal(canSend(READY, step), true, step);
    assert.equal(canSend(VERIFIED, step), true, step);
    assert.equal(canSend(OFF, step), true, `${step}: no site key, no widget, no gate`);
    for (const s of [CHECKING, AGAIN, ASK, CONFIRMING, UNAVAILABLE]) assert.equal(canSend(s, step), false, `${step} ${s}`);
  }
  // Main's rule, kept: a script that never loaded leaves the link as the recovery path; codes cannot be checked.
  assert.equal(canSend(NOLOAD, 'link'), true);
  assert.equal(canSend(NOLOAD, 'code'), false);
});

test('every line says who has to act, in the canvas words', () => {
  assert.deepEqual(readinessLine(CHECKING), { word: 'Checking', text: 'An automatic check is running. Nothing for you to do.' });
  assert.deepEqual(readinessLine(CHECKING, { held: true }), { word: 'Checking', text: 'Still checking this browser. You can send in a moment.' });
  assert.deepEqual(readinessLine(AGAIN), { word: 'Checking again', text: 'The last check expired after 5 minutes. Nothing for you to do.' });
  assert.deepEqual(readinessLine(READY), { word: 'Ready', text: 'Check passed. You can send the link.' });
  assert.deepEqual(readinessLine(VERIFIED), { word: 'Ready', text: 'Verified. You can send the link.' });
  assert.deepEqual(readinessLine(ASK), { word: 'Your turn', text: 'Cloudflare needs you to confirm you’re human.' });
  assert.deepEqual(readinessLine(UNAVAILABLE), { word: 'Unavailable', text: 'The automatic check didn’t finish. This isn’t something you did.' });
  assert.equal(readinessLine(OFF), null);
  assert.equal(SAY.early, 'Still checking this browser. You can send in a moment.');
  assert.equal(SAY.unavailable, 'The automatic check didn’t finish. Try it again, or use a different method.');
});

test('the page: no message asks for a challenge that is not on screen, and both steps gate on the check', () => {
  assert.doesNotMatch(LOGIN, /complete the verification challenge/i, 'the refusal sentence is back');
  const send = LOGIN.slice(LOGIN.indexOf('const sendMagicLink'), LOGIN.indexOf('\n  };', LOGIN.indexOf('const sendMagicLink')));
  assert.match(send, /canSend\(readiness, 'link'\) && turnstileToken/, 'the link no longer waits for a token');
  assert.match(send, /refuseEarly\(\);\s*return;/);
  const submit = LOGIN.slice(LOGIN.indexOf('const submit = async'), LOGIN.indexOf('const pasteCode'));
  assert.match(submit, /canSend\(readiness, 'code'\) \|\| !turnstileToken\)\) \{ refuseEarly\(\); return; \}/);
  // Send stays focusable while off, described by the line.
  for (const id of ['signin-send', 'signin-code-submit']) {
    const at = LOGIN.indexOf(`id="${id}"`);
    const button = LOGIN.slice(at, LOGIN.indexOf('>', LOGIN.indexOf('aria-describedby', at)));
    assert.match(button, /aria-disabled=\{gateOff\('(link|code)'\) \|\| undefined\}/, id);
    assert.match(button, /aria-describedby=\{TURNSTILE_SITE_KEY \? 'signin-readiness' : undefined\}/, id);
  }
  // Natively disabled only while busy (or, for codes, while the code is incomplete): never on the check, or a press on
  // an off Send could not be answered and the button would leave the tab order. Mutation checked: gateOff added here.
  const at = (id) => LOGIN.slice(LOGIN.indexOf(`id="${id}"`), LOGIN.indexOf('aria-disabled', LOGIN.indexOf(`id="${id}"`)));
  assert.match(at('signin-send'), /\bdisabled=\{magicBusy\}/);
  assert.match(at('signin-code-submit'), /\bdisabled=\{loading \|\| !codeReady\(totpCode\)\}/);
});

test('the widget reports every callback, and the step recovers with a fresh widget', () => {
  const box = LOGIN.slice(LOGIN.indexOf('function TurnstileBox'), LOGIN.indexOf('export default function LoginPage'));
  for (const cb of ['before-interactive-callback', 'after-interactive-callback', 'error-callback', 'timeout-callback', 'unsupported-callback', 'expired-callback']) {
    assert.match(box, new RegExp(`'${cb}'`), cb);
  }
  assert.match(box, /onSignal\('render'\)/);
  const retry = LOGIN.slice(LOGIN.indexOf('const retryCheck'), LOGIN.indexOf('const refuseEarly'));
  assert.match(retry, /setTurnstileKey\(\(k\) => k \+ 1\)/, 'Try the check again must remount the single-use widget');
  assert.doesNotMatch(retry, /setEmail/, 'a retry keeps the address');
  // The stall timer.
  assert.match(LOGIN, /setTimeout\(\(\) => onSignal\('stall'\), STALL_MS\)/);
  // Your turn: the widget sits in a group named by the line, and focus can land on it.
  assert.match(LOGIN, /role: 'group', 'aria-labelledby': 'signin-readiness', tabIndex: -1/);
  // Unavailable is one alert, with Try the check again beside Use a different method.
  const un = LOGIN.slice(LOGIN.indexOf('{readiness === UNAVAILABLE && ('), LOGIN.indexOf('id="signin-check"'));
  assert.match(un, /role="alert"/);
  assert.match(un, /Try the check again<\/button>/);
  assert.match(un, /Use a different method<\/button>/);
});
