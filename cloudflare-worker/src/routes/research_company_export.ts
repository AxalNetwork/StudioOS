/**
 * D7831 (#7831): the Research › Companies export of a selection, `POST /api/research/company-export`.
 *
 *   { scope: 'selection', uids: [...] }   one CSV row per selected company the directory serves, in the order picked.
 *   { scope: 'all' }                      every match of the list's criteria: refused until part 2, which reads the
 *                                         criteria builder #7830 exports.
 *
 * It answers under the directory list's rule (D7178, D7824), imported and decided before the body or a record is
 * read, so a refused account gets the list's own refusal and no file. It is a POST because a selection does not fit in
 * a URL; it writes nothing. Its own path, which `/company-directory/:uid` cannot capture.
 *
 * A record on hold is written with its status. A withdrawn or excluded record, a uid the directory does not hold and a
 * uid named twice are left out and counted in `X-Export-Omitted`. Over `COMPANY_EXPORT_ROW_CAP` the export is refused
 * with both numbers; no short file and no headers-only file is ever sent. An unknown value is written in words.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { csvResponse, stamp, toSafeCsv } from '../services/csv';
import { COMPANY_MAPPING_RULES_VERSION } from '../services/researchCompanyClassification';
import { REACHABLE_COMPANIES } from '../services/researchCompanyRead';
import { gateCompanies } from '../services/researchCompanyReadAccess';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

/** The most companies one file holds. Past it the export is refused, never cut. */
export const COMPANY_EXPORT_ROW_CAP = 1000;

const NOT_RECORDED = 'Not recorded';
const UID_MAX = 64;

interface ExportRow {
  uid: string; name: string | null; legal_name: string | null; country: string | null; founded_year: number | null;
  website: string | null; website_verified_at: string | null; sector: string | null; source_name: string | null;
  source_url: string | null; source_license: string | null; as_of: string | null; review_status: string;
  mapping_state: string | null; market_slug: string | null; market_name: string | null; mapping_method: string | null;
  rules_version: string | null; mapping_revision: number;
}

const blank = (v: unknown) => v == null || String(v).trim() === '';

/** The recorded website's own state (D7175), in words. */
const websiteState = (r: ExportRow) =>
  blank(r.website) ? NOT_RECORDED : r.website_verified_at ? 'Verified' : 'Not verified';

const MAPPED_BY: Readonly<Record<string, string>> = { rule: 'by rule', code: 'by code', manual: 'by hand' };
const MAPPING_WORDS: Readonly<Record<string, string>> = {
  no_label: 'No sector label',
  not_yet_considered: 'Not yet considered',
  outside_tracked_markets: 'Outside tracked markets',
  pinned_unmapped_by_hand: 'Kept unmapped by hand',
};

/**
 * The stored mapping (D7821): the market and how it was placed, or the state in words. A record with no row, or a row
 * stored under older rules, says so, as `readCompanyClassification` does; it never reads as outside tracked markets.
 */
function trackedMarket(r: ExportRow): string {
  if (!r.mapping_state || r.rules_version !== `${COMPANY_MAPPING_RULES_VERSION}:${r.mapping_revision}`) return 'Mapping not computed yet';
  if (r.mapping_state !== 'mapped') return MAPPING_WORDS[r.mapping_state] ?? NOT_RECORDED;
  const by = MAPPED_BY[r.mapping_method ?? ''];
  return `${r.market_name || r.market_slug} (mapped${by ? ` ${by}` : ''})`;
}

/** The source link as the page's own export admits it (`companySource.js`): https only. */
function sourceLink(v: string | null): string | null {
  try {
    const url = new URL(String(v ?? ''));
    return url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
}

/** The columns, in order: #7831's twelve and RCT-03's Legal name and Website state (the owner chose both). */
const COLUMNS: ReadonlyArray<readonly [heading: string, cell: (r: ExportRow) => unknown]> = [
  ['Record uid', (r) => r.uid],
  ['Company', (r) => r.name],
  ['Legal name', (r) => r.legal_name],
  ['Country', (r) => r.country],
  ['Founded', (r) => r.founded_year],
  ['Website', (r) => r.website],
  ['Website state', websiteState],
  ['Sector label', (r) => r.sector],
  ['Tracked market', trackedMarket],
  ['Review status', (r) => (r.review_status === 'not_recorded' ? null : r.review_status)],
  ['Publisher', (r) => r.source_name],
  ['Source link', (r) => sourceLink(r.source_url)],
  ['Licence', (r) => r.source_license],
  ['As of', (r) => r.as_of],
];

const cells = (r: ExportRow) => COLUMNS.map(([, cell]) => { const v = cell(r); return blank(v) ? NOT_RECORDED : v; });

/**
 * The selected records the directory serves, and which selected uids a review took out. Both statements run in one
 * batch, so a review saved meanwhile cannot fall between them. The uids travel as one bound JSON array, so a full
 * selection stays inside D1's bound-parameter limit. Legal name is the first `legal` row of D7825's identity store,
 * as `identityOf` reads it; a record without one has none, whatever its display name.
 */
async function readSelection(env: Env, uids: readonly string[]) {
  const json = JSON.stringify(uids);
  const [records, reviews] = await env.DB.batch([
    env.DB.prepare(`SELECT d.uid, d.name, d.country, d.founded_year, d.website, d.website_verified_at, d.sector,
        d.source_name, d.source_url, d.source_license, d.as_of, d.review_status,
        (SELECT n.name FROM research_record_names n
          WHERE n.record_kind = 'company' AND n.record_uid = d.uid AND n.name_type = 'legal' ORDER BY n.id LIMIT 1) AS legal_name,
        m.state AS mapping_state, m.market_slug, m.method AS mapping_method, m.rules_version, k.name AS market_name,
        COALESCE((SELECT revision FROM research_company_mapping_revision WHERE id = 1), 0) AS mapping_revision
      FROM ${REACHABLE_COMPANIES} d
      LEFT JOIN research_company_mapping m ON m.company_uid = d.uid
      LEFT JOIN research_market_directory k ON k.slug = m.market_slug
      WHERE d.uid IN (SELECT value FROM json_each(?))`).bind(json),
    env.DB.prepare(`SELECT uid FROM research_company_reviews
      WHERE uid IN (SELECT value FROM json_each(?)) AND status IN ('withdrawn', 'excluded')`).bind(json),
  ]);
  return {
    byUid: new Map((records.results as unknown as ExportRow[]).map((r) => [r.uid, r])),
    withdrawn: new Set((reviews.results as unknown as { uid: string }[]).map((r) => r.uid)),
  };
}

const n = (v: number) => v.toLocaleString('en-US');

const app = new Hono<{ Bindings: Env }>();

app.post('/', async (c) => {
  // D7824: the directory list's rule and its refusal, before the body or any record is read.
  const refused = gateCompanies(c, await requireAuth(c));
  if (refused) return refused;

  const body = await readJsonObject<{ scope?: unknown; uids?: unknown }>(c);
  if (body instanceof Response) return body;
  if (body.scope === 'all') {
    return refuse(c, 400, { code: 'export_scope_not_available', message: 'Exporting every match of the filters is not available yet. Select the companies you need and export the selection; nothing was exported.' });
  }
  if (body.scope !== 'selection') {
    return refuse(c, 400, { code: 'invalid_export_scope', message: 'An export names its scope: selection, with the uids of the selected companies. Nothing was exported.' });
  }
  const { uids } = body;
  if (!Array.isArray(uids) || !uids.every((u): u is string => typeof u === 'string' && u !== '' && u.length <= UID_MAX)) {
    return refuse(c, 400, { code: 'invalid_selection', message: `A selection is a list of company uids, each 1 to ${UID_MAX} characters. Nothing was exported.` });
  }
  if (!uids.length) {
    return refuse(c, 400, { code: 'selection_empty', message: 'No company is selected, so there is nothing to export.' });
  }
  const picked = [...new Set(uids)];
  if (picked.length > COMPANY_EXPORT_ROW_CAP) {
    return refuse(c, 413, {
      code: 'too_many_rows',
      message: `${n(picked.length)} companies are selected and one export holds at most ${n(COMPANY_EXPORT_ROW_CAP)}. Select fewer; nothing was exported.`,
      extra: { cap: COMPANY_EXPORT_ROW_CAP, matches: picked.length },
    });
  }

  let read;
  try {
    read = await readSelection(c.env, picked);
  } catch (error) {
    return refuse(c, 503, { code: 'company_export_unreadable', message: 'The selected companies could not be read, so no file was made. Please retry.', raw: error });
  }

  const rows = picked.flatMap((uid) => read.byUid.get(uid) ?? []);
  const withdrawn = picked.filter((uid) => read.withdrawn.has(uid)).length;
  const counts = { withdrawn, missing: picked.length - rows.length - withdrawn, repeated: uids.length - picked.length };
  const omitted = Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
  if (!rows.length) {
    return refuse(c, 409, {
      code: 'nothing_to_export',
      message: 'None of the selected companies is in the directory any more, so no file was made.',
      extra: { omitted },
    });
  }

  const day = stamp();
  return csvResponse(toSafeCsv(COLUMNS.map(([heading]) => heading), rows.map(cells)), `companies-selection-${rows.length}-companies-${day}.csv`, {
    'X-Export-Scope': 'selection',
    'X-Export-Criteria': `record uids: ${uids.length} named`,
    'X-Export-Total': String(uids.length),
    'X-Export-Rows': String(rows.length),
    'X-Export-Omitted': JSON.stringify(omitted),
    'X-Export-Date': day,
  });
});

export const mount: RouteMount = { path: '/api/research/company-export', router: app };
export default app;
