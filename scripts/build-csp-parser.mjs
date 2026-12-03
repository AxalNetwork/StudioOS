// Publish a self-contained HTML parser for the build and the dependency-free post-deploy smoke.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const licenses = ['parse5', 'entities'].map(name =>
  readFileSync(new URL(`../node_modules/${name}/LICENSE`, import.meta.url), 'utf8'));
await build({
  absWorkingDir: root,
  stdin: { contents: "export { parse } from 'parse5';", resolveDir: root, sourcefile: 'csp-parser-entry.mjs' },
  outfile: 'scripts/vendor/csp-html-parser.mjs', bundle: true, format: 'esm', platform: 'node',
  banner: { js: `/* Generated with node scripts/build-csp-parser.mjs from the root npm lockfile.\n${licenses.join('\n\n')}\n*/` },
});
