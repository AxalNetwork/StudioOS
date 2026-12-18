// #10443 — the incident runbook must separate mitigated from recovered and
// name the checks that have to pass (for a soak) before "Resolved" is posted.
// This test reads `documentation/operations/INCIDENT_RESPONSE.md` and fails
// when the Recovery verification section is missing, when the Resolved
// template lacks an evidence line for any of the four checks, when no soak
// length is stated, or when a cited script or document path does not exist.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/incident_recovery_verification.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const RUNBOOK_PATH = 'documentation/operations/INCIDENT_RESPONSE.md';
const RUNBOOK = readFileSync(RUNBOOK_PATH, 'utf8');
const OBSERVABILITY = readFileSync('documentation/operations/PLATFORM_OBSERVABILITY.md', 'utf8');

/** The text of one `## `-level (or deeper) section, up to the next heading of the same level. */
function section(md, heading) {
  const start = md.indexOf(heading);
  if (start === -1) return null;
  const level = heading.match(/^#+/)[0];
  const rest = md.slice(start);
  const next = rest.indexOf(`\n${level} `, 1);
  return next === -1 ? rest : rest.slice(0, next);
}

test('a Recovery verification section separates mitigated from recovered', () => {
  const rv = section(RUNBOOK, '## Recovery verification');
  assert.ok(rv, 'the runbook has no Recovery verification section');
  assert.match(rv, /\*\*Mitigated\*\*/, 'it defines the mitigated state');
  assert.match(rv, /\*\*Recovered\*\*/, 'it defines the recovered state');
});

test('the Resolved template carries one evidence line for each of the four checks', () => {
  const resolved = section(RUNBOOK, '### Resolved');
  assert.ok(resolved, 'the runbook keeps its Resolved template');
  const lines = resolved.split('\n').filter((l) => l.startsWith('> - '));
  assert.equal(lines.length, 4, `Resolved must carry exactly four evidence lines, found ${lines.length}`);
  const block = lines.join('\n');
  assert.match(block, /Smoke:.*check-spa-live\.mjs/s, 'an evidence line for the live smoke');
  assert.match(block, /Telemetry:.*7\.4/s, 'an evidence line for telemetry being readable');
  assert.match(block, /Queues:.*dead letters/s, 'an evidence line for queues and dead letters');
  assert.match(block, /Platform Health:.*soak/s, 'an evidence line for Platform Health holding for the soak');
});

test('a Mitigated template exists for the time in between, and never claims recovery', () => {
  const mitigated = section(RUNBOOK, '### Mitigated');
  assert.ok(mitigated, 'no Mitigated status template');
  const flat = mitigated.replace(/>\s*/g, ' ').replace(/\s+/g, ' ');
  assert.match(flat, /not yet recovered|not yet "Resolved"/i, 'it must not read as a recovery');
});

test('a soak length is stated per severity', () => {
  const rv = section(RUNBOOK, '## Recovery verification');
  assert.ok(rv);
  for (const sev of ['SEV-1', 'SEV-2', 'SEV-3']) {
    assert.match(rv, new RegExp(`${sev}[^\\n]*\\d+\\s*minutes`), `a soak length for ${sev}`);
  }
  assert.match(rv, /SEV-4/, 'SEV-4 is named (its soak may be none)');
});

test('every script and document path cited in the section exists, and so do the cited anchors', () => {
  const rv = section(RUNBOOK, '## Recovery verification');
  assert.ok(rv);
  const cited = new Set();
  for (const m of rv.matchAll(/`((?:scripts|documentation)\/[^`]+)`/g)) cited.add(m[1]);
  for (const m of rv.matchAll(/\]\(([^)]+\.md)\)/g)) {
    cited.add(m[1].startsWith('documentation/') ? m[1] : resolve(dirname(RUNBOOK_PATH), m[1]));
  }
  assert.ok(cited.size > 0, 'the section cites no checkable path');
  for (const p of cited) {
    assert.ok(existsSync(p), `cited path does not exist: ${p}`);
  }
  for (const anchor of ['## 5.3', '### 7.3', '### 7.4']) {
    assert.ok(OBSERVABILITY.includes(`${anchor} `), `PLATFORM_OBSERVABILITY.md keeps the cited anchor ${anchor}`);
  }
});

test('the section points a stuck or partial release at DEPLOY.md, and the Change Log records the change', () => {
  const rv = section(RUNBOOK, '## Recovery verification');
  assert.ok(rv);
  assert.match(rv, /\]\(DEPLOY\.md\)/, 'the stuck-release pointer');
  const log = section(RUNBOOK, '## Change Log');
  assert.match(log, /#10443/, 'a Change Log line names the change');
});
