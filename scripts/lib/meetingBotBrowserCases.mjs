// #10242: the meeting bot's browser fixture cases, compared with the committed list
// (meeting-bot/test/browser-cases.json). The image's browser step runs the five browser files with
// meeting-bot/test/_case_reporter.mjs; every listed case must be reported exactly once, as passed. A
// missing, extra, repeated, skipped, todo or failed case is a problem, so a deleted case, a `{ skip: true }`
// or a file that no longer loads turns the step red.

/** The files the step runs, in order. */
export const BROWSER_FILES = Object.freeze([
  'meet_adapter.test.ts',
  'meet_signin.test.ts',
  'meet_selectors.test.ts',
  'teams_page_driver.test.ts',
  'diagnose_teams.test.ts',
]);

/** One case's identity: its file and its name, with nesting for a subtest. */
export const caseKey = (c) => `${c.file} :: ${c.name}${c.nesting > 0 ? ` (subtest, depth ${c.nesting})` : ''}`;

/** Parses the reporter's JSON lines; a line that is not one is returned as unreadable. */
export function parseResults(text) {
  const cases = [];
  const unreadable = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const c = JSON.parse(line);
      if (typeof c?.name !== 'string' || typeof c?.outcome !== 'string') throw new Error('shape');
      cases.push({ file: c.file ?? null, name: c.name, nesting: Number(c.nesting) || 0, outcome: c.outcome });
    } catch { unreadable.push(line.slice(0, 200)); }
  }
  return { cases, unreadable };
}

/**
 * Compares the expected case keys with the reported cases.
 * @param {string[]} expected
 * @param {{ cases: {file: string|null, name: string, nesting: number, outcome: string}[], unreadable: string[] }} results
 * @returns {{ ok: boolean, passed: number, problems: string[] }}
 */
export function compareCases(expected, results) {
  const problems = [];
  const want = new Set(expected);
  if (want.size !== expected.length) problems.push('the expected list names a case twice');
  const seen = new Map();
  for (const c of results.cases) {
    const key = caseKey(c);
    seen.set(key, [...(seen.get(key) ?? []), c.outcome]);
  }
  let passed = 0;
  for (const key of expected) {
    const outcomes = seen.get(key);
    if (!outcomes) problems.push(`missing: ${key}`);
    else if (outcomes.length > 1) problems.push(`reported ${outcomes.length} times: ${key}`);
    else if (outcomes[0] !== 'pass') problems.push(`${outcomes[0] === 'fail' ? 'failed' : outcomes[0] === 'skip' ? 'skipped' : outcomes[0]}: ${key}`);
    else passed += 1;
  }
  for (const [key, outcomes] of seen) if (!want.has(key)) problems.push(`not in the list (${outcomes.join(', ')}): ${key}`);
  for (const line of results.unreadable) problems.push(`unreadable result line: ${line}`);
  if (!results.cases.length) problems.push('no case was reported');
  return { ok: problems.length === 0, passed, problems };
}

/** The list a fully passing run would commit: every reported case key, in the order reported. */
export function listFrom(results) {
  const failing = results.cases.filter((c) => c.outcome !== 'pass');
  if (failing.length || results.unreadable.length) throw new Error(`a list is written only from a run where every case passed (${failing.length} did not)`);
  return [...new Set(results.cases.map(caseKey))];
}
