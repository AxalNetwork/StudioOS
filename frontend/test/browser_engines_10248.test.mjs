// D10248 (#10248): the Firefox and WebKit run stays what it says it is. Its config has exactly those two projects and
// can never be pointed at Chromium; its workflow runs that config after checking both engines exist, on main, daily
// and by hand, and never on a pull request (owner answer C).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import config from '../tests/engines/playwright.config.mjs';

const { parse } = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url))('yaml');
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const CONFIG = 'frontend/tests/engines/playwright.config.mjs';
const SPEC = 'frontend/tests/engines/sign_in_engines_10248.spec.mjs';
const workflow = parse(read('.github/workflows/browser-engines.yml'));
const steps = workflow.jobs.engines.steps;
const at = (re) => steps.findIndex((s) => re.test(s.run ?? ''));

test('the config has exactly the firefox and webkit projects, each on its own engine', () => {
  assert.deepEqual(config.projects.map((p) => [p.name, p.use.browserName ?? p.use.defaultBrowserType]), [['firefox', 'firefox'], ['webkit', 'webkit']]);
  assert.doesNotMatch(code(read(CONFIG)), /executablePath|PW_CHROMIUM_PATH|chromium|launchOptions|channel/i);
  assert.equal(config.retries, 0);
});

test('the run takes no screenshots and no pixel assertions', () => {
  assert.equal(config.use.screenshot, 'off');
  assert.doesNotMatch(code(read(SPEC)), /screenshot/i);
});

test('the spec covers email-link sign-in, the four lanes, recovery and a dashboard, and says what it is', () => {
  const spec = read(SPEC);
  assert.match(spec, /DESKTOP ENGINE EMULATION/);
  for (const lane of ['founder', 'investor', 'partner', 'advisor']) assert.match(code(spec), new RegExp(`\\{ lane: '${lane}'`));
  for (const title of [/test\('sign-in by the email link/, /test\(`sign-up in the \$\{lane\} lane/, /test\('recovery by email/, /test\('a signed-in founder opening \/dashboard/, /test\('the project runs the engine it is named after/]) assert.match(code(spec), title);
});

test('the workflow installs both engines, checks them, then runs this config', () => {
  const install = at(/playwright install --with-deps firefox webkit$/);
  const versions = at(/node tests\/engines\/versions\.mjs$/);
  const run = at(/playwright test -c tests\/engines\/playwright\.config\.mjs$/);
  assert.ok(install >= 0 && versions > install && run > versions, `install ${install}, versions ${versions}, run ${run}`);
  for (const i of [install, versions, run]) {
    assert.equal(steps[i]['working-directory'], 'frontend');
    assert.equal(steps[i]['continue-on-error'], undefined);
    assert.equal(steps[i].if, undefined);
  }
  const check = code(read('frontend/tests/engines/versions.mjs'));
  assert.match(check, /for \(const engine of \[firefox, webkit\]\)/);
  assert.match(check, /process\.exit\(1\)/);
});

test('it runs on main, daily and by hand, never on a pull request, with a read-only token and no secret', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ['push', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.ok(workflow.on.push.paths.includes('frontend/**'));
  assert.equal(workflow.on.schedule.length, 1);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.jobs.engines.permissions, undefined);
  assert.doesNotMatch(read('.github/workflows/browser-engines.yml'), /secrets\./);
});
