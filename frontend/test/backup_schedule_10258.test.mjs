// D10258 (#10258): the D1 backup runs twice a day, 12 h apart, and two exports of one database never overlap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { parse } = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url))('yaml');
const source = readFileSync(new URL('../../.github/workflows/backup-d1.yml', import.meta.url), 'utf8');
const wf = parse(source);

/** Minutes after midnight UTC for a daily `M H * * *` cron, or null for any other shape. */
const daily = (cron) => {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron);
  return m ? Number(m[2]) * 60 + Number(m[1]) : null;
};

test('at least two daily crons, every pair at least 8 h apart around the clock', () => {
  const at = (wf.on.schedule || []).map((s) => daily(s.cron));
  assert.ok(at.length >= 2, 'two or more schedules');
  assert.ok(at.every((m) => m !== null), 'each is a daily cron');
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
    const apart = Math.abs(at[i] - at[j]);
    assert.ok(Math.min(apart, 1440 - apart) >= 8 * 60, `${wf.on.schedule[i].cron} and ${wf.on.schedule[j].cron} are 8 h or more apart`);
  }
  assert.deepEqual(wf.on.schedule.map((s) => s.cron), ['10 2 * * *', '10 14 * * *']);
});

test('a non-cancelling concurrency group keyed by the database, the same expression as TARGET_DB', () => {
  assert.equal(wf.concurrency?.['cancel-in-progress'], false, 'a started export is never cancelled');
  const key = "github.event.inputs.target_db || 'studioos-db'";
  assert.equal(wf.concurrency?.group, `backup-d1-\${{ ${key} }}`);
  assert.equal(wf.env.TARGET_DB, `\${{ ${key} }}`);
});

test('manual dispatch, the production-backup environment and main-only guard are unchanged', () => {
  assert.ok(wf.on.workflow_dispatch?.inputs?.target_db, 'target_db stays a dispatch input');
  assert.equal(wf.jobs.backup.environment, 'production-backup');
  assert.match(wf.jobs.backup.if, /github\.ref == 'refs\/heads\/main'/);
  assert.deepEqual(wf.permissions, {});
});

test('the header states the cadence and that the RPO is measured from the export start', () => {
  assert.match(source, /^# Schedule: 02:10 and 14:10 UTC daily \(D10258\)\. RPO commitment: 24 hours$/m);
  assert.match(source, /measured from its export's start \(the\n# manifest's and heartbeat's `exported_at`\), never from the run's start,\n# completion or upload/);
  assert.doesNotMatch(source, /Schedule: 02:10 UTC daily\./);
});

test('the step that stamps exported_at keeps the name the ops-schedules reporter reads', async () => {
  const { EXPORT_STEP } = await import('../../scripts/lib/backupRecoveryPoints.mjs');
  const step = wf.jobs.backup.steps.find((s) => EXPORT_STEP.test(String(s.name)));
  assert.ok(step, 'the bookmark step is found by EXPORT_STEP');
  assert.match(step.run.split('\n')[0], /^echo "started_at=\$\(date -u \+%FT%TZ\)" >> "\$GITHUB_OUTPUT"$/, 'its first command stamps the export start');
  const manifest = wf.jobs.backup.steps.find((s) => /Build the backup's manifest/.test(String(s.name)));
  assert.equal(manifest.env.EXPORT_STARTED_AT, '${{ steps.bookmark.outputs.started_at }}');
});

test('a failed upload is never a recovery point: the manifest and heartbeat come only after a matching readback', () => {
  const steps = wf.jobs.backup.steps.map((s) => String(s.name));
  const at = (re) => steps.findIndex((n) => re.test(n));
  const [exp, upload, readback, heartbeat] = [/^Export D1/, /^Upload to R2/, /^Read the upload back/, /^Write D1 heartbeat marker$/].map(at);
  assert.ok(exp >= 0 && exp < upload && upload < readback && readback < heartbeat, 'export, upload, readback, then heartbeat');
  const rb = wf.jobs.backup.steps[readback];
  assert.equal(rb.if, undefined, 'the readback runs only when the upload succeeded');
  assert.match(rb.run, /if \[\[ "\$\{WANT\}" != "\$\{GOT\}" \]\]; then[\s\S]*?exit 1\n\s*fi[\s\S]*manifest\.json/, 'a sha256 mismatch exits before the manifest is put');
  assert.equal(wf.jobs.backup.steps[heartbeat].if, undefined, 'no always() or failure() on the heartbeat: a failed step before it skips it');
  // A failed run is then not a recovery point for the ops-schedules check (backupRecoveryPoints.test.mjs).
});
