/**
 * D9174 (#9174) — every container image the repository builds is watched by Dependabot, and every
 * image workflow scans the image it builds.
 *
 *   · each directory with a Dockerfile has a `docker` entry (its digest-pinned base image);
 *   · each package.json or requirements.txt the Dockerfile copies or mounts into the image has an
 *     npm or pip entry for its own directory;
 *   · each `*-image.yml` workflow scans its image (Trivy, or the workspace image's own scanner),
 *     and the meeting-bot scan installs a checksum-verified Trivy and fails on HIGH or CRITICAL.
 *
 * A new image, or a new manifest an image ships, fails here until Dependabot watches it.
 *
 *   node --test frontend/test/image_dependency_coverage_9174.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { parse } from 'yaml';

const ROOT = new URL('../../', import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const SKIP = new Set(['node_modules', '.git', 'docs', 'dist', '.cache', 'attached_assets']);

function dockerfiles(dir = '') {
  const out = [];
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...dockerfiles(rel));
    else if (e.name === 'Dockerfile') out.push(rel);
  }
  return out;
}

/** The manifests an image installs: package.json or requirements.txt files its Dockerfile copies or mounts. */
export function shippedManifests(dockerfilePath, src) {
  const dir = dirname(dockerfilePath);
  const found = new Set();
  for (const m of src.matchAll(/(?:^COPY[^\n]*?|source=)((?:[\w.-]+\/)*(?:package\.json|requirements\.txt))/gm)) {
    const rel = posix.normalize(posix.join(dir, m[1]));
    if (existsSync(join(ROOT, rel))) found.add(rel);
  }
  return [...found];
}

const norm = (d) => `/${String(d).replace(/^\/+|\/+$/g, '')}`.replace(/^\/$/, '/');
function watched(config) {
  const by = {};
  for (const u of config.updates || []) {
    const dirs = [...(u.directories || []), ...(u.directory ? [u.directory] : [])].map(norm);
    (by[u['package-ecosystem']] ||= new Set());
    for (const d of dirs) by[u['package-ecosystem']].add(d);
  }
  return by;
}

const CONFIG = parse(read('.github/dependabot.yml'));
const IMAGES = dockerfiles();

test('the repository builds the three images this test knows of', () => {
  // A new Dockerfile is picked up by the checks below; this only proves the walk finds them.
  for (const d of ['meeting-bot/Dockerfile', 'agent-compute/Dockerfile', 'workspace-engine/container/Dockerfile']) assert.ok(IMAGES.includes(d), d);
});

test('every image directory has a docker entry for its base image', () => {
  // Mutation checked: the docker entry's /agent-compute directory removed → this fails.
  const by = watched(CONFIG);
  for (const f of IMAGES) assert.ok(by.docker?.has(norm(dirname(f))), `${f}: no docker entry in dependabot.yml`);
});

test('every package.json and requirements.txt an image ships has its npm or pip entry', () => {
  // Mutation checked: the pip /meeting-bot/zoom directory removed → this fails; so does the npm /meeting-bot entry.
  const by = watched(CONFIG);
  const shipped = IMAGES.flatMap((f) => shippedManifests(f, read(f)));
  assert.ok(shipped.includes('meeting-bot/package.json'), 'the walk reads COPY lines');
  assert.ok(shipped.includes('meeting-bot/zoom/requirements.txt'));
  assert.ok(shipped.includes('agent-compute/requirements.txt'), 'the walk reads bind mounts');
  for (const m of shipped) {
    const eco = m.endsWith('package.json') ? 'npm' : 'pip';
    assert.ok(by[eco]?.has(norm(dirname(m))), `${m}: no ${eco} entry in dependabot.yml`);
  }
});

test('the new entries keep the house cooldown, a group and declared labels', () => {
  const labels = new Set([...read('.github/labels.yml').matchAll(/^- name: "([^"]+)"/gm)].map((m) => m[1]));
  for (const u of CONFIG.updates) {
    assert.ok(u.cooldown?.['default-days'] >= 7, `${u['package-ecosystem']} ${u.directory || u.directories}: cooldown`);
    for (const l of u.labels || []) assert.ok(labels.has(l), `label ${l} is declared`);
  }
  const added = CONFIG.updates.filter((u) => ['docker'].includes(u['package-ecosystem']) || norm(u.directory || '') === '/meeting-bot'
    || (u.directories || []).some((d) => norm(d) === '/meeting-bot/zoom'));
  assert.equal(added.length, 3);
  for (const u of added) assert.ok(u.groups && Object.keys(u.groups).length, 'grouped');
});

test('every image workflow scans the image it builds', () => {
  // Mutation checked: the meeting-bot scan step removed → this fails.
  const flows = readdirSync(join(ROOT, '.github/workflows')).filter((f) => /-image\.ya?ml$/.test(f));
  assert.ok(flows.length >= 3);
  for (const f of flows) {
    const src = read(`.github/workflows/${f}`);
    assert.match(src, /trivy image|--trivy|scan-image\.mjs/, `${f}: no image scan step`);
  }
});

test('the meeting-bot scan is checksum-verified Trivy on the built image, failing on HIGH or CRITICAL', () => {
  // Mutation checked: `--exit-code 1` dropped, and `sha256sum --check` dropped → each fails.
  const wf = parse(read('.github/workflows/meeting-bot-image.yml'));
  const steps = wf.jobs.validate.steps;
  const at = (name) => steps.findIndex((s) => s.name === name);
  const install = steps[at('Install checksum-verified scanner')], scan = steps[at('Scan the runtime image (fails on HIGH or CRITICAL)')];
  assert.ok(install && scan, 'both steps exist');
  assert.match(install.run, /sha256sum --check/);
  assert.equal(install.env.TRIVY_VERSION, parse(read('.github/workflows/agent-compute-image.yml')).jobs[Object.keys(parse(read('.github/workflows/agent-compute-image.yml')).jobs)[0]].steps.find((s) => s.name === 'Install checksum-verified scanner').env.TRIVY_VERSION, 'the same Trivy as agent-compute');
  assert.match(scan.run, /--severity HIGH,CRITICAL/);
  assert.match(scan.run, /--exit-code 1/);
  assert.equal(scan.env.IMAGE, '${{ steps.runtime.outputs.image }}');
  assert.ok(at('Build actual runtime image (never publish from a PR)') < at('Install checksum-verified scanner'), 'scans after the build');
  assert.ok(!('publish' in wf.jobs) || !JSON.stringify(wf.jobs.publish).includes('trivy'), 'the scan gates the PR job, before anything is published');
  // A failed scan lists its findings in the log (`trivy convert --format table`), not only in the artifact.
  const list = steps.find((s) => s.name === "List the scan's findings");
  assert.ok(list && list.if === 'failure()' && /trivy convert --format table/.test(list.run));
});
