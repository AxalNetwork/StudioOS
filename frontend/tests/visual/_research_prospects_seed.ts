/**
 * D7857 (#7857) — one made-up company in the research directory, for `research_prospects_7857.spec.mjs`: the
 * migrated schema holds none, and a partnership prospect starts from a company profile. The founder that spec
 * signs in as is the one `_research_index_seed.ts` makes.
 */
export function seedResearchProspects(db: any) {
  const uid = 'co-h';
  db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, source_url, source_name, source_license, as_of)
    VALUES (?, '[Halden Grid]', 'https://haldengrid.example', 'Norway', 'https://www.wikidata.org/wiki/Q0', 'Wikidata', 'CC0 1.0', '2026-10-01')`).run(uid);
  return { company: uid };
}
