#!/usr/bin/env node
/**
 * D7827 (#7827): writes the migration that gives each manager entry of a committed Research fund manifest an
 * organization (D7826) with the role fund_manager, a confirmed link to its fund directory row, its aliases as match
 * keys and its hosts as reviewed domains (D7825), with the manifest's evidence links and checked date as proof.
 *
 *   node scripts/import-research-organizations.mjs [manifest]          write (or rewrite) the migration
 *   node scripts/import-research-organizations.mjs [manifest] --check  fail when the committed migration differs
 *   node scripts/import-research-organizations.mjs [manifest] --db <sqlite file>
 *                                                                       report which entries a local database holds
 *
 * The manifest defaults to attached_assets/research-global-funds-2026-11-18.json and is only read. The migration is
 * cloudflare-worker/sql/migrations/<UTC minute>_7827_research_manager_organizations.sql: the minute is taken the first
 * time it is written and kept after that, so a rewrite and --check compare the same file.
 *
 * What the SQL does, and only that (D7827):
 *   · An entry counts only when the fund directory holds its row (under its current uid after a D7166 move), the
 *     row's list is served (no 'not allowed' verdict, as SERVED_FUNDS) and its kind is manager or not recorded.
 *     An entry the directory does not hold creates nothing. `--db` reports those entries.
 *   · Every insert is INSERT OR IGNORE (or ON CONFLICT DO NOTHING) on a deterministic key, so a second apply adds
 *     nothing. A fund row another organization already owns is left to it.
 *   · No relationship is written: the manifest names no vehicle, so the manager reads "No vehicle recorded".
 *   · The reviewer of the reviewed hosts is the platform's single Super Admin (migration 207), resolved in SQL when
 *     the migration applies. No user id, name or email is written into the file. A database without exactly one
 *     Super Admin gets no reviewed hosts (the domain rows need a reviewer); everything else still applies.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_MANIFEST = 'attached_assets/research-global-funds-2026-11-18.json';
export const MIGRATIONS = join(ROOT, 'cloudflare-worker/sql/migrations');
export const SUFFIX = '_7827_research_manager_organizations.sql';

const HTTPS = /^https:\/\/[^\s<>"']{1,1990}$/;
const UID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,59}$/;  // 'org-' + uid stays within the 64-character organization uid
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const q = (v) => (v == null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

/** The manager entries of a manifest, validated. Throws on anything the tables would refuse. */
export function managerEntries(manifest) {
  if (!manifest || manifest.schema_version !== 1 || !Array.isArray(manifest.funds)) throw new Error('manifest: schema_version 1 with a funds list expected');
  const sourceName = String(manifest.source?.name || '').trim();
  if (!sourceName || sourceName.length > 200) throw new Error('manifest: source.name is required (at most 200 characters)');
  const seen = new Set();
  return {
    sourceName,
    entries: manifest.funds.map((f, i) => {
      const at = `funds[${i}]`;
      if (!UID.test(String(f.uid || ''))) throw new Error(`${at}: uid must be at most 60 safe characters`);
      if (seen.has(f.uid)) throw new Error(`${at}: duplicate uid ${f.uid}`);
      seen.add(f.uid);
      const name = String(f.name || '').trim();
      if (!name || name.length > 300) throw new Error(`${at}: name is required (at most 300 characters)`);
      if (!HTTPS.test(String(f.source_url || ''))) throw new Error(`${at}: source_url must be an https link`);
      if (!DAY.test(String(f.checked_on || '')) || Number.isNaN(Date.parse(`${f.checked_on}T00:00:00Z`))) throw new Error(`${at}: checked_on must be YYYY-MM-DD`);
      const evidence = (f.evidence_urls || []).map(String);
      if (!evidence.length || evidence.some((u) => !HTTPS.test(u))) throw new Error(`${at}: evidence_urls must be one or more https links`);
      const aliases = [...new Set((f.aliases || []).map((a) => String(a).trim()).filter(Boolean))];
      if (aliases.some((a) => a.length > 300)) throw new Error(`${at}: an alias is longer than 300 characters`);
      const hosts = [...new Set((f.hosts || []).map((h) => String(h).trim()))];
      for (const h of hosts) if (!HOST.test(h)) throw new Error(`${at}: host ${JSON.stringify(h)} is not a lower-case host name`);
      let note = `Reviewed from the ${sourceName} manifest. Evidence: ${evidence.join(' ')}`;
      if (note.length > 2000) note = note.slice(0, 2000);
      return { uid: f.uid, name, sourceUrl: f.source_url, checkedOn: f.checked_on, proofUrl: evidence[0], note, aliases, hosts };
    }),
  };
}

/** The migration's text for a manifest (deterministic: the same manifest gives the same bytes). */
export function migrationSql(manifest, manifestPath = DEFAULT_MANIFEST) {
  const { sourceName, entries } = managerEntries(manifest);
  const managers = entries.map((e) => `  (${[e.uid, e.name, e.sourceUrl, e.checkedOn].map(q).join(',')})`).join(',\n');
  const aliases = entries.flatMap((e) => e.aliases.map((a) => `  (${[e.uid, a, e.sourceUrl, e.checkedOn].map(q).join(',')})`));
  const hosts = entries.flatMap((e) => e.hosts.map((h) => `  (${[e.uid, h, e.checkedOn, e.proofUrl, e.note].map(q).join(',')})`));
  // The rows an entry may touch: the fund row the directory holds for it, served, of kind manager or not recorded.
  const held = (values, cols) => `WITH m(${cols}) AS (VALUES\n${values}),
t AS (SELECT m.*, COALESCE((SELECT mv.new_uid FROM research_fund_directory_uid_moves mv WHERE mv.old_uid = m.uid), m.uid) AS fund_uid FROM m),
held AS (SELECT t.* FROM t JOIN research_fund_directory d ON d.uid = t.fund_uid
  WHERE (d.record_kind IS NULL OR d.record_kind = 'manager')
    AND NOT EXISTS (SELECT 1 FROM research_fund_sources s WHERE s.source_name = d.source_name AND s.verdict = 'not allowed'))`;
  // An entry's organization owns its fund row: the confirmed link from 'org-<uid>' to that row.
  const owns = `EXISTS (SELECT 1 FROM research_organization_record_links l WHERE l.organization_id = o.id
    AND l.record_type = 'fund' AND l.record_uid = h.fund_uid AND l.state = 'confirmed')`;
  const SRC = q(sourceName);
  return `-- D7827 (#7827): the first Research organizations, from the manager entries of the committed manifest
-- ${manifestPath}.
-- GENERATED by scripts/import-research-organizations.mjs; do not edit by hand (--check compares this file).
--
-- Each manager entry the fund directory holds (under its current uid after a D7166 move, on a served list, of kind
-- manager or not recorded) becomes an organization 'org-<manifest uid>' with the role fund_manager, a confirmed link
-- to that fund row (origin source_record), its manifest aliases as match keys and its manifest hosts as reviewed
-- domains, with the manifest's first evidence link as proof, every evidence link in the note and its checked date.
-- An entry the directory does not hold creates nothing. No relationship is written: the manifest states no vehicle.
-- Every statement is idempotent; a second apply adds nothing. A fund row another organization owns is left to it.
-- The reviewer is the single Super Admin (migration 207), resolved here when this applies; a database without
-- exactly one Super Admin gets no reviewed hosts. Nothing is inserted into research_fund_directory.
-- Entries: ${entries.length}; aliases: ${aliases.length}; hosts: ${hosts.length}.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611291048_7827_research_manager_organizations.fix.sql

${held(managers, 'uid,name,source_url,checked_on')}
INSERT OR IGNORE INTO research_organizations (uid, name)
SELECT 'org-' || h.uid, h.name FROM held h
WHERE NOT EXISTS (SELECT 1 FROM research_organization_record_links l JOIN research_organizations x ON x.id = l.organization_id
  WHERE l.record_type = 'fund' AND l.record_uid = h.fund_uid AND l.state <> 'withdrawn' AND x.uid <> 'org-' || h.uid);

${held(managers, 'uid,name,source_url,checked_on')}
INSERT OR IGNORE INTO research_organization_record_links
  (organization_id, record_type, record_uid, origin, state, source_name, source_url, confirmed_at)
SELECT o.id, 'fund', h.fund_uid, 'source_record', 'confirmed', ${SRC}, h.source_url, datetime('now')
FROM held h JOIN research_organizations o ON o.uid = 'org-' || h.uid;

${held(managers, 'uid,name,source_url,checked_on')}
INSERT OR IGNORE INTO research_organization_roles (organization_id, role, source_name, source_url, stated_on)
SELECT o.id, 'fund_manager', ${SRC}, h.source_url, h.checked_on
FROM held h JOIN research_organizations o ON o.uid = 'org-' || h.uid
WHERE ${owns};
${aliases.length ? `
${held(aliases.join(',\n'), 'uid,alias,source_url,checked_on')}
INSERT OR IGNORE INTO research_record_names (record_kind, record_uid, name_type, name, source_name, source_url, recorded_on)
SELECT 'fund', h.fund_uid, 'match_key', h.alias, ${SRC}, h.source_url, h.checked_on
FROM held h JOIN research_organizations o ON o.uid = 'org-' || h.uid
WHERE ${owns};
` : ''}${hosts.length ? `
${held(hosts.join(',\n'), 'uid,host,checked_on,proof_url,note')},
reviewer(id) AS (SELECT MIN(user_id) FROM super_admins HAVING COUNT(*) = 1)
INSERT INTO research_record_domains (record_kind, record_uid, host, review_state, reviewed_on, reviewer, proof_url, note, source_name)
SELECT 'fund', h.fund_uid, h.host, 'reviewed', h.checked_on, r.id, h.proof_url, h.note, ${SRC}
FROM held h JOIN research_organizations o ON o.uid = 'org-' || h.uid JOIN reviewer r ON r.id IS NOT NULL
WHERE ${owns}
ON CONFLICT (record_kind, record_uid, host) DO NOTHING;
` : ''}`;
}

/** The committed migration's path, if one exists. Two files fail. */
export function existingMigration(dir = MIGRATIONS) {
  const found = readdirSync(dir).filter((n) => n.endsWith(SUFFIX));
  if (found.length > 1) throw new Error(`more than one ${SUFFIX}: ${found.join(', ')}`);
  return found.length ? join(dir, found[0]) : null;
}

export function utcMinute(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
}

/** Which manifest entries a database holds: { held: [uid], missing: [uid] } (reads only). */
export function reportAgainst(db, manifest) {
  const { entries } = managerEntries(manifest);
  const one = db.prepare(`SELECT 1 FROM research_fund_directory d
    WHERE d.uid = COALESCE((SELECT new_uid FROM research_fund_directory_uid_moves WHERE old_uid = ?), ?)
      AND (d.record_kind IS NULL OR d.record_kind = 'manager')
      AND NOT EXISTS (SELECT 1 FROM research_fund_sources s WHERE s.source_name = d.source_name AND s.verdict = 'not allowed')`);
  const held = [], missing = [];
  for (const e of entries) (one.get(e.uid, e.uid) ? held : missing).push(e.uid);
  return { held, missing };
}

async function main(argv) {
  const check = argv.includes('--check');
  const dbAt = argv.indexOf('--db');
  const dbPath = dbAt >= 0 ? argv[dbAt + 1] : null;
  const positional = argv.filter((a, i) => !a.startsWith('--') && (dbAt < 0 || i !== dbAt + 1));
  const manifestPath = positional[0] || DEFAULT_MANIFEST;
  const manifest = JSON.parse(readFileSync(resolve(ROOT, manifestPath), 'utf8'));
  const sql = migrationSql(manifest, manifestPath);
  const { entries } = managerEntries(manifest);
  if (dbPath) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const { held, missing } = reportAgainst(db, manifest);
    console.log(`held by the directory: ${held.length} of ${entries.length}`);
    for (const uid of missing) console.log(`not held (creates nothing): ${uid}`);
    return 0;
  }
  const path = existingMigration();
  if (check) {
    if (!path) { console.error(`--check: no committed *${SUFFIX}`); return 1; }
    if (readFileSync(path, 'utf8') !== sql) { console.error(`--check: ${path} differs from the manifest; rerun without --check`); return 1; }
    console.log(`ok: ${path} matches ${manifestPath} (${entries.length} entries)`);
    return 0;
  }
  const out = path || join(MIGRATIONS, `${utcMinute()}${SUFFIX}`);
  writeFileSync(out, sql);
  console.log(`wrote ${out} (${entries.length} entries)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
}
