/**
 * #10627 — builds the study page into one self-contained HTML file, with the
 * Worker's real `thesisFit.ts` bundled in. The build's name is the first twelve
 * hex digits of its own SHA-256, so results can name exactly what was shown and
 * a session run on another build can not be pooled by accident.
 * Never committed and never served: nothing here is reachable from the product.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const NAME = '@@BUILD@@';

export async function buildStudy() {
  const out = await esbuild({ entryPoints: [`${HERE}prototype.mjs`], bundle: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8', minify: true, absWorkingDir: HERE, logLevel: 'silent' });
  const script = out.outputFiles[0].text.replaceAll('</script', '<\\/script');
  const page = `<!doctype html>
<html lang="en" data-build="${NAME}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Research study</title><style>${readFileSync(`${HERE}study.css`, 'utf8')}</style></head>
<body><div id="app"></div><div id="live" class="sr" role="status"></div><script>${script}</script></body></html>
`;
  const build = createHash('sha256').update(page).digest('hex').slice(0, 12);
  return { build, html: page.replace(NAME, build) };
}
