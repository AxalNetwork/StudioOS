/**
 * D10059 (#10059): name the CI lanes a pull request touches, from its changed paths and author.
 *
 * Shadow only: nothing reads this to skip a check. `classify` is pure; `score` compares a
 * classification with the suite parts that actually failed, so a miss (a failure in a part the
 * lanes would have skipped) is counted before any lane is enforced. An unrecognised path is `full`.
 */

// The side Workers of CLAUDE.md's file map: each ships by its own workflow and has its own tests.
export const SIDE_WORKERS = ['cloudflare-worker-tail', 'merge-control', 'meeting-bot', 'agent-compute',
  'workspace-engine', 'cloudflare-archive-observer', 'engineering-notifications', 'engineering-slack'];
const DOC_ROOTS = ['documentation', 'design', 'attached_assets', 'spin-out-lab-pipeline', 'brandtemplates'];
// The Replit-dev FastAPI and its Python tests (never deployed); tests/e2e is Playwright and belongs to frontend.
const BACKEND_FILES = new Set(['requirements.txt', 'pyproject.toml', 'uv.lock', '.python-version']);
const AGENT_PREFIXES = ['agents/', 'cloudflare-worker/src/agents/', 'cloudflare-worker/src/services/agents/'];
const MANIFEST = /(^|\/)(package\.json|package-lock\.json|requirements\.txt|pyproject\.toml|uv\.lock)$/;
// Guard inventories: only the guards in the `rest` part read them, and `rest` always runs.
const GUARD_PREFIXES = ['scripts/baselines/'];
const GUARD_FILES = new Set(['scripts/test-clock-allowlist.txt']);
export const LANES = ['docs', 'guards', 'side-worker', 'backend-dev', 'frontend', 'worker', 'agents', 'full'];

/** The lane of one path, or `full` with the path as the reason when no rule names it. */
export function laneOf(path) {
  if (typeof path !== 'string' || path === '' || path.startsWith('/') || path.split('/').includes('..')) return 'full';
  const top = path.split('/')[0];
  if (AGENT_PREFIXES.some(prefix => path.startsWith(prefix))) return 'agents';
  if (top === 'cloudflare-worker') return 'worker';
  if (top === 'frontend' || path.startsWith('tests/e2e/') || path === 'playwright.config.ts') return 'frontend';
  if (SIDE_WORKERS.includes(top)) return 'side-worker';
  if (top === 'backend' || (top === 'tests' && path.endsWith('.py')) || BACKEND_FILES.has(path)) return 'backend-dev';
  if (DOC_ROOTS.includes(top)) return 'docs';
  if (GUARD_PREFIXES.some(prefix => path.startsWith(prefix)) || GUARD_FILES.has(path)) return 'guards';
  // A markdown file outside the code folders above. Agent instructions (.claude, .agents) and .github are not docs.
  if (path.endsWith('.md') && !top.startsWith('.')) return 'docs';
  return 'full';
}

/**
 * `files` are repo-relative paths (a rename counts under both names); `author` is the PR author's login.
 * `complete: false` (a truncated file list) is `full`: an unseen path cannot be skipped for.
 */
export function classify({ files, author, complete = true } = {}) {
  const full = reason => ({ lanes: ['full'], full: true, dependency: false, reason });
  if (!Array.isArray(files) || files.length === 0) return full('no-files');
  if (complete !== true) return full('incomplete-file-list');
  const lanes = new Set();
  for (const file of files) {
    const lane = laneOf(file);
    if (lane === 'full') return full(`unclassified:${typeof file === 'string' ? file : 'invalid'}`);
    lanes.add(lane);
  }
  return { lanes: LANES.filter(lane => lanes.has(lane)), full: false, reason: 'classified',
    dependency: author === 'dependabot[bot]' && files.every(file => MANIFEST.test(file)) };
}

/**
 * What the lanes would run, out of the suite's full part list. Only frontend and Worker parts can be
 * skipped: `rest` (the guards) and any part this file does not know always run.
 */
export function wouldRun(classification, fullParts) {
  const has = lane => classification.full || classification.lanes.includes(lane);
  const frontend = has('frontend'), worker = has('worker') || has('agents');
  return {
    parts: fullParts.filter(part => part.startsWith('frontend') ? frontend : part.startsWith('worker') ? worker : true),
    visual: frontend,
    promptEval: has('agents'),
  };
}

/**
 * `failed` are the names of the suite parts and jobs that failed on the head ("suite (worker-1-of-6)",
 * "editor visual regression and axe"). A miss is a failure the lanes would have skipped.
 */
export function score(classification, fullParts, failed) {
  const plan = wouldRun(classification, fullParts);
  const misses = [];
  for (const name of failed) {
    const part = /^suite \((.+)\)$/.exec(name)?.[1];
    if (part !== undefined && fullParts.includes(part) && !plan.parts.includes(part)) misses.push(name);
    if (/visual regression/.test(name) && !plan.visual) misses.push(name);
  }
  return { skipped: fullParts.filter(part => !plan.parts.includes(part)).length + (plan.visual ? 0 : 1), misses };
}
