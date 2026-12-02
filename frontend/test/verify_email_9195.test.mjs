/**
 * D9195 (#9195) — the emailed verification link lands on the React page, which tells a server
 * failure from a bad link; /network-intro/:token says the link is retired instead of throwing.
 *
 *   · a 503, a timeout (request()'s deadline) and no answer at all are the server's: a retry, and
 *     never "Invalid link"; after a failed check the link was not used, and the page says so;
 *   · an expired link says it expired and offers a new one; the unknown-token answer is "not valid";
 *   · Try again runs the check again and can succeed;
 *   · frontend/public/verify-email.html is gone, so the build serves the React page;
 *   · /network-intro/:token renders its retired notice and calls no API.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/verify_email_9195.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import { api, timeoutError } from '../src/lib/api.js';
import { verifyFailure } from '../src/pages/verifyEmailModel.js';
import VerifyEmailPage from '../src/pages/VerifyEmailPage.jsx';
import NetworkIntroReviewPage from '../src/pages/NetworkIntroReviewPage.jsx';

const ROOT = new URL('../../', import.meta.url);
const httpError = (status, message) => Object.assign(new Error(message), { status });
const SERVER_500 = 'Could not verify your email link. Please try again or request a new verification email.';

/** Stub the three verify calls for one test; returns the calls made. */
function stub({ check, confirm = async () => ({ token: 't', user: { id: 1 } }), resend = async () => ({ message: 'sent' }) }) {
  const calls = [];
  const saved = { c: api.checkVerifyEmail, f: api.confirmVerifyEmail, r: api.resendVerification };
  api.checkVerifyEmail = async (t) => { calls.push(['check', t]); return check(); };
  api.confirmVerifyEmail = async (b) => { calls.push(['confirm', b.token]); return confirm(); };
  api.resendVerification = async (b) => { calls.push(['resend', b.email]); return resend(); };
  return { calls, restore() { api.checkVerifyEmail = saved.c; api.confirmVerifyEmail = saved.f; api.resendVerification = saved.r; } };
}
const kindOf = (m) => m.nodes().find((n) => m.props(n)?.['data-testid'] === 'verify-email-failure');

async function open(check, confirm) {
  const s = stub({ check, confirm });
  const m = await mountContracts(React.createElement(VerifyEmailPage), '/verify-email?token=tok123');
  await m.flush(); await m.flush();
  return { m, s };
}

test('the model: a 5xx, a timeout and no answer are the server’s; 400s are the link’s', () => {
  // Mutation checked: `Number(e.status) >= 500` dropped from isServer → the 503 reads as refused.
  assert.equal(verifyFailure(httpError(503, 'Service Unavailable')).kind, 'server');
  assert.equal(verifyFailure(httpError(500, SERVER_500)).kind, 'server', 'the Worker’s own 500 text never reads as a bad link');
  assert.equal(verifyFailure(timeoutError('/auth/verify-email', 30000, 'GET')).kind, 'server');
  assert.equal(verifyFailure(new TypeError('Failed to fetch')).kind, 'server');
  assert.match(verifyFailure(httpError(503, 'x'), 'check').message, /has not been used/);
  assert.doesNotMatch(verifyFailure(httpError(503, 'x'), 'confirm').message, /has not been used/, 'after a confirm it cannot know');
  assert.equal(verifyFailure(httpError(400, 'Verification link has expired. Please request a new one.')).kind, 'expired');
  assert.equal(verifyFailure(httpError(400, 'Verification link has expired.')).kind, 'expired');
  assert.equal(verifyFailure(httpError(400, 'Invalid or expired verification link.')).kind, 'invalid', 'the unknown-token answer is not "expired"');
  assert.equal(verifyFailure(httpError(403, 'Account is inactive')).kind, 'refused');
});

test('a 503 shows a retryable server message, not Invalid link, and Try again can succeed', async () => {
  let fail = true;
  const { m, s } = await open(async () => { if (fail) throw httpError(503, 'Service Unavailable'); return { valid: true }; });
  try {
    assert.equal(m.props(kindOf(m))['data-kind'], 'server');
    assert.match(m.text(), /We could not reach the server/);
    assert.match(m.text(), /Your link has not been used\. Try again\./);
    assert.doesNotMatch(m.text(), /Invalid link|not valid|Register Again/);
    fail = false;
    await m.click('Try again');
    await m.flush(); await m.flush();
    assert.deepEqual(s.calls.map((c) => c[0]), ['check', 'check', 'confirm'], 'the retry ran the check again, then used the link');
    assert.match(m.text(), /You're verified!/);
  } finally { await m.unmount(); s.restore(); }
});

test('a request that never answers ends at request()’s deadline as a retry, not a spinner', async () => {
  // request() rejects with timeoutError after DEFAULT_TIMEOUT_MS; the page is handed that error.
  const { m, s } = await open(async () => { throw timeoutError('/auth/verify-email', 30000, 'GET'); });
  try {
    assert.doesNotMatch(m.text(), /Loading\.\.\./);
    assert.equal(m.props(kindOf(m))['data-kind'], 'server');
    assert.ok(m.nodes().some((n) => n.tagName === 'BUTTON' && m.props(n)?.['data-testid'] === 'verify-email-retry'));
  } finally { await m.unmount(); s.restore(); }
});

test('an expired link still says it expired, and offers a new link that is sent as asked', async () => {
  // Mutation checked: the resend form not drawn for expired → no form.
  const { m, s } = await open(async () => { throw httpError(400, 'Verification link has expired. Please request a new one.'); });
  try {
    assert.equal(m.props(kindOf(m))['data-kind'], 'expired');
    assert.match(m.text(), /This link has expired/);
    assert.equal(m.nodes().some((n) => m.props(n)?.['data-testid'] === 'verify-email-retry'), false, 'no retry for a link that cannot work');
    const form = m.nodes().find((n) => m.props(n)?.['data-testid'] === 'verify-email-resend');
    assert.ok(form, 'resend is offered');
    const input = m.nodes().find((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'email');
    await act(async () => { m.props(input).onChange({ target: { value: 'reader@example.invalid' } }); });
    await act(async () => { await m.props(form).onSubmit({ preventDefault() {} }); });
    assert.deepEqual(s.calls.at(-1), ['resend', 'reader@example.invalid']);
    assert.match(m.text(), /sent/);
  } finally { await m.unmount(); s.restore(); }
});

test('the static verify-email.html is gone, and nothing builds it back', () => {
  // Mutation checked: the file restored → this fails.
  assert.equal(existsSync(new URL('frontend/public/verify-email.html', ROOT)), false);
  const app = readFileSync(new URL('frontend/src/App.jsx', ROOT), 'utf8');
  assert.match(app, /path="\/verify-email" element=\{<VerifyEmailPage \/>\}/, 'the React page owns /verify-email');
});

test('/network-intro/:token says the link is retired, with no error text and no API call', () => {
  // Mutation checked: the old page restored → it calls api.networkIntros, which the namespace guard and this fail.
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: ['/network-intro/abc'] }, React.createElement(NetworkIntroReviewPage)));
  assert.match(html, /This introduction link is no longer used/);
  assert.doesNotMatch(html, /Cannot read|undefined|TypeError/);
  const src = readFileSync(new URL('frontend/src/pages/NetworkIntroReviewPage.jsx', ROOT), 'utf8');
  // Its header comment names the retired family; the code imports no client and calls no method.
  assert.doesNotMatch(src, /from\s+['"][^'"]*lib\/api|\bapi\.\w+\.\w+\(/);
});
