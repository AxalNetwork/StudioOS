// #10629 (D10629 part 3): the wizard on a role's own draft, the founder's Studio setup card, and the shell's gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { mountContracts } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import OnboardingWizard from '../src/components/OnboardingWizard.jsx';
import { companyProblems } from '../src/pages/OnboardingFounderPage.jsx';
import SetupResume, { SetupNote } from '../src/pages/studio/SetupResume.jsx';
import { readToolMessage, toolEnvelopeText, toolPreviewModel, toolReceiptText } from '../src/lib/advisor/transcript.js';
import { ToolPreview } from '../src/components/advisor/transcriptPieces.jsx';
import { chipOf, draftLine, outcomeText, setupLeads, setupOpen, setupRows, setupTitle } from '../src/pages/studio/setupModel.js';
import { briefStarted, savedAtWords } from '../src/lib/onboarding.js';
import { contradictions } from '../../cloudflare-worker/src/services/onboardingDrafts.ts';

const h = React.createElement;
const textOf = (n) => (n.childNodes?.length ? [...n.childNodes].map(textOf).join('') : n.nodeValue ?? n.data ?? n.textContent ?? '');
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

async function wizard({ read, save = async () => ({ ok: true, revision: 5 }), steps, props = {} }) {
  const keep = { get: api.onboardingGetProgress, save: api.onboardingSaveProgress, done: api.onboardingComplete, dispatch: globalThis.dispatchEvent };
  const log = { asked: [], saved: [], finished: 0, left: 0, events: [] };
  api.onboardingGetProgress = async (flow) => { log.asked.push(flow); return read(log.asked.length); };
  api.onboardingSaveProgress = async (b) => { log.saved.push(b); return save(log.saved.length); };
  api.onboardingComplete = async () => { log.finished += 1; return {}; };
  globalThis.dispatchEvent = (e) => { log.events.push(e?.type); return true; };
  const m = await mountContracts(h(OnboardingWizard, { flow: 'founder', steps, onLeave: () => { log.left += 1; }, ...props }), '/onboarding/founder');
  const settle = async () => { for (let i = 0; i < 5; i += 1) await m.flush(); };
  await settle();
  const press = async (label) => {
    const b = m.nodes().find((n) => m.props(n)?.onClick && textOf(n).trim() === label);
    assert.ok(b, `no "${label}" in: ${m.text()}`);
    await act(async () => { await m.props(b).onClick(); });
    await settle();
  };
  return { ...m, log, press, has: (id) => m.nodes().some((n) => m.props(n)?.['data-testid'] === id),
    async close() { await m.unmount(); api.onboardingGetProgress = keep.get; api.onboardingSaveProgress = keep.save; api.onboardingComplete = keep.done; globalThis.dispatchEvent = keep.dispatch; } };
}
const STEPS = [{ key: 'stage', title: 'First', render: () => null }, { key: 'company', title: 'Set up the company', problems: companyProblems, render: () => null }];
const draft = (over = {}) => ({ flow: 'founder', step: 1, total_steps: 2, data: { stage: 'not_formed' }, revision: 4, saved_at: '2026-12-01 09:00:00', completed_at: null, ...over });

test('a draft that cannot be read is never opened blank, in any role; Try again reads it', async () => {
  for (const flow of ['founder', 'partner']) {
    const w = await wizard({ steps: STEPS, props: { flow }, read: (n) => { if (n === 1) throw Object.assign(new Error('down'), { status: 503 }); return draft({ flow }); } });
    try {
      assert.match(w.text(), /could not read your saved answers/);
      assert.doesNotMatch(w.text(), /Continue|Finish/);
      await w.press('Try again');
      assert.match(w.text(), /Set up the company/);
      assert.deepEqual(w.log.asked, [flow, flow], 'its own role’s draft');
      assert.equal(w.log.saved.length, 0);
    } finally { await w.close(); }
  }
});

test('a saved brief comes back at its step and says when it was saved; a new one says nothing', async () => {
  const w = await wizard({ steps: STEPS, read: () => draft() });
  try { assert.ok(w.has('onboarding-restored')); assert.match(w.text(), /You are on step 2 of 2/); } finally { await w.close(); }
  const n = await wizard({ steps: STEPS, read: () => draft({ step: 0, data: {}, saved_at: null, revision: 0 }) });
  try { assert.equal(n.has('onboarding-restored'), false); assert.match(n.text(), /First/); } finally { await n.close(); }
});

test('each save names the revision it read, then the one it was given', async () => {
  const w = await wizard({ steps: [STEPS[0], { key: 'b', title: 'Second', render: () => null }], read: () => draft({ step: 0 }) });
  try {
    await w.press('Continue');
    assert.equal(w.log.saved[0].revision, 4);
    await w.press('Save and go to Studio');
    assert.equal(w.log.saved[1].revision, 5);
    assert.equal(w.log.left, 1);
    assert.ok(w.log.events.includes('axal:onboarding-saved'));
  } finally { await w.close(); }
});

test('a copy changed elsewhere stops the save, and only loading it goes on', async () => {
  const w = await wizard({ steps: STEPS, read: (n) => draft({ step: 0, revision: n === 1 ? 4 : 9 }), save: (n) => { if (n === 1) throw Object.assign(new Error('changed'), { status: 409, data: { error: 'draft_changed' } }); return { revision: 10 }; } });
  try {
    await w.press('Continue');
    assert.ok(w.has('onboarding-stale'));
    assert.doesNotMatch(w.text(), /Continue$/);
    await w.press('Load the newer copy');
    assert.equal(w.has('onboarding-stale'), false);
    await w.press('Continue');
    assert.equal(w.log.saved.at(-1).revision, 9, 'the next save is made on the copy that was loaded');
  } finally { await w.close(); }
});

test('a save that failed moves nowhere, finishes nothing and leaves nothing', async () => {
  const fail = () => { throw new Error('offline'); };
  const w = await wizard({ steps: STEPS, read: () => draft({ step: 0 }), save: fail });
  try {
    await w.press('Continue');
    assert.match(w.text(), /First/); assert.match(w.text(), /still on this screen/);
    await w.press('Save and go to Studio');
    assert.equal(w.log.left, 0); assert.deepEqual(w.log.events, []);
  } finally { await w.close(); }
  const last = await wizard({ steps: STEPS, read: () => draft({ data: { stage: 'formed', company_name: '[Venture A]', primary_need: 'Capital' } }), save: fail });
  try { await last.press('Finish'); assert.equal(last.log.finished, 0, 'answers nobody stored never finish a brief'); } finally { await last.close(); }
});

test('step 3 lists what to fix, each once, and the same contradiction the Worker names', () => {
  assert.deepEqual(companyProblems({ stage: 'not_formed', stage_detail: 'Revenue' }).map((p) => p.field), ['company_name', 'stage_detail', 'primary_need']);
  assert.deepEqual(companyProblems({ company_name: ' ', primary_need: 'Capital' }).map((p) => p.field), ['company_name']);
  assert.deepEqual(companyProblems({ company_name: '[A]', primary_need: 'Capital', stage: 'formed', stage_detail: 'Revenue' }), []);
  for (const stage of ['not_formed', 'formed']) for (const stage_detail of ['Idea', 'Prototype', 'MVP', 'Revenue', 'Scaling']) {
    const here = companyProblems({ company_name: '[A]', primary_need: 'Capital', stage, stage_detail });
    const worker = contradictions('founder', { stage, stage_detail });
    assert.equal(here.length, worker.length, `${stage} ${stage_detail}`);
    if (worker.length) assert.equal(`${here[0].message}.`, worker[0].message);
  }
});

test('problems stop Continue with a list that names each one', async () => {
  const w = await wizard({ steps: STEPS, read: () => draft({ data: { stage: 'not_formed', stage_detail: 'Revenue' } }) });
  try {
    assert.match(w.text(), /Fix 3 things before you continue/);
    await w.press('Finish');
    assert.deepEqual([w.log.saved.length, w.log.finished], [0, 0]);
    await w.press('Edit the step 1 answer');
    assert.match(w.text(), /First/);
  } finally { await w.close(); }
});

const check = (key, state, passes, more = {}) => ({ key, state, passes, ...more });
const setup = (over = {}) => ({
  context: 'founder', complete: false, blocked: null, draft: { state: 'saved', step: 2, total_steps: 3, saved_at: '2026-12-01 09:00:00', revision: 4 }, venture: { state: 'selected', id: 1, name: '[Venture A]' },
  checks: [
    check('required_answers', 'needs_you', false, { missing: [{ key: 'company_name', label: 'Company name' }, { key: 'primary_need', label: 'Primary need' }], contradictions: [] }),
    check('review', 'not_recorded', true), check('permission', 'ended', false, { scope: 'venture', venture: { id: 1, name: '[Venture A]' }, ended_on: '2026-11-01 08:00:00', renewed_by: { kind: 'venture_owner', name: '[Owner A]' } }),
    check('ai_budget', 'available', true, { remaining_microusd: 1_500_000, allowance_microusd: 5_000_000 }),
  ],
  first_task: { key: 'resume_founder', label: 'Resume your brief', route: '/onboarding/founder', step: 2, total_steps: 3 }, first_outcome: { state: 'not_yet' }, ...over,
});
const card = (read, props) => renderToStaticMarkup(h(MemoryRouter, null, h(SetupResume, { read: { reload() {}, ...read }, ...props })));

test('the card names the step, each check with its own reason, and what a reviewed outcome is', () => {
  const out = card({ status: 'ready', setup: setup() });
  for (const t of [/Set up the company · step 3 of 3/, /2 required answers are missing: Company name and Primary need\./, /Your access to \[Venture A\] ended on .*2026\. \[Owner A\] can renew it\./, /\$1\.50 left/, /4 checks · 1 needs you/, /does not count/]) assert.match(out, t);
  assert.match(out, /href="\/onboarding\/founder"[^>]*>Resume your brief</);
  assert.equal((out.match(/data-testid="setup-task"/g) || []).length, 1);
  assert.equal((card({ status: 'ready', setup: setup() }, { phone: true }).match(/data-testid="setup-task"/g) || []).length, 1);
});

test('no card when setup is complete, loading, or not this account’s; a failed read says setup stays open', () => {
  assert.equal(card({ status: 'ready', setup: setup({ complete: true }) }), '');
  assert.equal(card({ status: 'ready', setup: null }), '');
  assert.equal(card({ status: 'loading', setup: null }), '');
  assert.match(card({ status: 'unreadable', setup: null }), /role="alert"[\s\S]*nothing is marked complete[\s\S]*Try again/);
});

test('a check that could not be read is Unreadable, offers Try again, and no next step is invented', () => {
  const s = setup({ first_task: null, blocked: { reason: 'unreadable', check: 'permission', other_contexts: [] } });
  s.checks[2] = check('permission', 'unreadable', false);
  const out = card({ status: 'ready', setup: s });
  assert.match(out, /We couldn’t read your permissions\. Setup stays open/);
  assert.match(out, />Try again</);
  assert.doesNotMatch(out, /setup-task/);
  assert.equal(setupRows(s).find((r) => r.key === 'permission').chip.word, 'Unreadable');
});

test('states keep their own words: zero, not recorded, paused, expired, unknown', () => {
  const row = (c) => setupRows({ checks: [c] })[0];
  assert.match(row(check('ai_budget', 'none_left', true, { remaining_microusd: 0 })).text, /^\$0\.00 left\./);
  assert.match(row(check('ai_budget', 'not_recorded', true)).text, /not zero/);
  assert.match(row(check('ai_budget', 'paused', true)).text, /paused/);
  assert.match(row(check('permission', 'expired', false, { ended_on: '2026-11-01', renewed_by: { kind: 'axal_team' } })).text, /ended on .*2026\. The Axal team can renew it/);
  assert.match(row(check('permission', 'ended', false, { ended_on: null })).text, /^Your access ended\.$/);
  assert.match(row(check('review', 'in_review', false, { submitted_at: '2026-12-01' })).text, /^Submitted .*2026\. The Axal team is reviewing it/);
  assert.match(row(check('required_answers', 'needs_you', false, { missing: [], contradictions: [], ready_to_finish: true })).text, /Finish the brief to send it/);
  assert.equal(chipOf('something_new').word, 'Unavailable');
  assert.notEqual(chipOf('unreadable').word, chipOf('not_recorded').word);
  assert.match(outcomeText({ state: 'recorded', at: '2026-12-02 10:00:00' }), /^Reviewed .*2026\.$/);
  assert.match(outcomeText({ state: 'unreadable' }), /not a claim/);
});

test('the brief leads the page only while it is unfinished; the step never runs past the last', () => {
  assert.equal(setupLeads(setup()), true);
  assert.equal(setupLeads(setup({ complete: true })), false);
  assert.equal(setupLeads(setup({ first_task: { key: 'open_validate' } })), false);
  assert.equal(setupLeads(setup({ first_task: null })), false);
  assert.equal(setupLeads(null), false);
  assert.match(draftLine(setup({ draft: { state: 'saved', step: 7, total_steps: 3 } })), /step 3 of 3/);
  assert.equal(draftLine(setup({ draft: { state: 'none', step: null } })), null);
  const body = src('pages/founder/FounderStudioBody.jsx');
  assert.match(body, /head\.kind === 'venture' && !setupLeads && <NextCard/);
  assert.match(body, /head\.kind === 'first' && !setupLeads && <FirstVentureCard/);
});

test('a founder with a started brief may open the app; nobody else is let past setup', () => {
  assert.equal(briefStarted({ flow: 'founder', started: true }), true);
  assert.equal(briefStarted({ flow: 'founder', step: 1 }), true);
  assert.equal(briefStarted({ flow: 'founder', step: 0, data: { stage: 'formed' } }), true);
  for (const p of [null, { flow: 'founder', step: 0, data: {} }, { flow: 'founder', started: false }, { flow: 'investor', step: 3 }, { flow: 'partner', started: true }, { flow: 'licence', started: true }, { flow: 'founder', step: 2, completed_at: '2026-12-01' }]) assert.equal(briefStarted(p), false, JSON.stringify(p));
  const app = src('App.jsx');
  assert.match(app, /needsWizard = !onboardingComplete && !\(briefSaved && \(serverRole \|\| user\.role\) === 'founder'\) && \(/);
});

test('a failed progress read never marks setup complete', () => {
  const app = src('App.jsx');
  const at = app.indexOf('const p = shell?.progress ?? await api.onboardingGetProgress();');
  const caught = app.slice(app.indexOf('} catch {', at), app.indexOf('})();', at));
  assert.ok(at > 0 && caught.length > 40);
  assert.doesNotMatch(caught, /setOnboarding(Complete|Loaded)\(/);
});

test('a saved time is read as UTC, and an unreadable one is not a date', () => {
  const tz = process.env.TZ;
  try {
    // Off UTC, a stored stamp read as local time would be five hours out.
    process.env.TZ = 'America/New_York';
    assert.equal(savedAtWords('2026-12-01 09:00:00'), savedAtWords('2026-12-01T09:00:00Z'));
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  assert.equal(savedAtWords(null), 'an earlier visit');
  assert.equal(savedAtWords('soon'), 'an earlier visit');
});

const role = (context, key, state, count, over = {}) => ({
  context, complete: true, blocked: null, draft: { state: context === 'advisor' ? 'unavailable' : 'saved', step: context === 'advisor' ? null : 2, total_steps: 3, saved_at: null, revision: 1 }, venture: { state: 'none', id: null, name: null },
  checks: [check('required_answers', 'done', true), check(key, state, state !== 'needs_you', { count }), check('review', 'approved', true, { decided_at: '2026-10-01' }), check('permission', 'granted', true), check('ai_budget', 'not_recorded', true)],
  first_task: { key: 'open_leads', label: 'Open your leads', route: '/pipeline/leads' }, first_outcome: { state: 'not_yet' }, ...over,
});

test('ROS-04: a partner and an advisor keep the route to a first delivery until one is recorded', () => {
  const partner = role('partner', 'services', 'needs_you', 0, { complete: false, first_task: { key: 'add_service', label: 'Add your first service', route: '/offers/catalog' } });
  const out = card({ status: 'ready', setup: partner });
  for (const t of [/Your route to a first delivery/, /Your catalogue has no service yet/, /client signs off a deliverable/, /href="\/offers\/catalog"[^>]*>Add your first service</]) assert.match(out, t);
  assert.doesNotMatch(out, /Pick up where you left off|step 3/, 'a finished firm setup is not offered again');
  const advisor = card({ status: 'ready', setup: role('advisor', 'availability', 'none', 0) });
  for (const t of [/No open slots yet\. You can still answer a request/, />None</, /session with a founder is held/, /Your setup/]) assert.match(advisor, t);
  assert.match(setupRows(role('advisor', 'availability', 'done', 1)).find((r) => r.key === 'availability').text, /^1 open slot ahead/);
  for (const c of ['partner', 'advisor']) {
    assert.equal(setupOpen(role(c, 'services', 'done', 1)), true);
    assert.equal(setupOpen(role(c, 'services', 'done', 1, { first_outcome: { state: 'recorded', at: '2026-12-01' } })), false);
    assert.equal(setupOpen(role(c, 'services', 'done', 1, { first_outcome: { state: 'unreadable' } })), false, 'an unread outcome does not reopen a finished setup');
  }
  assert.equal(setupOpen(setup({ complete: true })), false, 'a founder’s card goes once setup is complete');
  assert.match(outcomeText({ state: 'recorded', at: '2026-12-02' }, 'partner'), /^Signed off /);
  assert.match(outcomeText({ state: 'recorded', at: '2026-12-02' }, 'advisor'), /^Held /);
  assert.equal(setupTitle(setup()), 'Pick up where you left off');
});

test('both homes ask for their own role, below their heading, and never in an HQ preview', () => {
  for (const [file, context] of [['partner/PartnerStudioHome', 'partner'], ['advisor/AdvisorStudioHome', 'advisor']]) {
    const s = src(`pages/${file}.jsx`);
    const at = s.indexOf(`<StudioSetup context="${context}" />`);
    assert.ok(at > s.indexOf('</header>') && at < s.indexOf('data-testid="module-eadwyn"'), file);
    assert.ok(s.indexOf('if (previewing) return <RolePreviewStudio') < at, file);
  }
});

/* part 6: what Eadwyn says about it */
const said = (read) => renderToStaticMarkup(h(MemoryRouter, null, h(SetupNote, { read })));

test('Eadwyn’s note says the next step and what holds it, from the page’s own read; nothing once setup is complete or still loading', () => {
  const out = said({ status: 'ready', setup: setup() });
  assert.match(out, /same checklist as the page[\s\S]*Next: Resume your brief\.[\s\S]*2 required answers are missing: Company name and Primary need\.[\s\S]*I can’t open this venture for you: your access ended on 1 Nov 2026\. Its owner can renew it\./);
  assert.match(out, /href="\/onboarding\/founder"[^>]*>Resume your brief</);
  assert.doesNotMatch(out, /Owner A|Venture A|\$1/);
  assert.equal(said({ status: 'ready', setup: setup({ complete: true }) }), '');
  assert.equal(said({ status: 'ready', setup: null }), '');
  assert.equal(said({ status: 'loading', setup: null }), '');
});

test('when the checklist could not be read, Eadwyn says so and offers no step', () => {
  const out = said({ status: 'unreadable', setup: null });
  assert.match(out, /couldn’t read your setup/); assert.doesNotMatch(out, /setup-note-task|Next:/);
});

test('a tool’s sentences are drawn as sentences, live and after a reload', () => {
  const m = { role: 'tool', content: toolEnvelopeText({ result: { context: 'founder', complete: false, lines: ['Next: Resume your brief.', 'One <b>line</b>.'] }, cta: { primary: { label: 'Resume your brief', route: '/onboarding/founder' } } }) };
  const view = readToolMessage(m);
  assert.deepEqual(toolPreviewModel(view), { kind: 'lines', lines: ['Next: Resume your brief.', 'One <b>line</b>.'] });
  assert.equal(toolReceiptText(view), 'Next: Resume your brief. One <b>line</b>.');
  assert.match(renderToStaticMarkup(h(ToolPreview, { view })), /<p>Next: Resume your brief\.<\/p><p>One &lt;b&gt;line/);
});
