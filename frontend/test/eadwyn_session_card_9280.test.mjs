/**
 * D9280 (#9280, canvas D9274 REC1 to REC3) — recording a session from the Eadwyn chat.
 *
 *   - the rules: the setup call, what keeps Start off, where a recording stands (this tab's recorder first, else the
 *     Worker's read), the findings, what Accept all sends, what Build from this offers and fills, and where a card
 *     sits in the thread;
 *   - the Record step, mounted: nothing is asked for before Start; Start opens a conversation and hands it to the
 *     app's one recorder, whose microphone is asked for first; a refusal lets the microphone go; a live recording
 *     is offered instead; the notetaker is off where it cannot be sent, and is sent where it can;
 *   - the card, mounted: each state; accept and discard; a refused accept stays waiting; Accept all; receipts;
 *     Build from this; a failed read is never "none"; a recording found again after a reload; retry;
 *   - the pill and the live view return a chat recording to the chat.
 *
 * Every call and the recorder are stubbed; nothing reaches the Worker or a microphone. Every name is synthetic.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_session_card_9280.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { setRecorder } from '../src/contexts/ActiveRecordingContext.jsx';
import { CHAT_PATH, finishLine, reviewPath } from '../src/lib/activeRecording.js';
import RecordSession, { notetakerState } from '../src/components/advisor/RecordSession.jsx';
import SessionCard, { FindingReceipt } from '../src/components/advisor/SessionCard.jsx';
import { useChatRecordings } from '../src/components/advisor/useChatRecordings.js';
import { threadWithCards } from '../src/components/advisor/threadWithCards.js';
import {
  acceptAllIds, allowanceLine, buildChoices, findingReceipt, findingsOf, openBody, stageOf, startBlock, summaryWords,
} from '../src/components/advisor/sessionCardModel.js';

const h = React.createElement;
const SESSION = { id: 7, project_id: 4, kind: 'conversation', conversation_title: 'Weekly sync', conversation_purpose: 'team_meeting', consent_status: 'given', status: 'transcribed', created_at: '2026-12-10 14:05:00', active_ms: 62_000 };
const DONE = { stage: 'done' };
const place = (id, kind, payload, extra = {}) => ({ id, kind, payload, status: 'pending', can_accept: true, module: 'demand_signals', slug: 'demand-signals', cite: { quote: `Quote ${id}` }, source: 'studioos', ...extra });
const PLACEMENTS = { runs: [{ run_id: 'r1', source: 'studioos', placements: [
  place(1, 'demand_signal', { signal: 'would_pay', detail: 'July yields' }),
  place(2, 'competitor_mention', { name: 'Example Rival', context: 'Went back to paper' }, { module: 'market_intelligence', slug: 'market-intelligence' }),
  place(3, 'experiment_idea', { title: 'Offer an estimate' }, { module: 'experiments', slug: 'experiments' }),
  place(4, 'quotable_line', { text: 'The clipboard is trusted' }, { module: 'customer_research', slug: 'customer-research', can_accept: false }),
] }] };
const READ = { session: SESSION, processing: DONE, digest: { overview: [{ text: 'Growers want yields.' }, { text: 'Test five.' }] } };

// ------------------------------------------------------------------ the rules

test('the setup call: a conversation with the recorder\'s word, on this device or by the notetaker', () => {
  const base = { projectId: '4', title: ' Weekly sync ', clientKey: 'k' };
  assert.deepEqual(openBody({ ...base, purpose: 'team_meeting' }), {
    project_id: 4, kind: 'conversation', title: 'Weekly sync', purpose: 'team_meeting', client_key: 'k', live_model: null,
    consent: { status: 'given', method: 'pre_agreed' }, channel: 'in_person',
  });
  assert.equal(openBody({ ...base, purpose: 'call' }).channel, 'phone', 'a call here is on speaker (D1358)');
  const bot = openBody({ ...base, purpose: 'call', link: ' https://meet.google.com/a ', platform: 'google_meet' });
  assert.deepEqual([bot.channel, bot.call_provider, bot.meeting_url], ['video', 'google_meet', 'https://meet.google.com/a']);
  assert.match(startBlock({ title: ' ', consent: true }), /title/);
  assert.match(startBlock({ title: 'T', consent: false }), /Nothing records until then/);
  assert.equal(startBlock({ title: 'T', consent: true }), null);
  assert.equal(allowanceLine({ used: 3, limit: 10 }, 'Atlas'), 'Chat recordings this month: 3 of 10 for Atlas. Customer interviews count separately.');
  assert.equal(allowanceLine({ used: 3, limit: null }, 'Atlas'), null);
  assert.equal(allowanceLine(null, 'Atlas'), null);
});

test('where a recording stands: this tab\'s recorder when it holds it, else what the Worker stored', () => {
  const item = (session, processing = null) => ({ session: { ...SESSION, ...session }, processing });
  const live = (phase, extra = {}) => ({ phase, session: SESSION, online: true, ...extra });
  assert.equal(stageOf(item({ status: 'recording' }), live('recording')), 'recording');
  assert.equal(stageOf(item({}), live('recording', { online: false })), 'offline');
  assert.equal(stageOf(item({}), live('denied')), 'blocked');
  assert.equal(stageOf(item({}), live('stopping', { processing: { stage: 'failed' } })), 'failed');
  assert.equal(stageOf(item({ id: 8, status: 'recording' }), live('recording')), 'elsewhere', 'another session\'s recorder says nothing about this one');
  assert.equal(stageOf(item({ status: 'recording' })), 'elsewhere');
  assert.equal(stageOf(item({ status: 'draft', submitted_via: 'meeting_bot' })), 'joining');
  assert.equal(stageOf(item({ status: 'recording', submitted_via: 'meeting_bot' })), 'notetaker');
  assert.equal(stageOf(item({ status: 'stopped' }, { stage: 'transcribing' })), 'processing');
  assert.equal(stageOf(item({ status: 'stopped' }, { stage: 'summarising', stale: true })), 'failed');
  assert.equal(stageOf(item({ status: 'stopped' }, DONE)), 'ready');
  assert.equal(stageOf(item({ status: 'stopped' })), 'stopped');
});

test('findings carry their module and quote; Accept all sends only what waits here and has somewhere to go', () => {
  const f = findingsOf(PLACEMENTS);
  assert.deepEqual(f.map((x) => x.id).sort(), [1, 2, 3, 4]);
  assert.equal(f.find((x) => x.id === 2).module, 'Market intelligence');
  assert.deepEqual(acceptAllIds(f).sort(), [1, 2, 3], 'one with no store is left out');
  assert.deepEqual(acceptAllIds(f.map((x) => ({ ...x, status: x.id === 1 ? 'pending' : 'accepted' }))), [1]);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: i, status: 'pending', canAccept: true }));
  assert.equal(acceptAllIds(many).length, 50, 'the Worker takes at most 50');
  assert.equal(summaryWords(READ), 'Growers want yields. Test five.');
  assert.equal(summaryWords({ digest: null, summary: { sentences: [{ text: 'Old.' }] } }), 'Old.');
  assert.equal(summaryWords({ digest: null, summary: null }), null);
  const r = findingReceipt({ finding: f.find((x) => x.id === 1), session: SESSION, who: 'Name A', at: '14:27' });
  assert.deepEqual([r.title, r.by, r.href], ['Demand signal placed', 'Accepted by Name A · 14:27', '/validate/demand-signals?project_id=4']);
});

test('Build from this offers the forms the session matches, filled only with what it says', () => {
  const choices = buildChoices({ summary: 'Growers want yields.', findings: findingsOf(PLACEMENTS) });
  assert.deepEqual(choices.map((c) => [c.entry.action, c.draft]), [
    ['create-segment', { context: 'Growers want yields.' }],
    ['record-signal', { kind: 'would_pay', status: 'to_confirm' }],
    ['add-competitor', { company: 'Example Rival', why: 'Went back to paper' }],
    ['create-hypothesis', { claim: 'Offer an estimate' }],
  ]);
  assert.equal('name' in choices[0].draft, false, 'a segment\'s name is never proposed from a conversation');
  assert.deepEqual(buildChoices({ summary: null, findings: [] }), []);
  const gone = findingsOf(PLACEMENTS).map((f) => (f.kind === 'demand_signal' ? { ...f, status: 'discarded' } : f));
  assert.ok(!buildChoices({ summary: null, findings: gone }).some((c) => c.entry.action === 'record-signal'), 'a discarded finding offers nothing');
});

test('a card sits where it was started, or after the last message stored before it; messages are never changed', () => {
  const m = [{ content: 'a', created_at: '2026-12-10 14:00:00' }, { content: 'b', created_at: '2026-12-10 15:00:00' }, { content: 'c' }];
  const card = (id, created_at, after) => ({ item: { session: { ...SESSION, id, created_at } }, after });
  const read = (cards) => threadWithCards(m, cards).map((x) => x.content || `#${x.recording.session.id}`).join(' ');
  assert.equal(read([]), 'a b c');
  assert.equal(threadWithCards(m, []), m);
  assert.equal(read([card(7, '2026-12-10 14:05:00')]), 'a #7 b c');
  assert.equal(read([card(7, '2026-12-10 13:00:00')]), '#7 a b c');
  assert.equal(read([card(9, '2026-12-11 09:00:00'), card(8, '2026-12-11 08:00:00')]), 'a b #8 #9 c');
  assert.equal(read([card(7, '2026-12-10 14:05:00', 3)]), 'a b c #7');
  assert.equal(read([card(7, '2026-12-10 14:05:00', 99)]), 'a b c #7', 'a shorter thread after a reload keeps the card');
});

test('a chat recording ends in the chat, a customer interview where it did', () => {
  assert.equal(reviewPath(SESSION), CHAT_PATH);
  assert.deepEqual(finishLine({ phase: 'ready', session: SESSION }), { text: 'Ready · back to the chat', href: CHAT_PATH });
  assert.equal(finishLine({ phase: 'recording', session: SESSION }), null);
  assert.equal(reviewPath({ project_id: 4 }), '/validate/customer-research?project_id=4');
  assert.equal(finishLine({ phase: 'ready', session: { id: 1 } }), null);
});

// ------------------------------------------------------------------ mounted

const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};

/** The words under a node, an icon beside them ignored. */
const words = (root) => walk(root).map((n) => (n.nodeType === 3 ? (n.nodeValue ?? n.textContent ?? '') : (n.childNodes.length ? '' : n.textContent || ''))).join(' ').replace(/\s+/g, ' ');

function fakeRecorder(first = { phase: 'idle', session: null }) {
  let state = first; const ls = new Set(); const log = [];
  const does = (name, answer) => (...a) => { log.push([name, ...a]); return answer?.(...a); };
  return {
    log, set: (s) => { state = { ...state, ...s }; ls.forEach((l) => l()); },
    subscribe: (l) => { ls.add(l); return () => ls.delete(l); }, getSnapshot: () => state, isCapturing: () => ['recording', 'paused'].includes(state.phase),
    prepare: does('prepare'), release: does('release'), begin: does('begin'), askStop: does('askStop'), retry: does('retry'), retryMic: does('retryMic'),
    pause: does('pause', async () => {}), resume: does('resume', async () => {}), confirmStop: does('confirmStop'),
  };
}
async function mount(element, recorder = fakeRecorder()) {
  setRecorder(recorder);
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  // Microtasks only: every stub resolves at once, so no timer (and no clock) is needed.
  const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
  const all = () => walk(container);
  const button = (label) => all().find((n) => n.tagName?.toLowerCase() === 'button' && (props(n)['aria-label'] || words(n)).trim() === label);
  const byId = (id) => all().find((n) => props(n)['data-testid'] === id);
  const text = () => words(container);
  const click = async (n, name) => { assert.ok(n, `${name} is not drawn: ${text()}`); await act(async () => { props(n).onClick?.({}); }); await settle(); };
  const type = (id, target) => act(async () => { props(byId(id)).onChange({ target }); });
  await act(async () => { root.render(h(MemoryRouter, null, element)); }); await settle();
  return { button, byId, text, settle, type, press: (l) => click(button(l), l), tap: (id) => click(byId(id), id), recorder,
    done: async () => { await act(async () => root.unmount()); restore(); setRecorder(null); } };
}

const step = (over = {}) => {
  const calls = []; const started = [];
  const api = { open: async (b) => { calls.push(['open', b]); return { session: { ...SESSION, status: 'draft' }, call_label: null }; }, sendBot: async (...a) => { calls.push(['sendBot', ...a]); }, ...over.api };
  const el = h(RecordSession, { dest: { id: '4', name: 'Atlas' }, space: { scope: 'project', id: '4', name: 'Atlas' }, allowance: { used: 3, limit: 10 }, onStarted: (s) => started.push(s), onClose: () => {},
    api, bots: { botAvailability: over.bots || (async () => ({ available: false, platforms: { google_meet: false, zoom: false, teams: false } })) }, recorder: over.recorder });
  return { el, calls, started };
};

test('Start is off with its reason until there is a title and consent; then it opens a conversation and records', async () => {
  const rec = fakeRecorder(); const s = step({ recorder: rec });
  const m = await mount(s.el, rec);
  try {
    assert.match(m.text(), /3 of 10 for Atlas/);
    await m.tap('record-start');
    assert.deepEqual([s.calls, rec.log], [[], []], 'nothing is asked for while Start is off');
    await m.type('record-title', { value: 'Weekly sync' });
    assert.match(m.text(), /Nothing records until then/);
    await m.tap('record-start');
    assert.deepEqual([s.calls, rec.log], [[], []]);
    await m.type('record-consent', { checked: true });
    await m.tap('record-start');
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0][1].kind, 'conversation');
    assert.deepEqual(rec.log.map(([n]) => n), ['prepare', 'begin'], 'the microphone is asked for inside the press');
    assert.equal(rec.log[1][1].session.id, 7);
    assert.equal(s.started[0].id, 7);
  } finally { await m.done(); }
});

test('a refused Start lets the microphone go and says why; pressed again it sends the same key', async () => {
  const rec = fakeRecorder(); let n = 0; const keys = [];
  const s = step({ recorder: rec, api: { open: async (b) => { keys.push(b.client_key); n += 1; throw Object.assign(new Error('You have used this month\'s chat recordings.'), { status: 402 }); } } });
  const m = await mount(s.el, rec);
  try {
    await m.type('record-title', { value: 'T' }); await m.type('record-consent', { checked: true });
    await m.tap('record-start');
    assert.deepEqual(rec.log.map(([x]) => x), ['prepare', 'release']);
    assert.match(m.text(), /used this month's chat recordings/);
    await m.tap('record-start');
    assert.equal(n, 2); assert.equal(keys[0], keys[1]);
    assert.equal(s.started.length, 0);
  } finally { await m.done(); }
});

test('while another recording is live, Start opens nothing and offers that one', async () => {
  const rec = fakeRecorder({ phase: 'recording', session: { ...SESSION, id: 99 } }); const s = step({ recorder: rec });
  const m = await mount(s.el, rec);
  try {
    await m.type('record-title', { value: 'T' }); await m.type('record-consent', { checked: true });
    await m.tap('record-start');
    assert.deepEqual([s.calls, rec.log], [[], []]);
    assert.match(m.text(), /already recording another session.*Return to that recording/);
  } finally { await m.done(); }
});

test('the notetaker stays on the page and says Not available yet; an unread answer is not called unavailable', async () => {
  assert.equal(notetakerState(undefined), 'checking'); assert.equal(notetakerState(null), 'unreadable');
  const m = await mount(step({}).el);
  try {
    assert.match(m.text(), /Send the notetaker to a call — Not available yet/);
    assert.equal(props(m.byId('record-how-notetaker'))['aria-disabled'], true);
    await m.tap('record-how-notetaker');
    assert.equal(m.byId('record-link'), undefined, 'an off choice cannot be picked');
    assert.deepEqual(['here', 'notetaker'].map((k) => props(m.byId(`record-how-${k}`))['aria-checked']), [true, false]);
  } finally { await m.done(); }
  const u = await mount(step({ bots: async () => { throw new Error('500'); } }).el);
  try { assert.match(u.text(), /could not be read/); assert.doesNotMatch(u.text(), /Not available yet/); } finally { await u.done(); }
});

test('where it can join, the notetaker is sent to the link, with no microphone; a platform it cannot join is refused first', async () => {
  const rec = fakeRecorder(); const s = step({ recorder: rec, bots: async () => ({ available: true, platforms: { google_meet: true, zoom: false, teams: false } }) });
  const m = await mount(s.el, rec);
  try {
    await m.tap('record-how-notetaker');
    await m.type('record-title', { value: 'T' }); await m.type('record-consent', { checked: true });
    assert.match(m.text(), /Paste a Google Meet, Zoom or Teams link/);
    await m.type('record-link', { value: 'https://zoom.us/j/123' });
    assert.match(m.text(), /not available yet for Zoom/);
    await m.tap('record-start'); assert.equal(s.calls.length, 0);
    await m.type('record-link', { value: 'https://meet.google.com/abc-defg-hij' });
    await m.tap('record-start');
    assert.deepEqual(s.calls.map(([n]) => n), ['open', 'sendBot']);
    assert.deepEqual(s.calls[1].slice(1), [7, { meeting_url: 'https://meet.google.com/abc-defg-hij' }]);
    assert.deepEqual(rec.log, []);
    assert.equal(s.started[0].submitted_via, 'meeting_bot');
  } finally { await m.done(); }
});

test('Record here after a notetaker that could not be sent opens its own recording; each choice keeps its key', async () => {
  const rec = fakeRecorder(); const keys = [];
  const s = step({ recorder: rec, bots: async () => ({ available: true, platforms: { google_meet: true, zoom: false, teams: false } }),
    api: { open: async (b) => { keys.push([b.client_key, b.channel]); return { session: { ...SESSION, status: 'draft' }, call_label: null }; }, sendBot: async () => { throw new Error('The notetaker could not join.'); } } });
  const m = await mount(s.el, rec);
  try {
    await m.tap('record-how-notetaker');
    await m.type('record-title', { value: 'T' }); await m.type('record-consent', { checked: true });
    await m.type('record-link', { value: 'https://meet.google.com/abc-defg-hij' });
    await m.tap('record-start'); await m.tap('record-start');
    assert.equal(s.started.length, 0);
    assert.equal(keys[0][0], keys[1][0], 'the same call tried again is one session');
    await m.tap('record-how-here'); await m.tap('record-start');
    assert.notEqual(keys[2][0], keys[0][0], 'the microphone recording is not the video call');
    assert.notEqual(keys[2][1], keys[0][1]);
    assert.equal(s.started.length, 1);
  } finally { await m.done(); }
});

const card = (over = {}) => {
  const calls = []; const receipts = []; const built = []; const gone = [];
  const api = {
    get: async () => READ, placements: async () => PLACEMENTS, accept: async () => ({}), discard: async () => ({}),
    acceptAll: async (id, ids) => ({ results: ids.map((x) => ({ id: x, ok: true })), remaining: 0 }), process: async () => ({ processing: { stage: 'transcribing' } }), ...over.api,
  };
  for (const k of Object.keys(api)) { const f = api[k]; api[k] = async (...a) => { calls.push([k, ...a]); return f(...a); }; }
  const el = h(SessionCard, { item: { session: SESSION, processing: DONE }, projectName: 'Atlas', who: 'Name A', api, onReceipt: (r) => receipts.push(r), onBuild: (c) => built.push(c), onGone: (id) => gone.push(id), ...over.props });
  return { el, calls, receipts, built, gone, wrote: () => calls.filter(([k]) => !['get', 'placements'].includes(k)) };
};

test('ready: the summary and findings; Accept places one and leaves a receipt, Discard leaves none', async () => {
  const c = card(); const m = await mount(c.el);
  try {
    assert.equal(props(m.byId('session-card'))['data-stage'], 'ready');
    assert.match(m.text(), /Growers want yields\. Test five\./);
    assert.match(m.text(), /4 waiting/);
    assert.deepEqual(c.wrote(), [], 'nothing is placed by drawing the card');
    await m.press('Accept: Would pay · July yields');
    await m.press('Discard: Example Rival · Went back to paper');
    assert.deepEqual(c.wrote(), [['accept', 1], ['discard', 2]]);
    assert.deepEqual(c.receipts.map((r) => r.title), ['Demand signal placed']);
    assert.match(m.text(), /Accepted · placed in Demand/); assert.match(m.text(), /Discarded/); assert.match(m.text(), /2 waiting/);
    assert.equal(m.button('Accept: The clipboard is trusted'), undefined, 'one with no store is not offered Accept');
  } finally { await m.done(); }
});

test('an accept the writer refuses stays waiting, with its reason and no receipt', async () => {
  const c = card({ api: { accept: async () => { throw Object.assign(new Error('refused'), { data: { detail: 'The quote is no longer in the stored transcript.' } }); } } });
  const m = await mount(c.el);
  try {
    await m.press('Accept: Would pay · July yields');
    assert.match(m.text(), /Not placed\. The quote is no longer in the stored transcript\. It stays waiting\./);
    assert.equal(props(m.byId('finding-1'))['data-status'], 'pending');
    assert.deepEqual(c.receipts, []);
  } finally { await m.done(); }
});

test('with more findings than the card shows, Accept takes only the ones shown and says so', async () => {
  const one = PLACEMENTS.runs[0].placements.find((p) => p.id === 1);
  const placements = Array.from({ length: 8 }, (_, i) => ({ ...one, id: 100 + i }));
  const c = card({ api: { placements: async () => ({ runs: [{ ...PLACEMENTS.runs[0], placements }] }) } });
  const m = await mount(c.el);
  try {
    assert.match(m.text(), /8 waiting/); assert.match(m.text(), /\+ 3 more in the review/);
    assert.match(m.text(), /Accept the 5 shown/); assert.doesNotMatch(m.text(), /Accept all/);
    await m.tap('session-accept-all');
    assert.equal(c.wrote()[0][2].length, 5);
    for (const id of c.wrote()[0][2]) assert.ok(m.byId(`finding-${id}`), `${id} was accepted and never shown`);
    assert.match(m.text(), /3 waiting/);
  } finally { await m.done(); }
});

test('Accept all sends this card\'s waiting findings, marks only those placed, and receipts each', async () => {
  const c = card({ api: { acceptAll: async () => ({ results: [{ id: 1, ok: true }, { id: 2, ok: false, detail: 'Already there.' }, { id: 3, ok: true }], remaining: 0 }) } });
  const m = await mount(c.el);
  try {
    await m.tap('session-accept-all');
    assert.deepEqual(c.wrote()[0].slice(0, 2), ['acceptAll', 7]); assert.deepEqual([...c.wrote()[0][2]].sort(), [1, 2, 3]);
    assert.deepEqual([1, 2, 3].map((i) => props(m.byId(`finding-${i}`))['data-status']), ['accepted', 'pending', 'accepted']);
    assert.match(m.text(), /Already there\./);
    assert.equal(c.receipts.length, 2);
  } finally { await m.done(); }
});

test('an Accept all whose answer was lost reads the findings again and receipts nothing', async () => {
  let landed = false;
  const c = card({ api: { acceptAll: async () => { landed = true; throw new Error('The connection dropped.'); },
    placements: async () => (landed ? { runs: [{ ...PLACEMENTS.runs[0], placements: PLACEMENTS.runs[0].placements.map((p) => ({ ...p, status: 'accepted' })) }] } : PLACEMENTS) } });
  const m = await mount(c.el);
  try {
    await m.tap('session-accept-all');
    assert.match(m.text(), /read again/); assert.match(m.text(), /none waiting/);
    assert.deepEqual(c.receipts, []);
  } finally { await m.done(); }
});

test('Build from this hands the module\'s form its draft and writes nothing', async () => {
  const c = card(); const m = await mount(c.el);
  try {
    await m.tap('session-build');
    const item = walk(document.body).find((n) => props(n)['data-command'] === 'validate.ideal-customer-profile.create-segment');
    await act(async () => { props(item).onClick(); });
    assert.equal(c.built[0].entry.action, 'create-segment');
    assert.deepEqual(c.built[0].draft, { context: 'Growers want yields. Test five.' });
    assert.deepEqual(c.wrote(), []);
  } finally { await m.done(); }
});

test('a failed read says Unavailable with Try again, never that nothing was proposed; no summary says Not recorded', async () => {
  let fail = true;
  const c = card({ api: { get: async () => { if (fail) throw new Error('500'); return { session: SESSION, digest: null, summary: null }; } } });
  const m = await mount(c.el);
  try {
    assert.match(m.text(), /Unavailable: the summary and findings could not be read/); assert.doesNotMatch(m.text(), /none proposed/);
    fail = false; await m.press('Try again');
    assert.match(m.text(), /Not recorded: no summary was made/);
  } finally { await m.done(); }
});

test('an older card reads nothing until it is opened', async () => {
  const c = card({ props: { open: false } }); const m = await mount(c.el);
  try { assert.deepEqual(c.calls, []); await m.tap('session-open'); assert.match(m.text(), /Growers want yields/); } finally { await m.done(); }
});

test('while this tab records, the card drives the one recorder; stopping asks first; done, it fills in', async () => {
  const rec = fakeRecorder({ phase: 'recording', online: true, session: { ...SESSION, status: 'recording' } });
  const c = card({ props: { item: { session: { ...SESSION, status: 'draft' }, processing: null } } }); const m = await mount(c.el, rec);
  try {
    assert.equal(props(m.byId('session-card'))['data-stage'], 'recording');
    assert.deepEqual(c.calls, []);
    await m.press('Pause'); await m.press('Stop and process');
    assert.deepEqual(rec.log.map(([n]) => n), ['pause', 'askStop']);
    await act(async () => rec.set({ phase: 'stopping', processing: { stage: 'transcribing' } }));
    assert.equal(props(m.byId('session-card'))['data-stage'], 'processing');
    await act(async () => rec.set({ phase: 'ready', processing: DONE, session: SESSION })); await m.settle();
    assert.match(m.text(), /Growers want yields/);
    // The pill was read and the recorder let go: the card stands on its own.
    await act(async () => rec.set({ phase: 'idle', session: null, processing: null })); await m.settle();
    assert.equal(props(m.byId('session-card'))['data-stage'], 'ready');
    assert.deepEqual(c.gone, []);
  } finally { await m.done(); }
});

test('a discarded recording leaves the thread; a stopped one is retried where it is held', async () => {
  const rec = fakeRecorder({ phase: 'recording', online: true, session: { ...SESSION, status: 'recording' } });
  const c = card(); const m = await mount(c.el, rec);
  try { await act(async () => rec.set({ phase: 'discarded', session: null })); await m.settle(); assert.deepEqual(c.gone, [7]); } finally { await m.done(); }
  const f = card({ props: { item: { session: { ...SESSION, status: 'stopped' }, processing: { stage: 'failed', error: 'No audio.' } } } }); const n = await mount(f.el);
  try {
    assert.match(n.text(), /recording is saved; nothing was proposed\. No audio\./);
    await n.press('Try again');
    assert.deepEqual(f.wrote(), [['process', 7]]);
    assert.equal(props(n.byId('session-card'))['data-stage'], 'processing');
  } finally { await n.done(); }
});

test('after a reload the project\'s recordings are read again; a failed read is not called none; one started here keeps its place', async () => {
  let held; let answer = async () => ({ items: [{ session: SESSION, processing: DONE }], allowance: { used: 1, limit: 10 } }); const asked = [];
  const api = { conversations: async (p) => { asked.push(p); return answer(); } };
  function Probe({ project }) { held = useChatRecordings(project, api); return null; }
  const m = await mount(h(Probe, { project: '4' }));
  try {
    assert.deepEqual(asked, ['4']);
    assert.deepEqual([held.state, held.cards[0].item.session.id, held.allowance.used], ['ready', 7, 1]);
    await act(async () => held.add({ ...SESSION, id: 8 }, 5));
    answer = async () => ({ items: [{ session: { ...SESSION, id: 8 }, processing: null }, { session: SESSION, processing: DONE }], allowance: null });
    await act(async () => { await held.reload(); });
    assert.deepEqual(held.cards.map((x) => [x.item.session.id, x.after]), [[8, 5], [7, undefined]]);
    answer = async () => { throw new Error('500'); };
    await act(async () => { await held.reload(); });
    assert.equal(held.state, 'unreadable'); assert.equal(held.cards.length, 2, 'what was read stays');
  } finally { await m.done(); }
  const none = await mount(h(Probe, { project: null }));
  try { assert.equal(asked.length, 3, 'no project, no read'); } finally { await none.done(); }
});

test('a receipt names what was placed and links its module', async () => {
  const m = await mount(h(FindingReceipt, { receipt: { title: 'Demand signal placed', text: 'July yields', by: 'Accepted by Name A', href: '/validate/demand-signals?project_id=4' } }));
  try { assert.match(m.text(), /Demand signal placed.*July yields.*Open ›/); } finally { await m.done(); }
});
