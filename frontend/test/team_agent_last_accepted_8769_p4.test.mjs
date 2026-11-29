/**
 * D8769-p4 (#8769, owner Q6 A): the agent profile's "Last accepted" line, by kind and day only, from the
 * Worker's `last_accepted`. Nothing accepted, Not recorded and a value read differently. Synthetic only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/team_agent_last_accepted_8769_p4.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AgentProfile } from '../src/pages/team/AgentProfileSheet.jsx';
import { lastAcceptedLine } from '../src/pages/team/agentChoiceModel.js';

const h = React.createElement;
const AGENT = { uid: 'a1', role_key: 'coo', persona: null, model_id: 'm-a', model_label: '[Model A]', tools: [], sponsor: { uid: 'u1', name: '[Maya Ruiz]' },
  status: 'active', paused_reason: null, monthly_cap_microusd: 25_000_000, month_spend: { available: true, value_microusd: 0 }, skill_count: 1 };
const profile = (last_accepted) => renderToStaticMarkup(h(MemoryRouter, null, h(AgentProfile, { data: { agent: AGENT, matrix: [], events: [], proposals: { accepted: 1 }, ...(last_accepted === undefined ? {} : { last_accepted }) } })));
const line = (html) => /data-testid="agent-last-accepted" data-state="([a-z]+)">([^<]*)</.exec(html)?.slice(1);

test('each kind reads in words with its day, and an unknown kind is "an output"', () => {
  assert.deepEqual(lastAcceptedLine({ available: true, value: { kind: 'draft', decided_at: '2026-11-26T08:30:00.000Z' } }), { state: 'value', text: 'Last accepted: a draft, 26 Nov' });
  assert.equal(lastAcceptedLine({ available: true, value: { kind: 'proposal', decided_at: '2026-01-05 09:00:00' } }).text, 'Last accepted: a proposal, 5 Jan');
  assert.equal(lastAcceptedLine({ available: true, value: { kind: 'note', decided_at: '2026-12-31 23:59:00' } }).text, 'Last accepted: a note, 31 Dec');
  assert.equal(lastAcceptedLine({ available: true, value: { kind: 'brief', decided_at: '2026-11-26' } }).text, 'Last accepted: an output, 26 Nov');
  assert.equal(lastAcceptedLine({ available: true, value: { kind: 'draft', decided_at: 'not a date' } }).text, 'Last accepted: a draft');
});

test('nothing accepted, a failed read and a read the Worker did not send are told apart', () => {
  assert.deepEqual(lastAcceptedLine({ available: true, value: null }), { state: 'none', text: 'Nothing accepted yet' });
  assert.deepEqual(lastAcceptedLine({ available: false }), { state: 'unrecorded', text: 'Last accepted: Not recorded' });
  assert.equal(lastAcceptedLine(undefined).state, 'unrecorded');
  assert.equal(lastAcceptedLine(null).state, 'unrecorded');
});

test('the profile shows the line under Proposals, before Activity', () => {
  const html = profile({ available: true, value: { kind: 'draft', decided_at: '2026-11-26T08:30:00.000Z' } });
  assert.deepEqual(line(html), ['value', 'Last accepted: a draft, 26 Nov']);
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('agent-proposals-withdrawn') < at('agent-last-accepted') && at('agent-last-accepted') < at('>Activity'));
  assert.deepEqual(line(profile({ available: true, value: null })), ['none', 'Nothing accepted yet']);
  assert.deepEqual(line(profile({ available: false })), ['unrecorded', 'Last accepted: Not recorded']);
  assert.deepEqual(line(profile(undefined)), ['unrecorded', 'Last accepted: Not recorded']);
});
