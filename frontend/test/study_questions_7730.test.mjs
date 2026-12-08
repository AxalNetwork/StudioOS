/** D7730: exercise question and decision writes through the mounted study components. */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { researchStudyQuestionsApi as api } from '../src/lib/api/researchStudyQuestions.js';
import { useProjectRead } from '../src/pages/research/MyResearch.jsx';
import StudyQuestions, { StudyQuestionsContext } from '../src/pages/research/study/StudyQuestions.jsx';
import StudyDecision from '../src/pages/research/study/StudyDecision.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const text = node => !node ? '' : node.childNodes?.length ? node.childNodes.map(text).join('') : node.textContent;
const section = (m, id) => m.nodes().find(node => m.props(node)?.['data-testid'] === id);
const button = (m, label) => m.nodes().find(node => node.tagName === 'BUTTON' && text(node) === label);
const field = (m, label, tag) => m.nodes().find(node => node.tagName === 'LABEL' && text(node).startsWith(label))
  ?.childNodes.find(node => node.tagName === tag);
const click = (m, label) => act(async () => m.props(button(m, label)).onClick());
const change = (m, name, tag, value) => act(async () => m.props(field(m, name, tag)).onChange({ target: { value } }));
const submit = m => act(async () => {
  const form = m.nodes().find(node => node.tagName === 'FORM');
  m.props(form).onSubmit({ preventDefault() {} });
});

const kept = { uid: 'f1', kind: 'conclusion', text: 'The pilot conversion missed its target.' };
const findings = { status: 'ok', value: { items: [
  kept,
  { uid: 'f2', kind: 'interpretation', state: 'discarded', text: 'Discarded interpretation' },
], proposals: [{ answer_uid: 'a1', text: 'Unreviewed proposal' }] } };

function Harness({ archived, view }) {
  const [questions, retryQuestions] = useProjectRead(() => api.list('p1'), 'p1');
  const [version, setVersion] = useState(4);
  return h(StudyQuestionsContext.Provider, { value: { questions, retryQuestions, findings } },
    view === 'questions'
      ? h(StudyQuestions, { projectUid: 'p1', archived, hasStudy: true })
      : h(StudyDecision, { projectUid: 'p1', archived, studyVersion: version, onRecorded: () => setVersion(v => v + 1) }));
}

function stub(t, methods) {
  for (const [name, fn] of Object.entries(methods)) t.mock.method(api, name, fn);
}

const openQuestion = { uid: 'q1', topic: 'pricing', status: 'open', text: 'Can we charge EUR 49?', answer: null,
  gap_note: null, next_validation_action: 'Run a paid pilot', version: 1, links: [] };
const read = questions => ({ recorded: true, study_version: 4, questions, counts: {
  total: questions.length, open: questions.filter(q => q.status === 'open').length,
  answered: questions.filter(q => q.status === 'answered').length,
} });

test('add, link, and answer a question; the contradiction survives reload', async t => {
  let rows = [];
  const calls = [];
  stub(t, {
    list: async () => read(rows),
    create: async (uid, body) => {
      calls.push(['create', uid, body]);
      rows = [{ ...openQuestion, ...body }];
      return { uid: 'q1', ...read(rows) };
    },
    addLink: async (uid, questionUid, body) => {
      calls.push(['link', uid, questionUid, body]);
      rows = [{ ...rows[0], version: 2, links: [{ ...body, uid: 'l1', target_kind: 'finding' }] }];
      return read(rows);
    },
    update: async (uid, questionUid, body) => {
      calls.push(['update', uid, questionUid, body]);
      rows = [{ ...rows[0], ...body, version: 3 }];
      return read(rows);
    },
  });
  const mount = () => mountContracts(h(Harness, { view: 'questions' }), '/research/projects/p1/study/scope', { role: 'founder' });
  let m = await mount();
  try {
    await click(m, 'Add question');
    await change(m, 'Question', 'TEXTAREA', openQuestion.text);
    await change(m, 'Topic', 'SELECT', 'pricing');
    await change(m, 'Next validation action', 'TEXTAREA', 'Run a paid pilot');
    await submit(m);
    await m.flush();
    await click(m, 'Add evidence');
    const options = text(field(m, 'Finding', 'SELECT'));
    assert.match(options, /The pilot conversion missed its target/);
    assert.doesNotMatch(options, /Discarded interpretation|Unreviewed proposal/);
    await change(m, 'Finding', 'SELECT', 'f1');
    await change(m, 'Direction', 'SELECT', 'contradicts');
    await change(m, 'Your note', 'TEXTAREA', 'Below the threshold');
    await submit(m);
    await m.flush();
    await click(m, 'Edit');
    await change(m, 'Status', 'SELECT', 'answered');
    await change(m, 'Answer', 'TEXTAREA', 'Test a lower price.');
    await submit(m);
    await m.flush();
    assert.deepEqual(calls, [
      ['create', 'p1', { text: openQuestion.text, topic: 'pricing', status: 'open', answer: null, gap_note: null, next_validation_action: 'Run a paid pilot' }],
      ['link', 'p1', 'q1', { finding_uid: 'f1', direction: 'contradicts', note: 'Below the threshold', version: 1 }],
      ['update', 'p1', 'q1', { text: openQuestion.text, topic: 'pricing', status: 'answered', answer: 'Test a lower price.',
        gap_note: null, next_validation_action: 'Run a paid pilot', version: 2 }],
    ]);
    await m.unmount();
    m = await mount();
    await click(m, openQuestion.text);
    assert.match(text(section(m, 'study-questions')), /Answered.*0 for · 1 against.*Contradicting · 1.*Below the threshold.*Test a lower price/);
  } finally { await m.unmount(); }
});

test('keyboard reorder submits the complete versioned order', async t => {
  const rows = [openQuestion, { ...openQuestion, uid: 'q2', version: 7, text: 'Who buys it?' }];
  const sent = [];
  stub(t, { list: async () => read(rows), reorder: async (uid, order) => { sent.push([uid, order]); return read(rows); } });
  const m = await mountContracts(h(Harness, { view: 'questions' }), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    const handle = m.nodes().find(node => m.props(node)?.['aria-label'] === 'Reorder question 2. Use arrow keys.');
    await act(async () => m.props(handle).onKeyDown({ key: 'ArrowUp', preventDefault() {} }));
    assert.deepEqual(sent, [['p1', [{ uid: 'q2', version: 7 }, { uid: 'q1', version: 1 }]]]);
  } finally { await m.unmount(); }
});

test('archived questions keep the removed finding direction and note with no write controls', async t => {
  stub(t, { list: async () => read([{ ...openQuestion, links: [
    { uid: 'l1', direction: 'contradicts', finding_removed: true, note: 'Saved contradiction' },
  ] }]) });
  const m = await mountContracts(h(Harness, { view: 'questions', archived: true }), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    await click(m, openQuestion.text);
    assert.match(text(section(m, 'study-questions')), /Contradicting · 1.*Finding removed.*Marked by you.*Saved contradiction/);
    for (const label of ['Add question', 'Add evidence', 'Edit', 'Remove link']) assert.equal(button(m, label), undefined);
  } finally { await m.unmount(); }
});

test('recording a decision appends it with its own evidence and leaves earlier evidence visible', async t => {
  let version = 4;
  let decisions = [{ uid: 'd1', outcome: 'test_further', rationale: 'Run a pilot.', created_at: '2026-11-19 10:00:00', links: [
    { uid: 'old-link', direction: 'supports', finding_removed: true, note: 'Earlier supporting evidence' },
  ] }];
  const sent = [];
  const response = () => ({ recorded: true, study_version: version, decisions });
  stub(t, {
    decisions: async () => response(),
    recordDecision: async (uid, body) => {
      sent.push([uid, body]);
      version++;
      decisions = [{ ...body, uid: 'd2', created_at: '2026-11-20 10:00:00', links: body.links.map(link => ({ ...link, uid: 'new-link' })) }, ...decisions];
      return response();
    },
  });
  const m = await mountContracts(h(Harness, { view: 'decisions' }), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    await click(m, 'Record a decision');
    const outcome = m.nodes().find(node => m.props(node)?.value === 'do_not_enter');
    await act(async () => m.props(outcome).onChange());
    await change(m, 'Rationale', 'TEXTAREA', 'Conversion was too low.');
    await change(m, 'Assumptions that could reverse it', 'TEXTAREA', 'More practices convert.');
    await click(m, 'Add evidence');
    await change(m, 'Finding', 'SELECT', 'f1');
    await change(m, 'Direction', 'SELECT', 'contradicts');
    await change(m, 'Your note', 'TEXTAREA', 'Observed in the pilot');
    await submit(m);
    await m.flush();
    assert.deepEqual(sent, [['p1', { version: 4, outcome: 'do_not_enter', rationale: 'Conversion was too low.',
      reversing_assumptions: 'More practices convert.', links: [{ finding_uid: 'f1', direction: 'contradicts', note: 'Observed in the pilot' }] }]]);
    assert.match(text(section(m, 'study-decisions')), /Do not enter.*Latest.*Observed in the pilot.*Test further.*Earlier supporting evidence/);
  } finally { await m.unmount(); }
});

test('a newer question revision keeps the edit draft and requires an explicit retry', async t => {
  let current = openQuestion;
  const attempts = [];
  stub(t, { list: async () => read([current]), update: async (_uid, _questionUid, body) => {
    attempts.push([body.text, body.version]);
    if (body.version !== current.version) throw Object.assign(new Error('Read it again before saving.'), { code: 'study_changed' });
    current = { ...current, ...body, version: current.version + 1 };
    return read([current]);
  } });
  const m = await mountContracts(h(Harness, { view: 'questions' }), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    await click(m, openQuestion.text);
    await click(m, 'Edit');
    await change(m, 'Question', 'TEXTAREA', 'Keep my revised question');
    current = { ...current, version: 2, text: 'Someone else revised the question' };
    await submit(m);
    await click(m, 'Reload from the study');
    await m.flush();
    assert.equal(m.props(field(m, 'Question', 'TEXTAREA')).value, 'Keep my revised question');
    assert.equal(m.props(button(m, 'Save question')).disabled, true);
    await click(m, 'Use latest version and keep my edits');
    await submit(m);
    assert.deepEqual(attempts, [['Keep my revised question', 1], ['Keep my revised question', 2]]);
  } finally { await m.unmount(); }
});
