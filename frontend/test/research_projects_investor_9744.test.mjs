/**
 * D9744 (#9744) — an investor's My Research: the seven `/research/projects/*`
 * routes admit an investor, who browses in the investor shell, and the
 * investor shell lists My Research. The advisor and partner stay refused.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_projects_investor_9744.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import researchProjectsRoutes from '../src/routes/researchProjects.jsx';
import MyResearch from '../src/pages/research/MyResearch.jsx';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { SHELLS } from '../src/workspaces/shellConfig.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const settle = async (m) => { for (let i = 0; i < 5; i += 1) await m.flush(); };
const zones = (role) => SHELLS[role].rows.find((r) => r.label === 'Research').zones.map((z) => z.slug);

/** The seven routes as the router builds them: each path, the roles its guard admits and the shell role it renders in. */
function built(effectiveRole) {
  const fragment = researchProjectsRoutes({
    guard: (roles, element) => ({ roles, element }),
    labRoles: (roles) => [...roles],
    effectiveRole,
  });
  return React.Children.toArray(fragment.props.children).map((route) => ({
    path: route.props.path,
    roles: route.props.element.roles,
    shell: route.props.element.element.props.role,
  }));
}

test('every My Research route admits the investor beside the founder and admin, and no other licence', () => {
  const routes = built('investor');
  assert.equal(routes.length, 7);
  for (const r of routes) {
    assert.deepEqual([...r.roles].sort(), ['admin', 'founder', 'investor'], r.path);
    assert.equal(r.roles.includes('advisor') || r.roles.includes('partner'), false, r.path);
  }
});

test('an investor browses My Research in the investor shell; an admin still browses as a founder', () => {
  assert.deepEqual([...new Set(built('investor').map((r) => r.shell))], ['investor']);
  assert.deepEqual([...new Set(built('founder').map((r) => r.shell))], ['founder']);
  assert.deepEqual([...new Set(built('admin').map((r) => r.shell))], ['founder']);
});

test('the investor research shell lists My Research first; the advisor and partner shells do not list it', () => {
  assert.equal(zones('investor')[0], 'projects');
  const mine = SHELLS.investor.rows.find((r) => r.label === 'Research').zones[0];
  assert.deepEqual([mine.slug, mine.label], ['projects', 'My Research']);
  assert.equal(zones('advisor').includes('projects'), false);
  assert.equal(zones('partner').includes('projects'), false);
});

test('My Research mounts in the investor shell and lists what the owner-scoped store returns', async () => {
  const real = { ...researchProjectsApi };
  let calls = 0;
  Object.assign(researchProjectsApi, {
    list: async () => {
      calls += 1;
      return { items: [{ uid: 'p-inv-1', title: 'Is [Fund A]’s thesis still open?', question: 'Is [Fund A]’s thesis still open?', status: 'active', counts: { evidence: 0, findings: 0 }, updated_at: '2026-12-08T10:00:00Z' }], archived_count: 0 };
    },
  });
  const m = await mountContracts(h(MyResearch, { role: 'investor' }), '/research/projects', { id: 9744, role: 'investor' });
  try {
    await settle(m);
    assert.equal(calls, 1);
    const all = m.text();
    assert.match(all, /Is \[Fund A\]’s thesis still open\?/);
    // The investor shell's own zones are drawn around it, not the founder's.
    assert.match(all, /Diligence/);
    assert.match(all, /Benchmarking/);
    assert.equal(m.nodes().some((n) => m.props(n)?.['data-testid'] === 'projects-unreadable'), false);
  } finally { await m.unmount(); Object.assign(researchProjectsApi, real); }
});
