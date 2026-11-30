/**
 * D9287 (#9287) — Studio's Eadwyn composer says what Send will do, keeps the text until the server answers, and its
 * Retry sends the same client key, so the Worker answers `duplicate` instead of writing twice.
 *
 * `lib/advisor/composerSend.js` is pure and imported here; `api.advisor.answer` is driven with `fetch` stubbed, through
 * the same `sendAnswerLine` and `retryPlan` the composer calls. `components/advisor/sendState.jsx` (the line's
 * Sending… / Not sent / Retry) is mounted. `PersonalAdvisor` reaches `lib/advisor/router.js`, which a Node test
 * cannot import, so only its wiring of those is pinned in the source (as eadwyn_composer_intent_9275 pins
 * `handleSend`). #9397 review B and C are the per-line ledger tests below.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_send_retry_9287.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeOnly } from './_codeOnly.mjs';
import { installDocument } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { answerOutcome, deliverAnswer, dropUnsent, keepUnsent, keyFor, newClientKey, pageName, retryPlan, sendAnswerLine, sendLabel, spaceKeyOf, unsentReason } from '../src/lib/advisor/composerSend.js';
import { SendState } from '../src/components/advisor/sendState.jsx';
import { h, mountForm } from './_form_d695.mjs';

const DIGEST = { id: 'admin.preferences.digest_freq', prompt: 'How often do you want the digest?', page_target: '/settings' };
const SRC = codeOnly(readFileSync('frontend/src/components/advisor/PersonalAdvisor.jsx', 'utf8'));

/** The body of `const <name> = useCallback(...)` up to its dependency list. */
function callback(name) {
  const start = SRC.indexOf(`const ${name} = useCallback(`);
  assert.ok(start > 0, `${name} moved`);
  const end = SRC.indexOf('\n  }, [', start);
  assert.ok(end > start, `${name} has no dependency list`);
  return SRC.slice(start, end);
}

const httpError = (status, data = null) => Object.assign(new Error(`HTTP ${status}`), { status, data });

test('the label says each of the three modes, and where the line lands', () => {
  // Mutations checked: the answer's destination dropped; a message labelled as an action; the space left off an action.
  assert.deepEqual(sendLabel('Weekly', { question: DIGEST }),
    { mode: 'answer', label: 'Answering', text: 'How often do you want the digest? → Settings' });
  assert.deepEqual(sendLabel('', { question: DIGEST }).mode, 'answer', 'an empty box with a question says what Send answers');
  assert.deepEqual(sendLabel('Weekly', { question: DIGEST, spaceName: 'Project Atlas' }).text,
    'How often do you want the digest? → Settings · Project Atlas');
  assert.deepEqual(sendLabel('thanks, that helps', { question: null }),
    { mode: 'message', label: 'Message to', text: 'Only you' });
  assert.deepEqual(sendLabel('', { question: null }).mode, 'message');
  assert.deepEqual(sendLabel('/draft create customer segment', { question: DIGEST, spaceName: 'Project Atlas' }),
    { mode: 'action', label: 'Action', text: 'Create customer segment in Project Atlas' });
  assert.deepEqual(sendLabel('find my cap table', { question: null }),
    { mode: 'action', label: 'Action', text: 'Find my cap table' });
  // #9275's other two intents say so too.
  assert.equal(sendLabel('explain churn', { question: DIGEST }).mode, 'explain');
  assert.equal(sendLabel('/validate/icp', { question: DIGEST }).mode, 'command');
  assert.equal(pageName('/validate/customer-research'), 'Validate › Customer research');
  assert.equal(pageName(null), null);
});

test('a 500 and a network failure leave the line unsent; the 422 and 409 answers are handled as before', async () => {
  // Mutations checked: a 500 read as handled; a network failure read as answered; the 409 Choose project read as unsent.
  const fivehundred = await deliverAnswer(async () => { throw httpError(500, { error: 'internal' }); });
  assert.equal(fivehundred.kind, 'unsent');
  assert.equal(fivehundred.reason, 'Not sent: the server could not take it.');
  const offline = await deliverAnswer(async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(offline.kind, 'unsent');
  assert.equal(offline.reason, 'Not sent: no answer from the server.');
  const refused = await deliverAnswer(async () => { throw httpError(409, { error: 'answer_in_progress', message: 'This answer is still being saved. Try again in a moment.' }); });
  assert.equal(refused.kind, 'unsent');
  assert.equal(refused.reason, 'This answer is still being saved. Try again in a moment.', 'the Worker\'s own sentence');
  assert.equal(unsentReason(httpError(503, { error: 'guard_unavailable' })), 'Not sent: Eadwyn is not taking answers right now.');
  assert.equal((await deliverAnswer(async () => { throw httpError(422, { status: 'needs_evidence' }); })).kind, 'handled');
  assert.equal((await deliverAnswer(async () => { throw httpError(409, { status: 'needs_project' }); })).kind, 'handled');
  assert.deepEqual(await deliverAnswer(async () => ({ status: 'saved' })), { kind: 'answered', r: { status: 'saved' } });
});

/** A fake /advisor/answer: the Worker's advisor_answer_keys in miniature, every body it saw, and scripted failures. */
function fakeWorker() {
  const keys = new Map();
  const bodies = [];
  const fail = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const next = fail.shift();
    if (next === 'network') throw new TypeError('Failed to fetch');
    if (next === 500) return json(500, { error: 'internal' });
    if (next === 'unknown') return json(409, { error: 'answer_outcome_unknown', message: 'This answer may already be saved. Check its page before you send it again as a new message.' });
    const seen = keys.get(body.client_key);
    if (seen) {
      const same = seen.conversation_id === body.conversation_id && seen.question_id === body.question_id
        && spaceKeyOf(seen.space) === spaceKeyOf(body.space);
      if (!same) return json(409, { error: 'client_key_reused', message: 'This message was already sent for another question or into another company or project. Send it again as a new message.' });
      return json(200, { status: 'duplicate', saved_status: 'saved', next_unknown: false });
    }
    keys.set(body.client_key, body);
    if (next === 'lost') throw new TypeError('Failed to fetch');
    return json(200, { status: 'saved' });
  };
  return { fetch, bodies, fail, writes: () => keys.size };
}

async function withFetch(fake, fn) {
  const restore = installDocument();
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.fetch;
  try { return await fn(); } finally { globalThis.fetch = realFetch; restore(); }
}

const P11 = { scope: 'project', id: 11 };
const P12 = { scope: 'project', id: 12 };
const line = (key, text, extra = {}) => ({ kind: 'answer', key, text, conversationId: 'conv-1', questionId: DIGEST.id, page: '/settings', value: text, evidence: null, space: P11, ...extra });

test('Retry sends the same key, so a write the lost response hid is answered duplicate and made once', async () => {
  // Mutations checked: keyFor minting a fresh key for the kept text; the body dropping client_key; a duplicate read
  // as not saved; sendAnswerLine dropping the line when it was not sent.
  const w = fakeWorker();
  await withFetch(w, async () => {
    const text = 'Weekly';
    const key = keyFor({}, { text, questionId: DIGEST.id, conversationId: 'conv-1', space: P11 });
    w.fail.push('lost');
    const first = await sendAnswerLine({}, line(key, text), api.advisor.answer);
    assert.equal(first.sent.kind, 'unsent', 'the response never arrived');
    assert.ok(first.ledger[key], 'the line is kept under its key');
    assert.equal(keyFor(first.ledger, { text, questionId: DIGEST.id, conversationId: 'conv-1', space: P11 }), key,
      'Send of the kept text reuses the key');
    const plan = retryPlan(first.ledger, key, { conversationId: 'conv-1' });
    assert.equal(plan.ok, true);
    const retry = await sendAnswerLine(first.ledger, plan.rec, api.advisor.answer);
    assert.equal(retry.sent.kind, 'answered');
    assert.deepEqual(answerOutcome(retry.sent.r), { status: 'saved', duplicate: true, nextUnknown: false });
    assert.deepEqual(retry.ledger, {}, 'an answered line leaves the ledger');
    assert.equal(w.writes(), 1, 'written once');
    assert.deepEqual(w.bodies.map((b) => b.client_key), [key, key], 'both requests carried the one key');
    // Other text, or another question, is a new message with a new key.
    assert.notEqual(keyFor(first.ledger, { text: 'Monthly', questionId: DIGEST.id, conversationId: 'conv-1', space: P11 }), key);
    assert.notEqual(keyFor(first.ledger, { text, questionId: 'other.q', conversationId: 'conv-1', space: P11 }), key);
    assert.match(newClientKey(), /^[A-Za-z0-9_-]{8,64}$/);
    assert.match(newClientKey({}), /^[A-Za-z0-9_-]{8,64}$/, 'without crypto.randomUUID too');
  });
});

test('#9397 review B: two failed messages each keep their own Retry; retrying one, then the other, sends each one\'s own key and text', async () => {
  // Mutations checked: retryPlan returning the latest line for any key; keepUnsent replacing the ledger instead of
  // adding to it; SendState's Retry calling onRetry without the line's key.
  const w = fakeWorker();
  await withFetch(w, async () => {
    let ledger = {};
    w.fail.push('network', 500);
    const a = await sendAnswerLine(ledger, line('key-9397-aaaaaaaa', 'Weekly'), api.advisor.answer);
    ledger = a.ledger;
    const b = await sendAnswerLine(ledger, line('key-9397-bbbbbbbb', 'Every Monday'), api.advisor.answer);
    ledger = b.ledger;
    assert.deepEqual(Object.keys(ledger).sort(), ['key-9397-aaaaaaaa', 'key-9397-bbbbbbbb'], 'both lines are kept');
    assert.equal(ledger['key-9397-aaaaaaaa'].reason, 'Not sent: no answer from the server.');
    assert.equal(ledger['key-9397-bbbbbbbb'].reason, 'Not sent: the server could not take it.');

    // Each line draws its own Retry, and pressing it names that line.
    const pressed = [];
    const f = await mountForm(h('div', null,
      h(SendState, { m: { client_key: 'key-9397-aaaaaaaa', unsent: true, unsent_reason: ledger['key-9397-aaaaaaaa'].reason }, onRetry: (k) => pressed.push(k) }),
      h(SendState, { m: { client_key: 'key-9397-bbbbbbbb', unsent: true, unsent_reason: ledger['key-9397-bbbbbbbb'].reason }, onRetry: (k) => pressed.push(k) })));
    try {
      const retries = f.nodes().filter((n) => f.props(n)['data-testid'] === 'eadwyn-retry');
      assert.equal(retries.length, 2, 'one Retry per unsent line');
      f.props(retries[0]).onClick();
      f.props(retries[1]).onClick();
      assert.deepEqual(pressed, ['key-9397-aaaaaaaa', 'key-9397-bbbbbbbb'], 'each Retry names its own line, not the latest');
    } finally { await f.unmount(); }

    // Retry the first: its own key and text; the second stays kept.
    const one = retryPlan(ledger, 'key-9397-aaaaaaaa', { conversationId: 'conv-1' });
    const r1 = await sendAnswerLine(ledger, one.rec, api.advisor.answer);
    ledger = r1.ledger;
    assert.equal(r1.sent.kind, 'answered');
    assert.deepEqual(Object.keys(ledger), ['key-9397-bbbbbbbb']);
    // Then the second: its own key and text, not the first's.
    const two = retryPlan(ledger, 'key-9397-bbbbbbbb', { conversationId: 'conv-1' });
    const r2 = await sendAnswerLine(ledger, two.rec, api.advisor.answer);
    assert.equal(r2.sent.kind, 'answered');
    assert.deepEqual(r2.ledger, {});
    const sent = w.bodies.slice(2).map((x) => [x.client_key, x.value]);
    assert.deepEqual(sent, [['key-9397-aaaaaaaa', 'Weekly'], ['key-9397-bbbbbbbb', 'Every Monday']]);
    assert.equal(w.writes(), 2, 'each message written once');
  });
});

test('#9397 review C: a Retry after a context switch keeps its conversation, question and space; another conversation refuses it', async () => {
  // Mutations checked: answerArgs sending the open space instead of the line's; keyFor ignoring the space; retryPlan
  // not checking the conversation.
  const w = fakeWorker();
  await withFetch(w, async () => {
    w.fail.push('network');
    const kept = await sendAnswerLine({}, line('key-9397-cccccccc', 'Weekly'), api.advisor.answer);
    let ledger = kept.ledger;
    // The member opens project 12. Send of the same text there is a new answer with a new key, not this line's.
    assert.notEqual(keyFor(ledger, { text: 'Weekly', questionId: DIGEST.id, conversationId: 'conv-1', space: P12 }), 'key-9397-cccccccc');
    // In another conversation the line is not sent at all.
    const elsewhere = retryPlan(ledger, 'key-9397-cccccccc', { conversationId: 'conv-2' });
    assert.equal(elsewhere.ok, false);
    assert.match(elsewhere.reason, /another conversation/);
    assert.equal(w.bodies.length, 1, 'nothing was sent for the refused Retry');
    // Back in its conversation, still on project 12: the Retry sends its own space, project 11, and its own question.
    const plan = retryPlan(ledger, 'key-9397-cccccccc', { conversationId: 'conv-1' });
    const r = await sendAnswerLine(ledger, plan.rec, api.advisor.answer);
    assert.equal(r.sent.kind, 'answered');
    const body = w.bodies.at(-1);
    assert.deepEqual(body.space, P11, 'the space it was written in');
    assert.equal(body.conversation_id, 'conv-1');
    assert.equal(body.question_id, DIGEST.id);
    assert.equal(body.client_key, 'key-9397-cccccccc');
    ledger = r.ledger;
    // The Worker refuses the same key in another space; the composer keeps that line unsent with the reason.
    const moved = await sendAnswerLine(ledger, line('key-9397-cccccccc', 'Weekly', { space: P12 }), api.advisor.answer);
    assert.equal(moved.sent.kind, 'unsent');
    assert.match(moved.rec.reason, /another company or project/);
    assert.equal(w.writes(), 1);
  });
});

test('#9397 review A: a line whose outcome is unknown offers no Retry, and Send makes the kept text a new message', async () => {
  // Mutations checked: uncertain not set on answer_outcome_unknown; retryPlan allowing it; SendState drawing Retry.
  const w = fakeWorker();
  await withFetch(w, async () => {
    w.fail.push('unknown');
    const r = await sendAnswerLine({}, line('key-9397-dddddddd', 'Weekly'), api.advisor.answer);
    assert.equal(r.rec.uncertain, true);
    assert.match(r.rec.reason, /may already be saved/);
    const plan = retryPlan(r.ledger, 'key-9397-dddddddd', { conversationId: 'conv-1' });
    assert.equal(plan.ok, false, 'no Retry under a key whose write may have run');
    assert.notEqual(keyFor(r.ledger, { text: 'Weekly', questionId: DIGEST.id, conversationId: 'conv-1', space: P11 }), 'key-9397-dddddddd',
      'Send of the kept text is a new message');
    const f = await mountForm(h(SendState, { m: { client_key: 'key-9397-dddddddd', unsent: true, unsent_uncertain: true, unsent_reason: r.rec.reason }, onRetry: () => {} }));
    try {
      assert.equal(f.by('eadwyn-retry'), undefined, 'no Retry button');
      assert.match(f.text(), /may already be saved/);
    } finally { await f.unmount(); }
    assert.deepEqual(dropUnsent(keepUnsent({}, r.rec), 'key-9397-dddddddd'), {});
  });
});

test('a bookkeeping failure after the write reads as saved, and the composer asks for the next question', () => {
  // Mutations checked: next_unknown ignored; the pending question fetched with the ranking POST.
  assert.deepEqual(answerOutcome({ status: 'saved', bookkeeping: 'incomplete', next_unknown: true }), { status: 'saved', duplicate: false, nextUnknown: true });
  assert.deepEqual(answerOutcome({ status: 'duplicate', saved_status: 'noop', next_unknown: true }), { status: 'noop', duplicate: true, nextUnknown: true });
  const submit = callback('submit');
  assert.match(submit, /if \(outcome\.nextUnknown\) \{\s*const n = await api\.advisor\.pendingQuestion\(\)\.catch\(\(\) => null\);/);
});

test('the composer wires the ledger: submit and submitToolAuto keep the text until the server answers, each Retry names its line', () => {
  // Mutations checked: the box cleared before the request; a Retry sent with the open space; Retry not given the
  // line's key; the label not drawn; Pause leaving the question active.
  const submit = callback('submit');
  const ask = submit.indexOf('await sendAnswerLine(unsentRef.current, rec, (...args) => api.advisor.answer(...args))');
  assert.ok(ask > 0, 'submit sends the kept or new line through sendAnswerLine');
  const clear = submit.indexOf("setInput((cur) => (!retryOf || String(cur || '').trim() === userText ? '' : cur));");
  assert.ok(clear > ask, 'the box is cleared only after the server answered');
  assert.ok(clear > submit.indexOf('return;', ask), 'the unsent branch returns before that');
  assert.match(submit, /const space = retryOf \? \(retryOf\.space \?\? null\) : advisorOpenSpace\(\{ companyId: getActiveCompanyId\(\) \}\);/);
  assert.match(submit, /const qid = retryOf \? retryOf\.questionId : question\.id;/);
  assert.match(submit, /keyFor\(unsentRef\.current, \{ text: userText, questionId: qid, conversationId, space \}\)/);
  assert.match(submit, /const outcome = answerOutcome\(r\);\s*r = \{ \.\.\.r, status: outcome\.status \};/);
  const tool = callback('submitToolAuto');
  const toolAsk = tool.indexOf('await api.advisor.toolAuto(raw, railPressHeaders(sendKey))');
  assert.ok(toolAsk > 0 && tool.indexOf("setInput((cur) => (!retryOf || String(cur || '').trim() === raw ? '' : cur));") > toolAsk);
  assert.match(tool.slice(tool.indexOf('} catch (e) {')), /keepLedger\(keepUnsent\(unsentRef\.current, \{ kind: 'tool', key: lineKey, text: raw, conversationId, reason \}\)\);/);
  const retry = callback('retryUnsent');
  assert.match(retry, /const plan = retryPlan\(unsentRef\.current, key, \{ conversationId \}\);/);
  assert.match(SRC, /onRetry: retryUnsent,/);
  assert.match(SRC, /<SendState m=\{m\} onRetry=\{ctx\?\.onRetry \|\| null\} busy=\{Boolean\(ctx\?\.busy\)\} \/>/);
  assert.match(SRC, /data-testid="eadwyn-send-label" data-mode=\{label\.mode\}/);
  const pause = callback('pauseQuestion');
  assert.match(pause, /setPausedQuestion\(question\);\s*setQuestion\(null\);/);
  const resume = callback('resumeQuestion');
  assert.match(resume, /setQuestion\(pausedQuestion\);\s*setPausedQuestion\(null\);/);
  // Three frames, one provider each.
  assert.equal(SRC.split('<ComposerCtx.Provider value={composerCtx}>').length - 1, 3);
});
