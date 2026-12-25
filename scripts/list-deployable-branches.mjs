#!/usr/bin/env node
/**
 * Prints the codes the push-to-main deploy redeploys after HQ (D253): every
 * `infra/branches/<code>.json` with status `provisioning` or `live`, skipping
 * `_`-prefixed fixtures, `example` and `suspended`. The filter is
 * `deployableBranches`, tested in
 * `frontend/test/branch_redeploy_d253.test.mjs`.
 *
 * D253 — which branches the push-to-main deploy redeploys.
 *
 * Prints one branch code per line: every `infra/branches/<code>.json` whose
 * status is `provisioning` or `live`. The deploy workflow's `branches` job
 * loops over this output after HQ ships, so a branch Worker runs main's code
 * instead of the code it was provisioned with (task 356).
 *
 * Left out, each for a reason:
 *   - a file whose name starts with `_`: a fixture (`_example.json`), which
 *     `gen-branch-wrangler.mjs` refuses by name;
 *   - status `example`: never deployed, and the generator refuses it too;
 *   - status `suspended`: a branch someone stopped on purpose. Redeploying it
 *     on every merge would undo that.
 *
 * `provisioning` IS kept. A branch that has been provisioned is still marked
 * `provisioning` until someone flips it to `live`, and nothing does that yet
 * (filed in D253), so filtering on `live` alone would redeploy nothing.
 *
 * D10493 (#10493) — three outcomes that cannot be confused. Codes on stdout
 * and exit 0: these branches. Nothing on stdout, a line on stderr and exit 0:
 * the registry was read and lists none. Exit 1 and one `branch registry
 * unreadable: …` line: the folder or a file in it could not be read, which says
 * nothing about whether a branch exists. An optional argument names another
 * registry folder, for the tests.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REDEPLOYED_STATUSES = new Set(['provisioning', 'live']);

/**
 * @param {Array<{file: string, entry: any}>} entries  registry files and their parsed JSON
 * @returns {string[]} the codes to redeploy, sorted
 */
export function deployableBranches(entries) {
  return entries
    .filter(({ file }) => file.endsWith('.json') && !file.startsWith('_'))
    .filter(({ entry }) => entry && REDEPLOYED_STATUSES.has(entry.status))
    .map(({ file }) => file.slice(0, -'.json'.length))
    .sort();
}

/** Every registry file of `dir`, parsed. Throws one named error when the folder or any file cannot be read. */
export function readRegistry(dir) {
  const fail = (what) => { throw new Error(`branch registry unreadable: ${what}`); };
  let files;
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (e) { fail(`the folder (${e.code ?? 'error'})`); }
  return files.map((file) => {
    let text;
    try { text = readFileSync(join(dir, file), 'utf8'); } catch (e) { fail(`${file} (${e.code ?? 'error'})`); }
    let entry = null;
    try { entry = JSON.parse(text); } catch { /* an entry that does not parse is refused below */ }
    // Not a branch to skip: check-branch-config would already have refused it.
    if (typeof entry?.status !== 'string') fail(`${file} is not a JSON entry with a status`);
    return { file, entry };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const codes = deployableBranches(readRegistry(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'infra', 'branches')));
    for (const code of codes) console.log(code);
    if (!codes.length) console.error('branch registry read: no provisioning or live branch');
  } catch (error) {
    console.error(`::error title=Branch registry::${error.message}`);
    process.exitCode = 1;
  }
}
