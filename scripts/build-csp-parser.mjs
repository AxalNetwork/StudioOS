// Ship the HTML parser with the dependency-free post-deploy smoke check.
import { rolldown } from 'rolldown';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pathFromRoot = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const licenses = ['parse5', 'entities'].map(name => readFileSync(pathFromRoot(`node_modules/${name}/LICENSE`), 'utf8'));
const bundle = await rolldown({ input: pathFromRoot('scripts/lib/cspParserEntry.mjs'), platform: 'node',
  // Unused parse5 tag tables read plain enum fields during initialization.
  treeshake: { propertyReadSideEffects: false }, });
try {
  await bundle.write({
    file: pathFromRoot('scripts/vendor/csp-html-parser.mjs'), format: 'esm',
    banner: `/* Generated with node scripts/build-csp-parser.mjs from the root npm lockfile.\n${licenses.join('\n\n')}\n*/`,
  });
} finally {
  await bundle.close();
}
