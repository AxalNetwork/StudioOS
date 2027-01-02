/**
 * D7824 (#7824): every route that returns directory company data has a decision. The test finds those routes from the
 * code: a service file reads directory company data when its SQL reads `research_company_directory`, or it imports
 * the served rows (`researchCompanyRead`) or the candidate link (`competitorDirectoryLink`); a route file returns it
 * when its own SQL reads the table, or it imports a reading export of such a service. Each one must be named in
 * `COMPANY_PROJECTIONS` or `NOT_PROJECTIONS` (services/researchCompanyReadAccess.ts); a failure prints the line to add.
 * A listed file that does not exist yet does not fail it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_projections_7824.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMPANY_PROJECTIONS, EXPECTED_PROJECTIONS, NOT_PROJECTIONS,
} from '../src/services/researchCompanyReadAccess.ts';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const rel = (abs: string) => relative(SRC, abs).replace(/\\/g, '/');
const read = (file: string) => readFileSync(resolve(SRC, file), 'utf8');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) return files(abs);
    return /\.ts$/.test(name) && !/\.generated\.ts$/.test(name) && name !== '_registry.ts' ? [abs] : [];
  });
}

/** Code without comments, so a file that only mentions the table in prose is not counted. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const READS_TABLE = /\b(FROM|JOIN)\s+research_company_directory\b/;
const READS_SERVED = /from\s+'\.{1,2}\/(?:\.\.\/)?(?:services\/)?researchCompanyRead'|from\s+'\.{1,2}\/(?:\.\.\/)?(?:services\/)?competitorDirectoryLink'/;

/**
 * The exports of a reading service that return directory company data, where the service also exports helpers that
 * do not (a writer module, a hostname helper, a review sentence). A service not named here counts for every import.
 */
const READING_EXPORTS: Record<string, readonly string[]> = {
  'services/validateWriters.ts': ['addCompetitor'],
  'services/competitorDirectoryLink.ts': ['linkCandidatesToDirectory'],
  'services/researchCompanyRead.ts': ['REACHABLE_COMPANIES', 'COUNTED_COMPANIES', 'readCompaniesByUid', 'readCompanyByUid'],
  'services/competitorAnalysis.ts': [],
  'services/researchProjectAttachments.ts': ['readAnalysisVersion', 'projectAttachmentCopies'],
};

/** The service files (relative to src) that read directory company data. */
function readingServices(): Set<string> {
  return new Set(files(resolve(SRC, 'services'))
    .filter((abs) => { const t = code(readFileSync(abs, 'utf8')); return READS_TABLE.test(t) || READS_SERVED.test(t); })
    .map(rel));
}

/** `import { a, b as c } from '<spec>'` → { spec, names }. */
function imports(text: string): Array<{ spec: string; names: string[] }> {
  const out: Array<{ spec: string; names: string[] }> = [];
  for (const m of text.matchAll(/import\s+(?:type\s+)?(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*'([^']+)'/g)) {
    const names = (m[2] || '').split(',').map((x) => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter(Boolean);
    if (m[1]) names.push('default');
    out.push({ spec: m[3], names });
  }
  return out;
}

function routeReads(routeAbs: string, services: Set<string>): string[] {
  const text = code(readFileSync(routeAbs, 'utf8'));
  const why: string[] = [];
  if (READS_TABLE.test(text)) why.push('its SQL reads research_company_directory');
  for (const { spec, names } of imports(text)) {
    if (!spec.startsWith('.')) continue;
    const target = rel(resolve(dirname(routeAbs), spec.replace(/\.ts$/, '') + '.ts'));
    if (!services.has(target)) continue;
    const reading = READING_EXPORTS[target];
    const used = reading ? names.filter((n) => reading.includes(n)) : names;
    if (used.length) why.push(`imports ${used.join(', ')} from ${target}`);
  }
  return why;
}

/**
 * D7831 (#7831): the export of a selection registers its decision here, because that issue does not edit the module.
 * It is held to the checks below exactly as a line of `COMPANY_PROJECTIONS` is.
 */
const REGISTERED_HERE: typeof COMPANY_PROJECTIONS = [
  { key: 'directory_export', rule: 'companies', file: 'routes/research_company_export.ts', routes: ['POST /api/research/company-export'] },
];

const registered = new Set([
  ...COMPANY_PROJECTIONS.map((p) => p.file),
  ...REGISTERED_HERE.map((p) => p.file),
  ...Object.keys(NOT_PROJECTIONS).map((k) => k.split('#')[0]),
]);

test('every route that returns directory company data has a decision', () => {
  const services = readingServices();
  assert.ok(services.has('services/researchCompanyRead.ts'), 'the scan finds the served rows');
  const missing: string[] = [];
  for (const abs of files(resolve(SRC, 'routes'))) {
    const file = rel(abs);
    const why = routeReads(abs, services);
    if (why.length && !registered.has(file)) {
      missing.push(`${file} (${why.join('; ')}). Add to COMPANY_PROJECTIONS in cloudflare-worker/src/services/researchCompanyReadAccess.ts:\n`
        + `  { key: '<projection>', rule: '<companies | companies_fields | sector | counts | fund_list | funds | own_rule>', file: '${file}', routes: ['<METHOD /api/path>'] },\n`
        + `or, when it returns no directory company record to a member, to NOT_PROJECTIONS:\n  '${file}': '<why>',`);
    }
  }
  assert.deepEqual(missing, [], `\n${missing.join('\n\n')}`);
});

test('the reading services are the ones the register expects, so a new one is seen', () => {
  const services = readingServices();
  for (const s of ['services/researchCompanyDirectory.ts', 'services/researchDirectoryReads.ts', 'services/competitorPrices.ts',
    'services/records/validate.ts', 'services/validateWriters.ts', 'services/researchProjectAttachments.ts']) {
    assert.ok(services.has(s), `${s} reads directory company data`);
  }
  // A reading service no route imports must itself be registered (the Validate picker is reached through the records
  // registry, not a route import).
  const imported = new Set<string>();
  for (const abs of files(resolve(SRC, 'routes'))) {
    for (const { spec } of imports(code(readFileSync(abs, 'utf8')))) {
      if (spec.startsWith('.')) imported.add(rel(resolve(dirname(abs), spec.replace(/\.ts$/, '') + '.ts')));
    }
  }
  const viaServices = new Set<string>();
  for (const abs of files(resolve(SRC, 'services'))) {
    for (const { spec } of imports(code(readFileSync(abs, 'utf8')))) {
      if (spec.startsWith('.')) viaServices.add(rel(resolve(dirname(abs), spec.replace(/\.ts$/, '') + '.ts')));
    }
  }
  const unseen = [...services].filter((s) => !imported.has(s) && !viaServices.has(s) && !registered.has(s));
  assert.deepEqual(unseen, [], `a reading service nothing reaches through a route or another service must be registered: ${unseen.join(', ')}`);
});

test('a registered file that exists applies its rule; one that does not exist yet does not fail', () => {
  for (const p of [...COMPANY_PROJECTIONS, ...REGISTERED_HERE]) {
    if (!existsSync(resolve(SRC, p.file))) continue;
    const text = read(p.file);
    if (p.appliedBy) continue; // Applied by a later issue: listed here, not edited.
    const uses = {
      companies: /gateCompanies|refuseCompanies|admitsCompanies/,
      companies_fields: /companyFieldsFor|admitsCompanies/,
      sector: /admitsCompanies|SECTOR_RECORD_FIELDS/,
      counts: /COUNTED_COMPANIES/,
      fund_list: /fundListFor/,
      funds: /admitsFunds|admitsKind/,
      own_rule: /./,
    }[p.rule];
    assert.match(text, uses, `${p.key}: ${p.file} applies the ${p.rule} rule`);
    if (p.rule === 'own_rule') assert.match(p.decided || '', /^D\d+$/, `${p.key} names the decision that records its rule`);
  }
  assert.equal(existsSync(resolve(SRC, 'routes/not_yet_landed_7824.ts')), false);
});

test('the register states the Markets, Listed companies, #7724 and Network entries the issue names', () => {
  const byKey = new Map(COMPANY_PROJECTIONS.map((p) => [p.key, p]));
  assert.equal(byKey.get('markets_geographies')?.rule, 'sector', 'Markets and Geographies take the Sector pages’ rule');
  assert.equal(byKey.get('markets_geographies')?.appliedBy, undefined, 'applied since #7834, so the rule is checked in the file');
  assert.deepEqual(byKey.get('markets_geographies')?.routes, ['GET /api/research/markets', 'GET /api/research/markets/:slug',
    'GET /api/research/geographies', 'GET /api/research/geographies/:code']);
  assert.equal(byKey.get('markets_geographies')?.file, 'routes/research_markets.ts');
  assert.match(NOT_PROJECTIONS['routes/research_markets.ts#listed'], /Listed companies read returns no directory company record/);
  for (const [key, file] of [['study_alternatives', 'routes/research_study_alternatives.ts'], ['study_competitor_refs', 'services/studyRefs/competitor.ts']]) {
    assert.equal(byKey.get(key)?.file, file);
    assert.equal(byKey.get(key)?.rule, 'own_rule');
    assert.equal(byKey.get(key)?.decided, 'D7724');
  }
  assert.match(EXPECTED_PROJECTIONS.network_directory_record, /#7674/);
  const keys = COMPANY_PROJECTIONS.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length, 'each projection is named once');
});

test('D7829: the breakdown read and its admin recompute are registered, each with its decision', () => {
  const summary = COMPANY_PROJECTIONS.find((p) => p.key === 'directory_summary');
  assert.equal(summary?.rule, 'companies', 'the breakdown is the coverage part of the directory list: the list’s rule');
  assert.equal(summary?.file, 'routes/research_company_summary.ts');
  assert.match(summary?.routes.join(' ') ?? '', /GET \/api\/research\/company-summary .*D7829/);
  assert.match(NOT_PROJECTIONS['routes/research_company_summary.ts#recompute'], /^POST \/api\/research\/company-summary\/recompute: admin only \(requireAdmin\).*D7829/);
});

test('D7831: the selection export is registered once, under the directory list’s rule, and its file is on main', () => {
  assert.deepEqual(REGISTERED_HERE.map((p) => [p.key, p.rule]), [['directory_export', 'companies']]);
  assert.ok(existsSync(resolve(SRC, REGISTERED_HERE[0].file)));
  assert.equal(COMPANY_PROJECTIONS.some((p) => p.key === 'directory_export' || p.file === REGISTERED_HERE[0].file), false, 'named in one place');
  assert.ok(routeReads(resolve(SRC, REGISTERED_HERE[0].file), readingServices()).length, 'the scan sees that it returns directory data');
});
