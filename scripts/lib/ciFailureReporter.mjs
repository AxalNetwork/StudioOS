/** D5502: node:test JSONL evidence beside TAP without assertion values or stacks. */
/** D5502 (#5502): bounded structured node:test evidence beside TAP; no assertion values or stack traces. */
import { relative, isAbsolute } from 'node:path';
import { safeFile } from './ciFailures.mjs';
export default async function* report(source) {
  // D10229: `truncated` is a whole-part problem (cancelled, over 200 failures, over 20,000 files). A nested result or
  // an over-long title makes only its own file uncertain.
  const files = new Set(); const uncertain = new Set(); let count = 0; let truncated = false;
  for await (const { type, data } of source) {
    if (type === 'test:summary' && (data.counts?.cancelled || data.cancelled)) truncated = true;
    if (!['test:pass', 'test:fail'].includes(type)) continue;
    const file = data.file && (isAbsolute(data.file) ? relative(process.cwd(), data.file) : data.file);
    if (!safeFile(file)) continue;
    if (files.size < 20000) files.add(file); else truncated = true;
    // Older Node reporters cannot prove ancestry for nested equal titles. Keep that file's diagnoses unknown (D5502).
    if (data.nesting > 0 || String(data.name).length > 240) { if (uncertain.size < 20000) uncertain.add(file); else truncated = true; }
    // #11372: node:test also emits test:fail for a failing todo test, though it never fails the run. `todo` is its
    // reason, `true`, or an empty string, so only `undefined` means a test that really failed.
    if (type === 'test:fail' && data.details?.type !== 'suite' && data.todo === undefined) {
      if (++count <= 200) yield `${JSON.stringify({ file, test: String(data.name).slice(0, 240), errorCode: data.details?.error?.cause?.code || data.details?.error?.code })}\n`;
      else truncated = true;
    }
  }
  yield `${JSON.stringify({ end: true, files: [...files], uncertainFiles: [...uncertain], complete: !truncated })}\n`;
}
