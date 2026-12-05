/**
 * D6708 (#6708), the `draft_case` door: a company or project with an open,
 * unpaid v2 formation case shows "Continue", and that address reopens the
 * same case. Before this, `formationEntry()` showed the door as unreadable
 * and the company page never reached the case.
 *
 * Each test mounts the real `/incorporate` page over a fake Worker
 * (`fetch`). That Worker holds one open case per subject and returns it from
 * `POST /api/formation/cases`, as `formation_cases.ts` does. Every company,
 * project and case here is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { readCounter, waitForAct } from './_waitUntil.mjs';

const restore = installDocument();
const { default: IncorporateFlow } = await import('../src/pages/incorporate/IncorporateFlow.jsx');
const { default: FormationEntry } = await import('../src/pages/account/companies/FormationEntry.jsx');
const { formationEntry } = await import('../src/pages/account/companies/companiesModel.js');
restore();

const COMPANY = { id: 41, uid: 'fixture_co', company_name: 'Fixture Robotics', my_role: 'Admin', formation_state: 'draft_case', formation_order_id: null };
const PROJECT = { id: 77, name: 'Fixture Lab', my_seat: 'owner', company_id: null, formation_state: 'draft_case', formation_order_id: null };
// One open case per subject, and one for a subject nobody asks for: a door that opened the wrong case would show it.
const CASES = {
  company: { case: { uid: 'fc_company_open', stage: 'details', revision: 6 }, prefill: { values: { company_name: 'Fixture Robotics' } }, answers: { values: {} } },
  project: { case: { uid: 'fc_project_open', stage: 'details', revision: 3 }, prefill: { values: { project: { name: 'Fixture Lab' } } }, answers: { values: {} } },
  other: { case: { uid: 'fc_other_open', stage: 'details', revision: 1 }, prefill: { values: { company_name: 'Elsewhere Ltd' } }, answers: { values: {} } },
};

/** The Worker, as far as `/incorporate` reads it. */
function worker() {
  const calls = [];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '');
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([method, path, body]);
    if (path === '/formation/options-switch') return json({ on: true });
    if (path === '/account/companies') return json({ companies: [COMPANY] });
    if (path === '/account/projects') return json({ projects: [PROJECT] });
    if (path === '/formation/cases' && method === 'POST') {
      // formation_cases.ts: the subject's open case is returned, never a second one.
      if (body?.company_uid === COMPANY.uid) return json(CASES.company);
      if (body?.project_id === PROJECT.id) return json(CASES.project);
      return json(CASES.other);
    }
    if (path.startsWith('/formation/catalogue')) return json({ forms: [] });
    if (path.startsWith('/legal/jurisdictions')) return json({ jurisdictions: [] });
    return json({});
  };
  return { fetch, calls };
}

const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');

/** Mount `/incorporate?…` and wait until every read it started has answered and `heading` is on screen. */
async function mount(search, heading) {
  const restoreDom = installDocument(search);
  globalThis.location.hostname = 'app.axal.vc';
  globalThis.location.pathname = '/incorporate';
  const w = worker();
  const realFetch = globalThis.fetch;
  const reads = readCounter();
  globalThis.fetch = reads.wrap(w.fetch);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: [`/incorporate${search}`] }, React.createElement(IncorporateFlow))); });
  await waitForAct(() => reads.out === 0 && opens(w.calls).length > 0 && heading.test(textOf(container)), {
    label: `the ${search} case on screen`, describe: () => `${reads.out} reads out; ${textOf(container).slice(0, 300)}`,
  });
  return {
    text: () => textOf(container),
    calls: w.calls,
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = realFetch; restoreDom(); },
  };
}

const door = (row, kind) => renderToStaticMarkup(React.createElement(MemoryRouter, {}, React.createElement(FormationEntry, { entry: formationEntry(row, kind), name: 'Fixture', uid: row.uid, project: kind === 'project' })));
const opens = (calls) => calls.filter(([m, p]) => m === 'POST' && p === '/formation/cases');
const writes = (calls) => calls.filter(([m]) => m !== 'GET');

test('#6708 draft_case door, company: the row says Continue and /incorporate?company= resumes that company\'s open case', async () => {
  assert.deepEqual(formationEntry(COMPANY), { state: 'draft_case', allowed: true, href: '/incorporate?company=fixture_co' });
  const html = door(COMPANY, 'company');
  assert.match(html, /Formation case started/);
  assert.match(html, /href="\/incorporate\?company=fixture_co"[^>]*>Continue</);
  assert.doesNotMatch(html, /Unavailable|could not be read/i);
  // Someone who may not start incorporation gets no door to the case.
  assert.equal(formationEntry({ ...COMPANY, my_role: 'Member' }).href, null);
  assert.doesNotMatch(door({ ...COMPANY, my_role: 'Member' }, 'company'), /href=/);

  const page = await mount('?company=fixture_co', /Incorporate Fixture Robotics/);
  try {
    assert.deepEqual(opens(page.calls).map(([, , b]) => b), [{ company_uid: 'fixture_co' }], 'one open-or-resume for this company, and no other subject');
    assert.deepEqual(writes(page.calls), opens(page.calls), 'resuming wrote nothing but the open-or-resume call');
    const text = page.text();
    assert.match(text, /Incorporate Fixture Robotics/, 'the company\'s own case is on screen');
    assert.doesNotMatch(text, /Elsewhere Ltd|Fixture Lab/, 'another subject\'s case is on screen');
    assert.doesNotMatch(text, /incorporation status of|Reading company incorporation status/i, 'the door still reads as unreadable or loading');
  } finally { await page.unmount(); }
});

test('#6708 draft_case door, project: the row says Continue and /incorporate?project= resumes that project\'s open case', async () => {
  assert.deepEqual(formationEntry(PROJECT, 'project'), { state: 'draft_case', allowed: true, href: '/incorporate?project=77' });
  const html = door(PROJECT, 'project');
  assert.match(html, /Formation case started/);
  assert.match(html, /href="\/incorporate\?project=77"[^>]*>Continue</);
  assert.doesNotMatch(html, /Unavailable|could not be read/i);
  assert.equal(formationEntry({ ...PROJECT, my_seat: 'cofounder' }, 'project').href, null);

  const page = await mount('?project=77', /Convert Fixture Lab into a company/);
  try {
    assert.deepEqual(opens(page.calls).map(([, , b]) => b), [{ project_id: 77 }], 'one open-or-resume for this project, and no other subject');
    assert.deepEqual(writes(page.calls), opens(page.calls), 'resuming wrote nothing but the open-or-resume call');
    const text = page.text();
    assert.match(text, /Convert Fixture Lab into a company/, 'the project\'s own case is on screen');
    assert.doesNotMatch(text, /Elsewhere Ltd|Fixture Robotics/, 'another subject\'s case is on screen');
    assert.doesNotMatch(text, /Some project incorporation statuses|incorporation status of/i, 'the project still reads as unreadable');
  } finally { await page.unmount(); }
});
