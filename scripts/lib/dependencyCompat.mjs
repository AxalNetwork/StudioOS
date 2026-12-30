/**
 * D10421 (#10421): which fast consumer contracts a dependency change must pass. Pure: the caller reads the files.
 *
 * A manifest belongs to one family, and a family names the contracts that load the bumped packages. What the map
 * cannot place is `broad`: no contract runs, and the full suite is the only answer. `broad` is never a pass.
 */

const LOCK_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const test = (...files) => ['node', '--test', ...files];
const tsTest = (...files) => ['node', '--experimental-strip-types', '--no-warnings', ...files];
const GENERATE = Object.freeze({ id: 'generated modules', cmd: ['node', 'scripts/build-generated.mjs'], paths: ['scripts/build-generated.mjs'] });
const BUILD = Object.freeze({ id: 'frontend build', cmd: ['npm', 'run', 'build'], paths: ['scripts/build-frontend.mjs', 'frontend/vite.config.js'] });

// The landing bot's own suite uses stub providers and passes with no SDK installed, so this loads the real ones and
// checks the calls `providers.mjs` makes. No key, no request.
export const LANDING_SDK_CHECK = `
const { default: Anthropic } = await import('@anthropic-ai/sdk');
const { oidcFederationProvider } = await import('@anthropic-ai/sdk/lib/credentials/oidc-federation');
const { default: OpenAI } = await import('openai');
const { GoogleGenAI } = await import('@google/genai');
const calls = {
  'Anthropic messages.create': new Anthropic({ apiKey: 'none', maxRetries: 0 }).messages?.create,
  'Anthropic oidcFederationProvider': oidcFederationProvider,
  'OpenAI responses.create': new OpenAI({ apiKey: 'none', maxRetries: 0 }).responses?.create,
  'Google models.generateContent': new GoogleGenAI({ apiKey: 'none' }).models?.generateContent,
};
const gone = Object.entries(calls).filter(([, fn]) => typeof fn !== 'function').map(([name]) => name);
if (gone.length) { console.error('Missing: ' + gone.join(', ')); process.exit(1); }
console.log(Object.keys(calls).length + ' SDK calls present');`;

/**
 * `files` are the manifests, `install` runs before the contracts, `needs` is what the workflow must provide, and each
 * contract's `paths` are the repository files it stands on. `noSkips` fails a contract whose run skipped a test.
 */
export const FAMILIES = Object.freeze([
  { id: 'worker-npm', label: 'Worker npm', files: ['cloudflare-worker/package.json', 'cloudflare-worker/package-lock.json'],
    install: [['npm', 'ci'], ['npm', 'ci', '--prefix', 'cloudflare-worker']], needs: [],
    contracts: [GENERATE,
      { id: 'Worker typecheck', cmd: ['npm', 'run', 'test:types'], paths: ['cloudflare-worker/tsconfig.json'] },
      { id: 'Agent Skills SDK adapter', noSkips: true, paths: ['cloudflare-worker/test/skills_sdk_adapter_4555.test.ts', 'cloudflare-worker/test/_ts-loader.mjs'],
        cmd: tsTest('--import', './cloudflare-worker/test/_ts-loader.mjs', '--test', 'cloudflare-worker/test/skills_sdk_adapter_4555.test.ts') }] },
  { id: 'root-npm', label: 'Root npm build tools', files: ['package.json', 'package-lock.json'],
    install: [['npm', 'ci'], ['npm', 'ci', '--prefix', 'frontend']], needs: [], contracts: [GENERATE, BUILD] },
  { id: 'frontend-npm', label: 'Frontend npm', files: ['frontend/package.json', 'frontend/package-lock.json'],
    install: [['npm', 'ci'], ['npm', 'ci', '--prefix', 'frontend']], needs: [], contracts: [GENERATE, BUILD] },
  { id: 'reviewer-sdk', label: 'Reviewer model SDKs', files: ['scripts/claude-review/package.json', 'scripts/claude-review/package-lock.json'],
    install: [['npm', 'ci', '--prefix', 'scripts/claude-review', '--ignore-scripts', '--no-audit', '--no-fund']], needs: [],
    contracts: [{ id: 'reviewer offline suite', noSkips: true, paths: ['scripts/claude-review/review.test.mjs'], cmd: test('scripts/claude-review/review.test.mjs') }] },
  { id: 'landing-bot-sdk', label: 'Landing bot model SDKs', files: ['scripts/landing-bot/model/package.json', 'scripts/landing-bot/model/package-lock.json'],
    install: [['npm', 'ci'], ['npm', 'ci', '--prefix', 'scripts/landing-bot/model', '--ignore-scripts', '--no-audit', '--no-fund']], needs: [],
    contracts: [
      { id: 'landing bot SDK calls', cwd: 'scripts/landing-bot/model', paths: ['scripts/landing-bot/model/providers.mjs'], cmd: ['node', '--input-type=module', '-e', LANDING_SDK_CHECK] },
      { id: 'landing bot offline suite', noSkips: true, paths: ['frontend/test/landing_bot_model_6473.test.mjs'], cmd: test('frontend/test/landing_bot_model_6473.test.mjs') }] },
  { id: 'root-python', label: 'Root Python (dev backend)', files: ['requirements.txt', 'pyproject.toml', 'uv.lock'],
    install: [['python3', '-m', 'pip', 'install', '--require-hashes', '-r', 'requirements.txt']], needs: ['python-3.11'],
    contracts: [{ id: 'dev backend import', paths: ['backend/app/main.py'], cmd: ['python3', '-c', "import importlib; importlib.import_module('backend.app.main'); print('ok')"],
      env: { JWT_SECRET: 'ci-only-not-a-real-secret-0123456789abcdef0123456789abcdef', DATABASE_URL: 'sqlite:///./dependency-compat.db' } }] },
  { id: 'compute-image', label: 'Compute image', files: ['agent-compute/requirements.txt'], install: [], needs: ['docker', 'trivy'],
    contracts: [{ id: 'compute image check', paths: ['scripts/check-agent-compute-image.py', 'agent-compute/Dockerfile'],
      cmd: ['python3', 'scripts/check-agent-compute-image.py', '--trivy', '{trivy}', '--output', '{evidence}/compute-image'] }] },
  { id: 'meeting-bot', label: 'Meeting bot', files: ['meeting-bot/package.json', 'meeting-bot/package-lock.json'],
    // The browser comes from the bumped Playwright itself, as in the image. Without one, 54 tests skip and say nothing.
    install: [['npm', 'ci'], ['npm', 'ci', '--prefix', 'meeting-bot'], ['npm', '--prefix', 'meeting-bot', 'exec', '--no', '--', 'playwright', 'install', '--with-deps', 'chromium']], needs: [],
    contracts: [{ id: 'meeting bot browser and typecheck', noSkips: true, paths: ['meeting-bot/test/meet_adapter.test.ts', 'meeting-bot/tsconfig.json', 'meeting-bot/Dockerfile'], cmd: ['npm', 'run', 'test:meeting-bot'] }] },
].map((f) => Object.freeze({ ...f, contracts: Object.freeze(f.contracts) })));

const MANIFEST = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[^/]*\.(?:txt|in)|pyproject\.toml|uv\.lock|poetry\.lock|Pipfile(?:\.lock)?|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|Gemfile(?:\.lock)?)$/;
const IMAGE = /(?:^|\/)(?:Dockerfile[^/]*|[^/]+\.Dockerfile)$/;
const ACTION = /^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/.+)$|(?:^|\/)action\.ya?ml$/;

/** `manifest`, `image`, `action`, or null for a file no dependency version lives in. */
export function manifestKind(path) {
  if (ACTION.test(path)) return 'action';
  if (IMAGE.test(path)) return 'image';
  return MANIFEST.test(path) ? 'manifest' : null;
}

/** The three leading numbers of a version or range, or null when it is not a plain one. */
export function parseVersion(text) {
  const m = /^(?:[\^~]|==|>=|~=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(text ?? '').trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/** Why one version move is too big for a shortcut, or null when it is a small one. */
export function moveReason({ name, from, to }) {
  const a = parseVersion(from), b = parseVersion(to);
  if (!a || !b) return `${name} ${from ?? 'absent'} to ${to ?? 'absent'} is not a plain version move`;
  if (a[0] !== b[0]) return `${name} ${from} to ${to} is a major version`;
  if (a[0] === 0 && a[1] !== b[1]) return `${name} ${from} to ${to} is a minor of a pre-1.0 package`;
  return null;
}

const changed = (before, after) => {
  const moves = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(key), to = after.get(key);
    if (from !== to) moves.push({ key, from, to });
  }
  return moves;
};

function npmManifest(before, after) {
  const read = (text) => {
    const json = JSON.parse(text), deps = new Map();
    for (const field of LOCK_FIELDS) { for (const [name, v] of Object.entries(json[field] ?? {})) deps.set(`${field}:${name}`, String(v)); delete json[field]; }
    return { deps, rest: JSON.stringify(json) };
  };
  const a = read(before), b = read(after);
  return { moves: changed(a.deps, b.deps).map(({ key, from, to }) => ({ name: key.slice(key.indexOf(':') + 1), from, to, direct: true })), other: a.rest !== b.rest };
}

/** Whether a package kept its version but not what is recorded about it: its source, its hash, an install script. */
const altered = (versions, detail) => [...versions[0]].some(([key, v]) => versions[1].get(key) === v && detail[0].get(key) !== detail[1].get(key));

// npm recomputes these from the tree (or, for `libc`, by its own version) when another package moves. Any other field counts.
const NPM_DERIVED = new Set(['dev', 'devOptional', 'optional', 'peer', 'libc']);

function npmLock(before, after) {
  const read = (text) => {
    const json = JSON.parse(text);
    if (!json.packages) throw new Error('no packages table');
    const packages = Object.entries(json.packages).filter(([at]) => at !== '');
    return {
      versions: new Map(packages.map(([at, p]) => [at, String(p.version ?? p.resolved ?? 'link')])),
      detail: new Map(packages.map(([at, p]) => [at, JSON.stringify(Object.keys(p).filter((k) => !NPM_DERIVED.has(k)).sort().map((k) => [k, p[k]]))])),
    };
  };
  const a = read(before), b = read(after);
  return { moves: changed(a.versions, b.versions).map(({ key, from, to }) => ({ name: key.slice(key.lastIndexOf('node_modules/') + 13), from, to, direct: false })),
    other: altered([a.versions, b.versions], [a.detail, b.detail]) };
}

function uvLock(before, after) {
  const read = (text) => {
    const found = new Map(), detail = new Map();
    for (const block of text.split('[[package]]').slice(1)) {
      const name = /^name = "([^"]+)"$/m.exec(block)?.[1], version = /^version = "([^"]+)"$/m.exec(block)?.[1];
      if (!name) throw new Error('a package with no name');
      found.set(name, `${found.has(name) ? `${found.get(name)} and ` : ''}${version ?? 'none'}`);
      // Where it comes from and what it hashes to. Its `dependencies` follow another package's move.
      detail.set(name, `${detail.get(name) ?? ''}${(block.match(/^source = .*$|\b(?:url|hash) = "[^"]*"/gm) ?? []).join('\n')}\n`);
    }
    if (!found.size) throw new Error('no packages');
    return { versions: found, detail };
  };
  const a = read(before), b = read(after);
  return { moves: changed(a.versions, b.versions).map(({ key, from, to }) => ({ name: key, from, to, direct: false })), other: altered([a.versions, b.versions], [a.detail, b.detail]) };
}

/** requirements.txt and pyproject.toml: one requirement per line, its hashes with it. Anything else that changed is `other`. */
function pythonLines(before, after) {
  const read = (text) => {
    const deps = new Map(), rest = [];
    let last = null;
    for (const raw of text.split('\n')) {
      const line = raw.trim().replace(/^"|",?$/g, '').replace(/\s*\\$/, '');
      const m = /^([A-Za-z0-9][\w.-]*(?:\[[\w,-]+\])?)\s*(==|>=|~=)\s*([^\s;,]+)(.*)$/.exec(line);
      const hashes = line.startsWith('#') ? [] : line.match(/--hash=\S+/g) ?? [];
      if (m) deps.set(`${m[1].toLowerCase()}${m[4].replace(/--hash=\S+/g, '').trim()}`, last = { name: m[1], v: m[3], hashes });
      else if (last && line.startsWith('--hash=')) last.hashes.push(...hashes);
      else if (line && !line.startsWith('#')) rest.push(line);
    }
    return { deps, rest: rest.join('\n') };
  };
  const a = read(before), b = read(after);
  const flat = (x) => new Map([...x.deps].map(([k, d]) => [k, d.v]));
  const hashes = (x) => new Map([...x.deps].map(([k, d]) => [k, d.hashes.sort().join(' ')]));
  return { moves: changed(flat(a), flat(b)).map(({ key, from, to }) => ({ name: (b.deps.get(key) ?? a.deps.get(key)).name, from, to, direct: true })),
    other: a.rest !== b.rest || altered([flat(a), flat(b)], [hashes(a), hashes(b)]) };
}

/** Every package that moved between two versions of a manifest, and whether anything else in it changed. */
export function packageMoves(path, before, after) {
  const file = path.split('/').pop();
  if (file === 'package.json') return npmManifest(before, after);
  if (file === 'package-lock.json') return npmLock(before, after);
  if (file === 'uv.lock') return uvLock(before, after);
  if (file === 'requirements.txt' || file === 'pyproject.toml') return pythonLines(before, after);
  throw new Error('no reader for this manifest');
}

/**
 * `files` is every changed path; `read(path)` answers `{ before, after }`, each the text or null when absent.
 * `result` is `mapped`, `broad` (with its reasons) or `none` (no manifest changed).
 */
export function planCompat({ files, read }) {
  const reasons = [], families = new Set(), moves = [];
  const manifests = files.filter((path) => manifestKind(path));
  for (const path of manifests) {
    const kind = manifestKind(path);
    if (kind === 'action') { reasons.push(`${path}: a GitHub Action or workflow`); continue; }
    if (kind === 'image') { reasons.push(`${path}: a base image or its build`); continue; }
    const family = FAMILIES.find((f) => f.files.includes(path));
    if (!family) { reasons.push(`${path}: no family owns this manifest`); continue; }
    families.add(family.id);
    const { before, after } = read(path);
    if (before == null || after == null) { reasons.push(`${path}: the manifest was ${before == null ? 'added' : 'removed'}`); continue; }
    let found;
    try { found = packageMoves(path, before, after); } catch (e) { reasons.push(`${path}: could not be read (${e.message})`); continue; }
    if (found.other) reasons.push(`${path}: something other than a dependency version changed (a source, a hash, an install script or a setting)`);
    for (const move of found.moves) {
      moves.push({ path, ...move });
      // A new or dropped transitive package comes with its parent's move, which the contracts load. A direct one is a change of design.
      if (!move.direct && (move.from === undefined || move.to === undefined)) continue;
      const why = moveReason(move);
      if (why) reasons.push(`${path}: ${why}`);
    }
  }
  const chosen = FAMILIES.filter((f) => families.has(f.id));
  if (!manifests.length) return { result: 'none', reasons, families: [], moves, contracts: [], install: [], needs: [] };
  if (reasons.length) return { result: 'broad', reasons, families: chosen.map((f) => f.id), moves, contracts: [], install: [], needs: [] };
  const unique = (list) => [...new Map(list.map((x) => [JSON.stringify(x), x])).values()];
  return { result: 'mapped', reasons, families: chosen.map((f) => f.id), moves,
    contracts: unique(chosen.flatMap((f) => f.contracts)), install: unique(chosen.flatMap((f) => f.install)), needs: unique(chosen.flatMap((f) => f.needs)) };
}

/** `passed` only when the plan was mapped and every one of its contracts ran and passed. */
export function outcomeOf(plan, runs) {
  if (plan.result !== 'mapped') return plan.result;
  if (!plan.contracts.length || !plan.families.length) return 'failed';
  return plan.contracts.every((c) => runs.some((r) => r.id === c.id && r.ok === true)) && runs.every((r) => r.ok === true) ? 'passed' : 'failed';
}

/** Tests a run skipped, from the TAP or spec summary line. Null when no summary was printed. */
export function skippedTests(output) {
  const all = [...String(output).matchAll(/^(?:#|ℹ) skipped (\d+)$/gm)];
  return all.length ? all.reduce((n, m) => n + Number(m[1]), 0) : null;
}

const cell = (text) => String(text).replace(/[\r\n]+/g, ' ').replace(/[<>|`]/g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 300);

/** The job summary, in Markdown. File and package names are data from the pull request, so they are escaped. */
export function summary(plan, runs = null) {
  const out = ['## Dependency compatibility', ''];
  if (plan.result === 'none') return [...out, 'No dependency manifest changed.', ''].join('\n');
  if (plan.result === 'broad') {
    out.push('**No shortcut for this change. Nothing was checked here: read the full suite.**', '', 'Why:');
    for (const r of plan.reasons.slice(0, 30)) out.push(`- ${cell(r)}`);
    if (plan.reasons.length > 30) out.push(`- and ${plan.reasons.length - 30} more`);
    return [...out, ''].join('\n');
  }
  out.push(`Families: ${plan.families.map((id) => FAMILIES.find((f) => f.id === id).label).join(', ')}. ${plan.moves.length} package version(s) moved.`, '', '| Contract | Result |', '| --- | --- |');
  const listed = [...(runs ?? []).filter((r) => !plan.contracts.some((c) => c.id === r.id)), ...plan.contracts];
  for (const c of listed) {
    const r = runs?.find((x) => x.id === c.id);
    out.push(`| ${cell(c.id)} | ${!runs ? 'chosen' : !r ? 'did not run' : r.ok ? 'passed' : `**failed**: ${cell(r.why)}`} |`);
  }
  return [...out, '', 'This is advisory. The required checks still decide.', ''].join('\n');
}

/** What is wrong with the workflow that runs this, given its parsed YAML and its row in the generated inventory. */
export function workflowProblems(yaml, text, inventoryRow = '') {
  const out = [];
  const on = yaml?.on ?? yaml?.true ?? {};
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
  if (events.length !== 1 || events[0] !== 'pull_request') out.push(`runs on ${events.join(', ') || 'nothing'}, not pull_request only`);
  if (/\bsecrets\b/.test(text.replace(/^\s*#.*$/gm, ''))) out.push('names a secret');
  const grants = [['workflow', yaml?.permissions], ...Object.entries(yaml?.jobs ?? {}).filter(([, j]) => j.permissions !== undefined).map(([id, j]) => [id, j.permissions])];
  for (const [at, p] of grants) {
    if (p === undefined || typeof p === 'string' || p === null) { out.push(`${at} has no explicit read-only permissions`); continue; }
    for (const [scope, level] of Object.entries(p)) if (!(scope === 'contents' && level === 'read') && level !== 'none') out.push(`${at} grants ${scope}: ${level}`);
  }
  if (/required context/.test(inventoryRow)) out.push('the inventory marks one of its jobs as a required context');
  return out;
}
