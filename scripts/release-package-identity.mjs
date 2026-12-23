#!/usr/bin/env node
/**
 * D10277 (#10277): is the Worker a release published the one its preflight profiled? Report only: it writes evidence
 * and a job-summary section and always exits 0. The rules are in `lib/workerPackage.mjs`.
 *
 *   node scripts/release-package-identity.mjs record <published worker.bundle> <new inventory.json> [assets dir]
 *       The published bundle holds the release's secrets as text, so run this in the step that made it, on a file in
 *       a private directory that step removes. The inventory holds names, types and hashes, never a value.
 *   node scripts/release-package-identity.mjs compare <evidence dir> [NAME:type ...]
 *       Compares startup/startup.json (from check-worker-startup.mjs) with published-package.json, both in the
 *       evidence directory, and writes package-identity.json and package-identity.md beside them. Each NAME:type is
 *       a binding only the publish adds.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assetsManifest, comparePackages, packageInventory, parseBundle, renderPackageComparison } from './lib/workerPackage.mjs';

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

async function main([command, ...args]) {
  if (command === 'record' && args.length >= 2) {
    const [bundle, out, assets = 'docs'] = args;
    const inventory = await packageInventory(await parseBundle(readFileSync(bundle)));
    writeFileSync(out, `${JSON.stringify({ inventory, assets: assetsManifest(resolve(assets)) }, null, 2)}\n`);
    console.log(`[package-identity] published package ${inventory.digest.slice(0, 12)}: ${inventory.modules.length} modules, ${inventory.bindings.length} bindings`);
    return;
  }
  if (command === 'compare' && args.length >= 1) {
    const [dir, ...pairs] = args;
    const profiled = readJson(join(dir, 'startup', 'startup.json'));
    const expectedPublished = pairs.map((p) => ({ name: p.split(':')[0], type: p.split(':')[1] }));
    const result = comparePackages(
      profiled && { inventory: profiled.bundle?.inventory, assets: profiled.assets },
      readJson(join(dir, 'published-package.json')), { expectedPublished },
    );
    const md = renderPackageComparison(result);
    writeFileSync(join(dir, 'package-identity.json'), `${JSON.stringify(result, null, 2)}\n`);
    writeFileSync(join(dir, 'package-identity.md'), md);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${md}`);
    process.stdout.write(md);
    return;
  }
  console.error('usage: release-package-identity.mjs record <bundle> <inventory.json> [assets dir] | compare <evidence dir> [NAME:type ...]');
}

// Report only. The error's class, never its text: a parse error can quote the bundle, and the bundle holds secrets.
try { await main(process.argv.slice(2)); } catch (e) { console.error(`[package-identity] nothing was recorded (${e?.name ?? 'error'})`); }
