/** D7730: exercise question and decision writes through the mounted study components. */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { researchStudyQuestionsApi as api } from '../src/lib/api/researchStudyQuestions.js';
import { useProjectRead } from '../src/pages/research/MyResearch.jsx';
import StudyQuestions, { StudyQuestionsContext } from '../src/pages/research/study/StudyQuestions.jsx';
import StudyDecision from '../src/pages/research/study/StudyDecision.jsx';
import StudyCompleteness, { completenessView, COMPLETENESS_TOPICS } from '../src/pages/research/study/StudyCompleteness.jsx';
import { researchStudyStatusApi as statusApi } from '../src/lib/api/researchStudyStatus.js';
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

// ── Completeness (RST-07 A, #7726's read) ──────────────────────────────────────

const facts = (o = {}) => ({ own_fields: {}, references: {}, questions: { open: 0, answered: 0, set_aside: 0 },
  links: { supporting: 0, contradicting: 0, context: 0 }, ...o });
const topic = (key, state = 'nothing_recorded', f = facts(), notAvailable = []) => ({ topic: key, state, facts: f, kinds_not_available: notAvailable });
function completenessRead(over = {}) {
  const topics = COMPLETENESS_TOPICS.map(([key]) => over[key] ?? topic(key));
  return { recorded: true, topics };
}
const ok = (value) => ({ status: 'ok', value });

test('completeness reads the seven topics in order with their counts in words, and never draws a guessed state', () => {
  const v = completenessView(ok(completenessRead({
    customer_definition: topic('customer_definition', 'in_progress', facts({ own_fields: { 'study.product': true, 'study.product_boundary': false,
      'segments.live': 2, 'segments.beachhead': 1 } })),
    demand: topic('demand', 'contradicting_evidence', facts({ references: { discovery_interview: 3, validate_segment: 0 },
      questions: { open: 0, answered: 2, set_aside: 1 }, links: { supporting: 3, contradicting: 1, context: 2 } })),
    pricing: topic('pricing', 'addressed', facts({ questions: { open: 0, answered: 1, set_aside: 0 }, links: { supporting: 1, contradicting: 0, context: 0 } }),
      ['price_observation']),
  })), true);
  assert.equal(v.state, 'value');
  assert.deepEqual(v.rows.map((r) => [r.label, r.words]), [['Customer definition', 'In progress'], ['Demand', 'Contradicting evidence'],
    ['Size', 'Nothing recorded'], ['Competition', 'Nothing recorded'], ['Pricing', 'Addressed'], ['Channels', 'Nothing recorded'], ['Risks', 'Nothing recorded']]);
  assert.deepEqual(v.rows[1].lines, ['3 references (Interview 3)', '0 open questions · 2 answered · 1 set aside', '3 supporting · 1 contradicting · 2 context']);
  assert.deepEqual(v.rows[0].own.map((o) => `${o.words}: ${o.value}`),
    ['Product: Recorded', 'Product boundary: Not recorded', 'Segments: 2', 'Beachhead segment: 1']);
  assert.deepEqual(v.rows[4].notAvailable, ['Price observation']);
  assert.equal(v.rows[2].lines[0], '0 references');
  assert.equal(v.rows[6].lines[1], '0 open questions · 0 answered · 0 set aside');
  // Nothing anywhere reads as a score or a percentage.
  assert.doesNotMatch(JSON.stringify(v), /%|score/i);

  // No study: None, and the read is not consulted.
  assert.deepEqual(completenessView(ok(completenessRead()), false), { state: 'none' });
  assert.deepEqual(completenessView(ok({ recorded: false, topics: null }), true), { state: 'none' });
  assert.deepEqual(completenessView({ status: 'loading', value: null }, true), { state: 'loading' });
  assert.deepEqual(completenessView({ status: 'failed', value: null }, true), { state: 'unavailable' });
  // A shape this screen does not know is Unavailable, never a row of zeros.
  const bad = [
    { recorded: true, topics: completenessRead().topics.slice(0, 6) },
    { recorded: true, topics: [...completenessRead().topics, topic('regulation')] },
    { recorded: true, topics: [...completenessRead().topics].reverse() },
    completenessRead({ size: topic('size', 'scored') }),
    completenessRead({ size: topic('size', 'in_progress', facts({ questions: { open: 1, answered: null, set_aside: 0 } })) }),
    completenessRead({ size: topic('size', 'in_progress', facts({ references: { market_observation: -1 } })) }),
    completenessRead({ size: topic('size', 'in_progress', facts({ own_fields: { 'study.horizon_months': 'twelve' } })) }),
    completenessRead({ size: { topic: 'size', state: 'in_progress' } }),
    { topics: completenessRead().topics },
  ];
  for (const value of bad) assert.deepEqual(completenessView(ok(value), true), { state: 'unavailable' }, JSON.stringify(value).slice(0, 120));
});

function CompletenessHarness({ hasStudy = true }) {
  const [questions, retryQuestions] = useProjectRead(() => api.list('p1'), 'p1');
  return h(StudyQuestionsContext.Provider, { value: { questions, retryQuestions, findings } },
    h(StudyQuestions, { projectUid: 'p1', archived: false, hasStudy }),
    h(StudyCompleteness, { projectUid: 'p1', hasStudy, studyVersion: 4 }));
}

test('completeness on screen: None with no request when there is no study; Unavailable with Retry, then the topics; re-read after a question is added', async t => {
  let calls = 0;
  let fail = true;
  let rows = [];
  stub(t, { list: async () => read(rows), create: async (uid, body) => { rows = [{ ...openQuestion, ...body }]; return { uid: 'q1', ...read(rows) }; } });
  t.mock.method(statusApi, 'completeness', async () => {
    calls += 1;
    if (fail) throw Object.assign(new Error('down'), { status: 503 });
    return completenessRead(rows.length ? { pricing: topic('pricing', 'in_progress', facts({ questions: { open: 1, answered: 0, set_aside: 0 } })) } : {});
  });

  let m = await mountContracts(h(CompletenessHarness, { hasStudy: false }), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    assert.match(text(section(m, 'study-completeness')), /None\. This project has no study/);
    assert.equal(calls, 0, 'no study: no completeness request');
  } finally { await m.unmount(); }

  m = await mountContracts(h(CompletenessHarness), '/research/projects/p1/study/scope', { role: 'founder' });
  try {
    await m.flush();
    const failed = text(section(m, 'study-completeness'));
    assert.match(failed, /Unavailable.*Study completeness could not be read/);
    assert.doesNotMatch(failed, /Nothing recorded|In progress|Addressed|0 open/);
    fail = false;
    // The questions read succeeded, so the only Retry on screen is completeness's.
    const retry = m.nodes().find((n) => n.tagName === 'BUTTON' && /Retry/.test(text(n)));
    await act(async () => m.props(retry).onClick());
    await m.flush();
    const shown = text(section(m, 'study-completeness'));
    assert.match(shown, /Customer definition.*Nothing recorded.*Pricing.*Nothing recorded.*Risks/);
    assert.match(shown, /No score, no percentage/);
    assert.match(shown, /Evidence coverage.*says nothing about completeness/);
    const before = calls;
    await click(m, 'Add question');
    await change(m, 'Question', 'TEXTAREA', openQuestion.text);
    await change(m, 'Topic', 'SELECT', 'pricing');
    await submit(m);
    await m.flush();
    assert.ok(calls > before, 'a question write reads completeness again');
    assert.match(text(section(m, 'study-completeness')), /Pricing.*In progress.*1 open question · 0 answered/);
  } finally { await m.unmount(); }
});


test('Scope and questions mounts completeness between the questions and the decisions, for a project with or without a study', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/pages/research/study/sections/ScopeAndQuestions.jsx', import.meta.url), 'utf8');
  const at = (s) => src.indexOf(s);
  assert.ok(at('<StudyQuestions ') > 0 && at('<StudyQuestions ') < at('<StudyCompleteness ') && at('<StudyCompleteness ') < at('<StudyDecision '));
  assert.match(src, /<StudyCompleteness [^>]*hasStudy=\{!!study\}[^>]*studyVersion=\{study\?\.version\}/);
});
