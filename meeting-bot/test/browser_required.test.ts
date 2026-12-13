/**
 * #10242: `MEETING_BOT_BROWSER_REQUIRED` turns a missing browser from a skip into a failure. Without it a
 * browser file still skips by name (the suite job installs no browser); with it, and a `CHROMIUM_PATH` that
 * names no file, the same file exits non-zero. No browser is launched here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserRequired } from './_meet_browser.ts';

const DIR = fileURLToPath(new URL('..', import.meta.url));
const runFile = (env: Record<string, string>) => {
  const base = { ...process.env };
  delete base.MEETING_BOT_BROWSER_REQUIRED;
  delete base.PW_CHROMIUM_PATH;
  delete base.NODE_TEST_CONTEXT; // else the child reports to this runner, not as TAP
  return spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', '--test-reporter=tap', 'test/meet_adapter.test.ts'], {
    cwd: DIR, encoding: 'utf8', env: { ...base, CHROMIUM_PATH: '/nonexistent/chromium', ...env },
  });
};

test('browserRequired: any non-empty value but "0" or "false"', () => {
  assert.equal(browserRequired({}), false);
  assert.equal(browserRequired({ MEETING_BOT_BROWSER_REQUIRED: '' }), false);
  assert.equal(browserRequired({ MEETING_BOT_BROWSER_REQUIRED: '0' }), false);
  assert.equal(browserRequired({ MEETING_BOT_BROWSER_REQUIRED: ' False ' }), false);
  assert.equal(browserRequired({ MEETING_BOT_BROWSER_REQUIRED: '1' }), true);
  assert.equal(browserRequired({ MEETING_BOT_BROWSER_REQUIRED: 'true' }), true);
});

test('without the switch a missing browser skips by name and exits 0', () => {
  const r = runFile({});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /# skipped [1-9]/);
  assert.match(r.stdout, /# fail 0/);
});

test('with the switch a missing browser fails the file and exits non-zero, naming the switch', () => {
  const r = runFile({ MEETING_BOT_BROWSER_REQUIRED: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /MEETING_BOT_BROWSER_REQUIRED is set and no Chromium/);
  assert.match(r.stdout, /# skipped 0/);
});
