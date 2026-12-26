#!/usr/bin/env node
// D10275 (#10275): rehearse the interval a production release really crosses, from the live Worker's commit and
// production's own pending plan. REPORT ONLY (the owner's answer A, 2026-12-13): it writes evidence and a job-summary
// section and always exits 0. It never says passed about something it could not read: that is `unknown`.
//
//   node scripts/release-window-live.mjs rehearse <evidence dir>
//       Before any write. Reads previous-deployments.json, migration-plan.log and rollback-class.json, fetches the
//       live commit and runs release-window-rehearsal.mjs on exactly the pending files. Needs no Cloudflare credential.
//   node scripts/release-window-live.mjs recheck <evidence dir>
//       At the final admission. Reads final-deployments.json, final-migration-plan.log and marks the report stale
//       when the live version or the plan is no longer the one rehearsed.
//
// Writes live-window/live-window.json and .md, beside the rehearsal's own release-window.json and .md. The verdict is
// `pass`, `fail`, `unknown` or `stale`. The rules are in lib/releaseWindow.mjs.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { intervalChanges, liveInterval, renderLiveWindow } from './lib/releaseWindow.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const json = (text) => { const t = String(text ?? ''); const at = t.search(/[[{]/); try { return at < 0 ? null : JSON.parse(t.slice(at)); } catch { return null; } };

const [command, evidence] = process.argv.slice(2);
if (!['rehearse', 'recheck'].includes(command) || !evidence) {
  console.log('usage: node scripts/release-window-live.mjs rehearse|recheck <evidence dir>');
  process.exit(0);
}
const out = join(evidence, 'live-window');
const at = (name) => join(evidence, name);

function write(record) {
  mkdirSync(out, { recursive: true });
  const md = renderLiveWindow(record);
  writeFileSync(join(out, 'live-window.json'), `${JSON.stringify(record, null, 2)}\n`);
  writeFileSync(join(out, 'live-window.md'), md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${md}`);
  process.stdout.write(md);
}

function rehearseLive() {
  const interval = liveInterval({ deployments: json(read(at('previous-deployments.json'))), planLog: read(at('migration-plan.log')), rollbackClass: json(read(at('rollback-class.json'))) });
  const candidate = process.env.GITHUB_SHA ?? null;
  if (interval.status !== 'known') return { verdict: 'unknown', candidate, interval, reasons: interval.reasons };
  const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 120_000 }).status === 0;
  // The deploy checks out one commit. The repository is public, so the live one needs no credential.
  if (!git(['cat-file', '-e', `${interval.commit}^{commit}`]) && !git(['fetch', '--no-tags', '--quiet', '--depth=1', 'origin', interval.commit])) {
    return { verdict: 'unknown', candidate, interval, reasons: ['the live commit could not be fetched'] };
  }
  mkdirSync(out, { recursive: true });
  const pending = join(out, 'pending.json');
  writeFileSync(pending, `${JSON.stringify(interval.pending, null, 2)}\n`);
  // Only what the rehearsal needs reaches it: no token, and not this job's summary (the section below cites it).
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '' };
  const deps = process.env.LIVE_WINDOW_BASE_DEPS === 'link' ? 'link' : 'install';
  const r = spawnSync(process.execPath, ['scripts/release-window-rehearsal.mjs', '--base', interval.commit, '--out', out, '--pending', pending, '--base-deps', deps], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] });
  const report = json(read(join(out, 'release-window.json')));
  // A rehearsal that crashed, or reported on another base, proves nothing either way.
  if (report?.base_sha !== interval.commit || !['pass', 'fail'].includes(report?.verdict) || (r.status === 0) !== (report.verdict === 'pass')) {
    return { verdict: 'unknown', candidate, interval, reasons: ['the rehearsal did not finish'] };
  }
  return { verdict: report.verdict, candidate, interval, reasons: report.first_failure ? [`step ${report.first_failure.step}: ${report.first_failure.reason}`] : [], notes: report.notes };
}

function recheck() {
  const record = json(read(join(out, 'live-window.json')));
  if (!record?.verdict) return { verdict: 'unknown', candidate: process.env.GITHUB_SHA ?? null, interval: null, reasons: ['no rehearsal was recorded before the final admission'] };
  if (record.verdict === 'unknown') return { ...record, rechecked: true };
  const changes = intervalChanges(record.interval, { deployments: json(read(at('final-deployments.json'))), planLog: read(at('final-migration-plan.log')) });
  return changes.length ? { ...record, verdict: 'stale', rehearsed_verdict: record.verdict, reasons: changes, rechecked: true } : { ...record, rechecked: true };
}

try { write(command === 'rehearse' ? rehearseLive() : recheck()); } catch (e) {
  // Report only: a fault here is recorded as unknown and never fails the release.
  try { write({ verdict: 'unknown', candidate: process.env.GITHUB_SHA ?? null, interval: null, reasons: [`the ${command} step failed (${e?.name ?? 'error'})`] }); } catch { console.log('[live-window] nothing could be recorded'); }
}
