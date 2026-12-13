/** D7819 (#7819): prevent unreviewed new reads of the physical company directory.
 *
 * From cloudflare-worker/test/README.md (moved by #6472):
 * `research_company_read_guard_7819.test.ts` verifies the D7819 contract against synthetic inputs
 * and the canonical migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
const { transformSync } = createRequire(
  new URL('../package.json', import.meta.url),
)('esbuild');
const RESERVED = [
  'services/researchDirectoryReads.ts',
  'routes/research_markets.ts',
  'routes/research_sectors.ts',
];
export const PENDING_READERS = [
  ...RESERVED,
  // D7823 (#7823): every read in this file goes through researchCompanyRead. What is left is the evidence_key label
  // 'company_id = research_company_directory.id', a response field CompanyEvidence.jsx prints and the D534 test pins.
  'services/researchCompanyDirectory.ts',
  // D7810 (#7810): the publisher inventory groups every stored row, held and withdrawn ones included, by design.
  'services/researchCompanyPublishers.ts',
].map((p) => `cloudflare-worker/src/${p}`);
export const MAINTENANCE_WRITERS: string[] = [
  // D7821: recompute code-first mappings, including held companies, without serving catalogue rows.
  'cloudflare-worker/src/services/researchCompanyClassification.ts',
  // D7820 (#7820): an admin-only read (uid, name, source_name) for the review routes; it writes nothing to the table.
  'cloudflare-worker/src/services/researchCompanyReview.ts',
  // D7825 (#7825): the admin domain review sets or clears website_verified_at on the reviewed company only.
  'cloudflare-worker/src/services/researchRecordIdentity.ts',
];
const OWN = 'cloudflare-worker/src/services/researchCompanyRead.ts';
export function withoutComments(source: string, path = 'file.ts') {
  return transformSync(source, {
    loader: path.endsWith('x') ? 'tsx' : 'ts',
    legalComments: 'none',
  }).code;
}
export function checkReaders(
  files: Record<string, string>,
  pending = PENDING_READERS,
  writers = MAINTENANCE_WRITERS,
) {
  const references = Object.entries(files)
    .filter(([path, text]) =>
      /\bresearch_company_directory\b/i.test(withoutComments(text, path)),
    )
    .map(([path]) => path);
  const errors = references
    .filter(
      (path) =>
        path !== OWN && !pending.includes(path) && !writers.includes(path),
    )
    .map(
      (path) =>
        `New physical directory reference; add a reviewed pending-reader or maintenance-writer entry: '${path}'`,
    );
  for (const path of [...pending, ...writers])
    if (
      !RESERVED.some((p) => path === `cloudflare-worker/src/${p}`) &&
      !references.includes(path)
    )
      errors.push(`Missing or stale entry: '${path}'`);
  return errors;
}
function tree(dir: string): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(dir, { withFileTypes: true }).map((entry) =>
      entry.isDirectory()
        ? tree(resolve(dir, entry.name))
        : /\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')
          ? {
              [`cloudflare-worker/src/${relative(resolve(import.meta.dirname, '../src'), resolve(dir, entry.name))}`]:
                readFileSync(resolve(dir, entry.name), 'utf8'),
            }
          : {},
    ),
  );
}
test('pure checker rejects new reads, stale and missing entries, and ignores comments', () => {
  const path = 'cloudflare-worker/src/new.ts';
  assert.match(
    checkReaders(
      { [path]: 'DB.prepare(`SELECT * FROM research_company_directory`)' },
      [],
      [],
    )[0],
    /new.ts/,
  );
  assert.deepEqual(
    checkReaders(
      {
        [path]:
          '// research_company_directory\n/* research_company_directory */',
      },
      [],
      [],
    ),
    [],
  );
  assert.deepEqual(
    checkReaders(
      { [path]: '`SELECT * FROM research_company_directory`' },
      [path],
      [],
    ),
    [],
  );
  assert.match(checkReaders({}, [path], [])[0], /Missing or stale/);
  assert.deepEqual(
    checkReaders(
      {},
      RESERVED.map((p) => `cloudflare-worker/src/${p}`),
      [],
    ),
    [],
  );
  assert.deepEqual(
    checkReaders(
      { [path]: '`UPDATE research_company_directory SET name=?`' },
      [],
      [path],
    ),
    [],
  );
});
test('every real physical directory reader is explicitly pending or the reviewed read service', () => {
  assert.deepEqual(
    checkReaders(tree(resolve(import.meta.dirname, '../src'))),
    [],
  );
});
