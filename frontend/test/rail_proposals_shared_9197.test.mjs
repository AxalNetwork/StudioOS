// D9197: the rail's proposals read is shared while in flight, and never cached past it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { fillsApi } from '../src/lib/api/fills.js';
import { setActiveCompanyId } from '../src/lib/api.js';
import { installDocument } from './_contracts_dom.mjs';

const json = (body, init) => new Response(JSON.stringify(body), init);

test('two identical reads in flight make one request; another page, option or status does not share it', async (t) => {
  t.after(installDocument());
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path) => { calls.push(path); return json({ proposals: [] }); });
  const page = 'Founder · Network';
  const [a, b] = await Promise.all([
    railProposalsApi.list({ page, status: 'proposed' }),
    railProposalsApi.list({ page, status: 'proposed' }),
  ]);
  assert.deepEqual(a, { proposals: [] });
  assert.equal(a, b, 'both callers get the one answer');
  assert.equal(calls.length, 1);
  await Promise.all([
    railProposalsApi.list({ page: 'Founder · Studio', status: 'proposed' }),
    railProposalsApi.list({ page, status: 'accepted' }),
    railProposalsApi.list({ option: 'brief', status: 'proposed' }),
  ]);
  assert.equal(calls.length, 4, 'a different query is its own read');
});

test('nothing is kept once a read settles: a read after a decide, or after a failure, goes to the Worker again', async (t) => {
  t.after(installDocument());
  const calls = [];
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options?.method ?? 'GET', path]);
    if ((options?.method ?? 'GET') === 'POST') return json({ proposal: { uid: 'p1', status: 'accepted' } });
    if (fail) { fail = false; return json({ error: 'unavailable' }, { status: 503 }); }
    return json({ proposals: [{ uid: 'p2' }] });
  });
  const page = 'Founder · Network';
  await assert.rejects(railProposalsApi.list({ page, status: 'proposed' }));
  assert.deepEqual(await railProposalsApi.list({ page, status: 'proposed' }), { proposals: [{ uid: 'p2' }] }, 'a failure is not remembered');
  await railProposalsApi.decide('p1', 'accept');
  await railProposalsApi.list({ page, status: 'proposed' });
  assert.deepEqual(calls.map(([m]) => m), ['GET', 'GET', 'POST', 'GET'], 'the read after the decide is its own request');
});

test('a company switch while a read is in flight never reuses it: each company gets its own request and answer', async (t) => {
  t.after(installDocument());
  t.after(() => setActiveCompanyId(null));
  const calls = [];
  const release = [];
  t.mock.method(globalThis, 'fetch', (path, options) => {
    const company = new Headers(options?.headers).get('X-Company-Id');
    calls.push(company);
    return new Promise((resolve) => release.push(() => resolve(json({ proposals: [{ uid: `for-${company}` }] }))));
  });
  const page = 'Founder · Network';
  setActiveCompanyId(10);
  const first = railProposalsApi.list({ page, status: 'proposed' });
  setActiveCompanyId(11);
  const second = railProposalsApi.list({ page, status: 'proposed' });
  // Back to company 10 while its read is still in flight: that read is shared again.
  setActiveCompanyId(10);
  const third = railProposalsApi.list({ page, status: 'proposed' });
  assert.deepEqual(calls, ['10', '11'], 'one request per company, none shared across the switch');
  release.forEach((go) => go());
  assert.deepEqual(await first, { proposals: [{ uid: 'for-10' }] });
  assert.deepEqual(await second, { proposals: [{ uid: 'for-11' }] });
  assert.equal(await third, await first);
});

test('a member switch while a read is in flight never reuses it: each member gets its own request and answer', async (t) => {
  // Registered first, so it runs before installDocument's teardown takes localStorage away.
  t.after(() => { localStorage.removeItem('user'); setActiveCompanyId(null); });
  t.after(installDocument());
  setActiveCompanyId(10);
  const calls = [];
  const release = [];
  t.mock.method(globalThis, 'fetch', (path, options) => {
    const member = new Headers(options?.headers).get('X-StudioOS-Identity');
    calls.push(member);
    return new Promise((resolve) => release.push(() => resolve(json({ proposals: [{ uid: `for-${member}` }] }))));
  });
  const page = 'Founder · Network';
  // Same company and query; only the signed-in member differs.
  localStorage.setItem('user', JSON.stringify({ id: 7 }));
  const first = railProposalsApi.list({ page, status: 'proposed' });
  localStorage.setItem('user', JSON.stringify({ id: 8 }));
  const second = railProposalsApi.list({ page, status: 'proposed' });
  assert.deepEqual(calls, ['7', '8'], 'one request per member, none shared across the switch');
  release.forEach((go) => go());
  assert.deepEqual(await first, { proposals: [{ uid: 'for-7' }] });
  assert.deepEqual(await second, { proposals: [{ uid: 'for-8' }] });
});

for (const lost of [false, true]) {
  test(`a read made after a decide ${lost ? 'whose answer was lost' : 'has answered'} does not join one that left before it`, async (t) => {
    t.after(installDocument());
    const release = [];
    t.mock.method(globalThis, 'fetch', (path, options) => {
      if ((options?.method ?? 'GET') === 'POST') return lost ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(json({ proposal: { uid: 'p2', status: 'accepted' } }));
      const n = release.length + 1;
      return new Promise((resolve) => release.push(() => resolve(json({ proposals: [{ uid: `read-${n}` }] }))));
    });
    const page = 'Founder · Network';
    const before = railProposalsApi.list({ page, status: 'proposed' });
    const decide = railProposalsApi.decide('p2', 'accept');
    if (lost) await assert.rejects(decide); else await decide;
    const after = railProposalsApi.list({ page, status: 'proposed' });
    const again = railProposalsApi.list({ page, status: 'proposed' });
    assert.equal(release.length, 2, 'the older read is not reused, and the newer one is shared');
    release.forEach((go) => go());
    assert.deepEqual(await before, { proposals: [{ uid: 'read-1' }] });
    assert.deepEqual(await after, { proposals: [{ uid: 'read-2' }] });
    assert.equal(await again, await after);
  });
}

for (const [name, write] of [['run', () => fillsApi.run({ page: 'p', option: 'draft:intro' })], ['record', () => fillsApi.record({})], ['acceptRows', () => fillsApi.acceptRows({})]]) {
  for (const lost of [false, true]) {
    test(`a read made after fills ${name} ${lost ? 'whose answer was lost' : 'has answered'} does not join one that left before it`, async (t) => {
      t.after(installDocument());
      const release = [];
      t.mock.method(globalThis, 'fetch', (path, options) => {
        if ((options?.method ?? 'GET') === 'POST') {
          if (lost) return Promise.reject(new TypeError('Failed to fetch'));
          return Promise.resolve(name === 'run' ? new Response('event: done\ndata: {}\n\n') : json({ outcomes: [] }));
        }
        return new Promise((resolve) => release.push(() => resolve(json({ proposals: [] }))));
      });
      const ask = () => railProposalsApi.list({ page: 'Founder · Network', status: 'proposed' });
      const before = ask();
      if (lost) await assert.rejects(write()); else await write();
      const after = ask();
      assert.equal(release.length, 2, 'the older read is not reused');
      release.forEach((go) => go());
      await Promise.all([before, after]);
    });
  }
}
