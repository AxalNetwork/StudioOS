/**
 * D9283 part 3 (#9283) — asking an agent in a team room: the `@` menu, the one named approver, the send's key, what
 * became of a request, and the two names on a reply.
 *
 * The model, the room and the API module are the real files; `fetch` is a stub and every person is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import TeamRoom, { ROOM_REFRESH_MS, RoomMessage } from '../src/components/advisor/TeamRoom.jsx';
import { teamPageOf } from '../src/components/advisor/teamsModel.js';
import {
  anyLive, keyFor, matching, mentionAt, mentionOf, newAsk, replyLine, requestView, whyNot, withLatest, withMention,
} from '../src/components/advisor/roomAskModel.js';

const CEO = { uid: 'ag-ceo', name: 'Casey Chief', ready: true, stopped: null, actions: [{ module: 'plan', label: 'Planning', option: 'draft:build/plan' }, { module: 'hire', label: 'Hiring', option: 'draft:grow/talent' }], approvers: [{ uid: 'u-max', name: 'Max Member' }, { uid: 'u-sam', name: 'Sam Sponsor' }] };
const PAUSED = { ...CEO, uid: 'ag-cmo', name: 'Morgan Market', ready: false, stopped: { code: 'agent_paused', message: 'Morgan is paused: monthly cap.' } };
const AUD = { people: 3, agents: 2, line: '3 people, 2 agents' };
const msg = (uid, over = {}) => ({ uid, author: { kind: 'human', name: 'Hana Helper', on_team: true }, body: 'Hello', created_at: '2026-12-25T10:00:00Z', request: null, reply: null, ...over });
const asked = (state, over = {}) => msg('m1', { request: { agent: 'Casey Chief', requested_by: 'Hana Helper', approver: 'Max Member', state, stopped: null, left_out: [], ...over } });
const text = (el) => renderToStaticMarkup(h(MemoryRouter, null, el)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('an @ opens at the start or after a space, never inside an address, and only up to the caret', () => {
  assert.deepEqual(mentionAt('@ca'), { at: 0, word: 'ca' });
  assert.deepEqual(mentionAt('Hi @'), { at: 3, word: '' });
  assert.equal(mentionAt('me@example.test'), null);
  assert.equal(mentionAt('@casey please'), null);
  assert.deepEqual(mentionAt('@ca later', 3), { at: 0, word: 'ca' });
  assert.deepEqual(withMention('Hi @ca there', 'Casey Chief', 6), { text: 'Hi @Casey Chief there', caret: 16 });
  assert.deepEqual(withMention('Plan this', 'Casey Chief'), { text: '@Casey Chief Plan this', caret: 13 });
});

test('the menu matches any part of a name, and an agent that cannot be asked says why', () => {
  assert.deepEqual(matching([CEO, PAUSED], 'chi').map((a) => a.uid), ['ag-ceo']);
  assert.deepEqual(matching([CEO, PAUSED], '').length, 2);
  assert.equal(whyNot(CEO), null);
  assert.equal(whyNot(PAUSED), 'Morgan is paused: monthly cap.');
  assert.match(whyNot({ ...CEO, approvers: [] }), /Nobody in this room may approve/);
});

test('a request names one approver: chosen for the asker only when there is one, and never sent without', () => {
  assert.equal(newAsk(CEO).approver, '');
  assert.equal(mentionOf(newAsk(CEO)), null);
  assert.equal(mentionOf({ ...newAsk(CEO), approver: 'u-stranger' }), null);
  assert.deepEqual(mentionOf({ ...newAsk(CEO), approver: 'u-max', action: 1 }), { agent: 'ag-ceo', approver: 'u-max', module: 'hire', option: 'draft:grow/talent' });
  assert.equal(newAsk({ ...CEO, approvers: [CEO.approvers[1]] }).approver, 'u-sam');
});

test('the same request keeps its key; other words, another agent or another approver is a new one', () => {
  let n = 0; const make = () => `key-${n += 1}`;
  const a = keyFor(null, 'Plan', { agent: 'x', approver: 'y' }, make);
  assert.equal(keyFor(a, 'Plan', { agent: 'x', approver: 'y' }, make).key, 'key-1');
  assert.equal(keyFor(a, 'Plan!', { agent: 'x', approver: 'y' }, make).key, 'key-2');
  assert.equal(keyFor(a, 'Plan', { agent: 'x', approver: 'z' }, make).key, 'key-3');
});

test('each state is said in its own words, the approver by name, and an unknown state is not drawn as done', () => {
  const words = Object.fromEntries(['starting', 'working', 'waiting', 'approved', 'declined', 'ended', 'later'].map((s) => [s, requestView(asked(s)).word]));
  assert.deepEqual(words, { starting: 'Starting', working: 'Working', waiting: 'Waiting for approval', approved: 'Approved', declined: 'Declined', ended: 'Ended', later: 'State unknown' });
  assert.match(text(h(RoomMessage, { message: asked('waiting'), approvals: '/projects/7/settings/team?tab=approvals' })), /Only Max Member can approve Casey Chief’s answer\. Nothing is posted until then\. Open Approvals/);
  assert.match(text(h(RoomMessage, { message: asked('refused', { stopped: { code: 'agent_paused', message: 'Paused.' } }) })), /Not started Paused\./);
  assert.doesNotMatch(text(h(RoomMessage, { message: asked('approved'), approvals: '/x' })), /Open Approvals/);
  assert.doesNotMatch(text(h(RoomMessage, { message: asked('waiting') })), /Open Approvals/, 'no link without an address');
  assert.equal(teamPageOf({ scope: 'project', id: 7 }, 'approvals'), '/projects/7/settings/team?tab=approvals');
  assert.equal(teamPageOf({ scope: 'company', id: 9, uid: 'co-a' }), '/account/companies/co-a/settings/team');
  assert.equal(teamPageOf({ scope: 'company', id: 9 }), null);
  assert.equal(requestView({ ...asked('working'), deleted: true }), null);
  assert.equal(requestView(msg('m')), null);
  assert.deepEqual([anyLive([asked('waiting')]), anyLive([asked('approved'), msg('x')]), anyLive([{ ...asked('working'), deleted: true }])], [true, false, false]);
});

test('an agent’s reply names who asked and who approved; a reply without both names claims neither', () => {
  const reply = msg('r', { author: { kind: 'agent', name: 'Casey Chief' }, reply: { requested_by: 'Hana Helper', approved_by: 'Max Member' } });
  assert.match(text(h(RoomMessage, { message: reply })), /Requested by Hana Helper · approved by Max Member/);
  assert.equal(replyLine({ ...reply, reply: { requested_by: 'Hana Helper' } }), null);
});

test('the newest page read again replaces its copies and loses no older message', () => {
  const pages = [[msg('c'), msg('b')], [msg('a')]];
  const out = withLatest(pages, [msg('d'), { ...msg('c'), body: 'New' }]);
  assert.deepEqual(out.map((p) => p.map((m) => m.uid)), [['d', 'c'], ['b'], ['a']]);
  assert.equal(out[0][1].body, 'New');
});

// ─────────────────────────────────────────── the mounted room

const J = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function room({ agents = () => J({ agents: [CEO, PAUSED], audience: AUD }), post = (b) => J({ message: { ...asked('working'), body: b.body }, audience: AUD }, 201), messages = [], opened = true } = {}) {
  const restore = installDocument('', { focus: true });
  const real = [globalThis.fetch, globalThis.setInterval, globalThis.clearInterval];
  const posts = []; const seen = { agents: 0, messages: 0 }; const ticks = new Map(); let tick = 0;
  globalThis.setInterval = (fn, ms) => { tick += 1; ticks.set(tick, { fn, ms }); return tick; };
  globalThis.clearInterval = (id) => ticks.delete(id);
  const state = { messages };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (init.method === 'POST' && /\/messages$/.test(u)) { const b = JSON.parse(init.body); posts.push(b); return post(b, posts.length); }
    if (/\/team-rooms\/[^/]+\/agents$/.test(u)) { seen.agents += 1; return agents(seen.agents); }
    if (/\/messages/.test(u)) { seen.messages += 1; return J({ room: { uid: 'room-1' }, audience: AUD, messages: state.messages, next_before: null }); }
    if (/\/team-rooms\?/.test(u)) return J({ room: opened ? { uid: 'room-1' } : null, audience: AUD });
    return J({ agents: [] });
  };
  const box = document.createElement('div'); document.body.appendChild(box);
  const r = createRoot(box);
  function Host() { const [d, setD] = useState(''); return h(TeamRoom, { space: { scope: 'project', id: 7, name: 'Atlas' }, draft: d, onDraft: setD }); }
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((x) => setImmediate(x)); }); };
  await act(async () => { r.render(h(MemoryRouter, null, h(Host))); }); await settle();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const by = (id) => nodes().find((n) => props(n)?.['data-testid'] === id);
  const t = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(t).join('') : n.textContent || '');
  const ev = (over = {}) => ({ preventDefault() {}, stopPropagation() {}, ...over });
  return {
    posts, seen, ticks, state, by, props, settle, text: (id) => t(by(id)), all: () => t(document.body),
    type: async (value) => { await act(async () => { props(by('room-input')).onChange({ target: { value, selectionStart: value.length } }); }); await settle(); },
    key: async (key) => { await act(async () => { props(by('room-input')).onKeyDown(ev({ key })); }); await settle(); },
    click: async (id) => { await act(async () => { props(by(id)).onClick(ev()); }); await settle(); },
    choose: async (id, value) => { await act(async () => { props(by(id)).onChange({ target: { value } }); }); await settle(); },
    send: async () => { await act(async () => { props(by('room-composer')).onSubmit(ev()); }); await settle(); },
    async close() { await act(async () => r.unmount()); [globalThis.fetch, globalThis.setInterval, globalThis.clearInterval] = real; restore(); },
  };
}

test('mounted: @ lists the agents, Enter picks one, Send waits for the approver, and the request goes once', async () => {
  const f = await room();
  try {
    assert.equal(f.seen.agents, 0, 'nothing is read until the menu opens');
    await f.type('@ca');
    assert.match(f.text('mention-menu'), /Casey Chief/);
    assert.doesNotMatch(f.text('mention-menu'), /Morgan/);
    await f.key('Enter');
    assert.equal(f.posts.length, 0, 'Enter picks from the open menu and does not send');
    assert.equal(f.props(f.by('room-input')).value, '@Casey Chief ');
    await f.type('@Casey Chief plan next week');
    assert.equal(f.props(f.by('room-send')).disabled, true);
    await f.send();
    assert.equal(f.posts.length, 0, 'no approver, no send');
    await f.choose('ask-approver', 'u-max');
    await f.choose('ask-action', '1');
    await f.send();
    assert.deepEqual(f.posts.map((p) => [p.body, p.mention]), [['@Casey Chief plan next week', { agent: 'ag-ceo', approver: 'u-max', module: 'hire', option: 'draft:grow/talent' }]]);
    assert.match(f.posts[0].request_key, /^[A-Za-z0-9_-]{8,64}$/);
    assert.ok(!f.by('ask-bar'), 'the next message is an ordinary one');
    assert.match(f.text('room-request'), /Working.*Max Member decides it/);
    await f.type('Thanks'); await f.send();
    assert.deepEqual([f.posts[1].mention, f.posts[1].request_key], [undefined, undefined]);
  } finally { await f.close(); }
});

test('mounted: a lost answer is sent again with the same key, and a refusal keeps the words and the choice', async () => {
  const f = await room({ post: (b, n) => (n === 1 ? J({ error: 'x', message: 'Busy.' }, 503) : n === 2 ? J({ error: 'approver_not_allowed', message: 'Pick an approver who is in this room.' }, 422) : J({ message: asked('working'), audience: AUD }, 200)) });
  try {
    await f.type('@ca'); await f.key('Enter'); await f.choose('ask-approver', 'u-max');
    await f.send(); await f.send();
    assert.match(f.all(), /Pick an approver who is in this room\. Your message is still in the box\./);
    assert.ok(f.by('ask-bar'));
    await f.send();
    assert.equal(f.posts.length, 3);
    assert.equal(new Set(f.posts.map((p) => p.request_key)).size, 1);
  } finally { await f.close(); }
});

test('mounted: a paused agent is listed with its reason and cannot be picked; Escape closes the menu; cancel asks nobody', async () => {
  const f = await room();
  try {
    await f.type('@mor');
    assert.match(f.text('mention-menu'), /Morgan is paused: monthly cap\./);
    await f.key('Enter'); await f.click('mention-ag-cmo');
    assert.ok(!f.by('ask-bar'));
    await f.key('Escape');
    assert.ok(!f.by('mention-menu'));
    await f.type(''); await f.click('room-ask');
    await f.key('ArrowUp'); await f.key('ArrowDown'); await f.key('Enter');
    assert.match(f.text('ask-bar'), /Asking Casey Chief/);
    await f.click('ask-cancel'); await f.send();
    assert.equal(f.posts[0].mention, undefined);
  } finally { await f.close(); }
});

test('mounted: a list that could not be read is not "no agents", and can be read again; a room not opened yet says so', async () => {
  const f = await room({ agents: (n) => (n === 1 ? J({ error: 'x' }, 500) : J({ agents: [] })) });
  try {
    await f.click('room-ask');
    assert.match(f.text('mention-note'), /could not be read\. That is not the same as having none/);
    const retry = f.by('mention-note').childNodes.find((n) => f.props(n)?.onClick);
    await act(async () => { f.props(retry).onClick({}); }); await f.settle();
    assert.match(f.text('mention-note'), /This team has no agents to ask/);
  } finally { await f.close(); }
  const shut = await room({ opened: false });
  try {
    await shut.click('room-ask');
    assert.match(shut.text('mention-note'), /Post a first message to open this room/);
    assert.equal(shut.seen.agents, 0);
  } finally { await shut.close(); }
});

test('mounted: the room is read again only while an answer is awaited, and then shows the reply', async () => {
  const f = await room({ messages: [asked('waiting')] });
  try {
    const poll = [...f.ticks.values()].find((x) => x.ms === ROOM_REFRESH_MS);
    assert.ok(poll);
    f.state.messages = [msg('r1', { author: { kind: 'agent', name: 'Casey Chief' }, body: 'The plan.', reply: { requested_by: 'Hana Helper', approved_by: 'Max Member' } }), asked('approved')];
    await act(async () => { await poll.fn(); }); await f.settle();
    assert.match(f.all(), /The plan\.\s*Requested by Hana Helper · approved by Max Member/);
    assert.ok(![...f.ticks.values()].some((x) => x.ms === ROOM_REFRESH_MS), 'nothing is awaited, so nothing is read');
  } finally { await f.close(); }
});
