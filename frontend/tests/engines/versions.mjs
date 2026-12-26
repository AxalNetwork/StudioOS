/**
 * D10248 (#10248) — fails unless Playwright's Firefox and WebKit are installed and start, and prints their versions, so
 * a run's log says which engines it tested. `node tests/engines/versions.mjs` from frontend/.
 */
import { existsSync } from 'node:fs';
import { firefox, webkit } from '@playwright/test';

for (const engine of [firefox, webkit]) {
  const path = engine.executablePath();
  if (!existsSync(path)) {
    console.error(`${engine.name()} is not installed at ${path}: run \`npx playwright install --with-deps firefox webkit\`.`);
    process.exit(1);
  }
  const browser = await engine.launch();
  console.log(`${engine.name()} ${browser.version()}`);
  await browser.close();
}
