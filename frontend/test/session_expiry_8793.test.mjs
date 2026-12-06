/**
 * D8793 part 4 (#8793, canvas SXP-00 to SXP-13, the owner's answers A in D8793-p3) — the session-expiry screens,
 * the inactivity fix and the sanitized capture, built.
 *
 *   - the sign-in page's words for each arrival (SXP-02 to SXP-05, SXP-09);
 *   - a sign-out chosen in one tab reads "… in another tab." in the others (Q4 A, Q5 A);
 *   - the inactivity clock: activity in any tab counts (Q1 A), and the sign-out lands at 20 minutes with a live
 *     countdown (Q2 A) — the hook is driven with a fake clock, and before this part it signed out at 39 minutes;
 *   - the Restored status, the Not available panel and the account-unreadable alert (SXP-06, SXP-07);
 *   - the session-end capture carries a route pattern, never a path (SXP-13).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/session_expiry_8793.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';

const restoreDoc = installDocument('', { focus: true });
const {
  SESSION_ENDED_BACK, SESSION_ENDED_HEADING, SESSION_IDLE_BACK, SESSION_IDLE_PLAIN, SIGNED_OUT,
  SIGNED_OUT_ELSEWHERE, SIGNED_OUT_HERE, chosenSignOutPath, clearSessionEnded, markSessionEnded,
  markRestoredArrival, sessionEndedRecently, sessionEndedRedirectAfter401, sessionNoticeFor, signedOutRedirectFor,
} = await import('../src/lib/pendingNext.js');
const {
  LAST_ACTIVITY_KEY, inactivityPhase, latestActivity, readSharedActivity,
} = await import('../src/lib/inactivity.js');
const { default: useInactivityTimeout } = await import('../src/hooks/useInactivityTimeout.js');
const { default: InactivityWarningModal, INACTIVITY_WORDS, countdownAnnouncement, countdownWord } = await import('../src/components/InactivityWarningModal.jsx');
const { ARRIVAL_WORDS, ArrivalRestored, DestinationNotAvailable, SessionArrival, drawsOwnRestored, switchAccountHref } = await import('../src/components/SessionArrival.jsx');
const { RESTORED_LINES } = await import('../src/pages/research/CompaniesAccess.jsx');
const { countOpenTabs, routePatternOf, sessionEndFields } = await import('../src/lib/sessionEnd.js');

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const T0 = Date.parse('2026-12-04T12:00:00Z');
const MIN = 60 * 1000;
test.after(() => restoreDoc());

// ------------------------------------------------------------------ the sign-in page's words

test('each arrival has its own word and sentence; an ordinary visit and an unknown flag claim nothing', () => {
  assert.deepEqual(sessionNoticeFor('/hq', '?next=%2Fhq&ended=1'), { kind: 'ended', word: 'Session ended', text: SESSION_ENDED_BACK });
  assert.equal(SESSION_ENDED_BACK, 'Your session ended, so you were signed out. Sign in again to go back to the page you were on.');
  assert.deepEqual(sessionNoticeFor('/hq', '?next=%2Fhq&ended=idle'), { kind: 'idle', word: 'Signed out · no activity', text: SESSION_IDLE_BACK });
  assert.equal(sessionNoticeFor(null, '?ended=idle').text, SESSION_IDLE_PLAIN);
  assert.equal(SESSION_IDLE_PLAIN, 'You were signed out after a period without activity, to protect your account. Sign in again to continue.');
  assert.equal(sessionNoticeFor('/grow/reporting', '?ended=1').text, 'Your session ended. Sign in again to go back to Grow.', 'D7178’s line is kept');
  assert.deepEqual(sessionNoticeFor(null, '?signed_out=1'), { kind: SIGNED_OUT, word: 'Signed out', text: SIGNED_OUT_HERE });
  assert.equal(SIGNED_OUT_HERE, "You signed out. Sign in again whenever you're ready.");
  assert.equal(sessionNoticeFor(null, '?signed_out=other').text, SIGNED_OUT_ELSEWHERE);
  assert.equal(SIGNED_OUT_ELSEWHERE, "You signed out in another tab. Sign in again whenever you're ready.");
  assert.equal(sessionNoticeFor(null, ''), null);
  assert.equal(sessionNoticeFor('/hq', '?ended=maybe'), null, 'Not recorded: an unknown flag draws the ordinary page');
  assert.equal(sessionNoticeFor(null, '?signed_out=yes'), null);
  assert.equal(SESSION_ENDED_HEADING, 'Sign in again to continue');
  assert.equal(chosenSignOutPath(), '/login?signed_out=1');
});

test('the sign-in page draws the h1 and notice the canvas names, and focus goes to the h1 it describes', () => {
  const login = read('frontend/src/pages/LoginPage.jsx');
  assert.match(login, /context \? `Sign in to continue to \$\{context\.area\.name\}` : \(ended && ended\.kind !== 'signed_out' \? SESSION_ENDED_HEADING : 'Sign in to Axal VC'\),\s*ended \? NOTICE_ID : undefined,/);
  assert.match(login, /const heading = \(text, describedBy\) => <h1 id=\{TITLE_ID\} tabIndex=\{-1\} className="signin-h1" aria-describedby=\{describedBy\}>/);
  assert.match(login, /const NOTICE_ID = 'sxp-nt';/);
  assert.match(login, /useEffect\(\(\) => \{ if \(ended\) document\.getElementById\(TITLE_ID\)\?\.focus\?\.\(\); \}, \[ended\]\);/);
});

// ------------------------------------------------------------------ other tabs (Q4 A, Q5 A)

test('a sign-out chosen in one tab reads "in another tab" in the others; a 401 just after it is that sign-out', () => {
  clearSessionEnded();
  const at = { pathname: '/admin/due-diligence' };
  markSessionEnded(SIGNED_OUT, T0);
  assert.equal(sessionEndedRecently(T0 + 1000), SIGNED_OUT);
  assert.equal(signedOutRedirectFor(at, T0 + 1000), '/login?signed_out=other');
  assert.equal(signedOutRedirectFor({ pathname: '/grow/reporting' }, T0 + 1000), `/login?next=${encodeURIComponent('/grow/reporting')}&signed_out=other`, 'the guard’s own kept area stays');
  assert.equal(sessionEndedRedirectAfter401(at, T0 + 2000), '/login?signed_out=other');
  assert.equal(sessionEndedRecently(T0 + 2000), SIGNED_OUT, 'the 401 did not turn the sign-out into "Session ended"');
  clearSessionEnded();
  assert.equal(sessionEndedRedirectAfter401(at, T0), `/login?next=${encodeURIComponent('/admin/due-diligence')}&ended=1`);
  assert.equal(sessionEndedRecently(T0 + 1), 'expired', 'an ordinary 401 leaves the "ended" marker');
  markSessionEnded(SIGNED_OUT, T0);
  assert.equal(sessionEndedRecently(T0 + 2 * MIN + 1), null, 'stale after two minutes, like the others');
  clearSessionEnded();
});

test('concurrent expired reads start one sign-in navigation and preserve the current page', async (t) => {
  const { request } = await import('../src/lib/api.js');
  const navigations = [];
  const previousLocation = globalThis.location;
  globalThis.location = {
    pathname: '/admin/due-diligence',
    search: '',
    set href(url) { navigations.push(url); },
  };
  t.after(() => {
    globalThis.location = previousLocation;
    clearSessionEnded();
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  const listener = t.mock.method(window, 'addEventListener');

  const reads = await Promise.allSettled([request('/settings/appearance'), request('/admin/due-diligence')]);
  assert.deepEqual(reads.map((read) => read.reason?.message), ['Session expired', 'Session expired']);
  const kept = '/login?next=%2Fadmin%2Fdue-diligence&ended=1';
  assert.deepEqual(navigations, [kept]);

  const [, reset] = listener.mock.calls.find(({ arguments: [event] }) => event === 'pagehide').arguments;
  reset();
  await assert.rejects(request('/admin/due-diligence'), { message: 'Session expired' });
  assert.deepEqual(navigations, [kept, kept], 'a restored page can start its own sign-in navigation');
});

// ------------------------------------------------------------------ the inactivity clock (Q1 A, Q2 A)

test('the clock: warning from 19 minutes, sign-out at 20, and the newest activity of any tab wins', () => {
  assert.equal(inactivityPhase({ last: T0, now: T0 + 19 * MIN - 1 }).phase, 'active');
  assert.equal(inactivityPhase({ last: T0, now: T0 + 19 * MIN - 1 }).msToWarning, 1);
  assert.deepEqual(inactivityPhase({ last: T0, now: T0 + 19 * MIN }), { phase: 'warning', msLeft: MIN, secondsLeft: 60 });
  assert.equal(inactivityPhase({ last: T0, now: T0 + 19 * MIN + 18_000 }).secondsLeft, 42);
  assert.equal(inactivityPhase({ last: T0, now: T0 + 20 * MIN }).phase, 'expired');
  assert.equal(inactivityPhase({ last: T0, now: T0 + 60 * MIN }).phase, 'expired', 'a tab that slept past the deadline signs out at once');
  assert.equal(latestActivity(T0, T0 + 5 * MIN, T0 + 6 * MIN), T0 + 5 * MIN, 'another tab’s later activity counts');
  assert.equal(latestActivity(T0 + 5 * MIN, T0, T0 + 6 * MIN), T0 + 5 * MIN);
  assert.equal(latestActivity(T0, null, T0 + 1), T0);
  assert.equal(latestActivity(T0 + MIN, null, T0), T0, 'never later than now');
  localStorage.setItem(LAST_ACTIVITY_KEY, String(T0 + 10 * MIN));
  assert.equal(readSharedActivity(T0), null, 'an activity far in the future is not trusted');
  localStorage.setItem(LAST_ACTIVITY_KEY, 'soon');
  assert.equal(readSharedActivity(T0), null);
  localStorage.setItem(LAST_ACTIVITY_KEY, String(T0));
  assert.equal(readSharedActivity(T0 + 1), T0);
  localStorage.removeItem(LAST_ACTIVITY_KEY);
});

test('the countdown reads m:ss and speaks only at 60, 30 and 10 seconds', () => {
  assert.equal(countdownWord(42), '0:42');
  assert.equal(countdownWord(60), '1:00');
  assert.equal(countdownWord(-3), '0:00');
  const said = new Set(Array.from({ length: 60 }, (_, i) => countdownAnnouncement(60 - i)));
  assert.equal(said.size, 3, 'three announcements in a minute, not sixty');
  assert.equal(countdownAnnouncement(31), 'You will be signed out in 1 minute.');
  assert.equal(countdownAnnouncement(30), 'You will be signed out in 30 seconds.');
  assert.equal(countdownAnnouncement(10), 'You will be signed out in 10 seconds.');
});

/** Mounts the real hook with a fake clock; `listeners` stands in for `window` events. */
async function mountClock(t, { now = T0 } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  localStorage.removeItem(LAST_ACTIVITY_KEY);
  const listeners = new Map();
  const prev = { add: globalThis.addEventListener, remove: globalThis.removeEventListener };
  globalThis.addEventListener = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); };
  globalThis.removeEventListener = (type, fn) => { listeners.get(type)?.delete(fn); };
  const timeouts = [];
  const seen = { current: null };
  function Probe() {
    seen.current = useInactivityTimeout({ timeoutMs: 20 * MIN, warningMs: MIN, onTimeout: (o) => timeouts.push({ at: Date.now(), o }) });
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(Probe)); });
  let closed = false;
  const c = {
    timeouts,
    state: () => seen.current,
    tick: (ms) => act(() => { t.mock.timers.tick(ms); }),
    fire: (type, e = {}) => act(() => { for (const fn of listeners.get(type) || []) fn({ type, ...e }); }),
    stay: () => act(() => { seen.current.stayLoggedIn(); }),
    async close() {
      if (closed) return;
      closed = true;
      await act(async () => root.unmount());
      globalThis.addEventListener = prev.add; globalThis.removeEventListener = prev.remove;
      t.mock.timers.reset();
    },
  };
  // A failed assertion still unmounts: the tab heartbeat's interval must not keep the run alive.
  t.after(() => c.close());
  return c;
}

test('the hook signs out at 20 minutes, not 39, and the countdown moves every second', async (t) => {
  const c = await mountClock(t);
  await c.tick(19 * MIN - 1);
  assert.equal(c.state().warningOpen, false);
  await c.tick(1);
  assert.equal(c.state().warningOpen, true, 'the warning opens at 19 minutes');
  assert.equal(c.state().secondsLeft, 60);
  await c.tick(18_000);
  assert.equal(c.state().secondsLeft, 42, 'the countdown is live');
  await c.fire('mousemove');
  await c.tick(42_000);
  assert.equal(c.timeouts.length, 1, 'signed out at 20 minutes; a stray movement under the warning does not dismiss it');
  assert.equal(c.timeouts[0].at - T0, 20 * MIN);
  assert.deepEqual(c.timeouts[0].o, { reason: 'inactivity', idleMs: 20 * MIN });
  assert.equal(c.state().warningOpen, false);
  await c.tick(20 * MIN);
  assert.equal(c.timeouts.length, 1, 'once');
  await c.close();
});

test('activity in another tab keeps this one signed in, and closes its warning', async (t) => {
  const c = await mountClock(t);
  await c.tick(10 * MIN);
  localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
  await c.fire('storage', { key: LAST_ACTIVITY_KEY });
  await c.tick(18 * MIN);
  assert.equal(c.state().warningOpen, false, 'activity at 10 minutes in another tab moved the deadline to 30');
  await c.tick(MIN + 30_000);
  assert.equal(c.state().warningOpen, true);
  localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
  await c.fire('storage', { key: LAST_ACTIVITY_KEY });
  assert.equal(c.state().warningOpen, false, 'the other tab’s activity closes this tab’s warning');
  await c.tick(19 * MIN);
  assert.equal(c.timeouts.length, 0);
  await c.stay();
  assert.equal(Number(localStorage.getItem(LAST_ACTIVITY_KEY)), Date.now(), '"Stay signed in" is activity every tab reads');
  await c.close();
});

test('the hook’s activity is throttled, written for the other tabs, and re-arms the clock', async (t) => {
  const c = await mountClock(t);
  await c.tick(5 * MIN);
  await c.fire('keydown');
  assert.equal(Number(localStorage.getItem(LAST_ACTIVITY_KEY)), T0 + 5 * MIN);
  await c.tick(500);
  await c.fire('keydown');
  assert.equal(Number(localStorage.getItem(LAST_ACTIVITY_KEY)), T0 + 5 * MIN, 'one write a second');
  await c.tick(19 * MIN - 500);
  assert.equal(c.state().warningOpen, true, 'warned 19 minutes after the last activity');
  await c.tick(MIN);
  assert.equal(c.timeouts[0].at - T0, 25 * MIN);
  await c.close();
});

// ------------------------------------------------------------------ the warning (SXP-08)

test('the warning reads the canvas, counts down, speaks politely and Esc means Stay', () => {
  const html = renderToStaticMarkup(React.createElement(InactivityWarningModal, { open: true, secondsLeft: 42, onStay() {}, onLogout() {} }));
  assert.match(html, /role="alertdialog"/);
  assert.ok(html.includes("You&#x27;re about to be signed out"));
  assert.ok(html.includes('For your security, we&#x27;ll sign you out after 20 minutes without activity in any Axal VC tab.'));
  assert.match(html, /Signing out in <span[^>]*>0:42<\/span>/);
  assert.match(html, /aria-live="polite"[^>]*>You will be signed out in 1 minute\.<\/p>/);
  assert.ok(html.includes('>Stay signed in<'));
  assert.ok(!html.includes('Stay logged in'));
  assert.equal(INACTIVITY_WORDS.leave, 'Log out now');
  assert.equal(renderToStaticMarkup(React.createElement(InactivityWarningModal, { open: false, secondsLeft: 42 })), '');
  let stayed = 0;
  const el = InactivityWarningModal({ open: true, secondsLeft: 9, onStay: () => { stayed += 1; } });
  el.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  el.props.onKeyDown({ key: 'Enter', preventDefault() {} });
  assert.equal(stayed, 1);
});

// ------------------------------------------------------------------ the return (SXP-06, SXP-07)

async function mount(element, url = '/') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: [url] }, element)); });
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  return {
    text: () => textOf(container), textOf,
    find: (id) => walk(container).find((n) => props(n)['data-testid'] === id),
    nodes: () => walk(container), props,
    close: () => act(async () => root.unmount()),
  };
}

test('Restored: said once on the page sign-in returned to, and never on another', async () => {
  assert.equal(ARRIVAL_WORDS.restored, RESTORED_LINES.page, 'the same words as Companies');
  markRestoredArrival('/due-diligence/templates');
  const other = await mount(React.createElement(ArrivalRestored, { path: '/network' }));
  assert.equal(other.find('arrival-restored'), undefined);
  await other.close();
  const v = await mount(React.createElement(ArrivalRestored, { path: '/due-diligence/templates' }));
  const status = v.find('arrival-restored');
  assert.equal(v.props(status).role, 'status');
  assert.match(v.text(), /RestoredSigned in\. This is the page you asked for\./);
  await v.close();
  const again = await mount(React.createElement(ArrivalRestored, { path: '/due-diligence/templates' }));
  assert.equal(again.find('arrival-restored'), undefined, 'spent');
  await again.close();
  assert.equal(drawsOwnRestored('/research/companies/company/x'), true);
  assert.equal(drawsOwnRestored('/research/funds'), false);
});

test('Not available: one panel for closed or gone, focus on its h1, home and a different account', async () => {
  const v = await mount(React.createElement(DestinationNotAvailable, { path: '/due-diligence/templates?x=1', home: '/grow' }));
  const text = v.text();
  assert.ok(text.includes('Not available'));
  assert.ok(text.includes("That page isn't available to this account"));
  assert.ok(text.includes("The page you were on before signing in isn't open to the account you signed in with, or it has been removed. Nothing from it is shown."));
  assert.doesNotMatch(text, /due-diligence|templates/, 'nothing from the page is shown');
  const h1 = v.nodes().find((n) => n.tagName === 'H1');
  assert.equal(document.activeElement, h1, 'focus moves to the h1');
  const links = v.nodes().filter((n) => n.tagName === 'A').map((n) => [v.props(n).href, v.textOf(n)]);
  assert.deepEqual(links.map((l) => l[1]), ['Go to your home', 'Sign in with a different account']);
  assert.deepEqual(links.map((l) => l[0]), ['/grow', `/login?next=${encodeURIComponent('/due-diligence/templates?x=1')}`]);
  await v.close();
  assert.equal(switchAccountHref('//evil.example/x'), '/login', 'an unsafe page is never carried');
});

test('Account unreadable: an alert with Retry, never "signed out"', async () => {
  const retries = [];
  let finishRead;
  const inFlight = new Promise(resolve => { finishRead = resolve; });
  const v = await mount(React.createElement(SessionArrival, { kind: 'unreadable', refresh: (options) => {
    retries.push(options);
    return inFlight;
  } }));
  assert.equal(v.props(v.find('account-unreadable')).role, 'alert');
  assert.ok(v.text().includes("We couldn't confirm your account just now. This page may show less until it loads."));
  assert.ok(v.text().includes('Unavailable'));
  assert.doesNotMatch(v.text(), /signed out/i);
  const button = () => v.nodes().find((n) => n.tagName === 'BUTTON');
  await act(async () => { v.props(button()).onClick(); });
  assert.deepEqual(retries, [{ force: true }]);
  assert.equal(v.props(button()).disabled, true);
  await act(async () => { finishRead(); });
  assert.equal(v.props(button()).disabled, false);
  await v.close();
});

test('the route guard says Not available on that arrival only; the shell draws Restored and the unreadable alert', () => {
  const app = read('frontend/src/App.jsx');
  const guard = app.slice(app.indexOf('function RoleGuard('), app.indexOf('function NotFoundOrNotAvailable('));
  const iNa = guard.indexOf('if (!pendingTarget && isRestoredArrival(path)) {');
  assert.ok(iNa > guard.indexOf('if (boundary) return'), 'the boundaries main already has come first');
  assert.ok(iNa > guard.indexOf('adminRefusal('), 'and the admin notices');
  assert.ok(iNa < guard.indexOf('return <Navigate to={defaultPath} replace />;'), 'before the silent redirect');
  assert.match(guard, /const path = pathname \+ search;/);
  assert.match(guard, /return sessionNotAvailable\(path, defaultPath\);/);
  assert.match(app, /<SessionNotice kind="not_available" path=\{path\} home=\{home\} \/>/);
  assert.match(guard, /<SessionNotice kind="restored" path=\{path\} \/>/);
  assert.match(app, /<Route path="\*" element=\{<NotFoundOrNotAvailable user=\{user\} \/>\} \/>/);
  assert.match(app, /\{identityUnread && <SessionNotice kind="unreadable" refresh=\{refreshIdentity\} \/>\}/);
  const auth = read('frontend/src/hooks/useAuthSync.jsx');
  assert.match(auth, /if \(!verifiedRef\.current && gen === sessionRef\.current\.gen && error\?\.message !== 'Session expired'\) setIdentityUnread\(true\);/);
});

// ------------------------------------------------------------------ the capture (SXP-13)

test('the capture: a route pattern, a tab count, the build and whole seconds — never a path, query or name', () => {
  assert.equal(routePatternOf('/research/companies/acme-labs'), '/research/companies/:id');
  assert.equal(routePatternOf('/due-diligence/templates?x=secret#h'), '/due-diligence/templates');
  assert.equal(routePatternOf('/deals/42/room'), '/deals/:id/:id');
  assert.equal(routePatternOf('/a/b/c/d/e/f/g/h'), '/a/b/:id/:id/:id/:id/…');
  assert.equal(routePatternOf('/Acme_Corp'), '/:id');
  assert.equal(routePatternOf(''), '/');
  assert.equal(countOpenTabs(T0, { a: T0 - 1000, b: T0 - 74_000, c: T0 - 80_000, d: 'x' }), 2);
  assert.equal(countOpenTabs(T0, {}), null, 'none recorded is not "zero tabs"');
  const f = sessionEndFields('idle', { pathname: '/hq/people/jane-doe', now: T0 + 90_500, loadedAt: T0, idleMs: 20 * MIN, tabs: 3, build: 'v8.3.26-alpha' });
  assert.deepEqual(f, { outcome: 'idle', build: 'v8.3.26-alpha', route: '/hq/people/:id', tabs: 3, open_s: 91, idle_s: 1200 });
  assert.equal(sessionEndFields('whatever', { build: '', tabs: null }).outcome, 'unknown');
  assert.equal(sessionEndFields('ended', { build: '', tabs: null }).build, 'unreleased');
  const wiring = read('frontend/src/lib/api.js');
  assert.match(wiring, /if \(!signInAgain\.includes\('signed_out='\)\) reportSessionOutcome\('ended'\);/);
  assert.match(read('frontend/src/hooks/useInactivityTimeout.js'), /const idleMs = now - last;\s*reportSessionOutcome\('idle', \{ idleMs \}\);\s*try \{ onTimeoutRef/);
  assert.match(read('frontend/src/lib/pendingNext.js'), /markSessionEnded\(SIGNED_OUT, now\);\s*reportSessionOutcome\('signed_out'\);/);
  assert.match(read('frontend/src/pages/founder/GrowBoundary.jsx'), /export \{ SessionArrival \} from '\.\.\/\.\.\/components\/SessionArrival\.jsx';/);
});
