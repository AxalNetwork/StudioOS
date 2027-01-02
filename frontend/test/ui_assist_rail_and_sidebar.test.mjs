import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { api } from '../src/lib/api.js';
import { installDocument } from './_contracts_dom.mjs';
import { runCost, batchCost, spendMeter, formatCost } from '../src/ui/assistCost.js';

const root = resolve(process.cwd());
const read = (p) => readFileSync(resolve(root, p), 'utf8');

// Every .js/.jsx under a directory, repo-relative.
function walkJs(dir) {
  const out = [];
  for (const e of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...walkJs(p));
    else if (/\.(js|jsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

// Two earlier assertions in this repo passed by matching a string that only
// existed in a comment, so everything below reads comment-stripped source.
// It has to be a scanner rather than a regex: a regex stripper treats the
// `/*` inside <Route path="/auth/recover/*"> as a block-comment opener and
// silently eats the next few hundred lines, which is how this same check
// first reported four functions App.jsx plainly declares as undefined.
// `blankStrings` additionally empties '...' and "..." (leaving template
// literals, whose ${} holds real code) so identifiers quoted in copy are not
// mistaken for references.
function scan(src, { blankStrings = false } = {}) {
  let out = '';
  for (let i = 0; i < src.length; ) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      const drop = blankStrings && quote !== '`';
      out += c;
      for (i++; i < src.length; ) {
        if (src[i] === '\\') { if (!drop) out += src.slice(i, i + 2); i += 2; continue; }
        const end = src[i] === quote;
        if (end || !drop) out += src[i];
        i++;
        if (end) break;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const code = (p) => scan(read(p));

// --- The arithmetic ------------------------------------------------------
// Six of the eight rail canvases carry a comment insisting the pre-run estimate
// and the post-run receipt come from ONE calculation. Two functions drifting is
// how a user gets quoted one price and charged another, so this is the guard.

test('run cost matches the canvases own numbers', () => {
  // AIRail's first page profile, lifted from the canvas.
  const cost = runCost({ tin: 21400, tout: 1180, pin: 0.293, pout: 2.253 });
  assert.equal(formatCost(cost), '$0.0089');
  // Prices are per 1M tokens — doubling tokens must double cost, not scale oddly.
  const dbl = runCost({ tin: 42800, tout: 2360, pin: 0.293, pout: 2.253 });
  assert.ok(Math.abs(dbl - cost * 2) < 1e-12);
});

test('cached input discounts the input side only — output is never cached', () => {
  const p = { tin: 1_000_000, tout: 1_000_000, pin: 10, pout: 20, cachedIn: 1 };
  assert.equal(runCost(p), 30);                       // 10 + 20
  assert.equal(runCost(p, { cached: true }), 21);     // 1 + 20, NOT 3
});

test('a batch with no ops costs exactly one run', () => {
  const p = { tin: 5900, tout: 680, pin: 0.045, pout: 0.384 };
  assert.equal(batchCost(p, []), runCost(p));
  // costFactor weights a cheaper assist without inventing a second profile.
  assert.ok(Math.abs(batchCost(p, [{ op: 'a' }, { op: 'b', costFactor: 0.5 }]) - runCost(p) * 1.5) < 1e-12);
});

test('the spend meter clamps its bar but tells the truth about being over', () => {
  const under = spendMeter(12.5, 40);
  assert.equal(under.fraction, 0.3125);
  assert.equal(under.over, false);
  const over = spendMeter(48, 40);
  assert.equal(over.fraction, 1, 'the bar must never render past its track');
  assert.equal(over.over, true, 'but the caller must still know it is over cap');
  assert.ok(over.ratio > 1);
  // No cap configured must not divide by zero.
  assert.equal(spendMeter(5, 0).fraction, 0);
});

// --- The components ------------------------------------------------------

test('AssistRail is the AI rail, not navigation', () => {
  const src = read('frontend/src/ui/AssistRail.jsx');
  // The whole point of documentation/architecture/DECISIONS.md T3: these canvases have zero route links.
  assert.doesNotMatch(src, /<NavLink|<Link\b|react-router/,
    'AssistRail must not grow navigation — that is SidebarNav');
  // ForgeRail's boundary is the product rule, so the slot must exist.
  assert.match(src, /guardrail/);
  for (const kind of ['choice', 'fixed', 'inherited']) {
    assert.ok(src.includes(`'${kind}'`), `mode.kind '${kind}' must be handled`);
  }
});

test('SidebarNav was lifted out of App.jsx, not duplicated', () => {
  const app = read('frontend/src/App.jsx');
  const nav = code('frontend/src/ui/SidebarNav.jsx');
  assert.doesNotMatch(app, /^function SidebarNav\(/m, 'App.jsx must no longer define it');
  assert.match(app, /import SidebarNav from '\.\/ui\/SidebarNav'/);
  assert.match(app, /<SidebarNav\b/, 'ProtectedLayout must still render it');
  assert.match(nav, /^export default function SidebarNav\(/m);
  // The behaviours the census said this implementation wins on — if a later
  // "cleanup" drops one, the canvas rail is no longer the weaker option.
  assert.match(nav, /collapsed/, 'collapsed mode');
  assert.match(nav, /aria-label="Search sidebar"/, 'the sidebar search filter');
});

// Lifting SidebarNav out of App.jsx moved the code but not its scope: eleven
// names it calls were never imported into the new module. useCallback runs on
// the first render, so the sidebar threw before it painted a single item.
// Nothing caught it — Vite transpiles rather than type-checks, the repo has no
// eslint, and this very test file originally "proved" the tier locks survived
// by matching the string PaywallModal inside a COMMENT. CodeQL found three of
// the eleven; the resolver below found the other eight. So: resolve every free
// name in ui/ for real, on every file, forever.

const UI_FILES = ['AssistRail.jsx', 'SidebarNav.jsx', 'CompanySwitcher.jsx'];
const JS_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'typeof',
  'await', 'super', 'new', 'delete', 'void', 'in', 'of', 'do', 'else', 'yield',
  'async', 'import', // a dynamic import()
]);

function freeNames(raw) {
  const src = scan(raw, { blankStrings: true });
  const bound = new Set();
  // import bindings, default + named + `as` renames
  for (const m of src.matchAll(/^import\s+([\s\S]+?)\s+from\s+'[^']*'/gm)) {
    for (const name of m[1].replace(/[{}]/g, ',').split(',')) {
      const b = name.trim().split(/\s+as\s+/).pop().trim();
      if (b) bound.add(b);
    }
  }
  // declarations, array destructuring, and object destructuring incl. `icon: Icon`
  for (const m of src.matchAll(/\b(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) bound.add(m[1]);
  for (const m of src.matchAll(/(?:const|let|var)\s*[[{]([^\]}]+)[\]}]/g)) {
    for (const n of m[1].split(',')) bound.add(n.trim().split(':').pop().trim().split('=')[0].trim());
  }
  // function parameters — `function f(a, b)` and `({ a, b }) =>`
  for (const m of src.matchAll(/(?:function\s*[\w$]*\s*|\)\s*=>|^\s*)\(([^()]*)\)\s*(?:=>|\{)/gm)) {
    for (const n of m[1].replace(/[{}]/g, ',').split(',')) bound.add(n.trim().split(':').pop().trim().split('=')[0].trim());
  }

  const used = new Set();
  for (const m of src.matchAll(/<([A-Z][\w$]*)/g)) used.add(m[1]);              // JSX tags
  // No space before the paren. JSX TEXT CHILDREN are not quoted, so the string
  // blanker never reaches them, and prose like `Target Raise ($)` is otherwise
  // indistinguishable from a call to an undefined `Raise`. This is the same
  // failure as a comment matching an assertion, one layer down. The cost is
  // that a genuine `foo (x)` is not resolved; the codebase does not write that,
  // and a checker with false positives trains you to ignore the real ones.
  for (const m of src.matchAll(/(?<![.\w$'"`])([a-zA-Z_$][\w$]*)\(/g)) used.add(m[1]);  // calls

  return [...used].filter((n) => !JS_KEYWORDS.has(n) && !bound.has(n) && !(n in globalThis));
}

for (const file of UI_FILES) {
  test(`every name ${file} uses resolves to an import or a declaration`, () => {
    assert.deepEqual(freeNames(code(`frontend/src/ui/${file}`)), []);
  });
}

// The other direction. CodeQL has now reported an unused import on this
// extraction twice: PaywallModal, then hasTier — which survived my own grep
// because its only other mention in App.jsx is inside a comment, the exact
// mistake the comment scanner above exists to prevent. App.jsx is in this
// list because it is the file the extraction keeps leaving debris in.
const IMPORT_RE = /^import\s+([\s\S]+?)\s+from\s+'[^']*'/gm;

function unusedImports(raw) {
  const src = scan(raw);
  // Tokenise the body once rather than building a regex per import. Cheaper,
  // and strictly more correct: \b does not bracket a $-prefixed identifier,
  // so /\b$foo\b/ would not have matched a real use of $foo.
  const referenced = new Set(src.replace(IMPORT_RE, '').match(/[A-Za-z_$][\w$]*/g) || []);
  const unused = [];
  for (const m of src.matchAll(IMPORT_RE)) {
    for (const name of m[1].replace(/[{}]/g, ',').split(',')) {
      const bound = name.trim().split(/\s+as\s+/).pop().trim();
      // React is imported without being referenced in 330 of 351 files here —
      // that is the house style under the automatic JSX runtime, not debris.
      if (!bound || bound === 'React') continue;
      if (!referenced.has(bound)) unused.push(bound);
    }
  }
  return unused;
}

for (const path of [...UI_FILES.map((f) => `ui/${f}`), 'App.jsx']) {
  test(`${path} imports nothing it does not use`, () => {
    assert.deepEqual(unusedImports(read(`frontend/src/${path}`)), []);
  });
}

test('the unused-import check would actually catch one', () => {
  assert.deepEqual(unusedImports("import { a, b } from 'x';\na();"), ['b']);
  // ...and is not fooled by a mention in a comment, which is how hasTier survived.
  assert.deepEqual(unusedImports("import { b } from 'x';\n// b is nice\na();"), ['b']);
  assert.deepEqual(unusedImports("import { b } from 'x';\nb();"), []);
});

test('the resolver would actually catch a missing import', () => {
  // A test that cannot fail is worse than no test — this is the one that broke.
  assert.deepEqual(freeNames("import { a } from 'x';\na(); b();"), ['b']);
  assert.deepEqual(freeNames("import { a as b } from 'x';\nb();"), []);
  assert.deepEqual(freeNames("const { icon: Icon } = i;\n<Icon />;"), []);
});

test('SidebarNav keeps its tier locks wired to the paywall', () => {
  const nav = code('frontend/src/ui/SidebarNav.jsx');
  assert.match(nav, /import \{ openPaywall \} from '\.\.\/components\/PaywallModal'/);
  assert.match(nav, /openPaywall\(/, 'a locked item must open the paywall');
  assert.match(nav, /hasTier\(/, 'founder tier gate');
  assert.match(nav, /hasInvestorTier\(/, 'investor tier gate');
});

test('CompanySwitcher is the single writer of active-company context', () => {
  // No page may show two companies at once, and no page may change which one is
  // active — pages read the context, this component is the only thing that sets it.
  const src = code('frontend/src/ui/CompanySwitcher.jsx');
  assert.match(src, /useActiveCompany/, 'it must read the shared context, not own company state');
  const app = code('frontend/src/App.jsx');
  assert.doesNotMatch(app, /^function CompanySwitcher\(/m, 'App.jsx must no longer define it');
  assert.match(code('frontend/src/ui/SidebarNav.jsx'), /<CompanySwitcher\b/, 'the nav still renders it');
});

test('the barrel exports both', () => {
  const exported = new Set(read('frontend/src/ui/index.js').match(/[A-Za-z_$][\w$]*/g) || []);
  for (const name of ['AssistRail', 'SidebarNav', 'CompanySwitcher', 'runCost', 'spendMeter']) {
    assert.ok(exported.has(name), `ui/index.js must export ${name}`);
  }
});

// ---------- the model menu is gone (Phase 4, DECISIONS D13) ----------

test('AssistRail offers no model picker', () => {
  // `aiRouter`'s ROUTE map selects the model from the TASK CLASS — llama-guard
  // for safety, bge for embeddings, qwen-coder for tool calls. A picker here
  // could only offer wrong answers or duplicate the right one, so it was
  // REMOVED rather than disabled: a control that cannot change anything reads
  // as a setting the user has already made.
  const src = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.doesNotMatch(src, /<select/, 'no model dropdown');
  assert.doesNotMatch(src, /\bonSelectModel\b/, 'no model-selection callback');
  assert.doesNotMatch(src, /\bmodelId\b/, 'no selected-model prop');
  assert.doesNotMatch(src, /config\.mode\.model\s*===\s*['"]menu['"]/,
    'the menu config branch is gone, not merely unreachable');
});

test('the model card reports the model that RAN, not the one configured', () => {
  // aiRouter degrades down a fallback chain under load. Showing the configured
  // name over a run that used a smaller sibling would misreport the one thing
  // this card exists to report.
  const src = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.match(src, /run\?\.model/, 'a known run supplies the model');
  assert.match(src, /fallback_used/, 'and whether it fell back');
  assert.match(src, /Model · last run/, 'labelled as the run it came from');
  assert.match(src, /Model · routed by task/, 'and otherwise as routed, not chosen');
});

test('lastRun accepts the spend report’s shape as well as a bare cost', () => {
  // GET /api/ai/me/spend returns last_run as an object. The rail took a number.
  // Both are handled so wiring the endpoint does not silently render nothing.
  const src = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.match(src, /typeof lastRun === 'object'/);
  assert.match(src, /typeof lastRun === 'number'/);
});

test('the rail no longer ASSERTS that the AI gateway does not exist', () => {
  // It does exist: cloudflare-worker/src/services/aiRouter.ts. The old claim
  // was made on a name (nothing is called `eadwyn`) rather than on the code.
  //
  // Deliberately not `doesNotMatch` on the phrase. The first version of this
  // test was, and it failed — on AssistRail's own correction, which QUOTES the
  // sentence in order to refute it. A guard that cannot tell a claim from a
  // record of a retracted claim would push the next author to delete the
  // history rather than keep it. So the phrase is allowed to appear, and must
  // be refuted where it does.
  const CLAIM = /there is no `?eadwyn`? AI Gateway yet/ig;
  for (const f of ['frontend/src/ui/AssistRail.jsx', 'frontend/src/ui/index.js']) {
    const raw = read(f);
    for (const m of raw.matchAll(CLAIM)) {
      const after = raw.slice(m.index, m.index + 240);
      assert.match(after, /was false/i,
        `${f} states the gateway is absent without recording that it is not`);
    }
    assert.doesNotMatch(raw, /Presentational until the eadwyn gateway lands/i,
      `${f} must not carry the un-refuted form`);
  }
  // And the correction itself must still be there to be found.
  assert.match(read('frontend/src/ui/AssistRail.jsx'), /aiRouter\.ts/,
    'the header must name the gateway it was wrong about');
});

test('the spend meter reads its own endpoint and shares concurrent calls', async (t) => {
  t.after(installDocument());
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path) => {
    calls.push(path);
    return new Response(JSON.stringify({ recorded: true }));
  });
  const result = await Promise.all([
    api.myAiSpend(), api.myAiSpend(), api.myAiSpend('Founder · Network'), api.monitoringAiUsage(),
  ]);
  assert.ok(result.every(read => read.recorded));
  assert.deepEqual(calls, [
    '/api/ai/me/spend', '/api/ai/me/spend?surface=Founder%20%C2%B7%20Network', '/api/monitoring/ai-usage?days=7',
  ]);
});

// ---------- imports of lib/api must name a real export ----------

test('nothing default-imports lib/api, which has no default export', () => {
  // A code-quality bot caught `api.aiPricing` as "always undefined" in
  // useAiSpend.js. It was right, and about more than it reported: the file
  // did `import api from '../lib/api'`, and lib/api has NO default export —
  // so `api` was undefined and BOTH calls would have thrown, not just the
  // flagged one.
  //
  // The bot's suggested fix was to guard `typeof api.aiPricing === 'function'`
  // before calling. That would have papered over it: the hook would have
  // silently fetched nothing forever, and the meter would have sat empty with
  // no error. The defect was the import.
  //
  // Nothing in the toolchain would have caught it — Vite transpiles rather
  // than type-checks, and there is no eslint in this repo. So the check lives
  // here.
  const apiSrc = read('frontend/src/lib/api.js');
  assert.equal(/^export default/m.test(apiSrc), false,
    'lib/api exports named bindings only — if that changes, revisit this test');
  const exported = new Set(
    [...apiSrc.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map((m) => m[1]),
  );
  assert.ok(exported.has('api'), 'the `api` named export must exist');

  const offenders = [];
  for (const f of walkJs('frontend/src')) {
    const src = scan(read(f));
    // `import x from '.../lib/api'` — a default import of a module with none.
    for (const m of src.matchAll(/import\s+(\w+)\s*,?\s*(?:\{[^}]*\})?\s*from\s*'([^']*lib\/api)'/g)) {
      offenders.push(`${f}: default-imports as \`${m[1]}\``);
    }
    // Named imports must name something the module actually exports.
    for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']*lib\/api)'/g)) {
      for (const raw of m[1].split(',')) {
        const name = raw.trim().split(/\s+as\s+/)[0].trim();
        if (name && !exported.has(name)) offenders.push(`${f}: imports missing export \`${name}\``);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'these files import a binding lib/api does not provide — at runtime the '
    + 'value is undefined and every call through it throws');
});

// ---------- the rail never quotes a number nobody measured ----------

test('a run with no history reads "Not recorded", not $0.0000', () => {
  // eadwynConfig sets tin/tout to 0 deliberately: nothing knows how many
  // tokens a deck review takes before it takes them. runCost() of zero tokens
  // is 0, and rendering that would price the run at free. The canvases each
  // carried invented token counts instead; this refuses to invent one.
  const src = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.match(src, /const estimate = pc\.observed\?\.cost \?\? \(modelled > 0 \? modelled : null\)/,
    'observed first, modelled second, null third — never zero');
  assert.match(src, /estimate == null/, 'and the null case is rendered, not formatted');
  assert.match(src, /Not recorded/);
});

test('an unreadable spend figure hides the meter instead of drawing an empty bar', () => {
  // `recorded: false` from the endpoint means the usage table could not be
  // read. A 0% bar drawn from it asserts a spend the platform cannot vouch for.
  const src = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.match(src, /const spendKnown = typeof spent === 'number' && Number\.isFinite\(spent\)/);
  // D629: raw usage includes paid runs. Only the separate included allowance owns a cap meter.
  assert.match(src, /<LiveAiBudgetUsage/);
  assert.doesNotMatch(src, /spendMeter\(spent|config\.planCap|meter\?\.over/);
});

test('the estimate is the caller’s own observed average, not a model', () => {
  const cfg = scan(read('frontend/src/ui/eadwynConfig.js'));
  assert.match(cfg, /export function observedRunCost/);
  assert.match(cfg, /if \(!spend\?\.recorded\) return null/, 'no record, no estimate');
  assert.match(cfg, /if \(!row \|\| !row\.calls\) return null/, 'no runs of this task, no estimate');
  assert.match(cfg, /row\.spend_usd \/ row\.calls/);
  // No invented token counts anywhere in the config.
  assert.doesNotMatch(cfg, /tin:\s*[1-9]/, 'no modelled input tokens');
  assert.doesNotMatch(cfg, /tout:\s*[1-9]/, 'no modelled output tokens');
});

test('onboarding is deliberately not an assist surface', () => {
  // It reaches aiRouter (role_detect via /api/profiling) but the rail belongs
  // where a user deliberately runs AI against their OWN budget. Onboarding is
  // a signup-funnel step for a `pending`-role user, and the call there is the
  // platform profiling them. "Reaches the router" is necessary, not sufficient.
  const cfg = scan(read('frontend/src/ui/eadwynConfig.js'));
  assert.doesNotMatch(cfg, /onboarding|role_detect|profiling/i,
    'onboarding must not appear as a surface');
  const raw = read('frontend/src/ui/eadwynConfig.js');
  assert.match(raw, /OnboardingChatPage/, 'and the exclusion must be recorded, not silent');
});

test('every assist surface names a task class the router actually routes', () => {
  // `task` is the join key to aiRouter: it picks the model, the price and the
  // usage rows every figure on the rail is drawn from. A task the router does
  // not know misreports all of them.
  const cfg = read('frontend/src/ui/eadwynConfig.js');
  const tasks = [...cfg.matchAll(/^\s*task:\s*'([a-z_]+)'/gm)].map((m) => m[1]);
  // Three since the advisory surface left with /advisory (#2341).
  assert.ok(tasks.length >= 3, 'the surfaces must declare their task classes');
  const router = read('cloudflare-worker/src/services/aiRouter.ts');
  // An entry opens `  name: {` at column 2; `provider:` may be on that line or
  // on the next. It used to have to be on the same line, and the first ROUTE
  // entry that grew a field and wrapped made every task read as unrouted —
  // failing on correct code, and worse, it would have gone on passing had the
  // wrapped entry been the ONLY one a surface named.
  const routed = new Set(
    [...router.matchAll(/^ {2}([a-z_]+):\s*\{/gm)].map((m) => m[1]),
  );
  assert.ok(routed.size > 5, 'the ROUTE map must have been parsed');
  assert.ok(routed.has('workspace_explain') && routed.has('safety'),
    'the parser is matching something other than ROUTE entries');
  for (const t of tasks) {
    assert.ok(routed.has(t), `task "${t}" is not in aiRouter's ROUTE map`);
  }
});

// ---------- mounting the rail ----------

test('AssistLayout renders nothing extra until it has real figures', () => {
  // A rail with no numbers is worse than no rail: the empty frame reads as
  // "nothing spent" rather than "not loaded". So the wrapper returns the page
  // alone until the spend fetch lands.
  const src = scan(read('frontend/src/ui/AssistLayout.jsx'));
  assert.match(src, /const config = \(!loading && spend\) \? eadwynConfig/);
  assert.match(src, /if \(!config\) return <>\{children\}<\/>/,
    'no config means the page renders exactly as it did before');
});

test('the rail is secondary in the layout, and cannot push the page off-screen', () => {
  const src = scan(read('frontend/src/ui/AssistLayout.jsx'));
  assert.match(src, /min-w-0 flex-1/,
    'without min-w-0 a wide table refuses to shrink and shoves the rail out');
  assert.match(src, /hidden xl:flex/,
    'below 1280px the rail is omitted, not stacked above the tool');
});

test('every mounted surface is one eadwynConfig knows', () => {
  // A typo'd surface renders no rail at all (eadwynConfig returns null), which
  // is silent. This makes it loud.
  //
  // IT USED TO SCAN `pages/` ONLY, and every offender was in `workspaces/`.
  // WorkspaceShell passed `validate`, `research`, `network`, `deals` and each
  // bucket's own label straight into AssistLayout; eadwynConfig defines four
  // surfaces and none of those is one of them. So every workspace subpage in
  // the product rendered an empty right column, in silence, for as long as the
  // shell has existed — reported as "some pages doesn't have it, it looks
  // blank, probably not connected to anything". The shell takes a `rail` slot
  // now; this walk is widened so the next such mount fails here instead.
  const surfaces = new Set(
    [...read('frontend/src/ui/eadwynConfig.js').matchAll(/^  (\w+):\s*\{$/gm)].map((m) => m[1]),
  );
  // Three since the advisory surface left with /advisory (#2341).
  assert.ok(surfaces.size >= 3, 'ASSIST_SURFACES must have been parsed');
  const bad = [];
  for (const f of [...walkJs('frontend/src/pages'), ...walkJs('frontend/src/workspaces')]) {
    for (const m of scan(read(f)).matchAll(/<AssistLayout\s+surface="([^"]+)"/g)) {
      if (!surfaces.has(m[1])) bad.push(`${f}: surface="${m[1]}"`);
    }
  }
  assert.deepEqual(bad, [], 'these mounts name a surface eadwynConfig does not define');
  // And nothing passes a surface it computes at runtime, which no static check
  // can verify and which is how the four literals above hid for so long.
  const dynamic = [];
  for (const f of [...walkJs('frontend/src/pages'), ...walkJs('frontend/src/workspaces')]) {
    if (/<AssistLayout\s+surface=\{/.test(scan(read(f)))) dynamic.push(f);
  }
  assert.deepEqual(dynamic, [], 'a computed surface cannot be checked; name it literally');
});

test('no page hand-builds an AI rail of its own', () => {
  // WHAT THE CHECK ABOVE CANNOT SEE, said plainly so the next person does not
  // add a third grep that also cannot see it. That check reads
  // `<AssistLayout surface="…">` occurrences and validates the NAME against
  // ASSIST_SURFACES. It is a spelling check on mounts that exist. It cannot
  // see a page that declares `<aside className="i4-rail">` at the bottom of
  // its own file — there is no AssistLayout in that file to walk — and it
  // cannot see a page with no rail at all, because there is nothing to walk.
  //
  // Both are how thirty-nine hand-built rails accumulated: twenty-seven on the
  // founder desks under seventeen names, then twelve more under
  // pages/investor under four different HEADINGS, one of which said "Deals AI"
  // rather than "Worker AI". None of the twelve read the spend endpoint, so
  // none had a meter, a cap or a figure of any kind — "it does show anything,
  // it looks blank, probably not connected to anything", filed once per
  // licence. This is a SHAPE check on the file, which is what sees them.
  //
  // A PAGE COLUMN IS NOT AN AI RAIL, and until 2026-09-10 this check had no way
  // to say so. `/calendar`'s canvas draws a 328px column holding the connected
  // -calendar cards, the sync/push/.ics distinction and the source legend —
  // no model, no meter, no assistant anywhere near it. Renaming that column to
  // slip past a shape check would teach the next person to rename theirs too,
  // and would leave this check no better at telling the two apart. So the shape
  // check stands for every page, and the one page with a legitimate side column
  // is recorded here WITH AN EXTRA CONSTRAINT rather than merely excused: it
  // must contain none of the vocabulary that made the thirty-nine offenders
  // what they were. Put a model picker or a spend figure in it and this fails.
  const OWN_COLUMN = new Map([
    ['frontend/src/pages/CalendarPage.jsx',
      'the Calendar canvas\'s 328px rail — connected calendars, the three promises, the source legend'],
  ]);
  // The identifiers a hand-built AI rail has to spell — its headings, the
  // shared parts it would otherwise import, and the spend vocabulary. Bare
  // "token" is deliberately NOT here: /calendar is full of OAuth refresh
  // tokens, which is a different word wearing the same letters, and a check
  // that cannot tell those apart would be back to matching on shape.
  const ASSISTANT = /Worker AI|Deals AI|Eadwyn|AssistRail|WorkerRail|AssistLayout|useAiSpend|assistCost|railModels|\bspend\b|tokens (?:left|used|remaining)|per-?token/i;
  const offenders = [];
  for (const f of walkJs('frontend/src/pages')) {
    if (!/<aside[^>]*className="[^"]*rail/.test(scan(read(f)))) continue;
    if (!OWN_COLUMN.has(f)) { offenders.push(f); continue; }
    assert.doesNotMatch(read(f), ASSISTANT,
      `${f} is on record as a plain page column, and has grown assistant vocabulary — `
      + 'it is a hand-built AI rail now, so mount the shared WorkerRail or take the words out');
  }
  assert.deepEqual(offenders, [],
    'these pages declare their own AI rail instead of mounting the shared WorkerRail');
  // The record cannot go stale: a named file that no longer has the column it
  // is named for is an exemption nobody is using, and it would silently cover
  // a rail added to that file later.
  for (const [f, why] of OWN_COLUMN) {
    assert.match(scan(read(f)), /<aside[^>]*className="[^"]*rail/,
      `${f} no longer has ${why} — delete its entry rather than leaving a standing exemption`);
  }
});

test('an embedded page does not mount a second rail', () => {
  // DeckReviewerPage renders inside another page when `embedded`. Wrapping it
  // unconditionally would put two rails on one screen, both showing the same
  // account-wide figures.
  const src = scan(read('frontend/src/pages/DeckReviewerPage.jsx'));
  assert.match(src, /if \(embedded\) return page;/,
    'the embedded path must return the bare page');
  assert.equal((src.match(/<AssistLayout/g) || []).length, 1, 'exactly one wrap');
});

test('no page reaches past AssistLayout to mount AssistRail itself', () => {
  // The wrapper is the one place that knows how the rail sits beside a page.
  // A page mounting AssistRail directly would re-derive the layout, the hook
  // call and the honesty contract, which is how six pages end up looking like
  // six different products.
  const offenders = [];
  for (const f of walkJs('frontend/src/pages')) {
    if (/<AssistRail\b/.test(scan(read(f)))) offenders.push(f);
  }
  assert.deepEqual(offenders, [], 'pages mount AssistLayout, not AssistRail');
});

test('every surface eadwynConfig defines is rendered by something', () => {
  // The reverse of the surface-name check. A surface defined and never mounted
  // is dead config that reads as shipped, which is how the rail sat exported
  // and rendered nowhere for a whole phase.
  //
  // TWO RAILS RENDER SURFACES NOW, and the rule is about dead config rather
  // than about `pages/`. `AssistLayout` mounts the four page-level features by
  // name from under `frontend/src/pages`; `WorkerRail` renders the one
  // WORKSPACE surface for every zone on all four licences, and it lives in
  // `frontend/src/ui` and is mounted from `frontend/src/workspaces`. Scanning
  // only `pages/` would have called that surface dead while sixty zones drew
  // it. What must not change is the direction of the check: config follows a
  // mount, never the other way round.
  const surfaces = new Set(
    [...read('frontend/src/ui/eadwynConfig.js').matchAll(/^  (\w+):\s*\{$/gm)].map((m) => m[1]),
  );
  const mounted = new Set();
  for (const f of walkJs('frontend/src/pages')) {
    for (const m of scan(read(f)).matchAll(/<AssistLayout\s+surface="([^"]+)"/g)) mounted.add(m[1]);
  }
  // The workspace rail's surface is the same on every zone, so a host hands
  // the rail its desk sentence (`note={ASSIST_SURFACES.workspace.desks…}`)
  // rather than a surface name. Since D769 PR 2 (#2088) the rail itself reads
  // no surface, so the hosts' reads are what mount it.
  for (const f of walkJs('frontend/src/pages')) {
    for (const m of scan(read(f)).matchAll(/note=\{ASSIST_SURFACES\.(\w+)\./g)) mounted.add(m[1]);
  }

  assert.deepEqual([...surfaces].filter((s) => !mounted.has(s)), [],
    'these surfaces are configured but nothing renders them');
  // …and the workspace one is genuinely rendered, not just named: the rail
  // prints the `note` its hosts hand it.
  assert.match(read('frontend/src/ui/WorkerRail.jsx'),
    /\{aiOn && note && <p className="fwr-mode-line" data-testid="text-worker-rail-mode">\{note\}<\/p>\}/,
    'the rail no longer prints the desk sentence its hosts read from the workspace surface');
});

test('each mount wraps its own page, once, inside the exported component', () => {
  // The mounts were applied by script across six files. A wrap that landed in
  // a later helper function would still build — Vite transpiles rather than
  // type-checks — and would render nothing while looking correct in a diff.
  // The three Spin-Out Lab pages left this list with D317: the Lab carries no
  // Eadwyn rail (workspace_frame_contract asserts that). The brand tool's
  // "Brand builder" card stays on BrandBuilderPage.
  // AdvisoryPage left this list with its page (#2341, the owner: "Remove").
  const PAGES = ['BrandBuilderPage', 'DeckReviewerPage'];
  assert.doesNotMatch(read('frontend/src/pages/SpinoutLabBrandPage.jsx'), /<AssistLayout\b/,
    'the Spin-Out Lab brand page mounts an assist rail again');
  for (const name of PAGES) {
    const lines = read(`frontend/src/pages/${name}.jsx`).split('\n');
    const start = lines.findIndex((l) => l.startsWith('export default function'));
    assert.notEqual(start, -1, `${name} must have a default export`);
    const end = lines.findIndex((l, i) => i > start && l === '}');
    const page = lines.reduce((a, l, i) => (l.trim() === 'const page = (' ? [...a, i] : a), []);
    const mount = lines.reduce((a, l, i) => (l.includes('<AssistLayout surface=') ? [...a, i] : a), []);
    assert.equal(page.length, 1, `${name}: exactly one page binding`);
    assert.equal(mount.length, 1, `${name}: exactly one mount`);
    for (const i of [...page, ...mount]) {
      assert.ok(i > start && i < end,
        `${name}: line ${i + 1} is outside the exported component (${start + 1}-${end + 1})`);
    }
  }
});

test('the advisory rail left with the /advisory page', () => {
  // AdvisoryPage drew this rail on its AI tab only. The owner removed the
  // page (#2341); /advisory forwards to Team › Advisors, which mounts no
  // assist rail, so no source may mount the surface again by accident.
  assert.equal(existsSync(resolve(root, 'frontend/src/pages/AdvisoryPage.jsx')), false, 'the page is gone');
  const mounts = walkJs('frontend/src').filter((f) => /<AssistLayout surface="advisory"/.test(scan(read(f))));
  assert.deepEqual(mounts, [], 'a page mounts the retired advisory rail');
});

test('no surface declares a mode toggle nothing reads', () => {
  // D17's rule, stated as the rule rather than as its consequence at the time.
  //
  // It used to read `doesNotMatch(cfg, /kind: 'choice'/)`, and the failure
  // message beside it already said what was actually meant: "a surface
  // declaring 'choice' must also have a page that reads the mode". When no
  // page read one, banning the word and enforcing the rule were the same
  // assertion. Founder Validate now branches on it — off writes no proposal
  // and spends nothing — so they have come apart, and a test you must delete
  // to ship the feature it was guarding was pinning a schedule rather than an
  // invariant.
  //
  // What is left is the invariant: every 'choice' is read by something, and a
  // surface with no `manualNote` has not said what off MEANS, which is the
  // half that makes the switch honest.
  const cfg = scan(read('frontend/src/ui/eadwynConfig.js'));
  assert.match(cfg, /kind: 'fixed'/, 'the default must still be fixed');

  const choosers = [...cfg.matchAll(/^ {2}([a-z_]+): \{[\s\S]*?kind: 'choice'/gm)].map((m) => m[1]);
  const readers = [
    ['frontend/src/ui/WorkerRail.jsx', /ASSIST_SURFACES\[WORKSPACE_SURFACE\]/],
    ['frontend/src/ui/AssistRail.jsx', /config\.mode\.kind === 'choice'/],
  ];
  for (const surface of choosers) {
    assert.match(cfg, new RegExp(`${surface}:[\\s\\S]*?manualNote:`),
      `${surface} declares a choice without saying what off means`);
    const readBySomething = readers.some(([file, re]) => re.test(scan(read(file))));
    assert.ok(readBySomething,
      `${surface} declares 'choice' and no component reads a mode`);
  }
  // The component keeps the capability — this is a config decision, not a
  // deletion, so the switch is one config change away.
  const rail = scan(read('frontend/src/ui/AssistRail.jsx'));
  assert.match(rail, /const showToggle = config\.mode\.kind === 'choice'/,
    'AssistRail must still support a real toggle');
  assert.match(rail, /onModeChange/, 'and the callback that drives it');
});
