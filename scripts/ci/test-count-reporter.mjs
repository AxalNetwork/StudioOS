/**
 * #10266: a node:test reporter that counts the tests each file really ran and writes one JSON
 * line: { "<file>": { tests, failed, skipped, todo, skippedSuites, todoSuites } }. Node wraps a file with no test in a
 * synthetic test named after the file path and reports "# tests 1"; that wrapper is not a test
 * here, so such a file counts 0. Suites (describe) are not tests. Used by run-counted-tests.mjs.
 */
import { resolve } from 'node:path';

export default async function* countTests(source) {
  const files = {};
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const { file, name, details, skip, todo } = event.data;
    if (!file) continue;
    const row = files[file] ||= { tests: 0, failed: 0, skipped: 0, todo: 0, skippedSuites: 0, todoSuites: 0 };
    // The wrapper is named by the path as given on the command line, relative or absolute.
    if (details?.type === 'suite' || resolve(String(name)) === file) {
      // #11071: a skipped or empty todo suite can emit no leaf events.
      if (details?.type === 'suite') {
        if (skip) row.skippedSuites++;
        if (todo) row.todoSuites++;
      }
      if (event.type === 'test:fail') row.failed++;
      continue;
    }
    row.tests++;
    if (event.type === 'test:fail') row.failed++;
    if (skip) row.skipped++;
    if (todo) row.todo++;
  }
  yield `${JSON.stringify(files)}\n`;
}
