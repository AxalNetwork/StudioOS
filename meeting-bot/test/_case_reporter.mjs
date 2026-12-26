// #10242: a node:test reporter that writes one JSON line per finished case: the file's base name, the case's
// name and nesting, and its outcome (pass, fail, skip or todo). The image's browser step runs the five
// browser files with it, and scripts/check-meeting-bot-browser-cases.mjs compares the lines with
// test/browser-cases.json. Plain JavaScript, so it loads in the runtime image without a TypeScript step.
import { basename } from 'node:path';

export default async function* caseReporter(source) {
  for await (const event of source) {
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    const d = event.data;
    const outcome = d.skip !== undefined && d.skip !== false ? 'skip'
      : d.todo !== undefined && d.todo !== false ? 'todo'
      : event.type === 'test:pass' ? 'pass' : 'fail';
    yield `${JSON.stringify({ file: d.file ? basename(d.file) : null, name: d.name, nesting: d.nesting, outcome })}\n`;
  }
}
