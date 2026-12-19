/**
 * #10219: the shape of one future-clock part's TAP, in counts only, so a part the reporter could not verify can be
 * diagnosed from the public job log. The nightly failed on 2026-12-11, 12-12 and 12-13 with `tap_incomplete` for
 * frontend-2-of-2 and `tests_not_executed` for one Worker part, and the only record of why was each part's artifact.
 *
 * No test name, file, message or line of output is returned (D5663): each field is a count, a boolean, or a summary
 * number the TAP printed. The fields mirror the checks in `futureClockEvidence.mjs` `inspectTap`, which this module
 * does not change: what failed is read off the shape, and `inspectTap` alone still decides.
 */
const summaryLine = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/;

export function tapShape(tap) {
  if (typeof tap !== 'string') return { readable: false };
  const lines = tap.split(/\r?\n/);
  const results = lines.flatMap(s => /^(not ok|ok) (\d+) - /.test(s) ? [Number(/^(?:not ok|ok) (\d+)/.exec(s)[1])] : []);
  const summaries = {};
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const seen = lines.map(s => summaryLine.exec(s)).filter(m => m && m[1] === name).map(m => Number(m[2]));
    summaries[name] = seen.length === 1 ? seen[0] : seen.length === 0 ? null : `x${seen.length}`;
  }
  return {
    readable: true,
    bytes: Buffer.byteLength(tap),
    lines: lines.length,
    headers: lines.filter(s => s === 'TAP version 13').length,
    plans: lines.filter(s => /^1\.\.\d+\s*$/.test(s)).map(s => Number(s.trim().slice(3))),
    results: results.length,
    numberedInOrder: results.every((n, i) => n === i + 1),
    lastResult: results.length ? results[results.length - 1] : null,
    notOk: lines.filter(s => /^not ok \d+ - /.test(s)).length,
    summaries,
    durationLine: lines.some(s => /^# duration_ms [\d.]+$/.test(s)),
    bailOut: lines.some(s => /^\s*Bail out!/.test(s)),
    skipLines: lines.filter(s => /^ok \d+ - .* # SKIP\b/.test(s)).length,
    todoLines: lines.filter(s => /^(not ok|ok) \d+ - .* # TODO\b/.test(s)).length,
    endsWithNewline: tap.endsWith('\n'),
  };
}

/** The shape of each part a discrepancy names, when its TAP was read; for the job log, never the issue or Slack. */
export function discrepancyShapes(blobs, discrepancies) {
  const parts = new Map();
  for (const d of Array.isArray(discrepancies) ? discrepancies : []) {
    const [code, ...rest] = String(d).split(':');
    const part = rest.join(':');
    if (part && ['tap_incomplete', 'tests_not_executed', 'exit_mismatch', 'artifact_corrupt'].includes(code)) parts.set(part, code);
  }
  return [...parts].map(([part, code]) => {
    const blob = (Array.isArray(blobs) ? blobs : []).find(b => b?.part === part);
    return { part, code, exitCode: Number.isInteger(blob?.manifest?.exitCode) ? blob.manifest.exitCode : null, ...tapShape(blob?.tap) };
  });
}
