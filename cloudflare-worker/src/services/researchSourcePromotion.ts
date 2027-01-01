/**
 * D7751 (#7751) — Research imports: turns a reviewed mapping into shared Funds catalogue entries, and takes them back.
 * The one run-time writer of `research_fund_directory`. Routes: `routes/research_source_promotions.ts`.
 *
 * What it reads and does not define: the decision per record (#7746), each column's destination and whether it may be
 * served now, the source's list and allowed kinds (#7747), the statement writer and the amount reader (#7743), and the
 * kind and size currency columns (#7744). No source's column name is written here.
 *
 *   · `previewPromotion` plans every staged record of a source and writes nothing;
 *   · `promote` writes at most MAX_RECORDS records in one D1 batch. The batch's first statement writes the origin rows,
 *     and writes NULL into a NOT NULL column when a decision, a record's current version, the list's review, the
 *     column rules, a link's target or the catalogue moved after planning. That aborts the whole batch, so nothing is
 *     half written. The same request key again writes nothing and answers with what it wrote;
 *   · `undoPromotion` removes exactly what one record's promotion wrote. A created row goes only when nothing else
 *     names its uid; the same count is taken again inside the batch;
 *   · `withdrawSource` sets the list's verdict to 'not allowed', only when every row and statement of the list came
 *     through here. It deletes nothing: the existing gate hides them;
 *   · `promotionHistory` reads the append-only trail.
 *
 * The version promoted is the one the source stated last (D10218, `RULES_SQL.current`), never the newest record id.
 * No refusal, answer, audit row or log line carries a field value: codes, column names, record ids, uids and counts.
 */
import type { Env } from '../types';
import { adminAuditStatement } from './adminAudit';
import { SERVED_FUNDS } from './researchFundDirectory';
import { WORDING_MAX, isMoneyFact, observationStatements, readAmount, type ObservationFact, type ObservationInput } from './researchFundObservations';
import { SQL as MAPPING_SQL, bareHost, isPlatformHost, loadState, nameKey, restsOnSharedWebsite, type LinkRow, type State } from './researchSourceMapping';
import { COMPUTED_FLAGS, NOT_SERVABLE_FLAG, PROMOTABLE_KINDS, SQL as RULES_SQL, contactShaped, readSource, RuleRefusal } from './researchSourceRules';
import { sha256Hex } from './researchSourceRecords';

/* ------------------------------------------------------------------ the lists */

/** Tested bounds. A batch over MAX_STATEMENTS is refused before it is sent (D1 allows 1,000 queries a request). */
export const PROMOTION_LIMITS = Object.freeze({
  MAX_RECORDS: 20, MAX_STATEMENTS: 800, PREVIEW_PAGE: 100, HISTORY: 200, MAX_BODY_BYTES: 16_000,
});

export const SOURCE_REFUSALS = Object.freeze(['no_list_name', 'no_review', 'verdict_not_allowed', 'no_published_address', 'flags_stale'] as const);
export const RECORD_REFUSALS = Object.freeze([
  'unresolved', 'retained_private', 'rejected', 'not_staged', 'kind_not_catalogue', 'kind_not_allowed', 'name_not_served',
  'held_for_review', 'uid_reserved', 'uid_taken', 'uid_retired', 'target_not_served', 'target_retired', 'link_shared_website',
  'person_profile_link', 'fact_twice',
] as const);
export type RecordRefusal = typeof RECORD_REFUSALS[number];
export const CELL_SKIPS = Object.freeze(['column_not_served', 'contact_shaped', 'person_profile_link', 'blank', 'not_text', 'too_long', 'not_organisation_page'] as const);
export type CellSkip = typeof CELL_SKIPS[number];

/** Why a list is withdrawn, and the sentence members read as its reason. The actor is in the audit row, never here. */
export const WITHDRAW_REASONS: Readonly<Record<string, string>> = Object.freeze({
  terms_changed: 'Withdrawn: the source’s terms no longer allow it to be shown.',
  publisher_request: 'Withdrawn: the publisher asked for it to be taken down.',
  promoted_in_error: 'Withdrawn: the list was published in error.',
  data_quality: 'Withdrawn: the records are not reliable enough to show.',
});

export const PROMOTION_VOCABULARY = Object.freeze({
  source_refusals: SOURCE_REFUSALS, record_refusals: RECORD_REFUSALS, cell_skips: CELL_SKIPS,
  withdraw_reasons: Object.keys(WITHDRAW_REASONS), limits: PROMOTION_LIMITS,
});

export const AUDIT_ACTIONS = Object.freeze({
  promoted: 'research_source.promoted', undone: 'research_source.promotion_undone', withdrawn: 'research_source.withdrawn',
});

export class PromotionRefusal extends Error {
  status: 400 | 404 | 409 | 413 | 422 | 503;
  code: string;
  detail: Record<string, unknown>;
  constructor(status: PromotionRefusal['status'], code: string, detail: Record<string, unknown> = {}) {
    super(code);
    this.name = 'PromotionRefusal';
    this.status = status; this.code = code; this.detail = detail;
  }
}

/* ------------------------------------------------------------------ keys */

const SEP = '\u001f';
/** The uid shape every saved reference accepts; `research_project_subjects` also stops at 64 characters. */
export const SAVED_UID = /^[A-Za-z0-9_.:-]{1,64}$/;
export const RESERVED_PREFIXES = Object.freeze(['axal-', 'global-'] as const);

/** A created row's uid: the source key as a slug, then 16 hex of a hash of the record's identity. Never from its name. */
export async function catalogueUid(sourceKey: string, providerRecordId: string): Promise<string> {
  const slug = sourceKey.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `${slug}-${(await sha256Hex(`${sourceKey}${SEP}${providerRecordId}`)).slice(0, 16)}`;
}

/** The statement's record reference. A source key has no '/', so two records never share one. */
export const recordRef = (sourceKey: string, providerRecordId: string) => `${sourceKey}/${providerRecordId}`;

/** A link to one person's page. A record or cell carrying one says something about a person, not an organisation. */
const PERSON_PROFILE = /(?:linkedin\.com\/+(?:mwlite\/+)?(?:(?:in|pub)\/|profile\/view\b)|(?:facebook|fb)\.com\/(?:profile\.php|people\/)|(?:angel\.co|wellfound\.com)\/(?:u|p)\/|crunchbase\.com\/person\/|about\.me\/|medium\.com\/@)/i;
export const personProfile = (text: string) => PERSON_PROFILE.test(text);
/** A phone number with its area code in brackets and no space after it, which #7747's rule does not read. */
const PHONE_BRACKETED = /(?:^|[^\w])\(\d{3}\)\d{3}[\s.-]?\d{4}(?!\w)/;
const ORGANISATION_PAGE = /^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|school|showcase)\/[^/?#\s]+/i;

/* ------------------------------------------------------------------ SQL (constants) */

// Every other thing that may name a created row's uid. ?1 the uid, ?2 its list, ?3 its own record reference,
// ?4 its source key, ?5 its provider record id.
const REFERENCES = Object.freeze({
  saved_funds: `SELECT COUNT(*) FROM research_funds WHERE catalogue_uid = ?1`,
  raise_prospects: `SELECT COUNT(*) FROM raise_prospects WHERE research_fund_uid = ?1`,
  project_subjects: `SELECT COUNT(*) FROM research_project_subjects WHERE kind = 'fund' AND directory_uid = ?1`,
  report_rows: `SELECT COUNT(*) FROM research_fund_directory_reports WHERE fund_uid = ?1`,
  vehicle_facts: `SELECT COUNT(*) FROM research_fund_vehicle_facts WHERE fund_uid = ?1`,
  other_statements: `SELECT COUNT(*) FROM research_fund_observations WHERE fund_uid = ?1 AND NOT (source_name = ?2 AND source_record_ref = ?3)`,
  linked_records: `SELECT COUNT(*) FROM research_source_record_links WHERE decision = 'link'
    AND ((target_type = 'catalogue_fund' AND target_id = ?1) OR (target_type = 'staged_record' AND target_source_key = ?4 AND target_id = ?5))`,
  other_origins: `SELECT COUNT(*) FROM research_source_promotion_origins WHERE catalogue_uid = ?1 AND NOT (source_key = ?4 AND provider_record_id = ?5)`,
  uid_moves: `SELECT COUNT(*) FROM research_fund_directory_uid_moves WHERE new_uid = ?1 OR old_uid = ?1`,
  network_links: `SELECT COUNT(*) FROM network_directory_research_links WHERE fund_directory_uid = ?1`,
  identity_records: `SELECT (SELECT COUNT(*) FROM research_record_names WHERE record_kind = 'fund' AND record_uid = ?1)
    + (SELECT COUNT(*) FROM research_record_identifiers WHERE record_kind = 'fund' AND record_uid = ?1)
    + (SELECT COUNT(*) FROM research_record_domains WHERE record_kind = 'fund' AND record_uid = ?1)`,
  organization_links: `SELECT COUNT(*) FROM research_organization_record_links WHERE record_type = 'fund' AND record_uid = ?1`,
});
const REFERENCE_TOTAL = Object.values(REFERENCES).map((q) => `(${q})`).join(' + ');

// Rows and statements of a list that this path did not write. ?1 the list.
const OUTSIDE_ROWS = `SELECT COUNT(*) FROM research_fund_directory d WHERE d.source_name = ?1 AND NOT EXISTS (
    SELECT 1 FROM research_source_promotion_origins o WHERE o.catalogue_uid = d.uid AND o.mode = 'created' AND o.source_name = ?1)`;
const OUTSIDE_STATEMENTS = `SELECT (SELECT COUNT(*) FROM research_fund_observations s WHERE s.source_name = ?1 AND NOT EXISTS (
    SELECT 1 FROM research_source_promotion_origins o WHERE o.source_name = ?1 AND o.catalogue_uid = s.fund_uid
      AND o.source_key || '/' || o.provider_record_id = s.source_record_ref))
  + (SELECT COUNT(*) FROM research_fund_vehicle_facts v WHERE v.source_name = ?1)`;

// The trail's newest id is part of the mark: removing the newest row and adding another gives the same count and rowid.
const CATALOGUE_MARK = `((SELECT COUNT(*) || ':' || COALESCE(MAX(rowid), 0) FROM research_fund_directory) || ':'
    || (SELECT COALESCE(MAX(id), 0) FROM research_source_promotion_events))`;
const RULES_MARK = `(SELECT group_concat(x.k, char(30)) FROM (SELECT column_name || char(31) || class || char(31) || destination || char(31) || serve AS k
    FROM research_source_column_rules WHERE source_key = ?1 ORDER BY column_order, column_name) x)`;
const PUBLICATION_MARK = `(SELECT p.source_name || char(31) || p.allowed_kinds_json || char(31) || s.verdict || char(31) || COALESCE(s.published_url, '')
    FROM research_source_publication p JOIN research_fund_sources s ON s.source_name = p.source_name WHERE p.source_key = ?1)`;

export const SQL = Object.freeze({
  marks: `SELECT ${CATALOGUE_MARK} AS catalogue, ${RULES_MARK} AS rules, ${PUBLICATION_MARK} AS publication`,
  terms: `SELECT source_name, published_url, verdict FROM research_fund_sources WHERE source_name = ?1`,
  listNameOf: `SELECT source_name FROM research_source_publication WHERE source_key = ?1`,
  // Every other list this source's standing promotions were written under: its list name can change after a promotion.
  promotedLists: `SELECT DISTINCT source_name FROM research_source_promotion_origins WHERE source_key = ?1 ORDER BY source_name`,
  // Each stored version of a source's records, with the run that stated it last (for the capture date and the origin).
  versions: `SELECT r.id, r.stated_row_hash, r.captured_at, u.uid AS run_uid, u.started_at FROM research_source_records r
    JOIN research_source_runs u ON u.uid = COALESCE((SELECT rr.run_uid FROM research_source_run_records rr WHERE rr.source_key = r.source_key
      AND rr.provider_record_id = r.provider_record_id AND rr.stated_row_hash = r.stated_row_hash AND rr.outcome <> 'refused'
      ORDER BY rr.rowid DESC LIMIT 1), r.first_run_uid) WHERE r.source_key = ?1`,
  // The version each record's decision rests on: the last one a run had finished stating when it was decided. NULL when none had.
  decidedOn: `SELECT l.provider_record_id, (SELECT rr.stated_row_hash FROM research_source_run_records rr JOIN research_source_runs u ON u.uid = rr.run_uid
      WHERE rr.source_key = l.source_key AND rr.provider_record_id = l.provider_record_id AND rr.outcome <> 'refused'
        AND datetime(COALESCE(u.verified_at, u.started_at)) <= datetime(l.decided_at) ORDER BY rr.rowid DESC LIMIT 1) AS stated_row_hash
    FROM research_source_record_links l WHERE l.source_key = ?1`,
  flags: `SELECT f.record_id, f.column_name, f.flag_code FROM research_source_flags f JOIN research_source_records r ON r.id = f.record_id
    WHERE r.source_key = ?1 AND f.flag_code IN (?2, ?3)`,
  // Every catalogue row, withheld ones included: a hidden row with the same name still means a person should look.
  catalogue: `SELECT uid, name, website FROM research_fund_directory`,
  origins: `SELECT source_key, provider_record_id, catalogue_uid, mode, source_name, row_hash, link_revision, statements, run_uid,
      request_key, actor_user_id, promoted_at FROM research_source_promotion_origins WHERE source_key = ?1 ORDER BY provider_record_id`,
  originOf: `SELECT source_key, provider_record_id, catalogue_uid, mode, source_name, row_hash, link_revision, statements, run_uid,
      request_key, actor_user_id, promoted_at FROM research_source_promotion_origins WHERE source_key = ?1 AND provider_record_id = ?2`,
  eventsByKey: `SELECT source_key, provider_record_id, catalogue_uid, mode FROM research_source_promotion_events
    WHERE request_key = ?1 AND event = 'promoted' ORDER BY id`,
  // ?1 source, ?2 the plan, ?3 list, ?4 request key, ?5 actor, ?6 time, ?7 catalogue mark, ?8 rules mark, ?9 publication mark.
  // catalogue_uid comes out NULL, and the NOT NULL aborts the batch, when anything the plan rests on has moved.
  insertOrigins: `INSERT INTO research_source_promotion_origins (source_key, provider_record_id, catalogue_uid, mode, source_name, row_hash,
      link_revision, statements, run_uid, request_key, actor_user_id, promoted_at)
    SELECT ?1, json_extract(e.value, '$.i'), CASE WHEN
        ${CATALOGUE_MARK} = ?7 AND ${RULES_MARK} = ?8 AND ${PUBLICATION_MARK} = ?9
        AND EXISTS (SELECT 1 FROM research_source_record_links l WHERE l.source_key = ?1 AND l.provider_record_id = json_extract(e.value, '$.i')
          AND l.revision = json_extract(e.value, '$.rev') AND l.promoted_uid IS NULL
          AND l.decision = CASE json_extract(e.value, '$.m') WHEN 'created' THEN 'create' ELSE 'link' END)
        AND json_extract(e.value, '$.rid') = (SELECT cur.id FROM (${RULES_SQL.current}) cur WHERE cur.provider_record_id = json_extract(e.value, '$.i'))
        AND (json_extract(e.value, '$.m') = 'created' OR EXISTS (SELECT 1 FROM ${SERVED_FUNDS} f WHERE f.uid = json_extract(e.value, '$.uid')))
        AND NOT EXISTS (SELECT 1 FROM research_fund_directory_uid_moves mv WHERE mv.old_uid = json_extract(e.value, '$.uid'))
      THEN json_extract(e.value, '$.uid') END,
      json_extract(e.value, '$.m'), ?3, json_extract(e.value, '$.h'), json_extract(e.value, '$.rev'), json_extract(e.value, '$.n'),
      json_extract(e.value, '$.run'), ?4, ?5, ?6
    FROM json_each(?2) e`,
  // A plain INSERT: a uid already taken aborts the batch, never overwrites.
  insertRow: `INSERT INTO research_fund_directory (uid, name, website, linkedin, hq, sector_focus, fund_size_cents, fund_size_currency,
      record_kind, source_name, source_url, as_of) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
  insertPromotedEvents: `INSERT INTO research_source_promotion_events (event, source_key, provider_record_id, catalogue_uid, mode, source_name,
      request_key, actor_user_id, at)
    SELECT 'promoted', source_key, provider_record_id, catalogue_uid, mode, source_name, request_key, actor_user_id, promoted_at
    FROM research_source_promotion_origins WHERE source_key = ?1 AND request_key = ?2 ORDER BY provider_record_id`,
  readBack: `SELECT COUNT(*) AS origins, COALESCE(SUM(EXISTS (SELECT 1 FROM research_fund_directory d WHERE d.uid = o.catalogue_uid)), 0) AS rows_present,
      COALESCE(SUM((SELECT COUNT(*) FROM research_fund_observations s WHERE s.fund_uid = o.catalogue_uid AND s.source_name = o.source_name
        AND s.source_record_ref = o.source_key || '/' || o.provider_record_id)), 0) AS statements, COALESCE(SUM(o.statements), 0) AS expected
    FROM research_source_promotion_origins o WHERE o.source_key = ?1 AND o.provider_record_id IN (SELECT value FROM json_each(?2))`,
  references: `SELECT ${Object.entries(REFERENCES).map(([k, q]) => `(${q}) AS ${k}`).join(', ')}`,
  // Undo's first statement: `event` comes out NULL, and aborts the batch, when the origin is gone or a created row is named elsewhere.
  insertUndone: `INSERT INTO research_source_promotion_events (event, source_key, provider_record_id, catalogue_uid, mode, source_name, actor_user_id, at)
    SELECT CASE WHEN EXISTS (SELECT 1 FROM research_source_promotion_origins o WHERE o.source_key = ?4 AND o.provider_record_id = ?5
        AND o.catalogue_uid = ?1 AND o.promoted_at = ?9) AND (?6 = 'linked' OR ${REFERENCE_TOTAL} = 0) THEN 'undone' END,
      ?4, ?5, ?1, ?6, ?2, ?7, ?8 WHERE ?3 IS NOT NULL`,
  deleteTerms: `DELETE FROM research_fund_observation_terms WHERE observation_id IN (SELECT id FROM research_fund_observations
    WHERE fund_uid = ?1 AND source_name = ?2 AND source_record_ref = ?3)`,
  deleteStatements: `DELETE FROM research_fund_observations WHERE fund_uid = ?1 AND source_name = ?2 AND source_record_ref = ?3`,
  deleteRow: `DELETE FROM research_fund_directory WHERE uid = ?1`,
  deleteOrigin: `DELETE FROM research_source_promotion_origins WHERE source_key = ?1 AND provider_record_id = ?2`,
  // #7746's mark comes off with a history row of its own, so its trail never shows a promoted record that is not one.
  unmarkHistory: `INSERT INTO research_source_link_history (batch_uid, event, source_key, provider_record_id, revision, kind, decision,
      ground_code, target_type, target_source_key, target_id, reason_code, actor_user_id, at)
    SELECT ?1, 'decided', source_key, provider_record_id, revision + 1, kind, decision, ground_code, target_type, target_source_key,
      target_id, reason_code, ?5, ?6 FROM research_source_record_links WHERE source_key = ?2 AND provider_record_id = ?3 AND promoted_uid = ?4`,
  unmark: `UPDATE research_source_record_links SET promoted_uid = NULL, promoted_at = NULL, revision = revision + 1
    WHERE source_key = ?1 AND provider_record_id = ?2 AND promoted_uid = ?3`,
  outside: `SELECT (${OUTSIDE_ROWS}) AS outside_rows, (${OUTSIDE_STATEMENTS}) AS outside_statements`,
  // Withdraw's first statement for a list: NULL, and an aborted batch, when the list is no longer this source's, is already
  // withdrawn or holds rows from elsewhere.
  insertWithdrawn: `INSERT INTO research_source_promotion_events (event, source_key, source_name, reason_code, actor_user_id, at)
    SELECT CASE WHEN (${OUTSIDE_ROWS}) + (${OUTSIDE_STATEMENTS}) = 0
        AND EXISTS (SELECT 1 FROM research_fund_sources s WHERE s.source_name = ?1 AND s.verdict <> 'not allowed')
        AND (EXISTS (SELECT 1 FROM research_source_publication p WHERE p.source_key = ?2 AND p.source_name = ?1)
          OR EXISTS (SELECT 1 FROM research_source_promotion_origins o WHERE o.source_key = ?2 AND o.source_name = ?1))
      THEN 'withdrawn' END, ?2, ?1, ?3, ?4, ?5`,
  setWithdrawn: `UPDATE research_fund_sources SET verdict = 'not allowed', verdict_reason = ?2, reviewed_on = ?3
    WHERE source_name = ?1 AND verdict <> 'not allowed'`,
  history: `SELECT id, event, provider_record_id, catalogue_uid, mode, reason_code, actor_user_id, at FROM research_source_promotion_events
    WHERE source_key = ?1 AND (?2 IS NULL OR provider_record_id = ?2) ORDER BY id DESC LIMIT ?3`,
});

/* ------------------------------------------------------------------ planning */

interface Column { column: string; class: string; destination: string; serve_now: boolean }
interface Version { id: number; stated_row_hash: string; captured_at: string | null; run_uid: string; started_at: string }
interface Origin {
  source_key: string; provider_record_id: string; catalogue_uid: string; mode: 'created' | 'linked'; source_name: string; row_hash: string;
  link_revision: number; statements: number; run_uid: string; request_key: string; actor_user_id: number | null; promoted_at: string;
}
interface Statement { fact: ObservationFact; column: string; wording: string }
interface Row { name: string; website: string | null; linkedin: string | null; hq: string | null; sector_focus: string | null;
  fund_size_cents: number | null; fund_size_currency: string | null }
interface Planned {
  provider_record_id: string; action: 'create' | 'link' | 'refused' | 'already_promoted'; refusal: RecordRefusal | null; uid: string | null;
  kind: string | null; row: Row | null; statements: Statement[]; skipped: Partial<Record<CellSkip, string[]>>;
  version: Version | null; link: LinkRow | null;
}
interface Context {
  sourceKey: string; listName: string; listUrl: string; kinds: readonly string[]; columns: Column[]; state: State;
  current: Map<string, { id: number; cells: Map<string, unknown> }>; versions: Map<number, Version>; flagged: Map<number, Set<string>>;
  sharedNow: Set<number>; origins: Map<string, Origin>; uids: Set<string>; byName: Set<string>; byHost: Set<string>;
  marks: { catalogue: string; rules: string; publication: string };
}

const cellsOf = (body: string): Map<string, unknown> => {
  const v = JSON.parse(body);
  return new Map(Array.isArray(v) ? v.filter((c) => Array.isArray(c) && typeof c[0] === 'string').map((c) => [c[0], c[1]]) : []);
};

/** A cell as the source's text: text as it stands, a number as written, a list of either joined by commas. */
export function cellText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) return value.join(', ');
  return null;
}

/** Everything a plan rests on, read once. Refuses a source that may promote nothing. */
async function loadContext(env: Env, sourceKeyIn: unknown): Promise<Context> {
  const db = env.DB;
  let source: Awaited<ReturnType<typeof readSource>>;
  try { source = await readSource(env, sourceKeyIn); }
  catch (e) { if (e instanceof RuleRefusal) throw new PromotionRefusal(e.status, e.code, e.detail); throw e; }
  const sourceKey = source.source_key;
  const { publication } = source;
  if (!publication.source_name) throw new PromotionRefusal(422, 'no_list_name', { source: sourceKey });
  if (!publication.verdict) throw new PromotionRefusal(422, 'no_review', { source: sourceKey });
  if (publication.verdict === 'not allowed') throw new PromotionRefusal(422, 'verdict_not_allowed', { source: sourceKey });
  if (source.flags.stale_records > 0) throw new PromotionRefusal(409, 'flags_stale', { source: sourceKey, stale_records: source.flags.stale_records });

  // The marks are read before the rows they stand for, so a change in between makes the batch refuse, never pass.
  const marks = (await db.prepare(SQL.marks).bind(sourceKey).first<Context['marks']>())!;
  const [terms, state, current, versions, flags, catalogue, origins] = await Promise.all([
    db.prepare(SQL.terms).bind(publication.source_name).first<{ published_url: string | null; verdict: string }>(),
    loadState(db),
    db.prepare(RULES_SQL.current).bind(sourceKey).all<{ id: number; provider_record_id: string; body_json: string }>(),
    db.prepare(SQL.versions).bind(sourceKey).all<Version>(),
    db.prepare(SQL.flags).bind(sourceKey, NOT_SERVABLE_FLAG, COMPUTED_FLAGS.sharedWebsite).all<{ record_id: number; column_name: string | null; flag_code: string }>(),
    db.prepare(SQL.catalogue).all<{ uid: string; name: string; website: string | null }>(),
    db.prepare(SQL.origins).bind(sourceKey).all<Origin>(),
  ]);
  if (!terms?.published_url?.trim()) throw new PromotionRefusal(422, 'no_published_address', { source: sourceKey });
  const flagged = new Map<number, Set<string>>(); const sharedNow = new Set<number>();
  for (const f of flags.results ?? []) {
    if (f.flag_code === COMPUTED_FLAGS.sharedWebsite) sharedNow.add(Number(f.record_id));
    else if (f.column_name) {
      if (!flagged.has(Number(f.record_id))) flagged.set(Number(f.record_id), new Set());
      flagged.get(Number(f.record_id))!.add(f.column_name);
    }
  }
  const rows = catalogue.results ?? [];
  const identityHost = (w: unknown) => { const h = bareHost(w); return h && !isPlatformHost(h) ? h : null; };
  return {
    sourceKey, listName: publication.source_name, listUrl: terms.published_url, kinds: publication.allowed_kinds, columns: source.columns, state, marks,
    current: new Map((current.results ?? []).map((r) => [r.provider_record_id, { id: Number(r.id), cells: cellsOf(r.body_json) }])),
    versions: new Map((versions.results ?? []).map((v) => [Number(v.id), { ...v, id: Number(v.id) }])),
    flagged, sharedNow, origins: new Map((origins.results ?? []).map((o) => [o.provider_record_id, o])),
    uids: new Set(rows.map((r) => r.uid)),
    byName: new Set(rows.map((r) => nameKey(r.name)).filter((k): k is string => !!k)),
    byHost: new Set(rows.map((r) => identityHost(r.website)).filter((h): h is string => !!h)),
  };
}

/** The served cells of one record by destination, and why each other cell is left out. */
function readCells(ctx: Context, recordId: number, cells: Map<string, unknown>) {
  const kept = new Map<string, Array<{ column: string; text: string }>>();
  const skipped: Planned['skipped'] = {};
  const skip = (why: CellSkip, column: string) => { (skipped[why] ??= []).push(column); };
  let personOnly = false;
  for (const c of ctx.columns) {
    if (c.destination === 'none' || !cells.has(c.column)) continue;
    if (!c.serve_now || c.class === 'contact') { skip('column_not_served', c.column); continue; }
    const raw = cells.get(c.column);
    if (raw === null || raw === undefined || raw === '') { skip('blank', c.column); continue; }
    const text = cellText(raw);
    if (text === null) { skip('not_text', c.column); continue; }
    if (!text.trim()) { skip('blank', c.column); continue; }
    if (ctx.flagged.get(recordId)?.has(c.column) || contactShaped(raw) || contactShaped(text) || PHONE_BRACKETED.test(text)) { skip('contact_shaped', c.column); continue; }
    if (personProfile(text)) {
      if (c.destination === 'directory:website' || c.destination === 'directory:linkedin_page') personOnly = true;
      skip('person_profile_link', c.column); continue;
    }
    if (c.destination === 'directory:linkedin_page' && !ORGANISATION_PAGE.test(text.trim())) { skip('not_organisation_page', c.column); continue; }
    if ([...text].length > WORDING_MAX) { skip('too_long', c.column); continue; }
    if (!kept.has(c.destination)) kept.set(c.destination, []);
    kept.get(c.destination)!.push({ column: c.column, text });
  }
  return { kept, skipped, personOnly };
}

async function planRecord(ctx: Context, id: string): Promise<Planned> {
  const link = ctx.state.links.get(`${ctx.sourceKey}${SEP}${id}`) ?? null;
  const out: Planned = { provider_record_id: id, action: 'refused', refusal: null, uid: null, kind: link?.kind ?? null, row: null, statements: [],
    skipped: {}, version: null, link };
  const refuse = (refusal: RecordRefusal): Planned => ({ ...out, action: 'refused', refusal, row: null, statements: [] });
  const origin = ctx.origins.get(id);
  if (origin) return { ...out, action: 'already_promoted', uid: origin.catalogue_uid };
  const current = ctx.current.get(id);
  if (!current) return refuse('not_staged');
  out.version = ctx.versions.get(current.id) ?? null;
  if (!link || link.decision === 'defer') return refuse('unresolved');
  if (link.decision === 'retain_private') return refuse('retained_private');
  if (link.decision === 'reject') return refuse('rejected');
  if (!(PROMOTABLE_KINDS as readonly string[]).includes(link.kind)) return refuse('kind_not_catalogue');
  if (!ctx.kinds.includes(link.kind)) return refuse('kind_not_allowed');

  const { kept, skipped, personOnly } = readCells(ctx, current.id, current.cells);
  out.skipped = skipped;
  if (personOnly) return refuse('person_profile_link');

  // Directory fields that are also statements: a stated size, and a focus in the source's own words.
  const statements: Statement[] = [];
  for (const [destination, list] of kept) {
    const fact = destination === 'directory:fund_size' ? 'stated_fund_capital' : destination === 'directory:sector_focus' ? 'sector_focus'
      : destination.startsWith('fact:') ? destination.slice(5) : null;
    if (!fact) { if (list.length > 1) return refuse('fact_twice'); continue; }
    for (const { column, text } of list) statements.push({ fact: fact as ObservationFact, column, wording: text });
  }
  if (new Set(statements.map((s) => s.fact)).size !== statements.length) return refuse('fact_twice');
  out.statements = statements.sort((a, b) => (a.fact < b.fact ? -1 : 1));
  const field = (d: string) => kept.get(d)?.[0]?.text ?? null;

  if (link.decision === 'link') {
    const staged = ctx.state.staged.get(`${ctx.sourceKey}${SEP}${id}`);
    const uid = link.target_type === 'catalogue_fund' ? link.target_id
      : ctx.state.links.get(`${link.target_source_key}${SEP}${link.target_id}`)?.promoted_uid ?? null;
    if (!uid) return refuse('target_not_served');
    if (ctx.state.moves.has(uid)) return refuse('target_retired');
    if (!ctx.state.served.has(uid)) return refuse('target_not_served');
    if (link.ground_code === 'website_host' && (ctx.sharedNow.has(current.id) || restsOnSharedWebsite(ctx.state, staged, link))) return refuse('link_shared_website');
    return { ...out, action: 'link', uid };
  }

  const name = field('directory:name');
  if (!name) return refuse('name_not_served');
  const uid = await catalogueUid(ctx.sourceKey, id);
  if (!SAVED_UID.test(uid) || RESERVED_PREFIXES.some((p) => uid.startsWith(p))) return refuse('uid_reserved');
  if (ctx.state.moves.has(uid)) return refuse('uid_retired');
  if (ctx.uids.has(uid)) return refuse('uid_taken');
  const website = field('directory:website');
  // The identity check reads the record's own name and website whether or not the website may be shown.
  const key = nameKey(name);
  const own = ctx.columns.filter((c) => c.destination === 'directory:website' && c.class !== 'contact').map((c) => bareHost(current.cells.get(c.column)));
  const staged = ctx.state.staged.get(`${ctx.sourceKey}${SEP}${id}`);
  const hosts = [...own, bareHost(website), staged?.host ?? null].filter((h): h is string => !!h && !isPlatformHost(h));
  if ((key && ctx.byName.has(key)) || hosts.some((h) => ctx.byHost.has(h))) return refuse('held_for_review');

  const size = link.kind === 'vehicle' ? kept.get('directory:fund_size')?.[0] : undefined;
  const reading = size ? readAmount('stated_fund_capital', size.text, size.column) : null;
  const exact = !!reading && reading.qualifier === 'exact' && reading.currency_basis === 'stated' && reading.point_cents !== null;
  // A create earlier in the same list now stands in the way of a second one with the same name or website.
  if (key) ctx.byName.add(key);
  for (const h of hosts) ctx.byHost.add(h);
  return { ...out, action: 'create', uid, row: { name, website, linkedin: field('directory:linkedin_page'), hq: field('directory:hq'),
    sector_focus: field('directory:sector_focus'), fund_size_cents: exact ? reading.point_cents : null, fund_size_currency: exact ? reading.currency : null } };
}

/** What a planned record answers with: codes, column names, uids. Never a value. */
function describe(p: Planned) {
  return {
    provider_record_id: p.provider_record_id, action: p.action, refusal: p.refusal, uid: p.uid, kind: p.kind,
    row_fields: p.row ? (['name', 'website', 'linkedin', 'hq', 'sector_focus'] as const).filter((k) => p.row![k] !== null) : [],
    statements: p.statements.map(({ fact, column }) => ({ fact, column })), skipped: p.skipped,
    fund_size_cents_written: p.row?.fund_size_cents != null,
  };
}

function tally(list: Planned[]) {
  const counts = { create: 0, link: 0, refused: 0, already_promoted: 0 };
  const refusals: Record<string, number> = {};
  for (const p of list) { counts[p.action]++; if (p.refusal) refusals[p.refusal] = (refusals[p.refusal] ?? 0) + 1; }
  return { counts, refusals };
}

/** Plan every staged record of a source. Writes nothing. */
export async function previewPromotion(env: Env, sourceKey: unknown, offsetIn: unknown) {
  const offset = offsetIn === undefined ? 0 : Number(offsetIn);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new PromotionRefusal(400, 'filter_invalid', { filter: 'offset' });
  const ctx = await loadContext(env, sourceKey);
  const planned: Planned[] = [];
  for (const id of [...ctx.current.keys()].sort()) planned.push(await planRecord(ctx, id));
  const page = planned.slice(offset, offset + PROMOTION_LIMITS.PREVIEW_PAGE);
  const hashNow = (id: string) => ctx.versions.get(ctx.current.get(id)?.id ?? -1)?.stated_row_hash;
  // Would be written now, at values its decision was not made on. Shown for a person to look at; it stops nothing.
  const decidedOn = new Map((await env.DB.prepare(SQL.decidedOn).bind(ctx.sourceKey).all<{ provider_record_id: string; stated_row_hash: string | null }>()).results
    ?.map((r) => [r.provider_record_id, r.stated_row_hash]));
  const changed = planned.filter((p) => (p.action === 'create' || p.action === 'link') && decidedOn.get(p.provider_record_id) !== hashNow(p.provider_record_id));
  const standing = [...ctx.origins.values()];
  const restated = standing.filter((o) => ctx.current.has(o.provider_record_id) && hashNow(o.provider_record_id) !== o.row_hash);
  // A link carries no mark, so its decision can change after its statements were written. A person should undo it.
  const redecided = standing.filter((o) => o.mode === 'linked' && ctx.state.links.get(`${o.source_key}${SEP}${o.provider_record_id}`)?.revision !== o.link_revision);
  return {
    writes: 'none', source_key: ctx.sourceKey, source_name: ctx.listName, total: planned.length, offset,
    next_offset: offset + PROMOTION_LIMITS.PREVIEW_PAGE < planned.length ? offset + PROMOTION_LIMITS.PREVIEW_PAGE : null,
    ...tally(planned), records: page.map(describe),
    changed_since_review: changed.map((p) => ({ provider_record_id: p.provider_record_id, action: p.action })),
    restated_since_promotion: restated.map((o) => ({ provider_record_id: o.provider_record_id, uid: o.catalogue_uid })),
    redecided_since_promotion: redecided.map((o) => ({ provider_record_id: o.provider_record_id, uid: o.catalogue_uid })),
  };
}

/* ------------------------------------------------------------------ promoting */

const requestKeyOf = (v: unknown): string => {
  if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw new PromotionRefusal(400, 'idempotency_key_required');
  return v;
};
function idsOf(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200)) throw new PromotionRefusal(400, 'records_required');
  if (new Set(v).size !== v.length) throw new PromotionRefusal(400, 'records_required', { repeated: true });
  if (v.length > PROMOTION_LIMITS.MAX_RECORDS) throw new PromotionRefusal(413, 'too_many_records', { records: v.length, max: PROMOTION_LIMITS.MAX_RECORDS });
  return [...v].sort() as string[];
}

const isConstraint = (e: unknown) => /constraint|NOT NULL|UNIQUE/i.test(String((e as Error)?.message ?? ''));

async function readBack(db: D1Database, sourceKey: string, ids: string[]) {
  const r = await db.prepare(SQL.readBack).bind(sourceKey, JSON.stringify(ids)).first<{ origins: number; rows_present: number; statements: number; expected: number }>();
  const got = { origins: Number(r?.origins ?? 0), rows: Number(r?.rows_present ?? 0), statements: Number(r?.statements ?? 0), expected: Number(r?.expected ?? 0) };
  return { ...got, complete: got.origins === ids.length && got.rows === ids.length && got.statements === got.expected };
}

/** The answer to a request key that already wrote: what it wrote, and what stands now. Null when the key is new. */
async function replayOf(db: D1Database, key: string, sourceKey: string, ids: string[]) {
  const events = (await db.prepare(SQL.eventsByKey).bind(key).all<{ source_key: string; provider_record_id: string; catalogue_uid: string; mode: string }>()).results ?? [];
  if (!events.length) return null;
  if (events.some((e) => e.source_key !== sourceKey || !ids.includes(e.provider_record_id))) throw new PromotionRefusal(409, 'idempotency_key_reused');
  return {
    written: 0, replayed: true, source_key: sourceKey, counts: { create: 0, link: 0, refused: 0, already_promoted: events.length }, refusals: {},
    records: events.map((e) => ({ provider_record_id: e.provider_record_id, action: 'already_promoted', refusal: null, uid: e.catalogue_uid, kind: null,
      row_fields: [], statements: [], skipped: {}, fund_size_cents_written: false })),
    // Asked for but not written under this key, such as a record refused then. It may be promotable now: that takes a new key.
    not_in_this_write: ids.filter((id) => !events.some((e) => e.provider_record_id === id)),
    read_back: await readBack(db, sourceKey, events.map((e) => e.provider_record_id)),
  };
}

const isoDay = (v: string | null | undefined) => (typeof v === 'string' && /^\d{4}-[01]\d-[0-3]\d/.test(v) ? v.slice(0, 10) : null);

/** Promote the named records in one batch. A refused record writes nothing and does not stop the others. */
export async function promote(env: Env, actorId: number, body: Record<string, unknown>, now: Date) {
  const db = env.DB;
  const key = requestKeyOf(body.idempotency_key);
  const ids = idsOf(body.provider_record_ids);
  if (typeof body.source_key !== 'string') throw new PromotionRefusal(400, 'source_key_invalid');
  const replay = await replayOf(db, key, body.source_key, ids);
  if (replay) return replay;
  const ctx = await loadContext(env, body.source_key);
  const planned: Planned[] = [];
  for (const id of ids) planned.push(await planRecord(ctx, id));
  const writes = planned.filter((p) => p.action === 'create' || p.action === 'link');
  const answer = { source_key: ctx.sourceKey, ...tally(planned), records: planned.map(describe) };
  if (!writes.length) return { written: 0, replayed: false, ...answer, read_back: await readBack(db, ctx.sourceKey, []) };

  const at = now.toISOString();
  const batchUid = crypto.randomUUID();
  const inputs: ObservationInput[] = writes.flatMap((p) => p.statements.map((s): ObservationInput => ({
    fund_uid: p.uid!, fact: s.fact, wording: s.wording, source_name: ctx.listName, source_url: ctx.listUrl,
    source_record_ref: recordRef(ctx.sourceKey, p.provider_record_id), imported_on: isoDay(p.version!.captured_at) ?? isoDay(p.version!.started_at)!,
    promoted_by_user_id: actorId, promoted_at: at, method: 'rule', ...(isMoneyFact(s.fact) ? { heading: s.column } : {}),
  })));
  const creates = writes.filter((p) => p.action === 'create');
  const observations = observationStatements(db, inputs);
  const statements = [
    db.prepare(SQL.insertOrigins).bind(ctx.sourceKey, JSON.stringify(writes.map((p) => ({ i: p.provider_record_id, uid: p.uid, rid: p.version!.id,
      m: p.action === 'create' ? 'created' : 'linked', h: p.version!.stated_row_hash, rev: p.link!.revision, n: p.statements.length, run: p.version!.run_uid }))),
      ctx.listName, key, actorId, at, ctx.marks.catalogue, ctx.marks.rules, ctx.marks.publication),
    ...creates.map((p) => db.prepare(SQL.insertRow).bind(p.uid, p.row!.name, p.row!.website, p.row!.linkedin, p.row!.hq, p.row!.sector_focus,
      p.row!.fund_size_cents, p.row!.fund_size_currency, p.kind, ctx.listName, ctx.listUrl, isoDay(p.version!.captured_at) ?? isoDay(p.version!.started_at))),
    ...observations.statements,
    // #7746's own mark statements, in this batch: `markPromoted` runs a batch of its own and needs the row served first.
    ...creates.flatMap((p) => [
      db.prepare(MAPPING_SQL.insertPromotion).bind(batchUid, ctx.sourceKey, p.provider_record_id, p.uid, actorId, at, p.link!.revision),
      db.prepare(MAPPING_SQL.markPromoted).bind(ctx.sourceKey, p.provider_record_id, p.uid, at, p.link!.revision, batchUid),
    ]),
    db.prepare(SQL.insertPromotedEvents).bind(ctx.sourceKey, key),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.promoted, { source: ctx.sourceKey, runs: [...new Set(writes.map((p) => p.version!.run_uid))],
      record_ids: writes.map((p) => p.provider_record_id), created: creates.length, linked: writes.length - creates.length, statements: inputs.length }),
  ];
  if (statements.length > PROMOTION_LIMITS.MAX_STATEMENTS) {
    throw new PromotionRefusal(413, 'too_many_records', { records: writes.length, statements: statements.length, max_statements: PROMOTION_LIMITS.MAX_STATEMENTS });
  }
  await runBatch(db, statements, async () => replayOf(db, key, ctx.sourceKey, ids));
  return { written: writes.length, replayed: false, ...answer, unmapped: observations.unmapped, read_back: await readBack(db, ctx.sourceKey, writes.map((p) => p.provider_record_id)) };
}

/**
 * Run a batch whose first statement fences it. A constraint failure means the fence closed and nothing was written. Any
 * other failure is unknown: when `landed` finds the write it stands, otherwise the caller is told to ask again.
 */
async function runBatch(db: D1Database, statements: D1PreparedStatement[], landed: () => Promise<unknown>) {
  try { await db.batch(statements); }
  catch (e) {
    if (isConstraint(e)) throw new PromotionRefusal(409, 'state_changed');
    if (await landed().catch(() => null)) return;
    throw new PromotionRefusal(503, 'outcome_unknown');
  }
}

/* ------------------------------------------------------------------ taking it back */

const nameOf = (v: unknown, code: string): string => {
  if (typeof v !== 'string' || !v.length || v.length > 200) throw new PromotionRefusal(400, code);
  return v;
};

/** Remove exactly what one record's promotion wrote. */
export async function undoPromotion(env: Env, actorId: number, body: Record<string, unknown>, now: Date) {
  const db = env.DB;
  const sourceKey = nameOf(body.source_key, 'source_key_invalid');
  const id = nameOf(body.provider_record_id, 'provider_record_id_required');
  const o = await db.prepare(SQL.originOf).bind(sourceKey, id).first<Origin>();
  if (!o) throw new PromotionRefusal(404, 'not_promoted', { source: sourceKey, provider_record_id: id });
  const own = [o.catalogue_uid, o.source_name, recordRef(sourceKey, id)] as const;
  const refused = async () => {
    if (o.mode !== 'created') return;
    const counts = (await db.prepare(SQL.references).bind(...own, sourceKey, id).first<Record<string, number>>())!;
    const named = Object.fromEntries(Object.entries(counts).filter(([, n]) => Number(n) > 0));
    if (Object.keys(named).length) throw new PromotionRefusal(409, 'still_referenced', { uid: o.catalogue_uid, counts: named });
  };
  await refused();
  const at = now.toISOString();
  const batch = [
    db.prepare(SQL.insertUndone).bind(...own, sourceKey, id, o.mode, actorId, at, o.promoted_at),
    db.prepare(SQL.deleteTerms).bind(...own),
    db.prepare(SQL.deleteStatements).bind(...own),
    ...(o.mode === 'created' ? [
      db.prepare(SQL.deleteRow).bind(o.catalogue_uid),
      db.prepare(SQL.unmarkHistory).bind(crypto.randomUUID(), sourceKey, id, o.catalogue_uid, actorId, at),
      db.prepare(SQL.unmark).bind(sourceKey, id, o.catalogue_uid),
    ] : []),
    db.prepare(SQL.deleteOrigin).bind(sourceKey, id),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.undone, { source: sourceKey, run: o.run_uid, record_ids: [id], uid: o.catalogue_uid, mode: o.mode, statements: Number(o.statements) }),
  ];
  let statements = Number(o.statements);
  try { const res = await db.batch(batch); statements = Number(res?.[2]?.meta?.changes ?? statements); }
  catch (e) {
    if (!isConstraint(e)) throw new PromotionRefusal(503, 'outcome_unknown');
    await refused();
    throw new PromotionRefusal(409, 'state_changed');
  }
  return { source_key: sourceKey, provider_record_id: id, uid: o.catalogue_uid, mode: o.mode, removed: { origin: 1, statements, row: o.mode === 'created' ? 1 : 0 } };
}

/** Set the source's list, and every list its standing promotions were written under, to 'not allowed'. Deletes nothing. Already withdrawn: answers so and writes nothing. */
export async function withdrawSource(env: Env, actorId: number, body: Record<string, unknown>, now: Date) {
  const db = env.DB;
  const sourceKey = nameOf(body.source_key, 'source_key_invalid');
  const reason = body.reason_code;
  if (typeof reason !== 'string' || !Object.prototype.hasOwnProperty.call(WITHDRAW_REASONS, reason)) throw new PromotionRefusal(400, 'reason_invalid');
  const list = (await db.prepare(SQL.listNameOf).bind(sourceKey).first<{ source_name: string | null }>())?.source_name ?? null;
  const promoted = (await db.prepare(SQL.promotedLists).bind(sourceKey).all<{ source_name: string }>()).results ?? [];
  const others = promoted.map((p) => p.source_name).filter((name) => name !== list);
  const lists = [...(list ? [list] : []), ...others];
  if (!lists.length) throw new PromotionRefusal(422, 'no_list_name', { source: sourceKey });
  /** The lists still shown; refuses when one of them holds rows from elsewhere. */
  const standing = async (): Promise<string[]> => {
    const shown: string[] = [];
    let rows = 0; let statements = 0;
    for (const name of lists) {
      const terms = await db.prepare(SQL.terms).bind(name).first<{ verdict: string }>();
      if (!terms) throw new PromotionRefusal(422, 'no_review', { source: sourceKey });
      if (terms.verdict === 'not allowed') continue;
      shown.push(name);
      const out = await db.prepare(SQL.outside).bind(name).first<{ outside_rows: number; outside_statements: number }>();
      rows += Number(out?.outside_rows ?? 0); statements += Number(out?.outside_statements ?? 0);
    }
    if (rows + statements > 0) throw new PromotionRefusal(409, 'rows_outside_promotion', { source: sourceKey, rows, statements });
    return shown;
  };
  const answer = (written: boolean) => ({ withdrawn: true, written, source_key: sourceKey, source_name: lists[0],
    ...(others.length ? { other_lists: lists.slice(1) } : {}) });
  const shown = await standing();
  if (!shown.length) return answer(false);
  const at = now.toISOString();
  try {
    await db.batch(shown.flatMap((name) => [
      db.prepare(SQL.insertWithdrawn).bind(name, sourceKey, reason, actorId, at),
      db.prepare(SQL.setWithdrawn).bind(name, WITHDRAW_REASONS[reason], at.slice(0, 10)),
      adminAuditStatement(env, actorId, AUDIT_ACTIONS.withdrawn, { source: sourceKey, source_name: name, reason_code: reason }),
    ]));
  } catch (e) {
    if (!isConstraint(e)) throw new PromotionRefusal(503, 'outcome_unknown');
    if (!(await standing()).length) return answer(false);
    throw new PromotionRefusal(409, 'state_changed');
  }
  return answer(true);
}

/** The trail, newest first. */
export async function promotionHistory(env: Env, sourceKeyIn: unknown, record: unknown) {
  const sourceKey = nameOf(sourceKeyIn, 'source_key_invalid');
  const id = record === undefined ? null : nameOf(record, 'provider_record_id_required');
  const rows = (await env.DB.prepare(SQL.history).bind(sourceKey, id, PROMOTION_LIMITS.HISTORY).all()).results ?? [];
  return { source_key: sourceKey, events: rows };
}
