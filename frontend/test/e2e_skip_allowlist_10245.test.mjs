/**
 * #10245 (D10245) — no browser case under frontend/tests/ is skipped unseen. A `test.skip` inside the two-width loop of
 * public_journey.spec.js hid D8537 G1 from the public journey job for weeks: CI reported success with 4 of 24 cases
 * never run, and nothing counted them.
 *
 * This reads every source file under frontend/tests/ (screenshots aside) for `test.skip(`, `test.fixme(`, `it.skip(`,
 * `describe.skip(` and `.skip(` / `.fixme(` on `test.describe` (serial and parallel included), and compares each with
 * ALLOWED below: a file, a stable fragment of the skip's line, and the open issue that removes it. It fails on a skip
 * the list does not name, and on an entry that no longer matches a skip (stale: remove it with the skip it named).
 * A match inside a comment counts too, so a skip cannot be named in prose to look like code.
 *
 * To add a skip, file the issue that will remove it and add an entry here citing it; the review sees both.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/e2e_skip_allowlist_10245.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TESTS = join(ROOT, 'frontend/tests');
const SOURCE = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);
const SKIP = /\b(?:test|it|describe)(?:\.describe(?:\.(?:serial|parallel))?)?\.(?:skip|fixme)\s*\(/g;

export const ALLOWED = [
  {
    file: 'frontend/tests/e2e/public_journey.spec.js',
    fragment: "test.skip('GAP (D8537 G2): Account recovery by email returns to the page the person started from'",
    issue: 10246,
    why: 'Account recovery keeps no return destination; #10246 decides the landing page and replaces this case.',
  },
  {
    file: 'frontend/tests/e2e/_helpers.js',
    fragment: "test.skip(true, 'PLAYWRIGHT_BASE_URL not set",
    issue: 10245,
    why: 'Not a disabled case: requirePreview() no-ops the preview smoke specs when no preview URL is given. Recorded '
      + 'by #10245 so a new skip beside it is still seen.',
  },
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (d.name === '__screenshots__' || d.name === 'node_modules') return [];
    const p = join(dir, d.name);
    return d.isDirectory() ? walk(p) : SOURCE.has(extname(d.name)) ? [p] : [];
  });
}

/** Every skip in `text`: its line number and the line from the skip on. */
export function skipsIn(text) {
  const found = [];
  for (const m of text.matchAll(SKIP)) {
    const line = text.slice(0, m.index).split('\n').length;
    const end = text.indexOf('\n', m.index);
    found.push({ line, at: text.slice(m.index, end < 0 ? undefined : end) });
  }
  return found;
}

const skips = () => walk(TESTS).flatMap((p) => skipsIn(readFileSync(p, 'utf8')).map((s) => ({ file: relative(ROOT, p), ...s })));
const allows = (entry, skip) => entry.file === skip.file && skip.at.includes(entry.fragment);

test('the matcher finds every skip form and nothing else', () => {
  const forms = ["test.skip('a', f)", 'test.fixme(\'a\', f)', "it.skip('a', f)", "describe.skip('a', f)",
    "test.describe.skip('a', f)", "test.describe.fixme('a', f)", "test.describe.serial.skip('a', f)", 'test.skip (true)'];
  for (const f of forms) assert.equal(skipsIn(`x\n  ${f};\n`).length, 1, f);
  assert.deepEqual(skipsIn("x\n  test.skip(true, 'no');").map((s) => [s.line, s.at]), [[2, "test.skip(true, 'no');"]]);
  for (const f of ["test('a', f)", "test.describe('a', f)", 'test.skipped(', 'contest.skip_(', "test.only('a', f)", 'latest.skip']) {
    assert.equal(skipsIn(f).length, 0, f);
  }
});

test('the files are read: frontend/tests/ holds browser specs', () => {
  const files = walk(TESTS).map((p) => relative(ROOT, p));
  assert.ok(files.includes('frontend/tests/e2e/public_journey.spec.js'));
  assert.ok(files.length > 20, `${files.length} files`);
});

test('every skip under frontend/tests/ is on the allowlist, with the issue that removes it', () => {
  const unlisted = skips().filter((s) => !ALLOWED.some((e) => allows(e, s)));
  assert.deepEqual(unlisted.map((s) => `${s.file}:${s.line} ${s.at}`), [],
    'a skipped browser case needs an open issue and an entry in ALLOWED (frontend/test/e2e_skip_allowlist_10245.test.mjs)');
});

test('every allowlist entry still names exactly one skip, and cites an issue', () => {
  const all = skips();
  for (const e of ALLOWED) {
    assert.ok(Number.isInteger(e.issue) && e.issue > 0, `${e.file}: an issue number`);
    assert.ok(e.why, `${e.file}: why`);
    const hits = all.filter((s) => allows(e, s));
    assert.equal(hits.length, 1, `stale or ambiguous entry (${hits.length} matches): ${e.file} — ${e.fragment}`);
  }
});

test('D8537 G1 (#10245) runs: no skip in public_journey.spec.js names it, and its case is a test', () => {
  const spec = readFileSync(join(TESTS, 'e2e/public_journey.spec.js'), 'utf8');
  const g1 = skipsIn(spec).filter((s) => /G1|main heading or first field/.test(s.at));
  assert.deepEqual(g1, [], 'the G1 case must run');
  assert.match(spec, /\n {4}test\('arriving at a public page moves focus to its main heading or first field \(D8537 G1, #10245\)'/);
  const g2 = ALLOWED.find((e) => e.issue === 10246);
  assert.ok(g2 && skipsIn(spec).some((s) => s.at.includes(g2.fragment)), 'G2 stays skipped against #10246');
});
