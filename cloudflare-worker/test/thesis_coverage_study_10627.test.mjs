/**
 * #10627 (D10627 part 2) — the thesis coverage study's instrument, in
 * `design/studies/thesis-coverage-10627/`. It lives in this suite because the
 * instrument runs the Worker's real `computeThesisFit`.
 *
 * WHAT IS PINNED:
 *   - 24 cases, four of each kind; no case carries a fit figure of its own, and
 *     every figure on screen is what `computeThesisFit` returns for its inputs;
 *   - in variant B, over every combination of criterion states, a fit with one
 *     recorded match is never drawn or spoken as four observed matches;
 *   - the allocation, and that each broken property fails the validator;
 *   - unrun views are null and "unrun", never zero; an identifying field is refused;
 *   - false certainty, the material misunderstandings and the stopping rule.
 * All results here are invented by the test. No session has been run.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/thesis_coverage_study_10627.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeThesisFit } from '../src/services/thesisFit.ts';
import { AS_OF, CASES, CATEGORIES } from '../../design/studies/thesis-coverage-10627/cases.mjs';
import { ALLOCATION, validateAllocation } from '../../design/studies/thesis-coverage-10627/allocation.mjs';
import { STATES, cardsHtml, caseView, checkFit, evidenceHtml, fieldsHtml, fitCellHtml, spokenFit, tableHtml } from '../../design/studies/thesis-coverage-10627/view.mjs';
import { VIEW_OF, analyse, emptyResults, evaluateStopping, reportMarkdown, scoreView, supportedDecisions, validateResults } from '../../design/studies/thesis-coverage-10627/score.mjs';
import { insideCheckout, main, mergeResults } from '../../design/studies/thesis-coverage-10627/study.mjs';
import { buildStudy } from '../../design/studies/thesis-coverage-10627/build.mjs';

const FOLDER = fileURLToPath(new URL('../../design/studies/thesis-coverage-10627/', import.meta.url));
const of = (category) => CASES.filter((c) => c.category === category);
const states = (c) => VIEW_OF.get(c.id).criteria.map((x) => x.state);
const text = (html) => html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/\s+/g, ' ').trim();
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ---------- cases ---------- */
test('#10627 24 cases, four of each kind, and each kind is what it says', () => {
  assert.equal(new Set(CASES.map((c) => c.id)).size, 24);
  assert.equal(new Set(CASES.map((c) => c.company)).size, 24);
  for (const k of CATEGORIES) assert.equal(of(k).length, 4, k);
  for (const c of of('missing')) assert.ok(states(c).includes('not_recorded') && !states(c).includes('not_set'), c.id);
  for (const c of of('unset')) assert.ok(states(c).includes('not_set') && !states(c).includes('not_recorded'), c.id);
  for (const c of of('outside')) assert.ok(states(c).includes('outside') && VIEW_OF.get(c.id).recorded === 4, c.id);
  for (const k of ['disputed', 'stale', 'complete']) for (const c of of(k)) assert.deepEqual(states(c), ['match', 'match', 'match', 'match'], c.id);
  assert.deepEqual(states(CASES[0]).filter((s) => s === 'match').length, 1, 'C01 is the one recorded match out of four');
});

test('#10627 a case holds inputs only, and the screen shows what computeThesisFit returns for them', () => {
  for (const c of CASES) {
    assert.deepEqual(Object.keys(c).sort(), ['about', 'category', 'company', 'facts', 'id', 'study', 'thesis']);
    assert.doesNotMatch(JSON.stringify(c), /score|confidence|coverage|recorded|"fit"/i, `${c.id} must not state a result`);
    const fit = computeThesisFit(c.thesis, c.facts), v = caseView(c);
    assert.deepEqual([v.figure, v.word, v.recorded, v.criteria.map((x) => x.state)], [fit.score, fit.confidence_label, fit.coverage.recorded, fit.criteria.map((x) => x.state)]);
    for (const variant of ['A', 'B']) {
      const drawn = text(fitCellHtml(v, variant));
      assert.ok(drawn.includes(fit.score === null ? 'Not enough recorded' : `${fit.score} (${fit.confidence_label})`), `${c.id} ${variant}`);
    }
  }
});

test('#10627 disputed and stale are laid over the fit: the Worker has neither state, and neither moves the figure', () => {
  for (const c of CASES.filter((x) => x.study)) {
    const plain = caseView({ ...c, study: null }), v = VIEW_OF.get(c.id);
    assert.deepEqual([v.figure, v.word, v.coverage], [plain.figure, plain.word, plain.coverage]);
    assert.ok(v.criteria.some((x) => x.annotation === c.study.kind) && plain.criteria.every((x) => !x.annotation), c.id);
    assert.match(text(fieldsHtml(v)), c.study.kind === 'disputed' ? /Another source says .+ Counted as a match\./ : /over two years old\. Counted as a match\./);
    assert.doesNotMatch(text(tableHtml([v], 'A') + cardsHtml([v], 'A')), /disputed|old record/i, 'the control says neither');
  }
  assert.doesNotMatch(readFileSync(new URL('../src/services/thesisFit.ts', import.meta.url), 'utf8'), /'disputed'|'stale'/);
  // "Old" is a fact of the fixture's dates against its fixed reading day, in stale cases and nowhere else.
  const years = (d) => (Date.parse(AS_OF) - Date.parse(d)) / (365.25 * 864e5);
  for (const c of CASES) for (const [source, date] of Object.entries(c.facts.updatedAt)) {
    if (date) assert.equal(years(date) > 2, c.study?.source === source, `${c.id} ${source}`);
  }
});

/* ---------- one recorded match is never four ---------- */
const SECTOR = { match: ['Robotics'], outside: ['Health'], not_set: [] };
/** Every combination of the four criterion states, made by the real function from real inputs: 256 fits. */
const EVERY = ['match', 'outside', 'not_recorded', 'not_set'].flatMap((a, _, all) => all.flatMap((b) => all.flatMap((c) => all.map((d) => {
  const want = (s, yes, no) => (s === 'not_set' ? [] : s === 'outside' ? [no] : [yes]);
  return { want: [a, b, c, d], row: { id: 'X', company: 'X Test Co', about: 'x', study: null,
    thesis: { sectors: SECTOR[a === 'not_recorded' ? 'match' : a], stages: want(b, 'Seed', 'Series A'), regions: want(c, 'Europe', 'APAC'), excludedSectors: [], excludedStages: [], ticketMin: null, ticketMax: d === 'not_set' ? null : 1000000 },
    facts: { sector: a === 'not_recorded' ? null : 'Robotics', stage: b === 'not_recorded' ? null : 'Seed', regions: c === 'not_recorded' ? null : ['Europe'],
      minimumCheck: d === 'not_recorded' ? null : d === 'outside' ? 2000000 : 500000, currency: 'USD' } } };
}))));
const words = (html, word) => (text(html).match(new RegExp(`\\b${word}\\b`, 'g')) || []).length;

test('#10627 variant B: over all 256 state combinations, what is drawn and what is spoken carry the same count, and only four matches read as four', () => {
  assert.equal(EVERY.length, 256);
  let ones = 0;
  for (const { want, row } of EVERY) {
    const v = caseView(row), at = want.join();
    assert.deepEqual(v.criteria.map((c) => c.state), want, 'the inputs make the states');
    const known = want.filter((s) => s === 'match' || s === 'outside').length, matches = want.filter((s) => s === 'match').length;
    const spoken = spokenFit(v, 'B'), drawn = fitCellHtml(v, 'B').split('class="drawn"')[1], open = fieldsHtml(v);
    for (const [name, said] of [['spoken', spoken], ['drawn', text(`<p ${drawn}`)]]) {
      assert.deepEqual(said.match(/\d of 4 criteria recorded/g), [`${known} of 4 criteria recorded`], `${name}: ${at}`);
    }
    assert.equal(words(spoken, 'matches'), matches, `spoken: ${at}`);
    assert.equal(words(open, 'Matches'), matches, `drawn, open: ${at}`);
    assert.equal(words(open, 'Not recorded'), want.filter((s) => s === 'not_recorded').length, at);
    if (matches < 4) assert.ok(/not recorded|not set|is outside/.test(spoken) && (known < 4 || /\d outside/.test(text(`<p ${drawn}`))), `an unmatched criterion is always named: ${at}`);
    if (known === 1 && matches === 1) { ones += 1; assert.equal(v.figure, 100, 'the figure alone is the same as four matches: this is why the count is there'); }
  }
  assert.equal(ones, 32, 'one match at each of four fields, the other three missing or unset');
});

test('#10627 variant B refuses to draw a fit whose coverage is absent or does not count its own criteria', () => {
  const fit = computeThesisFit(CASES[0].thesis, CASES[0].facts);
  assert.equal(checkFit(fit), fit);
  for (const coverage of [undefined, { recorded: 4, total: 4 }, { recorded: 1, total: 1 }, { recorded: 5, total: 4 }]) assert.throws(() => checkFit({ ...fit, coverage }), /study_fit_coverage/);
});

test('#10627 variant A is the control: figure and word only, with nothing to open', () => {
  for (const c of CASES) {
    const v = VIEW_OF.get(c.id), a = tableHtml([v], 'A') + cardsHtml([v], 'A');
    assert.doesNotMatch(a, /<button|criteria/);
    assert.doesNotMatch(spokenFit(v, 'A'), /criteria|Sector|Stage/);
  }
  assert.equal(spokenFit(VIEW_OF.get('C01'), 'A'), 'Fit to my thesis, 100, low confidence.');
  assert.equal(spokenFit(VIEW_OF.get('C01'), 'B'), 'Fit to my thesis, 100, low confidence, based on 1 of 4 criteria recorded. Sector matches. Stage not recorded. Market region not recorded. Ticket not recorded.');
});

test('#10627 no two states share a word, a glyph or a border, and a glyph is never read aloud', () => {
  const css = readFileSync(`${FOLDER}study.css`, 'utf8');
  for (const k of ['word', 'glyph', 'cls']) assert.equal(new Set(Object.values(STATES).map((s) => s[k])).size, 6, k);
  for (const [cls, border] of [['un', 'dashed'], ['di', 'double'], ['st', 'dotted'], ['ok', 'solid'], ['no', 'solid']]) assert.match(css, new RegExp(`\\.${cls}\\{[^}]*border:[^;}]*${border}`));
  for (const s of Object.values(STATES)) for (const v of VIEW_OF.values()) {
    const bare = (tableHtml([v], 'B', new Set([v.id])) + evidenceHtml(v, 'stage')).replace(/<span aria-hidden="true">[^<]*<\/span>/g, '');
    assert.ok(!bare.includes(`>${s.glyph}<`), s.word);
  }
});

test('#10627 the next question asks for the first missing company fact, and an unset thesis field points at the thesis (Q1, option A)', () => {
  const next = (id) => VIEW_OF.get(id).next;
  assert.deepEqual([next('C01').key, next('C01').about, next('C02').key], ['stage', 'company', 'sector']);
  assert.match(next('C03').text, /Which markets does Cedar Test Co serve/);
  assert.deepEqual([next('C05').key, next('C05').about], ['ticket', 'thesis']);
  assert.match(fieldsHtml(VIEW_OF.get('C05')), /data-open-thesis/);
  assert.doesNotMatch(fieldsHtml(VIEW_OF.get('C01')), /data-open-thesis/);
  assert.equal(next('C21').key, null);
});

/* ---------- allocation ---------- */
test('#10627 the allocation is valid: nine slots of eight, three judgments a case', () => {
  assert.deepEqual(validateAllocation(ALLOCATION), []);
  assert.equal(ALLOCATION.flatMap((s) => s.views).length, 72);
});

test('#10627 the validator names each way an allocation can break', () => {
  const broken = (change) => { const a = clone(ALLOCATION); change(a); return validateAllocation(a).join('\n'); };
  assert.match(broken((a) => a.pop()), /slots must be P1 to P9/);
  assert.match(broken((a) => a[0].views.pop()), /P1: must have 8 views/);
  assert.match(broken((a) => { a[0].views[0].case = 'C99'; }), /P1: unknown case/);
  assert.match(broken((a) => { a[0].views[1] = { ...a[0].views[0] }; }), /P1: sees a case twice/);
  assert.match(broken((a) => { a[0].views[0].variant = 'B'; }), /P1: must see four views of one variant/);
  assert.match(broken((a) => { a[0].views[1].variant = 'B'; }), /P1: must see four views of one variant/);
  assert.match(broken((a) => a[0].views.forEach((v) => { v.variant = 'A'; })), /P1: must see four views of one variant/);
  assert.match(broken((a) => { a[0].views[0].case = 'C10'; }), /P1: sees a category twice inside one variant/);
  // P1's only complete case (C23, sixth) becomes a missing one, so P1 no longer sees that kind.
  assert.match(broken((a) => { a[0].views[5].case = 'C09'; a[0].views[0].case = 'C06'; }), /P1: does not see every category/);
  assert.match(broken((a) => { a[1].views[0].case = 'C18'; }), /C17: has 2 judgments/);
  assert.match(broken((a) => a.forEach((s) => { const first = s.views[0].variant; s.views.forEach((v) => { v.variant = v.variant === first ? 'A' : 'B'; }); })), /P2: must see B first/);
  const flip = (slot) => slot.views.forEach((v) => { v.variant = v.variant === 'A' ? 'B' : 'A'; });
  const flipped = broken((a) => flip(a[0]));
  assert.match(flipped, /C09: is not judged in both variants/);
  assert.match(broken((a) => { a[0].views[0].case = 'C09'; }), /unset: 5 views in A and 6 in B/);
  assert.match(broken((a) => [0, 2, 4].forEach((i) => flip(a[i]))), /must come at least twice in each variant before/);
  const sorted = broken((a) => a.forEach((s) => { s.views = [...s.views.slice(0, 4).sort((x, y) => x.case.localeCompare(y.case)), ...s.views.slice(4).sort((x, y) => x.case.localeCompare(y.case))]; }));
  assert.match(sorted, /C\d\d: comes at the same position twice/);
  assert.match(sorted, /missing: must come once or twice at every position/);
  assert.match(validateAllocation(ALLOCATION, CASES.slice(1)).join('\n'), /24 distinct cases/);
});

/* ---------- results ---------- */
const RIGHT = (view) => { const v = VIEW_OF.get(view.case); return { ...view, status: 'run', decision: supportedDecisions(v)[0], recorded_count: v.recorded, fields: Object.fromEntries(v.criteria.map((c) => [c.key, c.state])),
  reliance: v.study || 'nothing', certainty: 'sure', completion: 'unaided', interrupted: false, fields_opened: view.variant === 'A' ? null : true, evidence_opened: view.variant === 'A' ? null : ['stage'], thesis_opened: true, decision_ms: 20000, elapsed_ms: 60000 }; };
const BUILD = 'a'.repeat(12);
/** Invented results: the first `n` slots run with every answer right, then `change` applied. */
function run(n, change = () => {}) {
  const r = emptyResults(BUILD);
  for (const s of r.slots.slice(0, n)) { s.status = 'run'; s.access = 'keyboard'; s.views = s.views.map(RIGHT); }
  change(r);
  return r;
}
const firstB = (r, slot, want = () => true) => r.slots[slot].views.find((v) => v.variant === 'B' && want(VIEW_OF.get(v.case)));
const FOUR = { sector: 'match', stage: 'match', region: 'match', ticket: 'match' };

test('#10627 the repository holds an unrun template and no other result', async () => {
  const template = JSON.parse(readFileSync(`${FOLDER}results-template.json`, 'utf8'));
  assert.deepEqual(template, emptyResults('none'));
  assert.deepEqual(validateResults(template), []);
  assert.deepEqual(readdirSync(FOLDER).filter((f) => /\.(json|csv|html)$/.test(f)), ['results-template.json']);
  assert.equal(await main(['validate'], () => {}), 0);
});

test('#10627 unrun stays unrun: null in the data, the word in the report, never a zero', () => {
  const a = analyse(emptyResults(BUILD));
  assert.deepEqual(a.slots, { run: 0, partial: 0, unrun: 9 });
  assert.equal(a.cases.length, 24);
  for (const c of a.cases) for (const m of [c.A, c.B]) {
    assert.deepEqual([m.run, m.unrun === m.planned, m.planned >= 1], [0, true, true]);
    for (const k of ['decisions', 'supported', 'evidence', 'false_certainty', 'material', 'completion', 'time']) assert.equal(m[k], null, k);
  }
  const report = reportMarkdown(a);
  assert.match(report, /No session has been run/);
  assert.match(report, /\| C01 \| missing \| B \| 0 of 1 \| unrun \| unrun \|/);
  assert.doesNotMatch(report, /\d+ \/ \d+|\bNaN\b|undefined|null/);
  // One slot run: its eight cases count, and the other judgments of the same cases stay unrun.
  const one = analyse(run(1));
  assert.equal(one.cases.reduce((n, c) => n + c.A.run + c.B.run, 0), 8);
  assert.equal(one.cases.reduce((n, c) => n + c.A.unrun + c.B.unrun, 0), 64);
  assert.equal(one.cases.filter((c) => c.A.false_certainty === null && c.B.false_certainty === null).length, 16);
});

test('#10627 an unrun view that carries an answer is refused, and a slot says how far it got', () => {
  assert.match(validateResults(run(1, (r) => { r.slots[1].views[0].decision = 'rely'; })).join(), /P2 view 1: is unrun but carries answers/);
  assert.match(validateResults(run(1, (r) => { r.slots[1].status = 'run'; })).join(), /P2: status must be unrun/);
  const part = run(1, (r) => { const s = r.slots[0]; s.status = 'partial'; s.views[7] = clone(ALLOCATION[0].views[7]); s.views[7].status = 'unrun'; });
  assert.deepEqual(validateResults(part), []);
  assert.deepEqual(analyse(part).slots, { run: 0, partial: 1, unrun: 8 });
});

test('#10627 results refuse identifying fields, free text and anything off the plan, and never echo the value', () => {
  const refused = (change) => { const r = run(1, change), errors = validateResults(r).join('\n'); assert.throws(() => analyse(r), /results_invalid/); return errors; };
  for (const key of ['name', 'email', 'participant', 'date', 'notes', 'ip', 'organisation']) {
    for (const put of [(r) => r, (r) => r.slots[0], (r) => r.slots[0].views[0]]) {
      const errors = refused((r) => { put(r)[key] = 'Someone Real'; });
      assert.match(errors, new RegExp(`unknown field "${key}"`)); assert.doesNotMatch(errors, /Someone Real/);
    }
  }
  for (const key of ['decision', 'recorded_count', 'reliance', 'certainty', 'completion']) assert.match(refused((r) => { r.slots[0].views[0][key] = 'Someone Real'; }), new RegExp(`${key}: not one of the allowed codes`));
  assert.match(refused((r) => { r.slots[0].access = 'Someone Real'; }), /access: not one of the allowed codes/);
  assert.match(refused((r) => { r.slots[0].slot = 'Someone Real'; }), /P1: the slot or its views are missing/);
  assert.match(refused((r) => { r.slots[0].views[0].fields.stage = 'Someone Real'; }), /fields\.stage: not one/);
  assert.match(refused((r) => { r.slots[0].views[0].fields.note = 'x'; }), /must be the four criteria/);
  assert.match(refused((r) => { r.build = 'Someone Real'; }), /build must be/);
  assert.match(refused((r) => { r.build = 'none'; }), /must name the build/);
  assert.match(refused((r) => { r.slots[0].views[0].elapsed_ms = '2026-12-22'; }), /elapsed_ms: must be whole milliseconds/);
  assert.match(refused((r) => { r.slots[0].views[0].interrupted = 'Someone Real'; }), /interrupted: must be true or false/);
  assert.match(refused((r) => { r.slots[0].views[0].case = 'C10'; }), /is not the allocated C05 in A/);
  assert.match(refused((r) => { r.slots[0].views[0].fields_opened = false; }), /does not match variant A/);
  assert.match(refused((r) => { firstB(r, 0).evidence_opened = ['Someone Real']; }), /does not match variant B/);
});

/* ---------- scoring ---------- */
const answer = (id, over = {}) => ({ ...RIGHT({ case: id, variant: 'B' }), ...over });
test('#10627 false certainty: a sure claim beyond the evidence; a guess is not, and a gap is unscored', () => {
  const fc = (id, over) => scoreView(answer(id, over)).false_certainty;
  for (const c of CASES) assert.deepEqual([fc(c.id), scoreView(answer(c.id)).material, scoreView(answer(c.id)).supported], [false, null, true], c.id);
  assert.equal(fc('C01', { recorded_count: 2 }), true, 'more criteria than were recorded');
  assert.equal(fc('C01', { recorded_count: 0 }), false, 'fewer is an error, not false certainty');
  assert.equal(fc('C05', { fields: { ...answer('C05').fields, ticket: 'match' } }), true, 'an unset field read as a match');
  assert.equal(fc('C09', { fields: { ...answer('C09').fields, ticket: 'match' }, certainty: 'fairly_sure' }), true, 'a mismatch read as a match');
  assert.equal(fc('C13', { reliance: 'nothing' }), true, 'a dispute missed');
  assert.equal(fc('C17', { reliance: 'nothing' }), true, 'an old record missed');
  assert.equal(fc('C17', { reliance: 'cant_tell' }), false, 'saying so is honest');
  assert.equal(fc('C01', { recorded_count: 4, certainty: 'guessing' }), false);
  assert.equal(fc('C01', { recorded_count: 4, certainty: null }), null);
  assert.equal(fc('C01', { recorded_count: null }), null);
  assert.equal(fc('C01', { recorded_count: 4, reliance: null }), true, 'a sure overclaim stands whatever else is blank');
  assert.deepEqual(scoreView(answer('C13', { fields: { ...FOUR, stage: null, ticket: 'cant_tell' } })).fields, { right: 2, wrong: 0, cant_tell: 1, unanswered: 0 }, 'the disputed field is not marked right or wrong');
});

test('#10627 material misunderstandings: fewer than four read as four, or false certainty acted on', () => {
  const m = (id, over) => scoreView(answer(id, over)).material;
  assert.equal(m('C01', { recorded_count: 4 }), 'M1');
  assert.equal(m('C01', { fields: FOUR }), 'M1');
  assert.equal(m('C09', { fields: FOUR }), 'M1', 'a mismatch among the four');
  assert.equal(m('C01', { recorded_count: 4, certainty: 'guessing' }), null);
  assert.equal(m('C05', { fields: { ...FOUR, ticket: 'cant_tell' }, recorded_count: 3, decision: 'rely' }), null, 'an unsupported decision alone is not a misunderstanding');
  assert.equal(m('C01', { recorded_count: 2, decision: 'rely' }), 'M2');
  assert.equal(m('C01', { recorded_count: 2, decision: 'check' }), null);
  assert.equal(m('C13', { reliance: 'nothing', decision: 'rely' }), 'M2');
  assert.deepEqual([supportedDecisions(VIEW_OF.get('C21')), supportedDecisions(VIEW_OF.get('C09')), supportedDecisions(VIEW_OF.get('C01')), supportedDecisions(VIEW_OF.get('C13'))], [['rely', 'check'], ['check', 'pass'], ['check'], ['check']]);
});

test('#10627 the stopping rule: two people with M1 in variant B, or three with any; A never stops it', () => {
  const m1 = (v) => { v.recorded_count = 4; v.fields = { ...FOUR }; }, few = (v) => v.recorded < 4, relies = (v) => v.study;
  const m2 = (v) => { v.reliance = 'nothing'; v.decision = 'rely'; };
  assert.deepEqual(evaluateStopping(emptyResults(BUILD)), { stop: false, rule: null, after: null });
  assert.equal(evaluateStopping(run(9)).stop, false);
  assert.equal(evaluateStopping(run(9, (r) => m1(firstB(r, 0, few)))).stop, false, 'one person');
  assert.equal(evaluateStopping(run(9, (r) => r.slots[1].views.filter((v) => v.variant === 'B').forEach((v) => { if (few(VIEW_OF.get(v.case))) m1(v); }))).stop, false, 'one person twice is one person');
  assert.deepEqual(evaluateStopping(run(9, (r) => { m1(firstB(r, 0, few)); m1(firstB(r, 3, few)); })), { stop: true, rule: 'M1', after: 4 });
  assert.equal(evaluateStopping(run(9, (r) => { m2(firstB(r, 0, relies)); m2(firstB(r, 1, relies)); })).stop, false);
  assert.deepEqual(evaluateStopping(run(9, (r) => { m2(firstB(r, 0, relies)); m2(firstB(r, 1, relies)); m2(firstB(r, 2, relies)); })), { stop: true, rule: 'any', after: 3 });
  const onlyA = run(9, (r) => r.slots.forEach((s) => s.views.forEach((v) => { if (v.variant === 'A' && few(VIEW_OF.get(v.case))) m1(v); })));
  assert.equal(evaluateStopping(onlyA).stop, false);
  assert.ok(analyse(onlyA).variants.A.all.material.M1 > 0 && analyse(onlyA).variants.B.all.material.M1 === 0, 'A is still counted');
  const late = analyse(run(9, (r) => { m1(firstB(r, 0, few)); m1(firstB(r, 3, few)); }));
  assert.equal(late.run_after_stop, 40);
  assert.equal(late.variants.A.all.run + late.variants.B.all.run, 32, 'views run after the stop are left out');
  assert.match(reportMarkdown(late), /\*\*Stopped\*\* after 4 slots[^\n]+40 views run after that are left out/);
});

test('#10627 the report gives the five measures by case, and withholds how one or two people used the page', () => {
  const r = run(9, (x) => { x.slots[8].access = 'screen_reader'; const [a, b] = x.slots[0].views; a.interrupted = true; a.elapsed_ms = 3000000; b.completion = 'not_completed'; });
  const a = analyse(r), c = (id) => a.cases.find((x) => x.case === id);
  assert.equal(a.cases.reduce((n, x) => n + x.A.run + x.B.run, 0), 72);
  for (const x of a.cases) assert.deepEqual([x.A.run + x.B.run, x.A.unrun, x.B.unrun], [3, 0, 0]);
  assert.deepEqual([c('C05').A.time, c('C09').A.completion.not_completed], [c('C05').A.run > 1 ? { median_ms: 60000, of: c('C05').A.run - 1, left_out: 1 } : null, 1]);
  assert.equal(c('C01').A.evidence.opened, null, 'A offers nothing to open, which is not "opened nothing"');
  assert.deepEqual(a.access, [{ access: 'keyboard', slots: 8, completion: { unaided: 63, assisted: 0, not_completed: 1, none: 0 } }, { access: 'screen_reader', slots: 1, completion: null }]);
  const report = reportMarkdown(a);
  assert.match(report, /screen reader: withheld, fewer than three people/);
  assert.doesNotMatch(report, /\bP[1-9]\b/, 'no slot is named');
});

/* ---------- the command and the page ---------- */
test('#10627 a run slot inside a checkout, on another build, or in two files is refused', async () => {
  assert.equal(insideCheckout(FOLDER), true);
  assert.throws(() => mergeResults([run(1)], 'b'.repeat(12)), /never pool two builds/);
  assert.throws(() => mergeResults([run(1), run(1)], BUILD), /P1 is run in two files/);
  const second = run(2, (r) => { r.slots[0] = emptyResults(BUILD).slots[0]; });
  assert.deepEqual(mergeResults([run(1), second], BUILD).slots.map((s) => s.status), ['run', 'run', ...Array(7).fill('unrun')]);
  const inside = join(FOLDER, 'refused-10627.tmp'), outside = mkdtempSync(join(tmpdir(), 'study-10627-')), { build } = await buildStudy();
  const result = JSON.stringify({ ...run(1), build });
  try {
    writeFileSync(inside, result); writeFileSync(join(outside, 'p1.json'), result);
    await assert.rejects(main(['score', '--results', inside], () => {}), /never go in the repository/);
    let out = '';
    assert.equal(await main(['score', '--results', join(outside, 'p1.json')], (s) => { out += s; }), 0);
    assert.match(out, /1 run, 0 partly run, 8 unrun/);
    assert.equal(await main(['build', '--out', join(FOLDER, 'out')], (s) => { out = s; }), 1);
    assert.match(out, /outside the repository/);
  } finally { rmSync(inside, { force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('#10627 the page is one file that can reach nothing, and nothing the product ships imports it', async () => {
  const { html, build } = await buildStudy();
  assert.match(build, /^[0-9a-f]{12}$/);
  assert.ok(html.includes(`data-build="${build}"`) && !html.includes('@@BUILD@@'));
  assert.match(html, /default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'/);
  const own = readFileSync(`${FOLDER}prototype.mjs`, 'utf8');
  assert.doesNotMatch(own, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(own, /<textarea|type="(text|email|search|tel)"|contenteditable/, 'there is nowhere to type');
  assert.doesNotMatch(own, /\[\s*location\b/, 'the address never picks a function by name');
  const found = [], walk = (dir) => { for (const f of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, f.name); if (f.isDirectory()) { if (f.name !== 'node_modules') walk(p); } else if (/\.(jsx?|tsx?|mjs)$/.test(f.name) && readFileSync(p, 'utf8').includes('thesis-coverage-10627')) found.push(p); } };
  for (const dir of ['../src', '../../frontend/src']) walk(fileURLToPath(new URL(dir, import.meta.url)));
  assert.deepEqual(found, []);
});
