/**
 * D779 (#2104), part 1 — the investor's options fill, draft and place through
 * the run path, and nothing is written without the member's Accept or Save.
 *
 * The part is every row of `lib/railOptions/investor.js` (D772, #2098): 13
 * options since D1243 retired Pipeline's notes and D1260 retired Screening's
 * memo, at most 30 per part. Each handler has its own rule (D720 §9):
 *
 *   draft   The band drafts on the member's press, from a stubbed run, and the
 *           draft is all that is written. Accept is the only further write, and
 *           it waits while the run is checked (D770).
 *   form    The answer fills the open panel. It is stored unsaved, and only the
 *           member's Save marks it saved.
 *   upload  The member's own document is added and indexed. That is saving, so
 *           nothing is placed: the upload writes the library's own row and
 *           queues its embedding, and no other record.
 *
 * Runs are stubbed at `api.research`; nothing reaches the Worker. The Worker's
 * half (what each route writes) is read from its source.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/rail_options_run_d779.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeOnly } from './_codeOnly.mjs';
import { INVESTOR_RAIL_OPTIONS } from '../src/lib/railOptions/investor.js';
import { assertDraftBandRun } from './_zone_draft_run.mjs';

const read = (f) => readFileSync(f, 'utf8');
const spa = (f) => codeOnly(read(`frontend/src/${f}`));
const worker = codeOnly(read('cloudflare-worker/src/routes/research.ts'));

/** One Worker handler's body, from its registration to the next one. */
function handler(method, path) {
  const at = worker.indexOf(`research.${method}('${path}'`);
  assert.ok(at >= 0, `research.${method}('${path}') is gone`);
  const next = worker.slice(at + 1).search(/\nresearch\.(get|post|patch|put|delete)\(/);
  return worker.slice(at, next < 0 ? undefined : at + 1 + next);
}

/** Every table a handler writes. */
const writes = (body) => [...body.matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+)/g)].map((m) => m[1]);

// The part's rows, by key, so a row added to the inventory is a decision for a later part.
// D1243 (#3256) retired 'Investor · Deals · Pipeline|draft:stale-deal-notes' with the Pipeline zone.
// D1260 (#3283) retired 'Investor · Deals · Screening|draft:screening-memo' with the Lab scorer it cited.
const PART_1 = [
  'Investor · Deals · Commit|draft:ic-memo',
  'Investor · Deals · Closing|draft:closing-cover-note',
  'Investor · Deals · Closing|closing:paper-summary', // D6866 part 4 (#6866)
  'Investor · Deals · Closing|closing:owner-due',
  'Investor · Deals · Closing|closing:condition-note',
  'Investor · Portfolio|draft:portfolio-read', // D6212 (#6212)
  'Investor · Portfolio · Performance|draft:performance-note', // D6212 (#6212)
  'Investor · Portfolio|draft:statement-cover-note', // D6888 (#6888)
  'Investor · Portfolio · Positions|draft:multiple-narrative',
  'Investor · Portfolio · Updates|draft:updates-read',
  'Investor · Portfolio · Value-add|draft:support-summary',
  'Investor · Fund · Capital calls|draft:lp-reminder',
  'Investor · Fund · LPs|draft:lp-summary', // D6242 (#6242)
  'Investor · Fund|draft:quarterly-letter', // D6242 (#6242)
  'Investor · Research|ask:evidence',
  'Investor · Research · Ask|ask:question',
  'Investor · Research · Ask|draft:session-brief',
  'Investor · Research · Diligence|draft:thin-evidence',
  'Investor · Research · Library|upload:document',
  'Investor · Research · Library|reindex:document',
  'Investor · Research · Library|draft:index-gaps',
];

test('part 1 is every investor option, at most 30, each with a handler this file checks', () => {
  assert.ok(PART_1.length <= 30);
  assert.deepEqual(INVESTOR_RAIL_OPTIONS.map((o) => `${o.page}|${o.key}`), PART_1);
  for (const o of INVESTOR_RAIL_OPTIONS) {
    assert.ok(['draft', 'form', 'upload'].includes(o.handler), `${o.key}: no rule for handler ${o.handler}`);
  }
});

// ------------------------------------------------------------------ drafts

const DRAFTS = INVESTOR_RAIL_OPTIONS.filter((o) => o.handler === 'draft').map((o) => ({
  ...o, surface: /^surface="([^"]+)"$/.exec(o.source.match)?.[1],
}));

test('each draft option is a zone draft band whose Accept writes no other record', () => {
  assert.equal(DRAFTS.length, 17); // D6866 part 4 added the closing workspace's three cards.
  // Before them, 14: // D1243 retired Pipeline's notes and D1260 retired Screening's memo; D6212 added the Overview's and Performance's notes; D6888 the statement's cover note; D6242 the LP summary and the quarterly letter
  const accept = handler('patch', '/drafts/:uid');
  // Accept stamps the draft. A surface may name an `accept` hook that writes a
  // record first; none of the investor's does.
  assert.deepEqual([...new Set(writes(accept))], ['research_zone_drafts']);
  const surfaces = worker.slice(worker.indexOf('const DRAFT_SURFACES'), worker.indexOf('\n};', worker.indexOf('const DRAFT_SURFACES')));
  // D6866 part 4: the closing cards are not zone drafts. Their runs, and what keeping one writes, are
  // `closing_rail_run.ts`'s (D5918), pinned by `closing_rail_drafts_5918.test.ts`; no zone surface may shadow one.
  const closing = DRAFTS.filter((o) => o.key.startsWith('closing:'));
  assert.deepEqual(closing.map((o) => o.surface), ['closing/paper-summary', 'closing/owner-due', 'closing/condition-note']);
  for (const o of closing) assert.ok(!surfaces.includes(`'${o.surface}'`), `${o.key}: a zone draft shadows the closing run`);
  for (const o of DRAFTS.filter((d) => !closing.includes(d))) {
    assert.ok(o.surface, `${o.key}: its source is not a band`);
    const at = surfaces.indexOf(`'${o.surface}': {`);
    assert.ok(at >= 0, `${o.key}: the Worker drafts no surface ${o.surface}`);
    const entry = surfaces.slice(at, surfaces.indexOf("\n  '", at + 1));
    assert.doesNotMatch(entry, /\n\s+accept:/, `${o.key}: ${o.surface}'s Accept writes a record`);
  }
  // The run itself writes the draft and nothing else.
  // D9805: a Client prep run also records, beside its draft, the brief notes it read (research_zone_draft_notes,
  // in the same batch); that snapshot is part of the draft, not a record of its own. Accept still writes only the draft.
  assert.deepEqual([...new Set(writes(handler('post', '/drafts')))], ['research_zone_drafts', 'research_zone_draft_notes']);
});

// D6888: the statement's cover note is a card that keeps nothing (no Accept, no stored row); its run is
// `statement_cover_note_6888.test.mjs`'s to test. Every other draft option is a band.
// D6866 part 4: the closing workspace's three cards are `deals_closing_drafts_6866.test.mjs`'s to test.
const CARDS = new Set(['draft:statement-cover-note', 'closing:paper-summary', 'closing:owner-due', 'closing:condition-note']);

for (const o of DRAFTS.filter((d) => !CARDS.has(d.key))) {
  test(`${o.key} (${o.page}) drafts from a stubbed run, and only Accept writes again`, () =>
    assertDraftBandRun({ surface: o.surface, label: o.label, key: o.key, role: 'investor' }));
}

// ------------------------------------------------------------------ forms

test('each form option asks on the press, and its answer is stored unsaved until Save', () => {
  const forms = INVESTOR_RAIL_OPTIONS.filter((o) => o.handler === 'form');
  assert.deepEqual(forms.map((o) => o.key), ['ask:evidence', 'ask:question']);
  for (const o of forms) assert.equal(o.source.match, 'api.research.ask(');

  // The desk: one call, in the submit handler, and no save of any kind.
  const desk = spa('pages/investor/InvestorResearchWorkspace.jsx');
  assert.equal(desk.split('api.research.ask(').length - 1, 1);
  assert.match(desk, /const runAsk = useCallback\(async \(\) => \{[\s\S]*?setAsked\(await api\.research\.ask\(q\)\);/);
  assert.doesNotMatch(desk, /askSaveAnswer|askUpdateAnswer/, 'the desk saves an answer');

  // Ask: the answer fills the thread; Save is its own press.
  const ask = spa('pages/research/AskZone.jsx');
  assert.match(ask, /const r = await api\.research\.ask\(q, sessionUid, railPressHeaders\(askOption\?\.key \?\? 'ask:library'\)\);/);
  assert.match(ask, /const toggleSaved = async \(item\) => \{[\s\S]*?api\.research\.askSaveAnswer\(item\.uid, !item\.saved\)/);
  assert.match(ask, /onClick=\{\(\) => toggleSaved\(t\)\}/, 'Save is not a press');

  // The Worker stores the answer as history, unsaved: `saved` defaults to 0 and
  // the INSERT never sets it. Only the member's PATCH does.
  assert.match(read('cloudflare-worker/sql/migrations/221_research_ask_sessions.sql'), /saved\s+INTEGER NOT NULL DEFAULT 0/);
  const record = worker.slice(worker.indexOf('async function recordAnswer'), worker.indexOf('research.post(\'/ask/sessions\''));
  assert.match(record, /INSERT INTO research_ask_answers/);
  assert.doesNotMatch(record.slice(record.indexOf('INSERT INTO research_ask_answers'), record.indexOf('VALUES')), /\bsaved\b/);
  assert.match(handler('patch', '/ask/answers/:uid'), /UPDATE research_ask_answers SET saved = \?/);
  // And the run carries rail context, so the page's switch applies (D765).
  assert.match(handler('post', '/ask'), /rail: railFor\(c, \{ page: ASK_PAGE, option: ASK_OPTION \}, `research_ask_session:\$\{session\.uid\}`\)/); // D778 part 11: the inventory's page and option (`founder_research_ask_d778.test.ts`).
});

// ------------------------------------------------------------------ uploads

test('each upload option adds the member’s own document and places nothing', () => {
  const uploads = INVESTOR_RAIL_OPTIONS.filter((o) => o.handler === 'upload');
  assert.deepEqual(uploads.map((o) => o.key), ['upload:document', 'reindex:document']);
  const library = spa('pages/research/LibraryZone.jsx');
  for (const o of uploads) assert.ok(library.includes(o.source.match), `${o.key}: ${o.source.match} is gone`);
  // The two routes write the library's own row and queue its embedding. No
  // proposal, no placement, no other table.
  for (const [method, path] of [['post', '/documents'], ['post', '/documents/:uid/reindex']]) {
    const body = handler(method, path);
    assert.deepEqual([...new Set(writes(body))], ['research_documents'], `${path} writes beyond the library`);
    assert.match(body, /Jobs\.enqueue\(c\.env, 'embed_entity', \{ type: 'research_doc', id/);
    assert.doesNotMatch(body, /ai_rail_proposals|validate_proposals|fill_provenance/);
  }
});
