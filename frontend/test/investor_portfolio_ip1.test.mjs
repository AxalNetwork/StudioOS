/**
 * Portfolio · Positions — canvas **IP1**, `/portfolio/positions`.
 *
 * WHAT THIS FILE GUARDS. Unlike the four Deals zones, IP1 already drew most of
 * its artboard: the four-up strip and all seven instrument columns were there
 * and correct. What was wrong was a claim, and the claim was on the screen.
 *
 * THE FINDING. `investorZoneActions` marked `Mark history` unbuilt because
 * "only the current mark is stored; there is no history to open", and the page
 * carried a card repeating it — "History remains read-only on this collection".
 * Both were false, and the second more so than the first:
 *
 *   `portfolio_marks` is a HISTORY table. One row per marking event, each with
 *   the `as_of_date` it speaks for, the `event` behind it, the `basis` it was
 *   arrived at on and free-text `source` provenance.
 *
 *   `GET /positions/:projectUid` was ALREADY RETURNING that history, to the
 *   same `canViewLpData` readers who were looking at the disabled button.
 *
 * So the store existed AND the read existed AND the reader was entitled. The
 * only thing missing was the control. That is why the assertions below check
 * the SCHEMA and the EXISTING ROUTE rather than matching the new sentence — a
 * sentence can be rewritten without any of those three facts changing.
 *
 * THE BASIS COLUMN IS WHY THE HISTORY MATTERS, and it is the one thing here
 * that a well-meaning simplification would drop. `basis` is
 * `round_price | secondary | gp_estimate | write_down | cost`, and the schema's
 * own comment says why: "a round-priced mark and a GP estimate must never look
 * alike to an LP". A NULL basis therefore renders as unrecorded, never as the
 * column's default.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { codeOnly } from './_codeOnly.mjs';
import { MarkHistory } from '../src/pages/investor/InvestorPortfolioPositions.jsx';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const PAGE = read('frontend/src/pages/investor/InvestorPortfolioPositions.jsx');
const P = codeOnly(PAGE);
const POSITIONS = read('cloudflare-worker/src/routes/positions.ts');
const RESEARCH = read('cloudflare-worker/src/routes/research.ts');
const BASELINE = read('cloudflare-worker/sql/schema_baseline.sql');
const ACTIONS = read('frontend/src/workspaces/investorZoneActions.js');
const API = read('frontend/src/lib/api.js');
const V2 = read('design/incoming/Portfolio v2 Page.dc.html');
const MODEL = codeOnly(read('frontend/src/pages/portfolio/portfolioModel.js'));

/**
 * The page with its JSX comments removed — what a reader actually sees.
 *
 * `codeOnly` strips `//` and block comments but not `{/* … *​/}`, and the
 * replacement card deliberately QUOTES the claim it replaced so the next reader
 * knows what was wrong. A raw-text search reads that quote as the defect
 * returning: the same trap ID1 hit with a fixture figure in a docblock, ID3 hit
 * twice, and ID4 hit on its own limits block.
 */
function rendered() {
  return P.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

/** The `MarkHistory` component body alone, bounded by the next declaration. */
function panel() {
  const a = P.indexOf('function MarkHistory(');
  assert.ok(a > 0, 'the mark-history panel is gone');
  const b = P.indexOf('\nfunction ', a + 20);
  return P.slice(a, b > a ? b : P.length);
}

test('portfolio_marks is a history table, which is the premise of everything below', () => {
  // THE SCHEMA FIRST. If the store ever collapses to one row per project, the
  // old reason becomes true again and these guards should fail loudly rather
  // than keep asserting a control over nothing.
  const a = BASELINE.indexOf('CREATE TABLE portfolio_marks');
  assert.ok(a > 0, 'portfolio_marks is gone');
  const ddl = BASELINE.slice(a, BASELINE.indexOf(');', a));
  for (const col of ['as_of_date', 'fmv', 'event', 'basis', 'source']) {
    assert.match(ddl, new RegExp(`\\b${col}\\b`), `portfolio_marks lost ${col}`);
  }
  // No UNIQUE on project_id — that is what makes it a history rather than a
  // current-value row, and it is the exact fact the old reason denied.
  assert.doesNotMatch(ddl, /UNIQUE\s*\(\s*project_id\s*\)/,
    'portfolio_marks now holds one row per project, so the old reason would be true');
  // And the five values the basis column accepts, from its own comment.
  for (const basis of ['round_price', 'secondary', 'gp_estimate', 'write_down', 'cost']) {
    assert.ok(ddl.includes(basis), `the basis vocabulary lost ${basis}`);
  }
});

/**
 * D4636 part 4: `positionScope` is the licence gate of the position reads.
 * `canViewLpData` readers are scoped as before; a caller without it reads no
 * held rows (the held read is null, every row, for a non-investor) and is
 * refused unless they run a fund.
 */
function assertScopeGate() {
  const at = POSITIONS.indexOf('async function positionScope(');
  assert.ok(at >= 0, 'positionScope is gone');
  const body = POSITIONS.slice(at, POSITIONS.indexOf('\n}\n', at));
  assert.match(body, /const licensed = canViewLpData\(user\);/, 'positionScope no longer asks for the licence');
  assert.match(body, /const held = licensed \? await investorHeldProjectIds\([^)]*\)[^:]*: \[\];/,
    'a caller without the licence could read the held scope, which is every row for them');
  assert.match(body, /if \(!licensed && funds\.length === 0\) return null;/,
    'a caller with neither the licence nor a fund is no longer refused');
}

test('the history was already served to this reader before the button existed', () => {
  // The second half of the finding, and the more damning one: no new access is
  // granted here. `GET /positions/:projectUid` returns the same rows under the
  // same gate, and did so while the control said there was nothing to open.
  const at = POSITIONS.indexOf("r.get('/:projectUid'");
  assert.ok(at > 0, 'the per-project read is gone');
  const handler = POSITIONS.slice(at, POSITIONS.indexOf('\nr.', at + 20));
  // D4636 part 4: the gate is `positionScope`, which admits `canViewLpData`
  // readers and a GP of record for their own funds, and is null (403) for anyone else.
  assert.match(handler, /const scope = await positionScope\(c, user\);\s*if \(!scope\) return c\.json\(\{ detail: 'Forbidden' \}, 403\);/,
    'the per-project read changed its gate');
  assert.ok(handler.indexOf('if (!scope)') < handler.indexOf('FROM projects'),
    'the per-project read looks the company up before its gate');
  assertScopeGate();
  assert.match(handler, /FROM portfolio_marks\s+WHERE project_id = \?/,
    'the per-project read no longer returns the mark history');
  // D10457: the money is read from the integer columns and returned as `fmv` and `post_money`.
  assert.match(handler, /as_of_date, fmv_minor, post_money_minor, currency, event, basis, source, note/,
    'the per-project read stopped returning the columns this panel shows');
});

test('the ops row opens it instead of denying it, and the follow-on reason is corrected', () => {
  const at = ACTIONS.indexOf("'portfolio/positions': [");
  assert.ok(at >= 0, 'the positions ops row is gone');
  const row = ACTIONS.slice(at, ACTIONS.indexOf('],', at));
  assert.match(row, /\{ label: 'Mark history', kind: 'handler', handler: 'markHistory' \}/,
    'Mark history is not a page-supplied control');
  const reasons = [...row.matchAll(/unbuilt: '([^']*)'/g)].map((m) => m[1]);
  for (const reason of reasons) {
    assert.doesNotMatch(reason, /only the current mark is stored/, 'the false reason is back');
    assert.doesNotMatch(reason, /follow-ons are recorded on the deal/,
      'the follow-on reason with the modelling backwards is back');
    assert.doesNotMatch(reason, /(^|\s)\/[a-z]/, `an unbuilt reason carries an unchecked path: "${reason}"`);
  }
  // A follow-on IS a ledger row; what stops the button is the write's gate.
  assert.match(BASELINE, /CREATE TABLE portfolio_positions[\s\S]{0,400}round_name/,
    'portfolio_positions lost round_name, which the corrected reason rests on');
  const create = POSITIONS.slice(POSITIONS.indexOf("r.post('/', async"), POSITIONS.indexOf("r.put('/:uid'"));
  assert.match(create, /requireAdmin\(c\)/, 'creating a position is no longer admin-only');
  assert.match(create, /INSERT INTO portfolio_positions/);
  // D6205 (#6205): the button that could never be enabled is gone; the
  // investor's act is a request from the mark-history Sheet.
  assert.doesNotMatch(row, /label: 'Add follow-on'/, 'Add follow-on is back on the investor’s book');
});

test('the page supplies the handler in the shape the builder reads', () => {
  // `makeZoneActions` reads `handlers[item.handler]` and DROPS an op whose
  // onClick is not callable — so a handler passed at the top level would remove
  // the control silently, which is the failure this whole change is about.
  assert.match(P, /handlers: \{ markHistory \}/,
    'the handler is not passed under `handlers`, so the builder drops the op');
  assert.match(P, /const markHistory = useCallback\(/);
  assert.match(API, /positionsMarkHistory: \(\) => request\('\/positions\/marks'\)/);
  // Registered ahead of the parameter, or `marks` is read as a project uid.
  assert.ok(POSITIONS.indexOf("r.get('/marks'") < POSITIONS.indexOf("r.get('/:projectUid'"),
    'the marks route is registered after /:projectUid, so it is unreachable');
});

/* ────────────────────────────────────────────────────────────────────────────
 * THE PANEL, RUN RATHER THAN READ.
 *
 * Everything above this line asserts the WIRING — that a method exists on both
 * sides, that a route is reachable, that a handler is passed in the shape the
 * builder reads. That is what `frontend/test/README.md` says these files are
 * for, and it is the right tool for those facts.
 *
 * It is the wrong tool for what the panel puts on screen. A source scan cannot
 * tell a rendered row from a string that merely appears in the file, and
 * `DECISIONS.md` records the limit exactly: a source-text assertion cannot see
 * dead code, because `if (false && …)` still contains the text. So the four
 * states `MarkHistory` can be in are rendered and read back as markup.
 *
 * The page itself cannot be rendered to reach them — it loads in a `useEffect`
 * and `renderToStaticMarkup` never runs one, so a top-level render emits the
 * skeleton and stops. The component is pure and prop-driven, which is why it
 * is exported and driven directly; this is the shape `signals_honesty` and
 * `inline_project_pickers_retired` already use.
 *
 * TWO OF THESE OVERLAP WITH SOURCE ASSERTIONS FURTHER DOWN, deliberately. The
 * empty-vs-unreadable pair and the unrecorded basis are asserted there against
 * the file and here against the output, and only the second kind fails if the
 * branch stops running while its text stays put. Neither replaces the other:
 * the source assertions still catch a sentence being reworded.
 * ──────────────────────────────────────────────────────────────────────────── */

const renderPanel = (state) => renderToStaticMarkup(
  React.createElement(MarkHistory, { state, onClose() {} }),
);

const MARK = {
  uid: 'mk-1', project_id: 9, project_name: 'Northwind', as_of_date: '2026-03-31',
  fmv: 4200000, post_money: null, event: 'Series A', basis: 'round_price', source: 'Priced round',
};

test('a closed panel renders nothing at all, not an empty shell', () => {
  // `null` is the closed state — the toggle sets it back to null on close so a
  // reopen re-reads. An empty <section> would leave a heading and a Close
  // button on screen with no panel under them.
  assert.equal(renderPanel(null), '', 'the closed panel still emitted markup');
});

test('the four panel states each render their own thing, and only their own', () => {
  const loading = renderPanel({ loading: true });
  assert.match(loading, /aria-busy="true"/, 'the loading state does not announce itself');
  assert.doesNotMatch(loading, /ip1-mark-history-error/, 'a loading panel renders the error state');
  assert.doesNotMatch(loading, /<table/, 'a loading panel renders a table');

  // AN UNREADABLE HISTORY SAYS WHAT IT IS NOT. The whole point of the panel is
  // the basis column; a failed read that looked like an empty book would tell
  // an LP the opposite of the truth.
  const failed = renderPanel({ error: true });
  assert.match(failed, /ip1-mark-history-error/, 'the error state is gone');
  assert.match(failed, /not a claim that the book has no marks/,
    'an unreadable history no longer says it is not an empty one');
  assert.doesNotMatch(failed, /<table/, 'an unreadable history rendered a table');

  // READABLE AND EMPTY is a different fact, and renders as its own sentence.
  const empty = renderPanel({ items: [], basis: {} });
  assert.match(empty, /No marking event is recorded/, 'the empty state lost its sentence');
  assert.doesNotMatch(empty, /<tbody>\s*<tr/, 'an empty history rendered a row');
  assert.doesNotMatch(empty, /ip1-mark-history-error/, 'an empty history renders as unreadable');

  // And a row is a row.
  const one = renderPanel({ items: [MARK], basis: { round_price: 1 } });
  assert.match(one, /row-ip1-mark-mk-1/, 'a mark did not render its row');
  assert.match(one, /Northwind/, 'the row lost the company it is about');
  assert.doesNotMatch(one, /No marking event is recorded/,
    'a panel with a row also rendered the empty state');
});

test('a mark with no basis renders as unrecorded, never as the column default', () => {
  // The schema's own reason: "a round-priced mark and a GP estimate must never
  // look alike to an LP". A NULL basis predates the column's default, so
  // showing `cost` — or anything at all — would invent the provenance. This is
  // the assertion the source scan could not make: `title(m.basis)` and
  // `'Not recorded'` both appear in the file whichever branch runs.
  const html = renderPanel({ items: [{ ...MARK, basis: null }], basis: { unrecorded: 1 } });
  assert.match(html, /Not recorded/, 'a basis-less mark did not render as unrecorded');
  for (const invented of ['Round Price', 'Gp Estimate', 'Cost', 'Secondary', 'Write Down']) {
    assert.ok(!html.includes(`<td>${invented}</td>`),
      `a mark with no basis was rendered as ${invented}`);
  }
});

test('an empty accessible set reads as empty, never as every row', () => {
  // The CSV predicate treats NULL as "all rows", so `[]` MUST short-circuit.
  // Getting this wrong is a cross-tenant leak that looks like a working page.
  const at = POSITIONS.indexOf("r.get('/marks'");
  const handler = POSITIONS.slice(at, POSITIONS.indexOf('\nr.', at + 20));
  assert.match(handler, /const scope = await positionScope\(c, user\);\s*if \(!scope\) return c\.json\(\{ detail: 'Forbidden' \}, 403\);/,
    'the marks route lost its gate');
  assertScopeGate();
  // D1057: positions read the held scope (the relationship scope narrowed to confirmed commitments).
  // D4636 part 3: the handler reads it through `positionScope`, which adds the
  // companies the caller reaches only as GP of record.
  assert.match(handler, /positionScope\(c, user\)/, 'the marks route is not scoped');
  const scopeAt = POSITIONS.indexOf('async function positionScope(');
  assert.ok(scopeAt >= 0, 'positionScope is gone');
  assert.match(POSITIONS.slice(scopeAt, POSITIONS.indexOf('\n}\n', scopeAt)), /investorHeldProjectIds\(/,
    'positionScope no longer reads the held scope');
  assert.match(handler, /scope\.held != null && scope\.held\.length === 0 && scope\.gpOnly\.length === 0/,
    'an empty accessible set is not short-circuited, so it would read as unscoped');
  const guardAt = handler.indexOf('scope.held.length === 0');
  assert.ok(guardAt > 0 && guardAt < handler.indexOf('FROM portfolio_marks'),
    'the empty-set guard runs after the query rather than before it');
  // Same short-circuit in the AI gather, for the same reason.
  const sAt = RESEARCH.indexOf("'portfolio/positions': {");
  assert.ok(sAt >= 0, 'the surface is not allow-listed, so the band 400s');
  const surface = RESEARCH.slice(sAt, RESEARCH.indexOf('\n  },', sAt));
  assert.match(surface, /if \(ids != null && ids\.length === 0\) return \[\];/,
    'the gather would read every firm’s marks for a caller with no accessible book');
  // AND IT REFUSES AN UNPRIVILEGED CALLER BEFORE IT READS. The short-circuit
  // above only handles an empty book; without this, any signed-in role reaches
  // the marks of whatever `investorProjectIds` resolves for them.
  assert.match(surface, /role !== 'admin' && !\(await heldLicences\(c\.env\.DB, \{ id: userId, role \}\)\)\.some\(licence => licence === 'partner' \|\| licence === 'investor'\)/,
    'the gather no longer refuses an unprivileged caller');
  const gate = surface.indexOf("role !== 'admin'");
  assert.ok(gate > 0 && gate < surface.indexOf('investorProjectIds'),
    'the role check runs after the scope is resolved rather than before it');
  assert.doesNotMatch(surface, /role:\s*'(admin|partner|investor)'/,
    'the gather hard-codes a role, which widens the scope past the caller');
});

test('a mark with no basis is unrecorded, never the column’s default', () => {
  const at = POSITIONS.indexOf("r.get('/marks'");
  const handler = POSITIONS.slice(at, POSITIONS.indexOf('\nr.', at + 20));
  assert.match(handler, /basis: m\.basis \?\? null,/, 'the route defaults an absent basis');
  assert.ok(!/basis:\s*m\.basis\s*\|\|\s*'gp_estimate'/.test(handler),
    'an absent basis is reported as a GP estimate, which invents the provenance');
  // D4817 part 2 (#5311, PF-02): one basis vocabulary (audit F-24), and the
  // model's word for a missing basis is null, so the call site's fallback runs.
  assert.match(P, /basisLabel\(m\.basis\) \|\| NOT_RECORDED/,
    'the panel renders an absent basis as something other than unrecorded');
  assert.match(MODEL, /if \(basis == null \|\| String\(basis\)\.trim\(\) === ''\) return null;/,
    'basisLabel invents a word for a missing basis');
  // And the AI instruction refuses the same substitution.
  const surface = RESEARCH.slice(RESEARCH.indexOf("'portfolio/positions': {"),
    RESEARCH.indexOf('\n  },', RESEARCH.indexOf("'portfolio/positions': {")));
  assert.match(surface, /basis is UNRECORDED has no stated provenance/);
});

test('the panel tells an empty history apart from an unreadable one', () => {
  // On a valuation page these are different facts, and a single empty table
  // reports the second as the first.
  const body = panel();
  assert.match(body, /data-testid="ip1-mark-history-error"/, 'an unreadable history has no distinct state');
  assert.match(body, /not a claim that the book has no marks/);
  assert.match(body, /No marking event is recorded against an accessible position\. The book carries positions at cost until one is\./,
    'the panel’s empty state no longer explains what an empty history means');
  assert.match(body, /state\.loading/, 'the panel has no in-flight state');
  // Closing resets to null so a reopen re-reads rather than showing a stale book.
  assert.match(P, /if \(current !== null\) return null;/);
});

test('the false card is gone and the eyebrow with it', () => {
  // The card asserted the opposite of the store. Its replacement says the true
  // narrower thing — the WRITES are elsewhere — rather than denying the read.
  const shown = rendered();
  assert.ok(!shown.includes('History remains read-only on this collection'),
    'the card asserting there is no history is back');
  assert.ok(!/IP1 does not export positions, write marks/.test(shown),
    'the card refusing the AI narrative is back, and the band is mounted');
  // And the band it refused is actually mounted.
  assert.match(shown, /surface="portfolio\/positions"/, 'the artboard’s AI band is not on the page');
  // #5365 (F-09) rewords the card for an investor: the writes go through the governed workflow, with their source kept.
  assert.match(P, /Every valuation and ownership change keeps its source\./);
  // Task #150 asks for the eyebrow to go, as #95 already did for founder.
  assert.ok(!P.includes('i4-eyebrow'), 'the Portfolio / Positions eyebrow is back');
  // D4817 part 2 (#5311, PF-02): the heading and local navigation are the Portfolio frame's.
  assert.match(P, /<PortfolioFrame\s+tab="positions"/, 'the heading went with the eyebrow');
});

test('the counts and the register match the PF-02 board, column for column', () => {
  // D4817 part 2 (#5311): IP1's artboard gave way to the Portfolio v2 board
  // PF-02 (`positions()` in the canvas). Its register's columns, in its order.
  const at = V2.indexOf('const positions = (drawer) =>');
  assert.ok(at > 0, 'the PF-02 board is gone from the canvas');
  const board = V2.slice(at, V2.indexOf('const markDrawer', at));
  const columns = [...board.slice(board.indexOf('<thead>'), board.indexOf('</thead>')).matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(columns, ['Company', 'Invested', 'Ownership', 'Latest FMV', 'Multiple', 'Mark date', 'Basis', 'Reporting', 'Health']);
  const start = P.indexOf('<table className="pf-table pf-register">');
  assert.ok(start > 0, 'the register table is gone');
  const drawn = [...P.slice(start, P.indexOf('</thead>', start)).matchAll(/<th scope="col"[^>]*>([^<{]*)/g)].map((m) => m[1]);
  assert.deepEqual(drawn, columns, 'the register does not draw the board\'s columns in its order');
  // The board's counts, kept separate: coverage, stale marks, and the marks the book cannot use.
  for (const label of ['Mark coverage', 'Stale marks (older than two quarters)', 'Marks that cannot be used']) {
    assert.ok(P.includes(`label="${label}"`), `the counts lost ${label}`);
  }
  const surface = RESEARCH.slice(RESEARCH.indexOf("'portfolio/positions': {"),
    RESEARCH.indexOf('\n  },', RESEARCH.indexOf("'portfolio/positions': {")));
  assert.match(surface, /Never blend an unrealised multiple with a realised one/);
  assert.match(surface, /never call the change momentum or a trend/);
});
