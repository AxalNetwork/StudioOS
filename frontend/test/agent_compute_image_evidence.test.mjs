/**
 * D10419: the compute image check captures before it decides.
 *
 * `scripts/check-agent-compute-image.py` runs here against stub `docker` and
 * `trivy` executables: no network, no Docker daemon, no real image. Each case
 * sets the stubs' behaviour and reads what the script left in its output
 * directory: `scan.json`, `sbom.json`, `phase-status.json` and its exit code.
 *
 *   node --test frontend/test/agent_compute_image_evidence.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = join(ROOT, 'scripts/check-agent-compute-image.py');

// One stub for both tools; STUB_MODE picks the failure. Every value is synthetic.
const STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const mode = process.env.STUB_MODE || 'clean';
const tool = path.basename(process.argv[1]);
const a = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, tool + ' ' + a.join(' ') + '\\n');
const arg = (name) => { const i = a.indexOf(name); return i < 0 ? undefined : a[i + 1]; };
if (tool === 'docker') {
  if (a[0] === 'build') process.exit(mode === 'buildfail' ? 1 : 0);
  if (a[0] === 'image' && a[1] === 'inspect') { console.log(JSON.stringify([{ Id: 'sha256:' + 'a'.repeat(64), Size: 1234 }])); process.exit(0); }
  if (a[0] === 'run' && a.includes('/tests/test_runner.py')) process.exit(0);
  if (a[0] === 'run') { console.log(JSON.stringify({ outcome: 'succeeded', cpu_ms: 1, wall_ms: 2, peak_rss_bytes: 3 })); process.exit(0); }
  process.exit(2);
}
if (a[0] === '--version') { console.log(JSON.stringify({ Version: '0.0.0-stub', VulnerabilityDB: { Version: 2, UpdatedAt: '2026-12-01T00:00:00Z', NextUpdate: '2026-12-02T00:00:00Z', DownloadedAt: '2026-12-01T01:00:00Z' } })); process.exit(0); }
const out = arg('--output');
if (arg('--format') === 'json') {
  const vulns = mode === 'high' ? [{ VulnerabilityID: 'CVE-0000-00001', Severity: 'HIGH', PkgName: 'synthetic-lib', InstalledVersion: '1.0', FixedVersion: '1.1' }] : [];
  fs.writeFileSync(out, JSON.stringify({ Metadata: { OS: { Family: 'debian', Name: '12' } }, Results: [{ Target: 'synthetic', Vulnerabilities: vulns }] }));
  process.exit(vulns.length ? Number(arg('--exit-code') || 0) : 0);
}
if (arg('--format') === 'cyclonedx') {
  if (mode !== 'nosbom') fs.writeFileSync(out, JSON.stringify({ bomFormat: 'CycloneDX', components: [] }));
  process.exit(0);
}
process.exit(2);
`;

function run(mode) {
  const dir = mkdtempSync(join(tmpdir(), 'compute-evidence-'));
  const bin = join(dir, 'bin'); spawnSync('mkdir', [bin]);
  for (const tool of ['docker', 'trivy']) { writeFileSync(join(bin, tool), STUB); chmodSync(join(bin, tool), 0o755); }
  const output = join(dir, 'out'), log = join(dir, 'calls.log');
  const r = spawnSync('python3', [SCRIPT, '--trivy', join(bin, 'trivy'), '--output', output], {
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, STUB_MODE: mode, STUB_LOG: log }, encoding: 'utf8',
  });
  const read = (name) => (existsSync(join(output, name)) ? JSON.parse(readFileSync(join(output, name), 'utf8')) : null);
  return { code: r.status, stderr: r.stderr, status: read('phase-status.json'), has: (name) => existsSync(join(output, name)), evidence: read('evidence.json') };
}
const states = (status) => Object.fromEntries(Object.entries(status.phases).map(([k, v]) => [k, v.status]));

test('a clean image passes every phase, exits 0 and records what it scanned with', () => {
  const r = run('clean');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(states(r.status), { build: 'passed', isolation_tests: 'passed', scan: 'passed', sbom: 'passed', profile: 'passed' });
  assert.equal(r.status.verdict, 'passed');
  assert.ok(r.has('scan.json') && r.has('sbom.json'));
  // Two runs compare by image, scanner version and vulnerability database.
  assert.equal(r.evidence.local_image_id, 'sha256:' + 'a'.repeat(64));
  assert.equal(r.evidence.scanner.version, '0.0.0-stub');
  assert.equal(r.evidence.scanner.vulnerability_db.UpdatedAt, '2026-12-01T00:00:00Z');
  assert.equal(r.evidence.samples.length, 6);
});

test('a HIGH finding still fails the run, but only after the scan report and the SBOM are written', () => {
  const r = run('high');
  assert.notEqual(r.code, 0);
  assert.ok(r.has('scan.json'), 'the scan report is kept');
  assert.ok(r.has('sbom.json'), 'the SBOM is generated even though the scan found a blocking finding');
  assert.equal(r.status.phases.scan.status, 'failed');
  assert.deepEqual(r.status.failing_phases, ['scan']);
  assert.deepEqual(r.status.phases.scan.findings.map((f) => [f.id, f.severity]), [['CVE-0000-00001', 'HIGH']]);
  assert.equal(r.status.phases.sbom.status, 'passed');
  assert.equal(r.status.phases.profile.status, 'passed', 'the profile runs as designed');
  assert.match(r.stderr, /phase scan: failed/, 'the log names the failing phase without the artifact');
  assert.match(r.stderr, /HIGH CVE-0000-00001 synthetic-lib 1\.0 \(fixed: 1\.1\)/);
  assert.match(r.stderr, /verdict: failed/);
});

test('a scanner that writes no SBOM is recorded as absent, never as passed, and fails the run', () => {
  const r = run('nosbom');
  assert.notEqual(r.code, 0);
  assert.ok(!r.has('sbom.json'));
  assert.equal(r.status.phases.sbom.status, 'absent');
  assert.equal(r.status.verdict, 'failed');
});

test('a failed build still leaves phase-status.json, naming the build as what stopped every later phase', () => {
  const r = run('buildfail');
  assert.notEqual(r.code, 0);
  assert.equal(r.status.phases.build.status, 'failed');
  for (const phase of ['isolation_tests', 'scan', 'sbom', 'profile']) {
    assert.deepEqual(r.status.phases[phase], { status: 'not_run', stopped_by: 'build' }, phase);
  }
  assert.ok(!r.has('scan.json') && !r.has('evidence.json'));
});
