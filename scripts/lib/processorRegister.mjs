/**
 * D5510-p2 (#5510): reads the two recipient lists of the processing register
 * (`documentation/operations/PROCESSING_AND_RETENTION_5510.md` §3.1) and the
 * two code sources they must match: the third-party origins the SPA's
 * Content-Security-Policy allows (`SPA_CSP_DIRECTIVES`, D9166) and the member
 * connector modules in `cloudflare-worker/src/integrations/providers/`. Pure
 * reads; `processorRegister5510.test.mjs` fails on a difference either way.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SPA_CSP_DIRECTIVES } from './spaCsp.mjs';

export const REGISTER = 'documentation/operations/PROCESSING_AND_RETENTION_5510.md';
export const PROVIDERS_DIR = 'cloudflare-worker/src/integrations/providers';

/** First-party origins: the two hosts and the apex's `www`, plain and socket. */
const FIRST_PARTY = new Set(['axal.vc', 'app.axal.vc', 'www.axal.vc']);

/**
 * Every third-party origin the SPA's CSP names, as a bare host (a `*.` wildcard
 * kept), mapped to the directives that name it. Keywords, `data:`, `blob:` and
 * the scheme-only `https:` source are not origins and are left out.
 */
export function cspThirdPartyOrigins(directives = SPA_CSP_DIRECTIVES) {
  const out = new Map();
  for (const [directive, sources] of Object.entries(directives)) {
    for (const source of sources) {
      const m = /^(?:https|wss):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(source);
      if (!m) continue;
      const host = (m[1] || '') + m[2];
      if (FIRST_PARTY.has(host)) continue;
      if (!out.has(host)) out.set(host, new Set());
      out.get(host).add(directive);
    }
  }
  return out;
}

/** Directives that allow any `https:` origin, so the CSP does not bound them. */
export function cspOpenDirectives(directives = SPA_CSP_DIRECTIVES) {
  return Object.entries(directives).filter(([, s]) => s.includes('https:')).map(([d]) => d).sort();
}

/** The connector module names (`hubspot`), one per top-level `.ts` file. */
export function providerModules(root) {
  return readdirSync(join(root, PROVIDERS_DIR), { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.ts'))
    .map(e => e.name.slice(0, -3))
    .sort();
}

/** The lines between `<!-- <name>:begin -->` and `<!-- <name>:end -->`. */
function block(markdown, name) {
  const begin = markdown.indexOf(`<!-- ${name}:begin -->`);
  const end = markdown.indexOf(`<!-- ${name}:end -->`);
  if (begin < 0 || end < begin) throw new Error(`${REGISTER}: missing the ${name} block`);
  return markdown.slice(begin, end).split('\n').filter(l => l.startsWith('|') && !/^\|\s*-/.test(l)).slice(1);
}

/** Backticked values in a table row's first cell. */
function firstCellCodes(row) {
  const cell = row.split('|')[1] || '';
  return [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);
}

/** The register's browser origins (first cell of each `browser-recipients` row). */
export function registerBrowserOrigins(markdown) {
  return block(markdown, 'browser-recipients').flatMap(firstCellCodes);
}

/** The register's connector modules (`providers/<name>.ts` in each `connector-recipients` row). */
export function registerProviderModules(markdown) {
  return block(markdown, 'connector-recipients').flatMap(firstCellCodes)
    .map(c => /^providers\/([a-z0-9_]+)\.ts$/.exec(c)?.[1]).filter(Boolean);
}

export function readRegister(root) {
  return readFileSync(join(root, REGISTER), 'utf8');
}

/** Both differences, each as `{ missing, stale }` sorted lists. */
export function registerDrift(root) {
  const md = readRegister(root);
  const diff = (code, listed) => ({
    missing: code.filter(x => !listed.includes(x)).sort(),
    stale: listed.filter(x => !code.includes(x)).sort(),
  });
  return {
    browser: diff([...cspThirdPartyOrigins().keys()], registerBrowserOrigins(md)),
    connectors: diff(providerModules(root), registerProviderModules(md)),
  };
}
