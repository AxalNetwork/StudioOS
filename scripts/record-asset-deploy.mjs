#!/usr/bin/env node
// D1364: stamp the latest retention entry only after successful deployment,
// before caching it. D10484: then copy the stamped tree to the durable store.
//
// D1364: invoked only after a successful deploy, before its assets are cached.
// D10484 (#10484): when SPA_RETENTION_BUCKET names a store, the stamped tree
// and ledger are also written there. A failed durable write is reported and
// never changes this step's exit, so the cache save and the job outcome stay
// as they were. Without the variable nothing else is loaded.
import fs from 'node:fs';
import { recordAssetDeployment } from './lib/assetRetention.mjs';
import { RETENTION_LEDGER_FILENAME } from './lib/assetsIgnore.mjs';
const ledgerPath = new URL(`../docs/${RETENTION_LEDGER_FILENAME}`, import.meta.url);
const ledger = recordAssetDeployment(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')));
fs.writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
console.log(`[assets] recorded successful deployment: ${ledger.builds.length} build(s)`);

if (process.env.SPA_RETENTION_BUCKET) {
  try {
    const { main } = await import('./restore-spa-retention.mjs');
    await main(['save']);
  } catch (error) {
    const line = `Durable retention copy (D10484): FAILED (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}). The cache save and this job's outcome are unchanged.`;
    console.log(line);
    try { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`); } catch { /* reported above */ }
  }
}
