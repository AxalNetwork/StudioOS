import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h, useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { ActiveCompanyContext } from '../src/contexts/ActiveCompanyContext.js';
import DealPreparationsPage from '../src/pages/admin/deals/DealPreparationsPage.jsx';
import adminDealPreparationsRoutes from '../src/routes/adminDealPreparations.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const A = 'draft-test-a';
const B = 'draft-test-b';
const actor = { role: 'admin', name: 'Synthetic reviewer', id: 7 };
const detail = (uid, revision, content, extra = {}) => ({
  preparation: { uid, preparation_state: 'draft', publication_state: 'unreleased', content },
  revision, revision_no: revision, saved_at: '2026-11-30 09:00:00', warnings: ['closing_deadline_missing'],
  issuer: { company_id: 41, company_name: 'Synthetic issuer', project_id: 17, project_name: uid, drift: 'same' },
  capabilities: ['read', 'edit'], ...extra,
});
const saved = (uid, revision) => Response.json({
  preparation_uid: uid, revision, revision_no: revision, saved_at: '2026-11-30 09:01:00',
});
const bad = (status, code, extra = {}) => Response.json({ error: code, ...extra }, { status });
const emptyPage = { items: [], total: 0, next_cursor: null };
const urlOf = (raw) => new URL(raw, 'https://example.test');
const defer = () => {
  let resolve;
  const promise = new Promise((ready) => { resolve = ready; });
  return { promise, resolve };
};

function scenario(currentActor = actor, tools = {}) {
  return function Scenario() {
    tools.navigate = useNavigate();
    const [company, setCompany] = useState(null);
    tools.setCompany = setCompany;
    return h(ActiveCompanyContext.Provider, { value: { company } },
      h(Routes, null,
        h(Route, { path: '/admin/deals', element: h(DealPreparationsPage, { actor: currentActor, screen: 'queue' }) }),
        h(Route, { path: '/admin/deals/new', element: h(DealPreparationsPage, { actor: currentActor, screen: 'new' }) }),
        h(Route, { path: '/admin/deals/:dealId', element: h(DealPreparationsPage, { actor: currentActor, screen: 'editor' }) }),
      ));
  };
}

async function withPage(path, fn, Component = scenario()) {
  const page = await mountContracts(h(Component), path);
  try { await page.flush(); await fn(page); }
  finally { await page.unmount(); }
}
function input(page, label) {
  const search = page.nodes().find((node) => node.tagName === 'LABEL' && page.props(node)?.children === label);
  const id = page.props(search)?.htmlFor;
  const control = page.nodes().find((node) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName) && page.props(node)?.id === id);
  assert.ok(id && control, 'input for ' + label);
  return page.props(control);
}
async function change(page, label, value) {
  await act(async () => input(page, label).onChange({ target: { value } }));
}
async function follow(page, href) {
  const link = page.nodes().find((node) => page.props(node)?.href === href);
  assert.ok(link, 'link to ' + href);
  await act(async () => page.props(link).onClick({ button: 0, preventDefault() {} }));
  await page.flush();
}

test('#5460 routes register lazily under the admin role and keep existing investor routes separate', () => {
  const guard = [];
  adminDealPreparationsRoutes({ user: actor, guard: (roles, page) => { guard.push({ roles, screen: page.props.screen }); return page; } });
  assert.deepEqual(guard, ['queue', 'new', 'editor'].map((screen) => ({ roles: ['admin'], screen })));
});

test('#5460 queue reads a bookmarked scope and pages without showing false zero on failure', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const url = urlOf(raw);
    // D5457 part 3: the page's release checks are their own read (deal_queue_readiness_5457_p3 covers them).
    if (url.pathname === '/api/admin/deals/queue/readiness') return Response.json({ items: [] });
    calls.push(url.pathname + url.search);
    assert.equal(url.pathname, '/api/admin/deals');
    if (url.searchParams.has('cursor')) return bad(503, 'down');
    return Response.json({ items: [{ uid: A, company_id: 41, project_id: 17, preparation_state: 'draft', publication_state: 'unreleased' }], total: 27, next_cursor: 'next-page' });
  });
  await withPage('/admin/deals?state=draft', async (page) => {
    assert.deepEqual(calls, ['/api/admin/deals?state=draft&limit=25']);
    assert.match(page.text(), /27 preparations/);
    assert.match(page.text(), /Project #17.*Preparation.*Draft.*Publication.*Unreleased/);
    await follow(page, '/admin/deals?state=draft&cursor=next-page');
    assert.equal(calls.at(-1), '/api/admin/deals?state=draft&limit=25&cursor=next-page');
    assert.match(page.text(), /could not be read|Unavailable/);
    assert.doesNotMatch(page.text(), /27 preparations|0 preparations|No preparations|Project #17/);
  });
});

test('#5460 new draft checks private access, uses the selected project issuer, and replays an unknown create', async (t) => {
  const calls = [];
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    const url = urlOf(raw);
    calls.push([url.pathname, init.method ?? 'GET']);
    if (init.method === 'POST') {
      posts.push(JSON.parse(init.body));
      return posts.length === 1 ? bad(503, 'create_outcome_unknown') : saved(A, 1);
    }
    if (url.pathname === '/api/admin/deals/pickers/projects') {
      return Response.json({ items: [{ id: 17, company_id: 41, company_name: 'Synthetic issuer', company_archived: false, name: 'Synthetic project' }], next_cursor: null });
    }
    if (url.pathname.endsWith(A)) return Response.json(detail(A, 1, { currency: 'USD' }));
    throw new Error('Unexpected read');
  });
  await withPage('/admin/deals/new', async (page) => {
    // D5456 part 3: the gated picker route is the only read; the broader `GET /api/projects` is never asked.
    assert.deepEqual(calls, [['/api/admin/deals/pickers/projects', 'GET']]);
    const radio = page.nodes().find((node) => page.props(node)?.name === 'picker-projects');
    await act(async () => page.props(radio).onChange());
    await page.click('Create private draft');
    assert.match(page.text(), /outcome could not be confirmed/);
    await page.click('Check create outcome');
    await page.flush();
    assert.deepEqual(posts[1], posts[0]);
    assert.equal(posts[0].company_id, 41);
    assert.equal(posts[0].project_id, 17);
    assert.equal(posts[0].new_round, false);
    assert.match(page.text(), /Private revision 1/);
  });
});

test('#5460 serialized saves preserve typing while a PATCH is pending and advance its revision token', async (t) => {
  const first = defer();
  const patches = [];
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method !== 'PATCH') return Response.json(detail(A, 1, { title: 'Original' }));
    patches.push(JSON.parse(init.body));
    return patches.length === 1 ? first.promise : saved(A, 3);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    // Mock setTimeout only for the debounce: page.flush() waits on a real
    // zero-delay timer, so the clock is handed back before anything flushes.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await change(page, 'Title', 'First edit');
      assert.equal(patches.length, 0);
      await act(async () => { t.mock.timers.tick(749); });
      assert.equal(patches.length, 0, 'no save before the debounce elapses');
      await act(async () => { t.mock.timers.tick(1); });
    } finally { t.mock.timers.reset(); }
    assert.equal(patches.length, 1);
    await change(page, 'Title', 'Later edit');
    assert.equal(patches.length, 1);
    await act(async () => first.resolve(saved(A, 2)));
    assert.equal(input(page, 'Title').value, 'Later edit');
    await page.click('Save changes');
    assert.deepEqual(patches.map(({ expected_revision, changes }) => [expected_revision, changes]), [
      [1, { title: 'First edit' }], [2, { title: 'Later edit' }],
    ]);
    assert.notEqual(patches[0].operation_key, patches[1].operation_key);
    assert.match(page.text(), /Private revision 3/);
  });
});

test('#5460 a lost save replays frozen bytes, and conflict recovery rebases only local edits', async (t) => {
  const patches = [];
  const recent = detail(A, 4, { title: 'Theirs', sector: 'Their new sector', discount_pct: 0 });
  let fullReads = 0;
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method !== 'PATCH') return Response.json(++fullReads === 1 ? detail(A, 1, { title: 'Original', sector: 'Their old sector' }) : recent);
    patches.push(JSON.parse(init.body));
    if (patches.length === 1) return bad(503, 'save_outcome_unknown');
    if (patches.length === 2) return bad(409, 'revision_conflict', { current: { revision: 4, revision_no: 4 } });
    return saved(A, 5);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    await change(page, 'Title', 'Attempted');
    await page.click('Save changes');
    await change(page, 'Title', 'My later text');
    await page.click('Check save outcome');
    assert.deepEqual(patches[1], patches[0], 'retry the same operation even after another edit');
    assert.match(page.text(), /Latest reported revision 4/);
    assert.equal(input(page, 'Title').value, 'My later text');
    await page.click('Reapply edits to latest');
    assert.equal(input(page, 'Title').value, 'My later text');
    assert.equal(input(page, 'Sector').value, 'Their new sector');
    assert.equal(patches.length, 2, 'recovery needs explicit review and save');
    await page.click('Save changes');
    assert.deepEqual(patches[2].changes, { title: 'My later text' });
    assert.equal(patches[2].expected_revision, 4);
  });
});

test('#5460 old detail reads cannot replace a newer route and refused preview carries no private contents', async (t) => {
  const old = defer();
  const tools = {};
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const path = urlOf(raw).pathname;
    if (path.endsWith(A)) return old.promise;
    if (path.endsWith(B)) return Response.json(detail(B, 2, { title: 'PRIVATE FIXTURE' }));
    // D5460-p2: the preview section reads the server's simulated preview; a refusal shows as refused, nothing else.
    if (path.endsWith(B + '/preview')) return bad(403, 'not_permitted');
    throw new Error('Unexpected read ' + path);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    await act(async () => tools.navigate('/admin/deals/' + B + '?section=preview'));
    await page.flush();
    assert.match(page.text(), /Investor preview/);
    assert.match(page.text(), /cannot read this private workspace/);
    assert.doesNotMatch(page.text(), /simulated, not published/);
    assert.doesNotMatch(page.text(), /PRIVATE FIXTURE|Save changes/);
    await act(async () => old.resolve(Response.json(detail(A, 1, { title: 'OUTDATED FIXTURE' }))));
    await follow(page, '/admin/deals/' + B);
    assert.equal(input(page, 'Title').value, 'PRIVATE FIXTURE');
    assert.doesNotMatch(page.text(), /OUTDATED FIXTURE/);
  }, scenario(actor, tools));
});

test('#5460 refuses private data and skips broader picker reads for a refused session', async (t) => {
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    reads.push(urlOf(raw).pathname);
    return bad(403, 'not_permitted');
  });
  await withPage('/admin/deals/new', async (page) => {
    assert.match(page.text(), /cannot read this private workspace/);
    assert.doesNotMatch(page.text(), /Search projects|Create private draft/);
    assert.deepEqual(reads, ['/api/admin/deals/pickers/projects']);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    assert.match(page.text(), /cannot read this private workspace/);
    assert.doesNotMatch(page.text(), /Save changes/);
  });
});

test('#5460 a company-context change retires an old save acknowledgment and its draft text', async (t) => {
  const response = defer();
  const tools = {};
  let reads = 0;
  let patches = 0;
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method === 'PATCH') { patches += 1; return response.promise; }
    return Response.json(++reads === 1
      ? detail(A, 1, { title: 'Old company' })
      : detail(A, 8, { title: 'Current company' }));
  });
  await withPage('/admin/deals/' + A, async (page) => {
    await change(page, 'Title', 'Old local edit');
    const save = page.nodes().find((node) => node.tagName === 'BUTTON' && page.props(node)?.children === 'Save changes');
    await act(async () => {
      page.props(save).onClick();
      page.props(save).onClick();
    });
    assert.equal(patches, 1, 'duplicate clicks share the write lock');
    await act(async () => tools.setCompany({ id: 19 }));
    await page.flush();
    await act(async () => response.resolve(saved(A, 2)));
    assert.equal(input(page, 'Title').value, 'Current company');
    assert.match(page.text(), /Private revision 8/);
    assert.doesNotMatch(page.text(), /Private revision 2|Old local edit/);
  }, scenario(actor, tools));
});

test('#5460 field refusals, zero percent and manual evidence use the existing save contract', async (t) => {
  const patches = [];
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    // D5457 part 2: Evidence & documents also reads readiness and a source page; both are refused here.
    if (/\/(readiness|sources\/)/.test(urlOf(raw).pathname)) return bad(503, 'readiness_unavailable');
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method !== 'PATCH') return Response.json(detail(A, 1, {}));
    patches.push(JSON.parse(init.body));
    if (patches.length === 1) return bad(422, 'invalid_fields', { fields: { discount_pct: 'percent_out_of_range' } });
    return saved(A, patches.length);
  });
  await withPage('/admin/deals/' + A + '?section=terms', async (page) => {
    await change(page, 'Discount (%)', '101');
    await page.click('Save changes');
    assert.equal(input(page, 'Discount (%)')['aria-invalid'], true);
    assert.match(page.text(), /Enter a percentage from 0 to 100/);
    await change(page, 'Discount (%)', '0');
    await page.click('Save changes');
    assert.deepEqual(patches[1].changes, { discount_pct: 0 });
    await follow(page, '/admin/deals/' + A + '?section=evidence');
    await page.click('Add reference');
    await page.fill('Kind', 'quoted');
    await page.fill('Source', 'Synthetic source');
    await page.click('Save changes');
    assert.deepEqual(patches[2].changes, {
      evidence_refs: [{ field: null, kind: 'quoted', source: 'Synthetic source', url: null }],
    });
    assert.equal(patches[2].expected_revision, 2);
  });
});

test('#5460 leave warning keeps an edited draft open until local edits are discarded', async t => {
  const tools = {};
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.notEqual(init.method, 'PATCH');
    return Response.json(urlOf(raw).pathname.endsWith(A)
      ? detail(A, 1, { title: 'Saved title' })
      : emptyPage);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    await change(page, 'Title', 'Unsaved title');
    await act(async () => tools.navigate('/admin/deals'));
    assert.match(page.text(), /You have unsaved changes/);
    assert.equal(input(page, 'Title').value, 'Unsaved title');
    await page.click('Keep editing');
    assert.equal(input(page, 'Title').value, 'Unsaved title');
    await act(async () => tools.navigate('/admin/deals'));
    await page.click('Discard local changes');
    assert.equal(input(page, 'Title').value, 'Saved title');
    await act(async () => tools.navigate('/admin/deals'));
    assert.doesNotMatch(page.text(), /You have unsaved changes/);
    assert.match(page.text(), /preparation/i);
  }, scenario(actor, tools));
});

// #5460 acceptance: session expiry and duplicate clicks keep identities and retries safe.
const saveButton = (page) => page.nodes().find((node) => node.tagName === 'BUTTON' && typeof page.props(node)?.onClick === 'function'
  && ['Save changes', 'Saving…', 'Check save outcome'].includes(page.props(node).children));

test('#5460 a session that expires during a save signs in again here, saves nothing more, and retries the same operation', async (t) => {
  // Mutations checked: the save's failure read as settled (no "Check save outcome", the operation key dropped, so a
  // retry after signing in would write a second revision); autosave not stopped by the failure (a second PATCH).
  const patches = [];
  let expired = true;
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method !== 'PATCH') return Response.json(detail(A, 1, { title: 'Original' }));
    patches.push(JSON.parse(init.body));
    return expired ? bad(401, 'session_expired') : saved(A, 2);
  });
  await withPage('/admin/deals/' + A, async (page) => {
    location.pathname = '/admin/deals/' + A;
    localStorage.setItem('token', 'synthetic-token');
    await change(page, 'Title', 'Edited before expiry');
    // The debounce timer the failure re-arms is scheduled under the mocked clock, so ticking it proves nothing fires.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await page.click('Save changes');
      await act(async () => { t.mock.timers.tick(5_000); });
    } finally { t.mock.timers.reset(); }
    await page.flush();
    assert.equal(patches.length, 1, 'nothing autosaves after the session expired');
    assert.equal(localStorage.getItem('token'), null, 'the expired token is cleared');
    assert.match(String(location.href), /^\/login\?/, 'the tab is sent to sign in again');
    assert.match(String(location.href), /next=%2Fadmin%2Fdeals%2Fdraft-test-a/, 'and comes back to this draft');
    assert.match(page.text(), /The outcome could not be confirmed/);
    assert.equal(page.props(saveButton(page)).children, 'Check save outcome');
    expired = false;
    await page.click('Check save outcome');
    assert.equal(patches.length, 2);
    assert.deepEqual(patches[1], patches[0], 'the retry is the same operation: same key, same revision, same change');
    assert.match(page.text(), /Private revision 2/);
  });
});

test('#5460 a second click on Save while one is in flight sends nothing more, and one revision follows', async (t) => {
  // Mutations checked: useDraftFlight's in-flight guard removed (two PATCHes, two operation keys); Save left enabled
  // while busy.
  const first = defer();
  const patches = [];
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    assert.equal(urlOf(raw).pathname, '/api/admin/deals/' + A);
    if (init.method !== 'PATCH') return Response.json(detail(A, 1, { title: 'Original' }));
    patches.push(JSON.parse(init.body));
    return first.promise;
  });
  await withPage('/admin/deals/' + A, async (page) => {
    await change(page, 'Title', 'Once');
    const onClick = page.props(saveButton(page)).onClick;
    await act(async () => { onClick(); onClick(); });
    await act(async () => page.props(saveButton(page)).onClick());
    assert.equal(patches.length, 1, 'one PATCH for three clicks');
    assert.equal(page.props(saveButton(page)).disabled, true, 'Save is disabled while the save is in flight');
    assert.equal(page.props(saveButton(page)).children, 'Saving…');
    await act(async () => first.resolve(saved(A, 2)));
    await page.flush();
    assert.equal(patches.length, 1);
    assert.match(page.text(), /Private revision 2/);
    assert.equal(page.props(saveButton(page)).disabled, true, 'nothing left to save');
  });
});
