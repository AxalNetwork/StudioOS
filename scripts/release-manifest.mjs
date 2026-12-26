#!/usr/bin/env node
/**
 * D10492 (#10492): writes and checks the release manifest, one digest of what a production release is.
 * Decisions live in `lib/releaseManifest.mjs`.
 *
 *   node scripts/release-manifest.mjs candidate <file>
 *       Record this checkout's candidate part. Prints its digest, and writes `digest` and `node_version` to
 *       GITHUB_OUTPUT and a line to the run summary. Needs no credential.
 *   node scripts/release-manifest.mjs verify <evidence-dir>
 *       Compute the candidate part again and compare it with `release-candidate.json` in the evidence and with
 *       RELEASE_CANDIDATE_DIGEST. Also: the installed Wrangler is the one the lockfile resolves, and every pending
 *       migration in `migration-plan.log` is in the candidate with the same hash. Exits 1 with `identity unproven`
 *       and the fields.
 *   node scripts/release-manifest.mjs complete <evidence-dir>
 *       The same check, then write `release-manifest.json` with the release part and both digests.
 *   node scripts/release-manifest.mjs append-version <version-id> <evidence-dir>
 *       Record the published version id. Neither digest changes.
 *
 * Reads files and `git rev-parse HEAD` only: no network and no credential.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSETS_IGNORE_ENTRIES } from './lib/assetsIgnore.mjs';
import { listMigrationFiles } from './lib/migrationPlan.mjs';
import { LOCKFILES, candidateDigest, candidatePart, completeManifest, sha256, unprovenFields, withPublishedVersion } from './lib/releaseManifest.mjs';
import { planFromLog, previousVersion } from './lib/rollbackClass.mjs';

// RELEASE_MANIFEST_ROOT is for the tests, which run this against a small fixture checkout.
const ROOT = process.env.RELEASE_MANIFEST_ROOT || fileURLToPath(new URL('..', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const maybe = (read) => { try { return read(); } catch { return null; } };
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const github = (name, text) => { if (process.env[name]) appendFileSync(process.env[name], text); };

/** The candidate part of the checkout on disk. */
function currentCandidate() {
  return candidatePart({
    sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    lockfiles: Object.fromEntries(LOCKFILES.map((file) => [file, sha256(readFileSync(join(ROOT, file)))])),
    nodeVersion: process.versions.node,
    wranglerResolved: readJson(join(ROOT, 'cloudflare-worker/package-lock.json')).packages?.['node_modules/wrangler']?.version,
    migrations: listMigrationFiles(join(ROOT, 'cloudflare-worker/sql/migrations')).map(({ name, checksum }) => ({ name, sha256: checksum })),
  });
}

const installedWrangler = () => maybe(() => readJson(join(ROOT, 'cloudflare-worker/node_modules/wrangler/package.json')).version) ?? null;

/**
 * The plan's rows that will change the ledger, each with the hash the plan saw; null when the plan is not proof. A plan
 * made for another commit is not: it may leave out a migration this one would apply.
 */
function pendingRows(evidence, sourceSha) {
  const plan = planFromLog(maybe(() => readFileSync(join(evidence, 'migration-plan.log'), 'utf8')));
  if (plan.source !== 'json' || !Array.isArray(plan.pending) || plan.record.candidate !== sourceSha) return null;
  return plan.record.rows.filter((row) => row.action !== 'skip').map(({ file, checksum }) => ({ file, checksum }));
}

/** One digest over the path and hash of every built file, without the build's own bookkeeping. */
function assetsDigest() {
  const docs = join(ROOT, 'docs');
  const own = new Set(ASSETS_IGNORE_ENTRIES.map((entry) => entry.file));
  const files = readdirSync(docs, { withFileTypes: true, recursive: true }).filter((entry) => !entry.isDirectory()).map((entry) => {
    if (!entry.isFile()) throw new Error('docs/ holds something that is not a file');
    return relative(docs, join(entry.parentPath, entry.name)).split(sep).join('/');
  }).filter((path) => !own.has(path)).sort();
  if (!files.length) throw new Error('docs/ is empty');
  return sha256(JSON.stringify(files.map((path) => [path, sha256(readFileSync(join(docs, path)))])));
}

/** Exits 1 unless this checkout is the candidate admission recorded. Returns that candidate and the plan's rows. */
function prove(evidence) {
  const recorded = maybe(() => candidatePart(readJson(join(evidence, 'release-candidate.json'))));
  const actual = currentCandidate();
  const pending = pendingRows(evidence, actual.sourceSha);
  const fields = recorded
    ? unprovenFields({ recorded, expectedDigest: process.env.RELEASE_CANDIDATE_DIGEST, actual, wranglerInstalled: installedWrangler(), pending })
    : ['release-candidate.json'];
  if (fields.length) {
    const named = fields.length > 20 ? [...fields.slice(0, 20), `and ${fields.length - 20} more`] : fields;
    console.error(`::error title=Release identity::identity unproven: ${named.join(', ')}`);
    process.exit(1);
  }
  return { recorded, pending };
}

const COMMANDS = {
  candidate(file) {
    const part = currentCandidate();
    const digest = candidateDigest(part);
    writeJson(file, part);
    console.log(`release candidate digest ${digest}`);
    github('GITHUB_OUTPUT', `digest=${digest}\nnode_version=${part.nodeVersion}\n`);
    github('GITHUB_STEP_SUMMARY', `### Release candidate\n\nCommit \`${part.sourceSha}\`, digest \`${digest}\` (Node ${part.nodeVersion}, Wrangler ${part.wranglerResolved}, ${part.migrations.length} migration files). The deploy job stops before the first migration unless it holds this same candidate.\n\n`);
  },
  verify(evidence) {
    const { recorded } = prove(evidence);
    console.log(`release candidate digest ${candidateDigest(recorded)}: identity proven`);
  },
  complete(evidence) {
    const { recorded, pending } = prove(evidence);
    const manifest = completeManifest(recorded, {
      wranglerInstalled: installedWrangler(),
      assetsDigest: assetsDigest(),
      pendingMigrations: pending.map((row) => row.file),
      previousVersionId: previousVersion(maybe(() => readJson(join(evidence, 'previous-deployments.json')))).id,
      rollbackClass: maybe(() => readJson(join(evidence, 'rollback-class.json')).class) ?? null,
      runId: process.env.GITHUB_RUN_ID,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    });
    writeJson(join(evidence, 'release-manifest.json'), manifest);
    console.log(`release manifest digest ${manifest.manifestDigest}`);
    github('GITHUB_STEP_SUMMARY', `Release manifest digest \`${manifest.manifestDigest}\`, candidate digest \`${manifest.candidateDigest}\`\n\n`);
  },
  'append-version'(id, evidence) {
    const path = join(evidence, 'release-manifest.json');
    writeJson(path, withPublishedVersion(readJson(path), id));
    console.log(`published version ${id} recorded`);
  },
};

const [command, ...args] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, command ?? '') || args.length !== COMMANDS[command].length || args.some((arg) => arg.startsWith('--'))) {
  console.error('usage: node scripts/release-manifest.mjs candidate <file> | verify <evidence-dir> | complete <evidence-dir> | append-version <version-id> <evidence-dir>');
  process.exit(2);
}
try { COMMANDS[command](...args); } catch (error) {
  console.error(`::error title=Release manifest::${String(error?.message ?? error).split('\n')[0]}`);
  process.exitCode = 1;
}
