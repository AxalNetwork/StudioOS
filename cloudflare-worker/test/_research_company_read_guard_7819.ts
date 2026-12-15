/** D7819 (#7819) read-guard helpers, moved out of research_company_read_guard_7819.test.ts by
 * #10257 so research_company_reviews_7820, research_organizations_7826 and
 * research_record_identity_7825 reuse them without re-running 7819's tests. Nothing here
 * registers a test.
 */
import { createRequire } from 'node:module';
const { transformSync } = createRequire(
  new URL('../package.json', import.meta.url),
)('esbuild');
const RESERVED = [
  'services/researchDirectoryReads.ts',
  'routes/research_markets.ts',
  'routes/research_sectors.ts',
];
const PENDING_READERS = [
  ...RESERVED,
  // D7823 (#7823): every read in this file goes through researchCompanyRead. What is left is the evidence_key label
  // 'company_id = research_company_directory.id', a response field CompanyEvidence.jsx prints and the D534 test pins.
  'services/researchCompanyDirectory.ts',
  // D7810 (#7810): the publisher inventory groups every stored row, held and withdrawn ones included, by design.
  'services/researchCompanyPublishers.ts',
].map((p) => `cloudflare-worker/src/${p}`);
const MAINTENANCE_WRITERS: string[] = [
  // D7821: recompute code-first mappings, including held companies, without serving catalogue rows.
  'cloudflare-worker/src/services/researchCompanyClassification.ts',
  // D7820 (#7820): an admin-only read (uid, name, source_name) for the review routes; it writes nothing to the table.
  'cloudflare-worker/src/services/researchCompanyReview.ts',
  // D7825 (#7825): the admin domain review sets or clears website_verified_at on the reviewed company only.
  'cloudflare-worker/src/services/researchRecordIdentity.ts',
];
const OWN = 'cloudflare-worker/src/services/researchCompanyRead.ts';
function withoutComments(source: string, path = 'file.ts') {
  return transformSync(source, {
    loader: path.endsWith('x') ? 'tsx' : 'ts',
    legalComments: 'none',
  }).code;
}
function checkReaders(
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

export { RESERVED, PENDING_READERS, MAINTENANCE_WRITERS, OWN, withoutComments, checkReaders };
