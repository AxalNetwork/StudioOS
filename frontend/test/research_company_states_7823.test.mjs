/**
 * D7823 (#7823): the comparison chip's words for a held and a withdrawn company, and the overview's company label.
 *
 * A held company and a withdrawn one keep the name the project saved and say their state; a fund whose list was taken
 * down keeps its own words; only a record that left the directory says so. The overview's company lines print the
 * server's 'company records from N publishers' label, never a fixed publisher.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_company_states_7823.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { Routes, Route } from 'react-router-dom';
import ResearchProject from '../src/pages/research/ResearchProject.jsx';
import { companyLabel } from '../src/pages/research/ResearchOverviewPanel.jsx';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { researchProjectFindingsApi } from '../src/lib/api/researchProjectFindings.js';
import { researchProjectComparisonsApi } from '../src/lib/api/researchProjectComparisons.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const settle = async (m) => { for (let i = 0; i < 6; i += 1) await m.flush(); };

const PROJECT = { uid: 'p1', title: 'Synthetic robotics', question: 'Q', objective: null, scope: null, exclusions: null, status: 'in_progress',
  archived_at: null, created_at: '2026-11-08 10:00:00', updated_at: '2026-11-12 10:00:00' };
const READ = { item: PROJECT, evidence: [], passages_unattributed: 0, collections: [], sessions: [], answers: [] };
const subject = (kind, uid, name, state) => ({ kind, uid, name, state, added_at: '2026-11-12 10:00:00', comparisons: 0 });
const VIEW = {
  project: { uid: 'p1', status: 'in_progress' },
  directory: { company: 'ok', fund: 'ok' },
  attributes: { company: [{ key: 'country', label: 'Country' }], fund: [{ key: 'size', label: 'Fund size' }] },
  limits: { members: 6, add: 25, title: 160 },
  subjects: [
    subject('company', 'co-held', 'Held Robotics', 'held'),
    subject('company', 'co-withdrawn', 'Withdrawn Robotics', 'withdrawn'),
    subject('company', 'co-gone', 'Gone Robotics', 'removed'),
    subject('fund', 'f-taken', 'Taken Fund', 'withdrawn'),
  ],
  comparisons: [],
};

async function mount() {
  const real = [{ ...researchProjectsApi }, { ...researchProjectFindingsApi }, { ...researchProjectComparisonsApi }];
  Object.assign(researchProjectsApi, { read: async () => READ });
  Object.assign(researchProjectFindingsApi, { list: async () => ({ items: [], proposals: [] }) });
  Object.assign(researchProjectComparisonsApi, { list: async () => VIEW });
  const tree = h(Routes, null, h(Route, { path: '/research/projects/:uid/comparisons', element: h(ResearchProject, { tab: 'comparisons' }) }));
  const m = await mountContracts(tree, '/research/projects/p1/comparisons', { id: 1, role: 'founder' });
  return { m, restore() { Object.assign(researchProjectsApi, real[0]); Object.assign(researchProjectFindingsApi, real[1]); Object.assign(researchProjectComparisonsApi, real[2]); } };
}

test('subject chips: held and withdrawn companies say so with their saved names; only a removed one left the directory', async () => {
  const { m, restore } = await mount();
  try {
    await settle(m);
    const text = textOf(byTid(m, 'project-subjects'));
    assert.match(text, /Held Robotics.*Held for review/);
    assert.match(text, /Withdrawn Robotics.*Withdrawn from the directory/);
    assert.match(text, /Gone Robotics.*No longer in the directory/);
    assert.match(text, /Taken Fund.*List taken down/, 'a fund keeps its own words');
    assert.equal((text.match(/No longer in the directory/g) || []).length, 1, 'held and withdrawn are never said to have left');
    assert.doesNotMatch(text.split('Funds')[0], /List taken down/, 'no company is said to have had its list taken down');
  } finally { await m.unmount(); restore(); }
});

test('overview label: the server’s publisher label, or only "company records" without one', () => {
  const label = 'company records from 2 publishers: Synthetic Registry A, Synthetic Registry B';
  assert.equal(companyLabel({ status: 'ok', value: 2, source: label }), label);
  assert.equal(companyLabel({ status: 'unreadable', reason: 'Unreadable' }), 'company records');
  assert.equal(companyLabel(undefined), 'company records');
  assert.doesNotMatch(companyLabel({ source: '' }), /Wikidata|mix/);
});
