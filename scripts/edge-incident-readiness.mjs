#!/usr/bin/env node
// D10620: check the pilot's edge and incident readiness record; --write refreshes the page from it.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DATA, PAGE, problems, render } from './lib/edgeIncidentReadiness.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const data = JSON.parse(readFileSync(join(root, DATA), 'utf8'));
const found = problems(data, root);
const page = readFileSync(join(root, PAGE), 'utf8');
const fresh = render(page, data);
if (process.argv.includes('--write')) writeFileSync(join(root, PAGE), fresh);
else if (page !== fresh) found.push(`${PAGE} is behind its data: run node scripts/edge-incident-readiness.mjs --write`);
for (const p of found) console.error(`✖ ${p}`);
if (!found.length) console.log('✓ edge-incident-readiness: every surface, event and proof checks out.');
process.exitCode = found.length ? 1 : 0;
