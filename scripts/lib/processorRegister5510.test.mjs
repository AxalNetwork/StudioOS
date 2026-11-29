/**
 * D5510-p2 (#5510): the processing register's recipient lists match the code.
 * A third-party origin added to the SPA's CSP, or a connector module added
 * under `integrations/providers/`, fails here until §3.1 of the register says
 * what it receives; a row whose origin or module is gone fails as stale.
 *
 *   node --test scripts/lib/processorRegister5510.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  cspOpenDirectives, cspThirdPartyOrigins, providerModules, readRegister,
  registerBrowserOrigins, registerDrift, registerProviderModules,
} from './processorRegister.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('every third-party origin in the SPA CSP has a register row, and no row is stale', () => {
  const { browser } = registerDrift(ROOT);
  assert.deepEqual(browser.missing, [], `add these CSP origins to §3.1 (browser-recipients): ${browser.missing.join(', ')}`);
  assert.deepEqual(browser.stale, [], `these §3.1 browser rows name an origin the CSP no longer allows: ${browser.stale.join(', ')}`);
});

test('every connector module has a register row, and no row is stale', () => {
  const { connectors } = registerDrift(ROOT);
  assert.deepEqual(connectors.missing, [], `add these providers to §3.1 (connector-recipients): ${connectors.missing.join(', ')}`);
  assert.deepEqual(connectors.stale, [], `these §3.1 connector rows name a module that no longer exists: ${connectors.stale.join(', ')}`);
});

test('the register states which CSP directives allow any https origin', () => {
  const md = readRegister(ROOT);
  for (const d of cspOpenDirectives()) assert.match(md, new RegExp('`' + d + '`'), `§3.1 must name ${d} as unbounded`);
});

test('the readers see real input, so an empty list cannot pass', () => {
  assert.ok(cspThirdPartyOrigins().size >= 10);
  assert.ok(providerModules(ROOT).length >= 20);
  const md = readRegister(ROOT);
  assert.ok(registerBrowserOrigins(md).length >= 10);
  assert.ok(registerProviderModules(md).length >= 20);
});

test('the CSP reader drops keywords, schemes and first-party hosts, and keeps wildcards', () => {
  const got = cspThirdPartyOrigins({
    'script-src': ["'self'", 'https://js.example.com', 'https://axal.vc'],
    'connect-src': ['wss://app.axal.vc', 'https://*.example.net', 'https:', 'data:', 'blob:'],
  });
  assert.deepEqual([...got.keys()].sort(), ['*.example.net', 'js.example.com']);
  assert.deepEqual(cspOpenDirectives({ 'img-src': ["'self'", 'https:'], 'font-src': ["'self'"] }), ['img-src']);
});
