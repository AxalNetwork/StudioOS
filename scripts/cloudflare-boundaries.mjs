#!/usr/bin/env node
/**
 * D10612 (#10612): checks the Cloudflare boundary matrix against this checkout, or refreshes its page's table.
 * Reads local files only; it never contacts Cloudflare. CI runs the same rules through
 * `lib/cloudflareBoundaries.test.mjs`.
 *
 *   node scripts/cloudflare-boundaries.mjs           lists every disagreement; exit 1 when there is one
 *   node scripts/cloudflare-boundaries.mjs --write   rewrites the journey table in CLOUDFLARE_BOUNDARIES.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory } from './lib/authInventory.mjs';
import { PAGE, boundaryProblems, privateProblems, readTree, withTable } from './lib/cloudflareBoundaries.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tree = readTree(ROOT);
const page = readFileSync(join(ROOT, PAGE), 'utf8');
const fresh = withTable(page, tree.matrix);
if (process.argv.includes('--write')) {
  writeFileSync(join(ROOT, PAGE), fresh);
  console.log(`wrote ${PAGE}`);
} else {
  const out = [...boundaryProblems(tree.matrix, { ...tree, routes: inventory(ROOT) }), ...privateProblems(tree.text, tree.decl.ids)];
  if (fresh !== page) out.push(`${PAGE}'s table is out of date: node scripts/cloudflare-boundaries.mjs --write`);
  for (const p of out) console.error(`✗ ${p}`);
  if (out.length) process.exit(1);
  console.log(`✓ cloudflare-boundaries: ${tree.matrix.bindings.length} bindings, ${tree.matrix.copies.length} copies and ${tree.matrix.journeys.length} journeys match this checkout.`);
}
