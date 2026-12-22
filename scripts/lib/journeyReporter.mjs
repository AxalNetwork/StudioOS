/**
 * D10667 (#10667): a node:test reporter that writes one JSON line per finished test, with how it ended. A test that was
 * skipped, marked todo or cancelled says so; none of the three is a pass.
 */
import { isAbsolute, relative } from 'node:path';

const CANCELLED = new Set(['cancelledByParent', 'testAborted', 'testTimeoutFailure']);
export function resultOf(type, data) {
  if (data.skip !== undefined || data.todo !== undefined) return 'skipped';
  if (type === 'test:pass') return 'passed';
  return CANCELLED.has(data.details?.error?.failureType) ? 'cancelled' : 'failed';
}

export default async function* journeyReporter(source) {
  for await (const { type, data } of source) {
    if ((type !== 'test:pass' && type !== 'test:fail') || data.details?.type === 'suite' || !data.file) continue;
    const file = isAbsolute(data.file) ? relative(process.cwd(), data.file) : data.file;
    yield `${JSON.stringify({ file, title: data.name, result: resultOf(type, data) })}\n`;
  }
}
