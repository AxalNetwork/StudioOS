/**
 * D9287 (#9287) — Studio's Eadwyn composer says what Send will do, keeps the text until the server answers, and its
 * Retry sends the same client key, so the Worker answers `duplicate` instead of writing twice.
 *
 * `lib/advisor/composerSend.js` is pure and imported here; `api.advisor.answer` is driven with `fetch` stubbed.
 * `PersonalAdvisor` reaches `lib/advisor/router.js`, which a Node test cannot import, so its `submit` and
 * `submitToolAuto` are pinned in the source (as eadwyn_composer_intent_9275 pins `handleSend`).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_send_retry_9287.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeOnly } from './_codeOnly.mjs';
import { installDocument } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { answerOutcome, deliverAnswer, keyFor, newClientKey, pageName, sendLabel, unsentReason } from '../src/lib/advisor/composerSend.js';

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

test('submit keeps the text in the box until the server answers, and an unsent line keeps its key', () => {
  // Mutations checked: setInput('') moved back before the request; the unsent branch not restoring the text;
  // the unsent line stored without its key; a fresh key on every send.
  const submit = callback('submit');
  const ask = submit.indexOf('await deliverAnswer(() => api.advisor.answer(conversationId, qid, value, evidence, space, clientKey))');
  assert.ok(ask > 0, 'submit sends through deliverAnswer with the key');
  const clears = [...submit.matchAll(/setInput\(''\)/g)].map((m) => m.index);
  assert.equal(clears.length, 1, 'the box is cleared in one place');
  assert.ok(clears[0] > ask, 'and only after the server answered');
  const unsent = submit.slice(submit.indexOf("if (sent.kind === 'unsent') {"), submit.indexOf('return;', ask));
  assert.match(unsent, /setInput\(userText\);/);
  assert.match(unsent, /setUnsent\(\{ kind: 'answer', key: clientKey, text: userText, questionId: qid, value, evidence, reason: sent\.reason \}\);/);
  assert.match(unsent, /unsent: true, unsent_reason: sent\.reason/);
  assert.ok(clears[0] > submit.indexOf('return;', ask), 'the unsent branch returns before the box is cleared');
  assert.match(submit, /const clientKey = keyFor\(prior, \{ text: userText, questionId: qid \}\);/);
  assert.match(submit, /const outcome = answerOutcome\(r\);\s*r = \{ \.\.\.r, status: outcome\.status \};/);
});

test('submitToolAuto keeps the text until the server answers and marks a failed line unsent', () => {
  // Mutations checked: setInput('') before the request; the catch dropping the text; the line not marked unsent.
  const tool = callback('submitToolAuto');
  const ask = tool.indexOf('await api.advisor.toolAuto(raw, railPressHeaders(sendKey))');
  assert.ok(ask > 0);
  const clears = [...tool.matchAll(/setInput\(''\)/g)].map((m) => m.index);
  assert.equal(clears.length, 1);
  assert.ok(clears[0] > ask);
  const fail = tool.slice(tool.indexOf('} catch (e) {'));
  assert.match(fail, /setInput\(raw\);/);
  assert.match(fail, /setUnsent\(\{ kind: 'tool', key: lineKey, text: raw, reason \}\);/);
  assert.match(fail, /unsent: true, unsent_reason: reason/);
});

test('Retry sends the same key, so a write the lost response hid is answered duplicate and made once', async () => {
  // Mutations checked: keyFor minting a fresh key for the same text; the body dropping client_key; a duplicate read as not saved.
  const restore = installDocument();
  const realFetch = globalThis.fetch;
  const keys = new Map(); // the Worker's advisor_answer_keys, in miniature
  let writes = 0;
  let dropNextResponse = true;
  const sentKeys = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    sentKeys.push(body.client_key);
    if (keys.has(body.client_key)) {
      return new Response(JSON.stringify({ status: 'duplicate', saved_status: keys.get(body.client_key), next_unknown: false }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    writes += 1;
    keys.set(body.client_key, 'saved');
    if (dropNextResponse) { dropNextResponse = false; throw new TypeError('Failed to fetch'); }
    return new Response(JSON.stringify({ status: 'saved' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const text = 'Weekly';
    const first = keyFor(null, { text, questionId: DIGEST.id });
    const sent = await deliverAnswer(() => api.advisor.answer('conv-1', DIGEST.id, text, null, null, first));
    assert.equal(sent.kind, 'unsent', 'the response never arrived');
    const unsent = { kind: 'answer', key: first, text, questionId: DIGEST.id, value: text, evidence: null };
    const again = keyFor(unsent, { text, questionId: DIGEST.id });
    assert.equal(again, first, 'Retry (or Send of the kept text) reuses the key');
    const retry = await deliverAnswer(() => api.advisor.answer('conv-1', DIGEST.id, text, null, null, again));
    assert.equal(retry.kind, 'answered');
    assert.deepEqual(answerOutcome(retry.r), { status: 'saved', duplicate: true, nextUnknown: false });
    assert.equal(writes, 1, 'written once');
    assert.deepEqual(sentKeys, [first, first], 'both requests carried the one key');
    // Other text, or another question, is a new message with a new key.
    assert.notEqual(keyFor(unsent, { text: 'Monthly', questionId: DIGEST.id }), first);
    assert.notEqual(keyFor(unsent, { text, questionId: 'other.q' }), first);
    assert.match(newClientKey(), /^[A-Za-z0-9_-]{8,64}$/);
    assert.match(newClientKey({}), /^[A-Za-z0-9_-]{8,64}$/, 'without crypto.randomUUID too');
  } finally { globalThis.fetch = realFetch; restore(); }
});

test('a bookkeeping failure after the write reads as saved, and the composer asks for the next question', () => {
  // Mutations checked: next_unknown ignored; the pending question fetched with the ranking POST.
  assert.deepEqual(answerOutcome({ status: 'saved', bookkeeping: 'incomplete', next_unknown: true }), { status: 'saved', duplicate: false, nextUnknown: true });
  assert.deepEqual(answerOutcome({ status: 'duplicate', saved_status: 'noop', next_unknown: true }), { status: 'noop', duplicate: true, nextUnknown: true });
  const submit = callback('submit');
  assert.match(submit, /if \(outcome\.nextUnknown\) \{\s*const n = await api\.advisor\.pendingQuestion\(\)\.catch\(\(\) => null\);/);
});

test('the composer draws the label, the unsent line its Retry, and the question its Pause and Resume', () => {
  // Mutations checked: the label not drawn; Retry not wired to retryUnsent; Pause leaving the question active.
  assert.match(SRC, /data-testid="eadwyn-send-label" data-mode=\{label\.mode\}/);
  assert.match(SRC, /const composerLabel = useMemo\(\(\) => sendLabel\(input, \{ question, spaceName \}\), \[input, question, spaceName\]\);/);
  assert.match(SRC, /onRetry: retryUnsent,/);
  assert.match(SRC, /onClick=\{ctx\.onRetry\}/);
  const pause = callback('pauseQuestion');
  assert.match(pause, /setPausedQuestion\(question\);\s*setQuestion\(null\);/);
  const resume = callback('resumeQuestion');
  assert.match(resume, /setQuestion\(pausedQuestion\);\s*setPausedQuestion\(null\);/);
  // Three frames, one provider each.
  assert.equal(SRC.split('<ComposerCtx.Provider value={composerCtx}>').length - 1, 3);
});
