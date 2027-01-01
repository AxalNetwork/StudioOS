/**
 * D10505 (#10505): an answer fetched for one member or one company is never shown, shared or
 * sent again for another. Two synthetic members and two companies, through the real request
 * layer and mounted components, because `request()` alone cannot show what is drawn.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act, useEffect, useState } from 'react';
import { ActiveCompanyContext, useActiveCompany } from '../src/contexts/ActiveCompanyContext.js';
import { AuthProvider, useAuth } from '../src/hooks/useAuthSync.jsx';
import CompanySwitcher, { useCompanySwitch } from '../src/ui/CompanySwitcher.jsx';
import NotificationBell from '../src/components/NotificationBell.jsx';
import { api, getActiveCompanyId, request, setActiveCompanyId, sharedRead } from '../src/lib/api.js';
import { shellRead } from '../src/lib/shellRead.js';
import { installDocument, mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const ANN = { id: 1, role: 'founder', name: 'Synthetic Ann' };
const BEN = { id: 2, role: 'founder', name: 'Synthetic Ben' };
const ONE = { id: 10, uid: 'co-one', company_name: 'Synthetic One' };
const TWO = { id: 20, uid: 'co-two', company_name: 'Synthetic Two' };
const json = (body, init) => new Response(JSON.stringify(body), init);
const limited = () => json({ error: 'rate_limited', message: 'Wait.' }, { status: 429, headers: { 'Retry-After': '1' } });
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** A network whose answers the test gives by hand, in any order. */
function network(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', (path, options = {}) => new Promise((resolve) => {
    calls.push({ path, method: options.method ?? 'GET', member: options.headers['X-StudioOS-Identity'] ?? null,
      company: options.headers['X-Company-Id'] ?? null, answer: (body, init) => resolve(body instanceof Response ? body : json(body, init)) });
  }));
  return calls;
}
function signedIn(t, user = ANN, company = ONE) {
  t.after(installDocument());
  localStorage.setItem('user', JSON.stringify(user));
  localStorage.setItem('token', `synthetic-${user.id}`);
  setActiveCompanyId(company?.id ?? null);
  t.after(() => setActiveCompanyId(null));
}
const signIn = (user) => { localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('token', `synthetic-${user.id}`); };
const signOut = () => { localStorage.removeItem('user'); localStorage.removeItem('token'); setActiveCompanyId(null); };

/* ------------------------------------------------------------- the retry */

const CHANGES = {
  'signs out': signOut,
  'signs in as someone else': () => { signOut(); signIn(BEN); },
  'switches company': () => setActiveCompanyId(TWO.id),
  'loses the company': () => setActiveCompanyId(null),
  'signs in as someone else in another tab': () => localStorage.setItem('user', JSON.stringify(BEN)),
};
for (const [name, change] of Object.entries(CHANGES)) {
  test(`a read waiting to retry is not sent again after the member ${name}`, async (t) => {
    signedIn(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const calls = network(t);
    const read = assert.rejects(request('/t/late', { timeoutMs: null }), { name: 'AbortError' });
    calls[0].answer(limited());
    await settle();
    change();
    t.mock.timers.tick(1000);
    await read;
    assert.equal(calls.length, 1);
  });
}

test('with nobody and nothing changed the retry goes, under the same member and company', async (t) => {
  signedIn(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = network(t);
  const read = request('/t/same', { timeoutMs: null });
  calls[0].answer(limited());
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  calls[1].answer({ ok: 1 });
  assert.deepEqual(await read, { ok: 1 });
  assert.deepEqual(calls.map((c) => [c.member, c.company]), [['1', '10'], ['1', '10']]);
});

test('a company chosen in another tab does not move this one', async (t) => {
  signedIn(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = network(t);
  const read = request('/t/tab', { timeoutMs: null });
  calls[0].answer(limited());
  await settle();
  localStorage.setItem('active_company_id', String(TWO.id));
  t.mock.timers.tick(1000);
  await settle();
  calls[1].answer({ ok: 1 });
  await read;
  assert.equal(calls[1].company, '10');
  assert.equal(getActiveCompanyId(), ONE.id);
});

for (const [name, change, sent] of [
  ['switches company', CHANGES['switches company'], 1],
  ['signs in as someone else in another tab', CHANGES['signs in as someone else in another tab'], 1],
  ['only gets a new token', () => localStorage.setItem('token', 'synthetic-renewed'), 2],
]) {
  test(`a write waiting for a step-up when the member ${name} is sent ${sent === 1 ? 'once' : 'again'}`, async (t) => {
    signedIn(t);
    const calls = network(t);
    let prompt = null;
    globalThis.CustomEvent ??= class { constructor(type, init) { Object.assign(this, { type, ...init }); } };
    window.dispatchEvent = (e) => { if (e.type === 'studioos:step_up_required') { e.detail.ack = true; prompt = e.detail; } return true; };
    window.setInterval ??= setInterval; window.clearInterval ??= clearInterval;
    const write = request('/t/pay', { method: 'POST', body: '{}' });
    const ended = write.then((v) => v, (e) => e);
    calls[0].answer({ code: 'step_up_required', message: 'Confirm.' }, { status: 403 });
    await new Promise((r) => setTimeout(r, 0));
    change();
    prompt.done(true);
    await new Promise((r) => setTimeout(r, 0));
    calls[1]?.answer({ paid: true });
    const out = await ended;
    assert.equal(calls.length, sent);
    if (sent === 1) assert.equal(out.name, 'AbortError'); else assert.deepEqual(out, { paid: true });
  });
}

/* ------------------------------------------------------- the shared read */

test('a read in flight is shared by one member in one company, and by nobody else', async (t) => {
  signedIn(t);
  const calls = network(t);
  const read = () => sharedRead('t:shared', () => request('/t/shared'));
  const first = read();
  assert.equal(read(), first);
  setActiveCompanyId(TWO.id);
  const other = read();
  signIn(BEN);
  const ben = read();
  assert.deepEqual(calls.map((c) => [c.member, c.company]), [['1', '10'], ['1', '20'], ['2', '20']]);
  calls[2].answer({ who: 'ben' }); calls[1].answer({ who: 'ann two' }); calls[0].answer({ who: 'ann one' });
  assert.deepEqual(await Promise.all([first, other, ben]), [{ who: 'ann one' }, { who: 'ann two' }, { who: 'ben' }]);
});

test('a read that failed is asked again, never filled from an earlier answer', async (t) => {
  signedIn(t);
  const calls = network(t);
  const read = () => sharedRead('t:failed', () => request('/t/failed'));
  const good = read(); calls[0].answer({ n: 1 }); await good;
  const bad = read(); calls[1].answer({ message: 'Unreadable.' }, { status: 503 });
  await assert.rejects(bad, { status: 503 });
  assert.equal(calls.length, 2);
});

/* --------------------------------------------------------- what is drawn */

/** A page as pages are written: it reads once when it mounts, and does not guard its own late answer. */
function Page({ read }) {
  const [said, setSaid] = useState('loading');
  useEffect(() => { read().then((d) => setSaid(d.who), (e) => setSaid(`failed ${e.name}`)); }, [read]);
  return h('p', null, `page: ${said}`);
}
/** The part of App.jsx that matters here: a page area keyed on the open company, a shell around it. */
function Shell({ read, control, children }) {
  const [company, setCompany] = useState(ONE);
  const [companies, setCompanies] = useState([ONE, TWO]);
  return h(ActiveCompanyContext.Provider, { value: { company, setCompany, companies, setCompanies } },
    h(Controls, { control }), children, h('div', { key: company?.id ?? 'none' }, h(Page, { read })));
}
function Controls({ control }) { control.current = { ...useCompanySwitch(), ...useActiveCompany() }; return null; }

async function mounted(t, element, user = ANN) {
  const m = await mountContracts(element, '/studio', user);
  t.after(() => m.unmount());
  return m;
}

test('App.jsx remounts the page area on the open company, as the shell in this file does', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /<div key=\{activeCompany\?\.id \?\? savedCompanyId \?\? 'none'\} data-app-main/);
});

for (const shared of [false, true]) {
  test(`a slow answer for the earlier company is never drawn after a switch, or after switching back${shared ? ' (shared read)' : ''}`, async (t) => {
    setActiveCompanyId(ONE.id); t.after(() => setActiveCompanyId(null));
    const calls = network(t), control = {};
    const plain = () => request('/t/page');
    const read = shared ? () => sharedRead('t:page', plain) : plain;
    const m = await mounted(t, h(Shell, { read, control }));
    await act(async () => control.current.switchTo(TWO));
    assert.deepEqual(calls.map((c) => c.company), ['10', '20']);
    calls[1].answer({ who: 'two' });
    await m.flush();
    calls[0].answer({ who: 'one' });
    await m.flush();
    assert.equal(m.text(), 'page: two');
    await act(async () => control.current.switchTo(ONE));
    assert.equal(m.text(), 'page: loading');
    calls[2].answer({ who: 'one again' });
    await m.flush();
    assert.equal(m.text(), 'page: one again');
  });
}

test('a page left and opened again draws its own read, and a stopped retry draws nothing', async (t) => {
  setActiveCompanyId(ONE.id); t.after(() => setActiveCompanyId(null));
  const calls = network(t), control = {};
  const read = () => request('/t/page');
  const m = await mounted(t, h(Shell, { read, control }));
  calls[0].answer(json({ message: 'Wait.' }, { status: 429, headers: { 'Retry-After': '0' } }));
  await act(async () => control.current.switchTo(TWO));
  for (let i = 0; i < 10; i += 1) await m.flush();
  assert.equal(calls.length, 2, 'the retry for the earlier company was not sent');
  assert.equal(m.text(), 'page: loading', 'and its stop is not drawn as a failure');
  calls[1].answer({ who: 'two' });
  await m.flush();
  assert.equal(m.text(), 'page: two');
});

/** RequireAuth's part: a signed-out member's pages are gone. */
function Gate({ read, control }) {
  const auth = useAuth();
  control.current = auth;
  return auth.user ? h(Page, { read }) : h('p', null, 'signed out');
}
test('a slow answer for the member who signed out is never drawn for the next one', async (t) => {
  setActiveCompanyId(null);
  const calls = network(t), control = {};
  const read = () => request('/t/page');
  const m = await mounted(t, h(AuthProvider, null, h(Gate, { read, control })));
  const pages = () => calls.filter((c) => c.path === '/api/t/page');
  await act(async () => { signOut(); control.current.setUser(null); });
  assert.equal(m.text(), 'signed out');
  await act(async () => { signIn(BEN); control.current.setUser(BEN); });
  pages()[0].answer({ who: 'ann' });
  calls.find((c) => c.path === '/api/auth/me').answer(ANN);
  await m.flush();
  assert.equal(m.text(), 'page: loading');
  assert.equal(control.current.user.id, BEN.id);
  pages()[1].answer({ who: 'ben' });
  await m.flush();
  assert.equal(m.text(), 'page: ben');
  assert.deepEqual(pages().map((c) => c.member), ['1', '2']);
});

/* ------------------------------------------------------------- the shell */

test('a shell read stopped by a switch is read again for the company now open; a change of member is not', async (t) => {
  signedIn(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = network(t);
  const read = shellRead(() => sharedRead('t:shell', () => request('/t/shell', { timeoutMs: null })));
  calls[0].answer(limited()); await settle();
  setActiveCompanyId(TWO.id);
  t.mock.timers.tick(1000); await settle();
  assert.deepEqual(calls.map((c) => c.company), ['10', '20']);
  calls[1].answer(limited()); await settle();
  signIn(BEN);
  t.mock.timers.tick(1000);
  await assert.rejects(read, { name: 'AbortError' });
  assert.equal(calls.length, 2);
});

test('every read the shell makes outside the page area is read again after a switch', async (t) => {
  signedIn(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { billingAlertsApi } = await import('../src/lib/api/billingAlerts.js');
  const { wellbeingReflectionsApi } = await import('../src/lib/api/wellbeingReflections.js');
  const { licenceAccountApi } = await import('../src/lib/api/licenceAccount.js');
  const reads = {
    getMe: api.getMe, getExplainersDismissed: api.getExplainersDismissed, getAppearanceSettings: api.getAppearanceSettings,
    myLicence: api.myLicence, onboardingGetProgress: api.onboardingGetProgress, getMyPersonas: api.getMyPersonas,
    listMyCompanies: api.listMyCompanies, listNotifications: api.listNotifications, notificationsUnreadCount: api.notificationsUnreadCount,
    alerts: billingAlertsApi.list, today: wellbeingReflectionsApi.today, needs: licenceAccountApi.needs,
  };
  const calls = network(t);
  for (const [name, read] of Object.entries(reads)) {
    calls.length = 0;
    setActiveCompanyId(null); // the first load, before the switcher has chosen
    const out = read();
    calls[0].answer(limited()); await settle();
    setActiveCompanyId(ONE.id);
    t.mock.timers.tick(1000); await settle();
    assert.deepEqual(calls.map((c) => c.company), [null, '10'], name);
    calls[1].answer({ name });
    assert.deepEqual(await out, { name }, name);
  }
});

test('the bell keeps its count when a switch stops its retry', async (t) => {
  setActiveCompanyId(ONE.id); t.after(() => setActiveCompanyId(null));
  const calls = network(t), control = {};
  const m = await mounted(t, h(Shell, { read: () => new Promise(() => {}), control }, h(NotificationBell, {})));
  const counts = () => calls.filter((c) => c.path === '/api/notifications/unread-count');
  counts()[0].answer(json({ message: 'Wait.' }, { status: 429, headers: { 'Retry-After': '0' } }));
  await act(async () => control.current.switchTo(TWO));
  for (let i = 0; i < 50 && counts().length < 2; i += 1) await m.flush();
  assert.deepEqual(counts().map((c) => c.company), ['10', '20']);
  counts()[1].answer({ count: 4 });
  await m.flush();
  assert.match(m.text(), /4/);
});

test('a company list that was out while a company was created does not undo it', async (t) => {
  setActiveCompanyId(ONE.id); t.after(() => setActiveCompanyId(null));
  const NEW = { id: 30, uid: 'co-new', company_name: 'Synthetic New' };
  const calls = network(t), control = {};
  const m = await mounted(t, h(Shell, { read: () => new Promise(() => {}), control }, h(CompanySwitcher, { role: 'founder' })));
  const lists = () => calls.filter((c) => c.path === '/api/company/memberships');
  await act(async () => control.current.switchTo(NEW)); // what create() does once the company exists
  lists()[0].answer([ONE, TWO]); // the list as it was before
  await m.flush();
  assert.equal(getActiveCompanyId(), NEW.id);
  assert.equal(lists().length, 2);
  lists()[1].answer([ONE, TWO, NEW]);
  await m.flush();
  assert.equal(getActiveCompanyId(), NEW.id);
  assert.match(m.text(), /Synthetic New/);
  assert.deepEqual(control.current.companies.map((c) => c.id), [10, 20, 30]);
});
