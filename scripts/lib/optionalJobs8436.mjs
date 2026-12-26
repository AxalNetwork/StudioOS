/**
 * #8436: whether a pull request's changed files can affect ci.yml's three optional jobs: `visual`
 * (with `visual-2`), `og-tags` and `dev-backend`. Each answer is "run" unless every changed path is
 * known not to be one of that job's inputs, and every case this module cannot decide is "run".
 *
 * ci.yml's `optional` job reads it from the base revision and skips a job only on `skip` (D8436-p2).
 *
 * The inputs were read from the jobs themselves (main, 2026-12-13), not from folder names:
 *   - visual / visual-2: `npm run build` (frontend/, scripts/build-*.mjs and scripts/lib/, the generated
 *     modules from cloudflare-worker/src, vite's `@assets` alias to attached_assets/), and
 *     frontend/tests/visual/server.ts, which runs cloudflare-worker/src/index.ts on SQLite with the
 *     migrated schema and the `_`-prefixed helpers and fixtures/ of cloudflare-worker/test/. The frontend
 *     and the Worker import meeting-bot/, merge-control/, agent-compute/ and cloudflare-worker-tail/,
 *     so the side Workers are inputs too. Tailwind scans frontend/, so any file there counts.
 *   - og-tags: the same build, then scripts/prerender-og.mjs, generate-og-images.mjs and
 *     validate-og-tags.mjs, so the same inputs.
 *   - dev-backend: setup-python 3.11, `pip install -r requirements.txt`, an import of backend.app.main
 *     and two backend/tests files. Its inputs are backend/, the Python manifests and the two Worker
 *     files test_company_fields_d4962.py reads. Those two are inputs of the web jobs as well.
 * The paths that are inputs of none of the three were each checked: documentation/, design/,
 * brandtemplates/ and spin-out-lab-pipeline/ appear only in comments; root-level Markdown is imported
 * by nothing; a Worker or script *.test.* file is imported by no build and no visual server.
 */

export const OPTIONAL_JOBS = ['visual', 'og-tags', 'dev-backend'];
/** A list longer than this (the pull-request files API's own ceiling) is treated as incomplete. */
export const FILE_CAP = 3000;

const NONE_ROOTS = ['documentation/', 'design/', 'brandtemplates/', 'spin-out-lab-pipeline/'];
const PYTHON_FILES = new Set(['requirements.txt', 'pyproject.toml', 'uv.lock', '.python-version']);
/** Files outside backend/ that dev-backend's own tests open; the module's test holds this list to what they read. */
const PYTHON_READS = new Set(['cloudflare-worker/src/services/companyProfileFields.ts', 'cloudflare-worker/test/fixtures/company_field_cases.json']);
const RUN_ALL = [/^\.github\/workflows\/ci\.yml$/, /^\.github\/actions\//, /^scripts\/lib\/optionalJobs8436\.mjs$/, /^scripts\/ci\/optional-jobs\.mjs$/];

const python = path => path.startsWith('backend/') || (path.startsWith('tests/') && path.endsWith('.py')) || PYTHON_FILES.has(path);
const inputOfNone = path => NONE_ROOTS.some(root => path.startsWith(root))
  || (!path.includes('/') && path.endsWith('.md'))
  || (/^cloudflare-worker\/test\/(.+\/)?[^/_][^/]*\.test\.(ts|mjs|js)$/.test(path))
  || (/^scripts\/(.+\/)?[^/]+\.test\.mjs$/.test(path));
const valid = path => typeof path === 'string' && path !== '' && !path.startsWith('/') && !path.split('/').includes('..') && !/[\0\n\r]/.test(path);

/**
 * `rows` are GET /pulls/{n}/files entries ({ filename, previous_filename? }); `expected` is the PR's
 * `changed_files`. Returns { jobs: { visual, 'og-tags', 'dev-backend' }: booleans, reason, cause }, where
 * `cause` names, per job that runs, the first path that made it run.
 */
export function decide(rows, expected) {
  const all = reason => ({ jobs: Object.fromEntries(OPTIONAL_JOBS.map(job => [job, true])), reason, cause: {} });
  if (!Array.isArray(rows)) return all('unreadable');
  if (!Number.isSafeInteger(expected) || expected < 1 || rows.length !== expected) return all('incomplete');
  if (rows.length >= FILE_CAP) return all('at_cap');
  const paths = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') return all('malformed');
    // A rename counts under both names; a previous name, when present, must be as valid as the new one.
    const names = row.previous_filename === undefined ? [row.filename] : [row.filename, row.previous_filename];
    if (!names.every(valid)) return all('malformed');
    paths.push(...names);
  }
  const runAll = paths.find(path => RUN_ALL.some(rx => rx.test(path)));
  if (runAll) return { ...all('own_inputs'), cause: Object.fromEntries(OPTIONAL_JOBS.map(job => [job, runAll])) };
  const cause = {};
  const web = paths.find(path => !python(path) && !inputOfNone(path));
  if (web) cause.visual = cause['og-tags'] = web;
  const py = paths.find(path => python(path) || PYTHON_READS.has(path));
  if (py) cause['dev-backend'] = py;
  return { jobs: Object.fromEntries(OPTIONAL_JOBS.map(job => [job, job in cause])), reason: 'decided', cause };
}
