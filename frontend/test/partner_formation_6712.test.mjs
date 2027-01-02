// #6712 (D6712): the partner Formation workspace's rules, its sidebar row, and what it may not draw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as m from '../src/pages/partner/formation/formationWorkModel.js';
import { FORMATION_ROW, holdsPartner, withFormationRow } from '../src/pages/partner/formation/useFormationRow.js';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const F = { uid: 'f1', kind: 'incorporation', state: 'prepared', submitted_on: null };
const K = { stage: 'ready_to_file', on_hold: false };
const G = (over = {}) => ({ files_this_case: true, appointees: { total: 2, without_consent: 0 }, filings: [{ uid: 'f1', pack_set: true, founder_approved_at: '2026-12-01 09:00:00' }], ...over });
const submitted = (k, g, f = F) => m.filingMoves(f, k, g).find((x) => x.event === 'submitted');

test('Submitted is off, with its reason, until the founder approved and every appointee consented', () => {
  assert.equal(submitted(K, G()).off, null);
  assert.match(submitted(K, G({ filings: [{ uid: 'f1', pack_set: true, founder_approved_at: null }] })).off, /founder’s approval/);
  assert.match(submitted(K, G({ appointees: { total: 2, without_consent: 1 } })).off, /every appointee’s consent/);
  assert.match(submitted(K, null).off, /could not be read/, 'a check nobody read has not passed');
  assert.match(submitted({ ...K, on_hold: true }, G()).off, /on hold/);
  assert.match(submitted(K, G({ files_this_case: false })).off, /Only the firm/);
  assert.match(submitted({ ...K, stage: 'preparing' }, G()).off, /ready to file first/);
  assert.equal(m.filingMoves(F, { ...K, stage: 'preparing' }, G())[0].event, 'ready_to_file');
  assert.equal(submitted({ ...K, stage: 'details' }, G({ appointees: { total: 0, without_consent: 0 }, filings: [] }), { ...F, kind: 'vat' }).off, null, 'only an incorporation has the two checks');
  assert.match(m.submitGate(F, K, G({ appointees: { total: 3, without_consent: 1 } })).checks[1].word, /^2 of 3/);
});

test('Accepted cannot be sent without a number, a date and the certificate', () => {
  const f = { ...F, state: 'submitted', submitted_on: '2026-12-10' };
  const full = { registry_date: '2026-12-12', registration_number: 'HRB 1', certificate_document_uid: 'doc' };
  assert.equal(m.filingProblem('accepted', full, f), null);
  for (const k of Object.keys(full)) assert.ok(m.filingProblem('accepted', { ...full, [k]: '' }, f), k);
  assert.ok(m.filingProblem('accepted', { ...full, registration_number: '  ' }, f));
  assert.match(m.filingProblem('accepted', { ...full, registry_date: '2026-12-09' }, f), /before the submission/);
  assert.equal(m.filingProblem('accepted', { registry_date: '2026-12-12' }, { ...f, kind: 'vat' }), null);
  assert.ok(m.filingProblem('rejected', { registry_date: '2026-12-12' }, f));
  assert.ok(m.filingProblem('submitted', { submitted_on: '2026-12-10' }, f));
  assert.ok(m.filingProblem('queried', { occurred_on: '2026-12-11' }, f));
  assert.deepEqual(m.filingBody('accepted', { ...full, note: 'stray', evidence_document_uid: '' }), { event: 'accepted', ...full });
});

test('ages, time left and licence expiry read UTC stamps, and say nothing when there is nothing', () => {
  assert.equal(m.ageWord('2026-12-19 11:00:00', NOW), '25 h');
  assert.equal(m.ageWord('2026-12-17 12:00:00', NOW), '3 d');
  assert.equal(m.ageWord(null, NOW), null);
  assert.equal(m.ageBand({ waiting_on: 'registry', stage_entered_at: '2026-12-01' }, NOW), null);
  assert.equal(m.ageBand({ waiting_on: 'partner', stage_entered_at: '2026-12-17 11:00:00' }, NOW), 'Over 72h');
  assert.equal(m.ageBand({ waiting_on: 'partner', stage_entered_at: '2026-12-20 11:00:00' }, NOW), 'Under 24h');
  assert.equal(m.timeLeft('2026-12-21 06:00:00', NOW), '18 h');
  assert.equal(m.timeLeft('2026-12-20 12:00:00', NOW), null);
  assert.equal(m.licenceDays('2027-01-17', NOW), 28);
  assert.equal(m.licenceDays('2027-06-30', NOW), null);
  assert.equal(m.licenceDays('2026-12-19', NOW), -1);
});

test('a case is in one waiting view at a time, and the oldest on us is offered first', () => {
  const cases = [['a', 'partner', '2026-12-18'], ['b', 'partner', '2026-12-10'], ['c', 'founder', '2026-12-01'], ['d', 'hq', '2026-12-02'], ['e', 'counsel', '2026-12-02'], ['f', 'registry', '2026-12-03']]
    .map(([case_uid, waiting_on, stage_entered_at]) => ({ case_uid, waiting_on, stage_entered_at }));
  assert.equal(m.VIEWS.slice(1).reduce((n, [k]) => n + m.inView(cases, k).length, 0), cases.length);
  assert.equal(m.inView(cases, 'axal').length, 2);
  assert.equal(m.oldestOnUs(cases).case_uid, 'b');
  assert.equal(m.oldestOnUs([]), null);
});

test('each refusal reads as itself, and only an unknown failure as unreadable', () => {
  assert.equal(m.readState({ status: 404, code: 'partner_formation_off' }), 'off');
  assert.equal(m.readState({ status: 404, code: 'case_not_found' }), 'not_ours');
  assert.equal(m.readState({ status: 403, code: 'partner_required' }), 'not_member');
  assert.equal(m.readState({ status: 403 }), 'refused');
  assert.equal(m.readState({ status: 503 }), 'unreadable');
  assert.equal(m.readState(new Error('offline')), 'unreadable');
  assert.deepEqual(m.writeProblem({ status: 409, data: { message: 'This filing changed.' } }), { text: 'This filing changed.', unknown: false, conflict: true, gone: false });
  for (const e of [new Error('Failed to fetch'), Object.assign(new Error('late'), { code: 'timeout' }), { status: 500 }, { status: 503, code: 'partner_formation_unreadable', data: { message: 'x' } }]) {
    assert.deepEqual([m.writeProblem(e).unknown, m.writeProblem(e).text], [true, m.NO_ANSWER]);
  }
  assert.equal(m.writeProblem({ status: 404, message: 'Gone.' }).gone, true);
  assert.equal(m.writeProblem({ status: 403, message: 'Not shared.' }).gone, true);
  assert.equal(m.isWithheld([]), false);
  assert.equal(m.isWithheld({ withheld: 'consent_required', count: 2 }), true);
});

test('after a save with no answer, a fresh read says saved, not saved, or cannot tell', () => {
  const at = (state) => ({ case: { stage: 'submitted' }, filings: [{ uid: 'f1', state }] });
  const f = { uid: 'f1', state: 'prepared' };
  assert.equal(m.filingLanded('submitted', f, at('submitted')), true);
  assert.equal(m.filingLanded('submitted', f, at('prepared')), false);
  assert.equal(m.filingLanded('submitted', f, at('accepted')), null, 'someone else moved it on');
  assert.equal(m.filingLanded('submitted', f, { filings: [] }), null);
  assert.equal(m.filingLanded('answered', { uid: 'f1', state: 'queried' }, at('submitted')), true);
  assert.equal(m.filingLanded('ready_to_file', f, { case: { stage: 'preparing' } }), false);
  assert.equal(m.filingLanded('ready_to_file', f, { case: { stage: 'ready_to_file' } }), true);
  const p = { uid: 'p1' };
  const people = (verification_reference) => ({ people: [{ uid: 'p1', verification_state: 'verified', verification_reference }] });
  assert.equal(m.checkLanded({ state: 'verified', reference: 'A' }, p, people('A')), true);
  assert.equal(m.checkLanded({ state: 'verified', reference: 'A' }, p, people('B')), false);
  assert.equal(m.checkLanded({ state: 'verified' }, p, { people: { withheld: 'consent_required' } }), null);
  const list = { requests: [{ uid: 'r1', title: 'T', asked_by_me: true, state: 'accepted' }] };
  assert.equal(m.requestLanded('T', [], list), true);
  assert.equal(m.requestLanded('T', ['r1'], list), false, 'an older request with the same words is not this one');
  assert.equal(m.requestLanded('T', undefined, list), null);
  assert.equal(m.decisionLanded('accept', 'r1', list), true);
  assert.equal(m.decisionLanded('return', 'r1', list), false);
  assert.equal(m.decisionLanded('cancel', 'gone', list), null);
});

test('the sidebar row is for members of a formation firm only, after Offers, and never twice', () => {
  const groups = [{ key: 'shell', items: [{ to: '/studio' }, { to: '/offers' }, { to: '/network' }] }];
  assert.equal(withFormationRow(groups, false), groups);
  assert.equal(withFormationRow(groups, undefined), groups);
  const out = withFormationRow(groups, true);
  assert.deepEqual(out[0].items.map((i) => i.to), ['/studio', '/offers', FORMATION_ROW.to, '/network']);
  assert.equal(withFormationRow(out, true), out);
  assert.deepEqual(withFormationRow([{ items: [{ to: '/studio' }] }], true)[0].items.map((i) => i.to), ['/studio', FORMATION_ROW.to], 'last when there is no Offers row');
  assert.equal(holdsPartner({ role: 'partner' }), true);
  assert.equal(holdsPartner({ role: 'founder', licences: ['founder', 'partner'] }), true);
  assert.equal(holdsPartner({ role: 'founder' }), false);
});

test('an offer draws only what the redacted read carries: no name and no document', () => {
  const page = src('pages/partner/formation/FormationWorkspace.jsx');
  const offer = page.slice(page.indexOf('function Offer('), page.indexOf('function AnswerSheet('));
  const read = new Set([...offer.matchAll(/offer\.(\w+)/g)].map((x) => x[1]));
  assert.deepEqual([...read].sort(), ['expires_at', 'path', 'people_count', 'service', 'stage']);
  const route = src('routes/partnerFormation.jsx');
  assert.equal([...route.matchAll(/guard\(\['partner'\]/g)].length, 4);
});

test('both notice kinds the table allows have their own words', () => {
  const sql = readFileSync(new URL('../../cloudflare-worker/sql/migrations/202611270444_6710_formation_case_assignments.sql', import.meta.url), 'utf8');
  const kinds = [...sql.match(/kind TEXT NOT NULL CHECK \(kind IN \(([^)]*request'[^)]*)\)/)[1].matchAll(/'(\w+)'/g)].map((x) => x[1]);
  assert.deepEqual(kinds, ['deletion_request', 'return_request']);
  for (const k of kinds) assert.match(src('pages/partner/formation/FormationWorkspace.jsx'), new RegExp(`${k}: \\['Axal asked`));
});

test('no appointee on the case is not said to have consented', () => {
  const check = m.submitGate(F, K, G({ appointees: { total: 0, without_consent: 0 } })).checks[1];
  assert.deepEqual([check.ok, check.word], [true, 'No appointee is recorded on this case']);
});

test('the fact the flag sheet gives as its example is one the catalogue records', () => {
  const example = src('pages/partner/formation/CaseFile.jsx').match(/fact sheet, for example ([^".]+)\./)[1];
  const seed = readFileSync(new URL('../../cloudflare-worker/sql/migrations/202611161600_6690_formation_catalogue_seed_v1.sql', import.meta.url), 'utf8');
  assert.ok(seed.includes(`'${example.toLowerCase().replaceAll(' ', '_')}'`), example);
});
