/**
 * D10277 (#10277): what a packaged Worker is made of, in a form two builds can be compared by.
 *
 * `wrangler deploy --outfile` writes the multipart form it uploads. A hash of that whole file also covers the
 * multipart boundary, which is random, so two identical packages never hash alike. The inventory here is each
 * module's name, content type and SHA-256, the main module, the compatibility date and flags, and the binding names
 * and types, with one digest over them.
 *
 * A BINDING'S VALUE IS NEVER READ INTO AN INVENTORY. The published form holds the release's secrets as `secret_text`
 * bindings with their text, so only `name` and `type` leave this module.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The multipart form and its parsed metadata, from the bytes of a Wrangler `--outfile`. */
export async function parseBundle(bytes) {
  const firstNewline = bytes.indexOf(10);
  const boundary = bytes.subarray(2, firstNewline).toString().trim();
  if (firstNewline < 3 || bytes.subarray(0, 2).toString() !== '--' || !/^[\w-]{1,70}$/.test(boundary)) {
    throw new Error('Expected a Wrangler --outfile multipart bundle.');
  }
  const form = await new Response(bytes, { headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } }).formData();
  return { form, metadata: JSON.parse(form.get('metadata')) };
}

/** The inventory of a parsed bundle, and the digest over it. */
export async function packageInventory({ form, metadata }) {
  const modules = [];
  for (const [name, part] of form) {
    if (!(part instanceof Blob)) continue;
    modules.push({ name, type: part.type, sha256: sha256(new Uint8Array(await part.arrayBuffer())) });
  }
  const inventory = {
    main_module: metadata.main_module ?? null,
    compatibility_date: metadata.compatibility_date ?? null,
    compatibility_flags: [...(metadata.compatibility_flags ?? [])].map(String).sort(),
    bindings: (metadata.bindings ?? []).map((b) => ({ name: String(b?.name), type: String(b?.type) })).sort(byName),
    modules: modules.sort(byName),
  };
  return { ...inventory, digest: sha256(JSON.stringify(inventory)) };
}

/** Every file under `dir` by path and hash, as a count and one digest, or null when it cannot be read. */
export function assetsManifest(dir) {
  try {
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name)).sort();
    if (!files.length) return null;
    const list = files.map((f) => `${sha256(readFileSync(f))}  ${f.slice(dir.length).replace(/^[/\\]+/, '')}`);
    return { files: files.length, digest: sha256(list.join('\n')) };
  } catch { return null; }
}

/** The names of what differs between two `{ name, … }` lists, each saying how. */
function listDifferences(kind, a, b) {
  const [left, right] = [a, b].map((list) => new Map(list.map((x) => [x.name, JSON.stringify(x)])));
  const out = [];
  for (const name of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    if (left.get(name) === right.get(name)) continue;
    out.push({ kind, name, how: !left.has(name) ? 'only in the published package' : !right.has(name) ? 'only in the profiled package' : 'differs' });
  }
  return out;
}

const usable = (x) => x && Array.isArray(x.modules) && x.modules.length > 0 && Array.isArray(x.bindings) && typeof x.digest === 'string';

/**
 * Whether the published package is the profiled one: `match`, `mismatch` with every difference named, or `unknown`
 * when either was not recorded. `expectedPublished` lists the bindings (`{ name, type }`) that only the publish adds;
 * each is `expected` when it is there with that type and a difference when it is not.
 */
export function comparePackages(profiled, published, { expectedPublished = [] } = {}) {
  const missing = [];
  if (!usable(profiled?.inventory)) missing.push('the profiled package has no inventory');
  if (!usable(published?.inventory)) missing.push('the published package has no inventory');
  if (missing.length) return { result: 'unknown', reasons: missing, differences: [], expected: [] };
  const [a, b] = [profiled.inventory, published.inventory];
  const differences = [];
  for (const setting of ['main_module', 'compatibility_date', 'compatibility_flags']) {
    if (JSON.stringify(a[setting]) !== JSON.stringify(b[setting])) differences.push({ kind: 'setting', name: setting, how: 'differs' });
  }
  const isExpected = (x) => expectedPublished.some((e) => e.name === x.name && e.type === x.type);
  const expected = b.bindings.filter((x) => isExpected(x) && !a.bindings.some((y) => y.name === x.name));
  differences.push(...listDifferences('binding', a.bindings, b.bindings.filter((x) => !expected.includes(x))));
  for (const e of expectedPublished) if (!b.bindings.some((x) => x.name === e.name)) differences.push({ kind: 'binding', name: e.name, how: 'expected in the published package and not there' });
  differences.push(...listDifferences('module', a.modules, b.modules));
  const [x, y] = [profiled.assets, published.assets];
  const assets = !x?.digest || !y?.digest ? 'unknown' : x.digest === y.digest ? 'match' : 'mismatch';
  if (assets === 'mismatch') differences.push({ kind: 'assets', name: 'docs/', how: `differs (${x.files} and ${y.files} files)` });
  // The Worker's own comparison stands when only the assets were not recorded; `assets` says so beside it.
  return { result: differences.length ? 'mismatch' : 'match', assets, reasons: assets === 'unknown' ? ['the asset list was not recorded for both builds'] : [], differences, expected };
}

const cell = (v) => String(v ?? '').replace(/[\\|`]/g, (ch) => `\\${ch}`).replace(/\s*\n\s*/g, ' ');

/** The comparison as the job summary shows it. */
export function renderPackageComparison(c) {
  const lines = ['### Published package against the profiled one (D10277)', '', `**${c.result}**${c.assets ? ` · assets: ${c.assets}` : ''}. Recorded only; it does not change the release.`];
  for (const r of c.reasons) lines.push('', `- ${cell(r)}`);
  if (c.differences.length) lines.push('', '| What | Name | How |', '| --- | --- | --- |', ...c.differences.map((d) => `| ${d.kind} | ${cell(d.name)} | ${cell(d.how)} |`));
  if (c.expected.length) lines.push('', `Added by the publish step, as expected: ${c.expected.map((e) => `${cell(e.name)} (${cell(e.type)})`).join(', ')}.`);
  return `${lines.join('\n')}\n`;
}
