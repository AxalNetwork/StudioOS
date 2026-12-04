// PF-20–26: drive both table menus, including private, versioned writes and isolated read failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import Overview from '../src/pages/investor/InvestorPortfolioCanvas.jsx';
import Positions from '../src/pages/investor/InvestorPortfolioPositions.jsx';
import { portfolioSavedViewsApi as api } from '../src/lib/api/portfolioSavedViews.js';

for (const [page, Page] of [['overview', Overview], ['positions', Positions]]) {
  test(page + ' applies a retired stage and manages private views with the recorded versions', async t => {
    const original = { uid: 'old', name: 'Previous stage', version: 2, spec: page === 'overview' ? { stage: 'retired' } : { stage: 'retired', filter: 'stage', as_of: '2025-03-31' } };
    const rows = [original];
    let unreadable = true;
    t.mock.method(api, 'list', async key => {
      assert.equal(key, page);
      if (unreadable) throw new Error('fixture read failed');
      return { items: rows.slice() };
    });
    t.mock.method(api, 'create', async body => {
      assert.equal(body.page, page);
      assert.equal(body.spec.stage, 'retired');
      assert.equal(body.spec.query, 'robotics');
      if (page === 'positions') assert.equal(body.spec.as_of, '2025-03-31');
      const row = { ...body, uid: 'new', version: 1 };
      rows.push(row);
      return row;
    });
    t.mock.method(api, 'rename', async (uid, version, name) => {
      assert.deepEqual([uid, version], ['new', 1]);
      Object.assign(rows[1], { name, version: 2 });
    });
    t.mock.method(api, 'remove', async (uid, version) => {
      assert.deepEqual([uid, version], ['new', 2]);
      rows.pop();
    });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async input => {
      const url = new URL(input, 'http://localhost');
      requests.push(url);
      return Response.json({ items: url.pathname === '/api/positions' ? [
        { project_id: 1, project: { uid: 'sample', name: 'Sample Robotics', stage: 'seed' }, total_invested: 100 },
      ] : [] });
    });
    const dom = await mountContracts(React.createElement(Page), page === 'overview' ? '/portfolio' : '/portfolio/positions');
    try {
      const createElement = document.createElement.bind(document);
      document.createElement = tag => Object.assign(createElement(tag), { focus() {} });
      const wireDialog = () => {
        const node = dom.nodes().find(n => n.tagName === 'DIALOG');
        node.showModal = () => {};
        node.close = () => dom.props(node).onClose();
      };
      const submit = async () => {
        const form = dom.nodes().find(n => n.tagName === 'FORM' && dom.props(n)?.onSubmit && n.parentNode.tagName === 'DIALOG');
        await act(async () => dom.props(form).onSubmit({ preventDefault() {} }));
      };
      wireDialog();
      await dom.click('Saved views ▾');
      assert.match(dom.text(), /Unreadable/);
      unreadable = false;
      await dom.click('Retry saved views');
      await dom.click('Previous stage');
      assert.match(dom.text(), /retired · none now/);
      assert.match(dom.text(), /No (company|position) matches these filters/);
      if (page === 'positions') assert.ok(requests.some(url => url.searchParams.get('as_of') === '2025-03-31'));
      await dom.fill(page === 'overview' ? 'Search companies' : 'Search positions', 'robotics');
      wireDialog();
      await dom.click('Save as new view');
      await dom.fill('Name', 'Private view');
      await submit();
      await dom.click('Rename Private view');
      await dom.fill('Name', 'New name');
      await submit();
      await dom.click('Delete New name');
      await submit();
      assert.equal(rows.length, 1);
      assert.match(dom.text(), /View deleted/);
    } finally { await dom.unmount(); }
  });
}
