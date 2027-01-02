/**
 * D7514 (#7514, boards HC3B and ERL-25): Eadwyn on the Help Center's search. The price comes after the press; a cited
 * answer and a ticket draft are proposals; keeping a draft only opens the member's own form; a refusal, a failed run and
 * a refused decision open nothing; and the page a member came from is a page name, for that member only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/help_eadwyn_7514.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { AuthCtx } from '../src/hooks/useAuthSync.jsx';
import { seedAssistModes, __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { api, setActiveCompanyId } from '../src/lib/api.js';
import { resetActiveProjectForTests, setActiveProject } from '../src/lib/activeProject.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { helpCenterApi } from '../src/lib/api/helpCenter.js';
import { railControlsApi } from '../src/lib/api/railControls.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { createDocsFuse } from '../src/lib/docs/search.js';
import { ASK_GUIDES_MAX, guidesForSearch, searchGuides } from '../src/pages/docs/v2/helpV2.js';
import HelpEadwyn from '../src/pages/docs/v2/HelpEadwyn.jsx';
import { HELP_CONTROLS, proposalFrom, readProposal, readsAsQuestion } from '../src/pages/docs/v2/helpEadwynModel.js';
import { RailPageProvider } from '../src/ui/railCrumbs.js';

const h = React.createElement;
const [ANSWER, TICKET] = [HELP_CONTROLS.answer, HELP_CONTROLS.ticket];
const Q = 'how do I open a round';
const CAPITAL = { anchor: 'capital/fundraise', title: 'Capital (fundraise)' };
const ANSWERED = { uid: 'p1', title: 'Answer from the guides', query: Q, value: 'Create a round.', guides: [CAPITAL] };
const DRAFTED = { uid: 'p2', title: 'Support ticket', query: Q, ticket_title: 'I cannot open a round', value: 'I want to open a round.' };
const done = (data) => [{ event: 'done', data: { proposals: [], dropped: [], charged_microusd: null, ...data } }];
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });

let close = null;
async function mount(t, { path = '/help', user = 11, props = {}, stubs = {}, off = false, space = 'project' } = {}) {
  await close?.(); t.mock.restoreAll();
  const calls = { ask: [], quote: [], run: [], list: [], decide: [], ticket: [], opened: [] };
  const answers = { ask: () => ({ id: 5 }), quote: () => ({ ok: true, quote: { uid: 'q1', model: 'synthetic', hold_microusd: 1200 } }), list: () => ({ proposals: [] }), decide: () => ({ ok: true }), ticket: () => ({ id: 1 }),
    run: (b) => done({ proposals: [b.control === TICKET.key ? DRAFTED : ANSWERED], charged_microusd: 900 }), ...stubs };
  for (const [target, method, name] of [[helpCenterApi, 'ask', 'ask'], [railControlsApi, 'quote', 'quote'], [railControlsApi, 'run', 'run'], [railProposalsApi, 'list', 'list'], [railProposalsApi, 'decide', 'decide'], [api, 'createTicket', 'ticket']]) {
    assert.equal(typeof target[method], 'function', method);
    t.mock.method(target, method, async (...a) => { calls[name].push(a); return answers[name](...a); });
  }
  t.mock.method(aiBudgetApi, 'mine', async () => ({ monthly_microusd: 5_000_000, month_spend_microusd: 1_000_000, month_reserved_microusd: 0 }));
  const restore = installDocument();
  __resetAssistModeForTest(); resetActiveProjectForTests();
  setActiveProject(space === 'project' ? { id: 41, name: 'Tidewell' } : null); setActiveCompanyId(space === 'company' ? 901 : null);
  if (off) seedAssistModes({ help: false });
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  const at = { props: { query: Q, guides: [CAPITAL.anchor], onTicket: (d) => calls.opened.push(d), ...props }, user, path };
  let go;
  const Go = () => { go = useNavigate(); return null; };
  // As the app is: the shell's provider is unmounted when Help, outside the shell, mounts its own.
  const draw = async () => {
    const help = /^\/help/.test(at.path);
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [at.path] }, h(AuthCtx.Provider, { value: { user: { id: at.user, role: 'founder' } } }, h(Go),
      h(RailPageProvider, { key: help ? 'help' : 'shell', role: at.role || 'founder' }, help ? h(HelpEadwyn, at.props) : null)))));
    await settle();
  };
  await draw();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(document.body).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const shut = async () => { if (close !== shut) return; close = null; await act(async () => root.unmount()); restore(); __resetAssistModeForTest(); resetActiveProjectForTests(); setActiveCompanyId(null); };
  close = shut; t.after(shut);
  return { calls, has: (id) => !!by(id), title: (id) => pr(by(id)).title, text: (id) => txt(id ? by(id) : document.body).replace(/\s+/g, ' ').trim(),
    show: async (next) => { Object.assign(at.props, next); await draw(); },
    // A route change inside the app: `path` is where, `as` who is signed in then.
    visit: async (next, o = {}) => { Object.assign(at, o); const wasHelp = /^\/help/.test(at.path); at.path = next; await act(async () => { go(next); }); if (wasHelp !== /^\/help/.test(next) || Object.keys(o).length) await draw(); await settle(); },
    click: async (id) => { const n = by(id); assert.ok(n, `missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); } };
}
const PAGE = 'Founder · Help';

test('ask: the search is stored, then priced, then run; the answer cites its guides and keeping it opens one', async (t) => {
  const m = await mount(t);
  assert.deepEqual([m.calls.ask.length, m.calls.quote.length], [0, 0], 'nothing before the press');
  assert.match(m.text('help-eadwyn'), /Your search reads like a question Eadwyn reads your search and the first guide it found, nothing else in your account\./);
  await m.click('button-help-ask');
  assert.deepEqual(m.calls.ask[0][0], { query: Q, cameFrom: null, guides: [CAPITAL.anchor] });
  assert.deepEqual(m.calls.quote[0][0], { page: PAGE, control: ANSWER.key, space: { scope: 'project', id: 41 }, record: 5 });
  assert.match(m.text('eadwyn-run-confirm'), /up to \$0\.0012/);
  assert.equal(m.calls.run.length, 0);
  await m.click('button-eadwyn-run');
  assert.deepEqual(m.calls.run[0][0], { page: PAGE, control: ANSWER.key, quote: 'q1', space: { scope: 'project', id: 41 } });
  assert.match(m.text('eadwyn-proposal'), /proposed, not kept Your search: “how do I open a round” Create a round\. From 1 guide: Capital \(fundraise\) Cited guides only\..*charged \$0\.0009 Open Capital \(fundraise\) Discard/);
  await m.click('button-eadwyn-keep');
  assert.deepEqual([m.calls.decide, m.calls.opened, m.calls.ticket], [[['p1', 'accept']], [], []]);
});

test('a drafted ticket only opens the member\'s own form; nothing files it', async (t) => {
  const m = await mount(t);
  await m.click('button-help-draft'); await m.click('button-eadwyn-run');
  assert.match(m.text('eadwyn-proposal'), /I cannot open a round I want to open a round\. This opens the ticket form.*Nothing is sent until you press Submit ticket there\./);
  assert.deepEqual(m.calls.opened, []);
  await m.click('button-eadwyn-keep');
  const form = { kind: 'ticket', title: 'I cannot open a round', description: 'I want to open a round.' };
  assert.deepEqual([m.calls.opened, m.calls.ticket], [[form], []]);
  assert.match(m.text('help-eadwyn-kept'), /sent only if you press Submit ticket/);
  await m.click('button-help-eadwyn-reopen');
  assert.deepEqual([m.calls.opened.length, m.calls.decide.length, m.calls.ticket.length], [2, 1, 0]);
});

test('Discard, a refused decision, a refused price and a failed run open nothing', async (t) => {
  const cases = [
    [{}, async (m) => { await m.click('button-eadwyn-run'); await m.click('button-eadwyn-discard'); assert.equal(m.has('eadwyn-proposal'), false); }],
    [{ decide: () => { throw refusal(409, 'already_decided', 'Already decided. Nothing changed.'); } }, async (m) => { await m.click('button-eadwyn-run'); await m.click('button-eadwyn-keep'); assert.match(m.text('eadwyn-proposal'), /Already decided/); }],
    [{ ask: () => { throw refusal(400, 'query_private', 'Take the number out.'); } }, async (m) => { assert.match(m.text('help-eadwyn-said'), /Nothing ran Take the number out\./); assert.equal(m.calls.quote.length, 0); }],
    [{ quote: () => { throw refusal(409, 'evidence_short', 'No guide.'); } }, async (m) => assert.match(m.text('help-eadwyn-said'), /No guide\./)],
    [{ quote: () => { throw refusal(403, 'plan_locked', 'Not in your plan.'); } }, async (m) => assert.match(m.text('help-eadwyn-said'), /Not in your plan\./)],
    [{ quote: () => { throw refusal(500, 'x', 'x'); } }, async (m) => assert.ok(m.has('eadwyn-run-quote-failed'))],
    [{ run: () => { throw new Error('offline'); } }, async (m) => { await m.click('button-eadwyn-run'); assert.ok(m.has('eadwyn-run-run-failed')); }],
    [{ run: () => done({ refusal: { status: 403, code: 'ai_paused', message: 'Eadwyn is paused.' } }) }, async (m) => { await m.click('button-eadwyn-run'); assert.match(m.text('help-eadwyn-said'), /Nothing ran Eadwyn is paused\./); }],
    [{ run: () => done({ dropped: [{ why: 'unreadable_answer' }], charged_microusd: 900 }) }, async (m) => { await m.click('button-eadwyn-run'); assert.match(m.text('help-eadwyn-said'), /Nothing was drafted.*not kept\. The run was charged\./); }],
  ];
  for (const [stubs, check] of cases) {
    const m = await mount(t, { stubs });
    await m.click('button-help-draft'); await check(m);
    assert.deepEqual([m.calls.opened, m.calls.ticket], [[], []], check.toString());
    assert.ok(m.has('button-help-draft'));
  }
});

test('a price is for the search it was asked about', async (t) => {
  const m = await mount(t);
  await m.click('button-help-draft'); assert.ok(m.has('eadwyn-run-confirm'));
  await m.show({ query: 'something else' });
  assert.equal(m.has('eadwyn-run-confirm'), false);
  assert.equal(m.calls.run.length, 0);
  await m.click('button-help-draft'); assert.ok(m.has('eadwyn-run-confirm'), 'and the new one can be priced');
  const n = await mount(t, { stubs: { quote: () => { throw refusal(409, 'evidence_short', 'No guide.'); } } });
  await n.click('button-help-ask'); assert.ok(n.has('help-eadwyn-said'));
  await n.show({ query: 'something else' });
  assert.equal(n.has('help-eadwyn-said'), false, 'an answer about the last search goes with it');
});

test('off, no search, no guide, no open space: what is drawn, and why a control is closed', async (t) => {
  let m = await mount(t, { off: true });
  assert.deepEqual([m.has('button-help-ask'), m.has('button-help-draft'), m.text('help-eadwyn')], [false, false, '']);
  m = await mount(t, { props: { query: '' } });
  assert.equal(m.text('help-eadwyn'), '');
  m = await mount(t, { props: { guides: [], matched: false } });
  assert.deepEqual([m.has('button-help-ask'), m.has('button-help-draft')], [false, true]);
  m = await mount(t, { props: { matched: false } });
  assert.match(m.text('help-eadwyn'), /and a guide that matches some of its words, nothing else/);
  m = await mount(t, { space: null });
  assert.equal(m.title('button-help-draft'), 'open a company or project first');
  await m.click('button-help-draft'); assert.equal(m.calls.ask.length, 0);
  m = await mount(t, { space: 'company' });
  await m.click('button-help-draft');
  assert.deepEqual(m.calls.quote[0][0].space, { scope: 'company', id: 901 });
});

test('a proposal still waiting is drawn on the home, and holds its control until it is decided', async (t) => {
  const list = ({ option }) => ({ proposals: option === `control:${TICKET.key}` ? [{ uid: 'old', status: 'discarded', payload: DRAFTED }, { uid: 'w1', status: 'proposed', payload: DRAFTED }] : [] });
  let m = await mount(t, { stubs: { list }, props: { query: '' } });
  assert.match(m.text('eadwyn-proposal'), /I cannot open a round/);
  m = await mount(t, { stubs: { list } });
  assert.equal(m.title('button-help-draft'), 'decide the one below first');
  await m.click('button-eadwyn-discard');
  assert.deepEqual([m.calls.decide[0], m.title('button-help-draft')], [['w1', 'discard'], undefined]);
  m = await mount(t, { stubs: { list: () => { throw new Error('x'); } } });
  assert.match(m.text('help-eadwyn'), /Eadwyn’s waiting ticket draft could not be read/);
});

test('the page a member came from is its name only, can be left out, and is that member\'s in that profile', async (t) => {
  const m = await mount(t, { path: '/raise/capital-relationships/calls/7?token=synthetic#private' });
  await m.visit('/help');
  assert.match(m.text('help-eadwyn-from'), /^It is also told you came from Raise · Capital relationships\. Leave it out$/);
  await m.click('button-help-draft');
  assert.equal(m.calls.ask[0][0].cameFrom, 'Founder · Raise · Capital relationships');
  assert.doesNotMatch(JSON.stringify(m.calls.ask), /token|private|calls|\/raise/);
  await m.click('button-help-eadwyn-from');
  assert.match(m.text('help-eadwyn-from'), /left out\. Include it$/);
  assert.equal(m.has('eadwyn-run-confirm'), false, 'the price was for the version with the page');
  await m.click('button-help-draft');
  assert.equal(m.calls.ask[1][0].cameFrom, null);
  // Another account in the same tab, then the first again in another profile.
  await m.visit('/help', { user: 12 });
  assert.equal(m.text('help-eadwyn-from'), 'The page you came from is not recorded.');
  await m.visit('/help', { user: 11, role: 'investor' });
  assert.equal(m.text('help-eadwyn-from'), 'The page you came from is not recorded.');
});

test('a whole question that matches no guide still finds the guides its words match', () => {
  const fuse = createDocsFuse('founder');
  assert.equal(searchGuides(fuse, Q).results.length, 0);
  const found = guidesForSearch([], Q, fuse);
  assert.ok(found.length > 0 && found.length <= ASK_GUIDES_MAX && new Set(found).size === found.length);
  assert.deepEqual(guidesForSearch([1, 2, 3, 4].map((n) => ({ anchor: `a/${n}` })), Q, fuse), ['a/1', 'a/2', 'a/3']);
  const shared = { search: (q, { limit }) => ['a/1', `a/${q}`].slice(0, limit).map((anchor) => ({ item: { anchor } })) };
  assert.deepEqual(guidesForSearch([], 'payout account', shared), ['a/1', 'a/payout', 'a/account'], 'one guide two words match is read once');
  assert.deepEqual(guidesForSearch([], 'zzqx qqzz', fuse), []);
  assert.deepEqual([Q, 'cap table?', 'cap table', 'whichever'].map(readsAsQuestion), [true, true, false, false]);
});

test('a payload that cites no guide, or has no title, is not a proposal; the controls match the Worker\'s', () => {
  assert.equal(readProposal('u', { ...ANSWERED, guides: [] }, ANSWER), null);
  assert.equal(readProposal('u', { ...ANSWERED, guides: [{ anchor: 'https://x.invalid', title: 'X' }] }, ANSWER), null);
  assert.equal(readProposal('u', { ...DRAFTED, ticket_title: ' ' }, TICKET), null);
  assert.equal(readProposal(null, DRAFTED, TICKET), null);
  assert.throws(() => proposalFrom([], TICKET), /did not finish/);
  const worker = readFileSync(new URL('../../cloudflare-worker/src/services/helpPageControls.ts', import.meta.url), 'utf8');
  for (const c of [ANSWER, TICKET]) assert.ok(worker.includes(`key: '${c.key}'`), c.key);
  assert.equal(Number(/ASK_GUIDES_MAX = (\d)/.exec(readFileSync(new URL('../../cloudflare-worker/src/services/helpAsks.ts', import.meta.url), 'utf8'))[1]), ASK_GUIDES_MAX);
});
