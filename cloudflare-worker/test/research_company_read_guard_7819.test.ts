/** D7819 (#7819): prevent unreviewed new reads of the physical company directory.
 *
 * From cloudflare-worker/test/README.md (moved by #6472):
 * `research_company_read_guard_7819.test.ts` verifies the D7819 contract against synthetic inputs
 * and the canonical migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { PENDING_READERS, checkReaders } from './_research_company_read_guard_7819.ts';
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
      { [path]: '`UPDATE research_company_directory SET name=?`' },
      [],
      [path],
    ),
    [],
  );
});
test('D7834: the Markets, Geographies and Sector readers are no longer pending, so a raw read in one fails', () => {
  for (const file of ['services/researchDirectoryReads.ts', 'routes/research_markets.ts', 'routes/research_sectors.ts']) {
    const path = `cloudflare-worker/src/${file}`;
    assert.ok(!PENDING_READERS.includes(path), path);
    assert.match(
      checkReaders({ [path]: 'DB.prepare(`SELECT * FROM research_company_directory`)' })
        .join('\n'),
      new RegExp(`New physical directory reference.*${path}`),
    );
  }
});
test('every real physical directory reader is explicitly pending or the reviewed read service', () => {
  assert.deepEqual(
    checkReaders(tree(resolve(import.meta.dirname, '../src'))),
    [],
  );
});
