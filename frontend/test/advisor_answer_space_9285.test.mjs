// D9285 (#9285) — the Studio interview's answer carries the company or project open on screen.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_answer_space_9285.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { advisorAnswerBody, advisorOpenSpace } from '../src/lib/api/advisor.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('D9285: the open project wins over the active company, then the company, then nothing', () => {
  assert.deepEqual(advisorOpenSpace({ project: { id: 11, name: 'Older venture' }, companyId: 50 }), { scope: 'project', id: 11 });
  assert.deepEqual(advisorOpenSpace({ project: null, companyId: 50 }), { scope: 'company', id: 50 });
  assert.equal(advisorOpenSpace({ project: null, companyId: null }), null);
  assert.deepEqual(advisorOpenSpace({ project: { id: '12' }, companyId: null }), { scope: 'project', id: 12 });
  assert.equal(advisorOpenSpace({ project: { id: 'x' }, companyId: 0 }), null);
});

test('D9285: the answer body names the space, null when nothing is open, and keeps evidence as before', () => {
  assert.deepEqual(advisorAnswerBody('c1', 'q', 'v', null, { scope: 'project', id: 11 }),
    { conversation_id: 'c1', question_id: 'q', value: 'v', space: { scope: 'project', id: 11 } });
  assert.deepEqual(advisorAnswerBody('c1', 'q', 'v', ' src ', null),
    { conversation_id: 'c1', question_id: 'q', value: 'v', evidence: 'src', space: null });
  assert.deepEqual(advisorAnswerBody('c1', 'q', 'v', '  '), { conversation_id: 'c1', question_id: 'q', value: 'v' });
});

test('D9285: the Studio composer sends the open space with every answer and handles Choose project', () => {
  const src = read('frontend/src/components/advisor/PersonalAdvisor.jsx');
  // D9287 (#9397 review C): a new answer carries the open space; a Retry carries the space its line was written in.
  assert.match(src, /const space = retryOf \? \(retryOf\.space \?\? null\) : advisorOpenSpace\(\{ companyId: getActiveCompanyId\(\) \}\);/);
  assert.match(src, /const rec = prior \|\| \{ kind: 'answer', key: clientKey, text: userText, conversationId, questionId: qid, page: qPage, value, evidence, space \};/);
  assert.match(src, /await sendAnswerLine\(unsentRef\.current, rec, \(\.\.\.args\) => api\.advisor\.answer\(\.\.\.args\)\)/);
  assert.match(src, /data\?\.status === 'needs_project'/);
  assert.match(src, /r\.status === 'saved' && r\.project\?\.id/);
  const api = read('frontend/src/lib/api.js');
  assert.match(api, /JSON\.stringify\(advisorAnswerBody\(conversation_id, question_id, value, evidence, space, clientKey\)\)/);
});
