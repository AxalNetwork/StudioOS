/**
 * D9763 (#9763) — what the summary's contact redaction matches and what it
 * leaves, and the two paths a row written before it takes: a read shows it
 * redacted, and an edit or keep stores it redacted. Invented data only:
 * `.invalid` addresses and 555-01xx numbers.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/contact_redaction_9763.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  EMAIL_PLACEHOLDER as E, PHONE_PLACEHOLDER as P, redactContacts, redactSummaryJson, redactSummaryValue,
} from '../src/services/contactRedaction.ts';
import {
  CONTACT_EMAIL, CONTACT_PHONE, FOUNDER, INTERVIEWEES, call, openSession, putChunk, scriptedSummary, world,
} from './_interview_journey_8521.mjs';
import { runInterviewProcessJob } from '../src/services/interviewProcessing.ts';

test('email addresses and phone numbers written as such are replaced', () => {
  const cases: Array<[string, string]> = [
    ['mail sasha.example@example.invalid today', `mail ${E} today`],
    ['first+tag@sub.example.invalid.', `${E}.`],
    ['ring (555) 010-0142 now', `ring ${P} now`],
    ['ring (555)010-0142.', `ring ${P}.`],
    ['+1 555 010 0142', P],
    ['+44 20 7946 0958', P],
    ['555.010.0142', P],
    ['555-0142', P],
    ['5550100142', P],
    ['a@example.invalid, 555-010-0199', `${E}, ${P}`],
  ];
  for (const [input, want] of cases) assert.equal(redactContacts(input), want, input);
});

test('what is not a written email address or phone number is left as said', () => {
  for (const kept of [
    'It costs about six hours a week and one late payment a month.',
    'We spent $1,200,000 in 2026 on 3 tools.',
    'It ran on 2026-11-20 and again in 2025-2026.',
    'Version 10.2.3, 1.5 hours, invoice 12345, 42 people.',
    'sasha dot example at example dot invalid',
    'five five five, oh one oh, oh one four two',
    'an @mention and a trailing at@',
  ]) assert.equal(redactContacts(kept), kept, kept);
});

// CodeQL js/redos (#9932): a long run of digits ending in a letter took exponential time when the
// phone pattern could split one run of digits into groups many ways (thirty-six digits ran for
// hours). A regex cannot be interrupted in-process, so the inputs run in a child that is killed
// after a few seconds: a pattern that backtracks fails the test instead of hanging the suite.
test('a long run of digits or of spaced digits is answered at once', () => {
  const module = new URL('../src/services/contactRedaction.ts', import.meta.url).href;
  const script = `
    const { redactContacts } = await import(${JSON.stringify(module)});
    const run = '0'.repeat(36);
    const spaced = '0 '.repeat(2000).trim();
    const out = [run + 'a', 'id ' + run, spaced + 'a'].map(redactContacts);
    process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script], { timeout: 5000, encoding: 'utf8' });
  assert.equal(r.signal, null, 'the redaction finished before the child was killed');
  assert.equal(r.status, 0, r.stderr);
  const run = '0'.repeat(36);
  assert.deepEqual(JSON.parse(r.stdout), [`${run}a`, `id ${run}`, `${'0 '.repeat(2000).trim()}a`], 'none of these is a phone number');
});

test('a summary value is redacted under text, quote and who only; spans, ids and hashes stay', () => {
  const hash = '5550100142aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const value = {
    hash, model: 'm', segment_id: 5550100142,
    overview: [{ text: `Write to ${CONTACT_EMAIL}.`, cite: { from: 5550100, to: 5550142, quote: `Call ${CONTACT_PHONE}` } }],
    key_quotes: [{ quote: CONTACT_EMAIL, speaker: 'Speaker ?' }],
    next_steps: [{ text: 'Send it', who: CONTACT_EMAIL }],
  };
  const out = redactSummaryValue(value);
  assert.equal(out.hash, hash);
  assert.equal(out.segment_id, 5550100142);
  assert.deepEqual(out.overview[0], { text: `Write to ${E}.`, cite: { from: 5550100, to: 5550142, quote: `Call ${P}` } });
  assert.deepEqual(out.key_quotes, [{ quote: E, speaker: 'Speaker ?' }]);
  assert.equal(out.next_steps[0].who, E);
  assert.equal(value.key_quotes[0].quote, CONTACT_EMAIL, 'the input is not changed');
  assert.equal(redactSummaryJson(null), null);
  assert.equal(redactSummaryJson(`not json ${CONTACT_EMAIL}`), `not json ${E}`);
});

/** A summarised interview whose stored rows are then put back as a row from before #9763 would hold them. */
async function legacy() {
  const sasha = INTERVIEWEES.sasha;
  const contactLine = sasha.answers[1];
  const w = world();
  w.script.said.push(...sasha.answers);
  w.script.summary = scriptedSummary({ quoteReal: contactLine, overview: 'They said where to send the report.', span: { from: 10_000, to: 12_500 } });
  const opened = await openSession(w, sasha, { status: 'given', method: 'verbal' });
  const sid = opened.body.session.id as number;
  assert.equal((await call(w.env, FOUNDER, 'POST', `/sessions/${sid}/start`)).status, 200);
  for (const seq of [0, 1, 2]) assert.equal((await putChunk(w, sid, seq)).status, 201);
  await call(w.env, FOUNDER, 'POST', `/sessions/${sid}/stop`);
  await call(w.env, FOUNDER, 'POST', `/sessions/${sid}/finish`, { last_seq: 2, auto: true });
  assert.equal(await runInterviewProcessJob(w.env, { session_id: sid, user_id: FOUNDER }), 'done');
  const row = w.db.prepare('SELECT summary, summary_citations_json, digest_json FROM interview_sessions WHERE id = ?').get(sid) as any;
  const unredact = (t: string) => t.split(E).join(CONTACT_EMAIL).split(P).join(CONTACT_PHONE);
  w.db.prepare('UPDATE interview_sessions SET summary = ?, summary_citations_json = ?, digest_json = ? WHERE id = ?')
    .run(unredact(row.summary), unredact(row.summary_citations_json), unredact(row.digest_json), sid);
  const stored = w.db.prepare('SELECT digest_json FROM interview_sessions WHERE id = ?').get(sid) as any;
  assert.ok(stored.digest_json.includes(CONTACT_EMAIL), 'the fixture holds a row as it was stored before redaction');
  return { w, sid, contactLine };
}

test('a summary stored before redaction is read redacted', async () => {
  const { w, sid } = await legacy();
  const r = await call(w.env, FOUNDER, 'GET', `/sessions/${sid}`);
  assert.equal(r.status, 200);
  const shown = JSON.stringify({ summary: r.body.summary, digest: r.body.digest });
  assert.ok(!shown.includes(CONTACT_EMAIL) && !shown.includes(CONTACT_PHONE), 'neither leaves in the read');
  assert.ok(shown.includes(E) && shown.includes(P));
});

test('a summary stored before redaction is kept, and edited by the quote the founder was shown, redacted', async () => {
  const { w, sid, contactLine } = await legacy();
  // Edit: the founder sends back the key quote as the read showed it.
  const edited = await call(w.env, FOUNDER, 'PATCH', `/sessions/${sid}/digest`, { key_quotes: [redactContacts(contactLine)] });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const row = w.db.prepare('SELECT summary, summary_citations_json, digest_json FROM interview_sessions WHERE id = ?').get(sid) as any;
  for (const v of [row.summary, row.summary_citations_json, row.digest_json]) {
    assert.ok(!String(v).includes(CONTACT_EMAIL) && !String(v).includes(CONTACT_PHONE), 'the kept rows are redacted');
  }
  assert.deepEqual(JSON.parse(row.digest_json).key_quotes.map((k: any) => k.quote), [redactContacts(contactLine)]);
  // A rewritten quote is still refused.
  const rewritten = await call(w.env, FOUNDER, 'PATCH', `/sessions/${sid}/digest`, { key_quotes: ['Email me whenever.'] });
  assert.equal(rewritten.status, 400);
  assert.equal(rewritten.body.error, 'quote_rewrite_refused');
});

test('Keep on a draft stored before redaction stores it redacted', async () => {
  const { w, sid } = await legacy();
  const kept = await call(w.env, FOUNDER, 'POST', `/sessions/${sid}/digest/keep`);
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  const row = w.db.prepare('SELECT digest_json, digest_kept_at FROM interview_sessions WHERE id = ?').get(sid) as any;
  assert.ok(row.digest_kept_at);
  assert.ok(!row.digest_json.includes(CONTACT_EMAIL) && !row.digest_json.includes(CONTACT_PHONE));
});
