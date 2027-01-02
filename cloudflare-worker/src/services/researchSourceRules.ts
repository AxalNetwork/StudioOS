/**
 * D7747 (#7747) — Research imports: what each source column feeds, whether it may be served, the list a source
 * publishes under, the record kinds it may promote, and the data-quality flags computed over the staged records.
 * Routes: `routes/research_source_rules.ts`.
 *
 * What lives here:
 *   · the exported lists: column roles, destinations (the directory fields a promotion may fill, #7743's fact kinds,
 *     or `none`, held privately) and the computed flag codes, with the rule version they were computed under;
 *   · setting a column's role, destination and serve. The class is never changed here: #7742 fixed it when the
 *     source's first run opened, and changing it means removing the source and applying again. Serve is refused for a
 *     contact column, always; a fact column needs its source's list name to have a terms review of `cite only` or
 *     `republish allowed`, a prose column `republish allowed`. No list name or no review row means no serve. This is
 *     stricter than the directory's own gate (`researchFundTermsGate.ts`), which serves a list with no review row;
 *   · setting a source's list name and allowed kinds (default manager and vehicle). Widening beyond those two cites
 *     #7740's answer in the audit row;
 *   · recomputing flags. Each computed code carries the reserved `computed:` prefix (owner answer, question C = A), so
 *     a flag supplied with the package and one computed here never collide. Rows are inserted with INSERT OR IGNORE
 *     under one rule version, so recomputing writes nothing new and never changes a stored record or value;
 *   · the read: each column's class, treatment, role, destination and serve, the columns held privately, flag counts
 *     per code, the cells not eligible to serve, and the staged records whose kind the source may not promote.
 *
 * Nothing here writes a catalogue, statement or company table, or decides a record. No refusal, flag detail or audit
 * row carries a field value: they name codes, source keys, column names and record ids.
 */
import type { Env } from '../types';
import { adminAuditStatement } from './adminAudit';
import { columnUseStatements, keepRestriction, termsStatements } from './researchSourceFieldAccess';
import { OBSERVATION_FACTS, MONEY_FACTS, readAmount, type MoneyFact } from './researchFundObservations';
import { KINDS, KIND_DECISIONS, bareHost, type Kind } from './researchSourceMapping';

/* ------------------------------------------------------------------ the lists */

/** The directory fields a promotion may fill (#7751 reads these). */
export const DIRECTORY_DESTINATIONS = Object.freeze([
  'directory:name', 'directory:website', 'directory:linkedin_page', 'directory:hq', 'directory:sector_focus', 'directory:fund_size',
] as const);
/** Each of #7743's fact kinds. Cheque, stated fund capital, manager AUM and revenue threshold are four of them. */
export const FACT_DESTINATIONS = Object.freeze(OBSERVATION_FACTS.map((f) => `fact:${f}`));
/** `none`: held privately, written nowhere outside the staging store. The column rules' default. */
export const HELD_PRIVATELY = 'none';
export const DESTINATIONS: readonly string[] = Object.freeze([HELD_PRIVATELY, ...DIRECTORY_DESTINATIONS, ...FACT_DESTINATIONS]);

/**
 * Column roles. `name` and `website` are #7746's (candidates and the shared-website mark read them); the rest say
 * which flag rules read a column. A checkbox pair is `checkbox_yes` and `checkbox_no`, optionally with the same
 * `:<pair>` suffix when a source has more than one pair.
 */
export const ROLES = Object.freeze(['name', 'website', 'period', 'month', 'ordered_tags', 'money'] as const);
const CHECKBOX_ROLE = /^checkbox_(yes|no)(?::([a-z0-9_]{1,20}))?$/;
export const isRole = (v: unknown): v is string => typeof v === 'string' && ((ROLES as readonly string[]).includes(v) || CHECKBOX_ROLE.test(v));

export const COMPUTED_PREFIX = 'computed:';
export const RULE_VERSION = 'computed-7747.1';
export const COMPUTED_FLAGS = Object.freeze({
  sharedWebsite: 'computed:shared_website',
  periodMonth: 'computed:period_month_conflict',
  checkbox: 'computed:checkbox_conflict',
  repeatedTag: 'computed:repeated_tag',
  twoUnits: 'computed:two_units',
  symbolHeading: 'computed:symbol_heading_conflict',
  trailingQuestion: 'computed:trailing_question_mark',
  contactShaped: 'computed:contact_shaped',
} as const);
/** A cell carrying this flag is never eligible to serve, whatever its column's rule (#7751 reads it). */
export const NOT_SERVABLE_FLAG = COMPUTED_FLAGS.contactShaped;
const MONEY_REVIEW = Object.freeze({
  two_units: COMPUTED_FLAGS.twoUnits, symbol_heading_conflict: COMPUTED_FLAGS.symbolHeading, trailing_question_mark: COMPUTED_FLAGS.trailingQuestion,
} as Record<string, string>);

export const DEFAULT_KINDS: readonly Kind[] = Object.freeze(['manager', 'vehicle']);
/**
 * The kinds a source may be allowed: those #7746's `KIND_DECISIONS` lets be created or linked. A company, a funding
 * round and an individual are only kept privately or rejected, so allowing them would promise a promotion #7751
 * refuses (S07's finding 5).
 */
export const PROMOTABLE_KINDS: readonly Kind[] = Object.freeze(KINDS.filter((k) => KIND_DECISIONS[k].includes('create') || KIND_DECISIONS[k].includes('link')));
/** A directory field whose text is money: read as #7743's stated fund capital (S07's finding 4). */
export const DIRECTORY_MONEY: Readonly<Record<string, MoneyFact>> = Object.freeze({ 'directory:fund_size': 'stated_fund_capital' });
/** Terms verdicts (`research_fund_sources.verdict`) under which each class may be served. */
export const SERVE_VERDICTS = Object.freeze({ fact: ['cite only', 'republish allowed'], prose: ['republish allowed'] } as const);

export const AUDIT_ACTIONS = Object.freeze({
  column: 'research_source.column_rule_set',
  publication: 'research_source.publication_set',
  flags: 'research_source.flags_computed',
});

export const RULE_LIMITS = Object.freeze({ MAX_BODY_BYTES: 4_000, FLAG_INSERT_PAGE: 400, DETAIL_IDS: 20 });

export class RuleRefusal extends Error {
  status: 400 | 404 | 409 | 413 | 422;
  code: string;
  detail: Record<string, unknown>;
  constructor(status: 400 | 404 | 409 | 413 | 422, code: string, detail: Record<string, unknown> = {}) {
    super(code);
    this.status = status; this.code = code; this.detail = detail;
  }
}

/* ------------------------------------------------------------------ SQL */

// A record's current version is the one its source stated last: the version whose newest non-refused statement in
// research_source_run_records comes last, ties and unstated rows falling back to the newest id. A run that states an
// earlier version again stores no new row (the store's UNIQUE hash), so "the newest id" alone would keep reading the
// version it replaced (S08's finding on #10143; D10218).
const STATED = (a: string) => `(SELECT MAX(rr.rowid) FROM research_source_run_records rr WHERE rr.source_key = ${a}.source_key
      AND rr.provider_record_id = ${a}.provider_record_id AND rr.stated_row_hash = ${a}.stated_row_hash AND rr.outcome <> 'refused')`;
/** The current version's id for a query that reads `research_source_records r`. */
export const CURRENT_ID = `(SELECT r2.id FROM research_source_records r2 WHERE r2.source_key = r.source_key
      AND r2.provider_record_id = r.provider_record_id ORDER BY ${STATED('r2')} DESC, r2.id DESC LIMIT 1)`;
const CURRENT_ONLY = `AND r.id = ${CURRENT_ID}`;

export const SQL = Object.freeze({
  rules: `SELECT column_name, column_order, class, contact_handling, role, destination, serve
    FROM research_source_column_rules WHERE source_key = ?1 ORDER BY column_order`,
  publication: `SELECT p.source_key, p.source_name, p.allowed_kinds_json, p.set_by_user_id, p.set_at, s.verdict
    FROM research_source_publication p LEFT JOIN research_fund_sources s ON s.source_name = p.source_name
    WHERE p.source_key = ?1`,
  termsRow: `SELECT source_name, verdict FROM research_fund_sources WHERE source_name = ?1`,
  // The update re-checks the class it was read with and, for serve, the terms it was allowed under, so a
  // publication or review that changed after the read writes nothing. A no-op writes nothing either.
  setColumn: `UPDATE research_source_column_rules SET role = ?3, destination = ?4, serve = ?5
    WHERE source_key = ?1 AND column_name = ?2 AND class = ?6
      AND (role IS NOT ?3 OR destination <> ?4 OR serve <> ?5)
      AND (?5 = 0 OR EXISTS (SELECT 1 FROM research_source_publication p JOIN research_fund_sources s
        ON s.source_name = p.source_name WHERE p.source_key = ?1 AND s.verdict IN (SELECT value FROM json_each(?7))))`,
  setPublication: `INSERT INTO research_source_publication (source_key, source_name, allowed_kinds_json, set_by_user_id, set_at)
    VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT (source_key) DO UPDATE SET source_name = excluded.source_name, allowed_kinds_json = excluded.allowed_kinds_json,
      set_by_user_id = excluded.set_by_user_id, set_at = excluded.set_at
    WHERE research_source_publication.source_name IS NOT excluded.source_name
      OR research_source_publication.allowed_kinds_json <> excluded.allowed_kinds_json`,
  // Each record's current version, every source or one.
  current: `SELECT r.id, r.source_key, r.provider_record_id, r.body_json FROM research_source_records r
    WHERE (?1 IS NULL OR r.source_key = ?1) ${CURRENT_ONLY}
    ORDER BY r.id`,
  allRules: `SELECT source_key, column_name, class, role, destination FROM research_source_column_rules`,
  insertFlags: `INSERT OR IGNORE INTO research_source_flags (record_id, column_name, flag_code, detail, rule_version)
    SELECT json_extract(f.value, '$.r'), json_extract(f.value, '$.c'), json_extract(f.value, '$.k'), json_extract(f.value, '$.d'), ?2
    FROM json_each(?1) f`,
  // Counts read each record's current version only, as SQL.current does: a superseded version's flags no longer
  // describe the record (S07's finding 2).
  flagCounts: `SELECT f.flag_code, COUNT(*) AS n FROM research_source_flags f JOIN research_source_records r ON r.id = f.record_id
    WHERE r.source_key = ?1 ${CURRENT_ONLY} GROUP BY f.flag_code ORDER BY f.flag_code`,
  notServable: `SELECT f.column_name, COUNT(*) AS n FROM research_source_flags f JOIN research_source_records r ON r.id = f.record_id
    WHERE r.source_key = ?1 AND f.flag_code = ?2 AND f.column_name IS NOT NULL ${CURRENT_ONLY} GROUP BY f.column_name`,
  // The versions a pass read, marked after their flags are stored. A version is checked once per rule version and the
  // mark never moves, so overlapping passes, a version landing mid-pass and a revert to an unread version all read as
  // unchecked until a pass has read that very version (S07's finding 3, S07's L1 to L3, S08's revert case).
  markChecked: `INSERT OR IGNORE INTO research_source_flag_checks (record_id, rule_version, checked_at)
    SELECT value, ?2, ?3 FROM json_each(?1)`,
  stale: `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN c.record_id IS NULL THEN 1 ELSE 0 END), 0) AS stale
    FROM research_source_records r LEFT JOIN research_source_flag_checks c ON c.record_id = r.id AND c.rule_version = ?2
    WHERE r.source_key = ?1 ${CURRENT_ONLY}`,
  kinds: `SELECT kind, decision, COUNT(*) AS n FROM research_source_record_links WHERE source_key = ?1 GROUP BY kind, decision`,
});

/* ------------------------------------------------------------------ shared reads */

type RuleRow = { column_name: string; column_order: number; class: 'fact' | 'prose' | 'contact'; contact_handling: string | null;
  role: string | null; destination: string; serve: number };
type PublicationRow = { source_key: string; source_name: string | null; allowed_kinds_json: string; set_by_user_id: number | null;
  set_at: string; verdict: string | null };

const SOURCE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
function sourceKeyOf(v: unknown): string {
  if (typeof v !== 'string' || !SOURCE_KEY.test(v)) throw new RuleRefusal(400, 'source_key_invalid');
  return v;
}

async function rulesOf(db: D1Database, sourceKey: string): Promise<RuleRow[]> {
  const rows = (await db.prepare(SQL.rules).bind(sourceKey).all<RuleRow>()).results ?? [];
  if (!rows.length) throw new RuleRefusal(404, 'unknown_source', { source: sourceKey });
  return rows;
}

const kindsOf = (json: string | null | undefined): Kind[] => {
  try {
    const v = JSON.parse(String(json ?? ''));
    return Array.isArray(v) ? v.filter((k): k is Kind => (PROMOTABLE_KINDS as readonly string[]).includes(k)) : [...DEFAULT_KINDS];
  } catch { return [...DEFAULT_KINDS]; }
};

async function publicationOf(db: D1Database, sourceKey: string) {
  const row = await db.prepare(SQL.publication).bind(sourceKey).first<PublicationRow>();
  return {
    source_name: row?.source_name ?? null,
    verdict: row?.source_name ? (row.verdict ?? null) : null,
    allowed_kinds: row ? kindsOf(row.allowed_kinds_json) : [...DEFAULT_KINDS],
    set_by_user_id: row?.set_by_user_id ?? null,
    set_at: row?.set_at ?? null,
  };
}

/** Why a class may not be served under a publication: a code, or null when it may. Contact is never served. */
export function serveBlocker(cls: RuleRow['class'], pub: { source_name: string | null; verdict: string | null }): string | null {
  if (cls === 'contact') return 'contact_column';
  if (!pub.source_name) return 'no_list_name';
  if (!pub.verdict) return 'no_review';
  return (SERVE_VERDICTS[cls] as readonly string[]).includes(pub.verdict) ? null : 'verdict_not_allowed';
}

/* ------------------------------------------------------------------ writes */

const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Set one column's role, destination and serve. Never its class. */
export async function setColumn(env: Env, actorId: number, body: Record<string, unknown>) {
  const db = env.DB;
  const sourceKey = sourceKeyOf(body.source_key);
  if (has(body, 'class') || has(body, 'contact_handling')) {
    throw new RuleRefusal(422, 'class_fixed', { source: sourceKey });
  }
  const column = body.column;
  if (typeof column !== 'string' || column.length < 1 || column.length > 200) throw new RuleRefusal(400, 'column_required');
  if (!has(body, 'role') && !has(body, 'destination') && !has(body, 'serve')) throw new RuleRefusal(400, 'change_required');
  const rules = await rulesOf(db, sourceKey);
  const rule = rules.find((r) => r.column_name === column);
  if (!rule) throw new RuleRefusal(404, 'unknown_column', { source: sourceKey, column });

  const role = has(body, 'role') ? body.role : rule.role;
  if (role !== null && !isRole(role)) throw new RuleRefusal(400, 'role_invalid', { column });
  const destination = has(body, 'destination') ? body.destination : rule.destination;
  if (typeof destination !== 'string' || !DESTINATIONS.includes(destination)) throw new RuleRefusal(400, 'destination_invalid', { column });
  if (rule.class === 'contact' && destination !== HELD_PRIVATELY) throw new RuleRefusal(422, 'destination_not_for_contact', { column });
  const serveIn = has(body, 'serve') ? body.serve : Boolean(rule.serve);
  if (typeof serveIn !== 'boolean') throw new RuleRefusal(400, 'serve_invalid', { column });
  const serve = serveIn ? 1 : 0;

  let verdicts: readonly string[] = [];
  if (serve) {
    if (rule.class === 'contact') throw new RuleRefusal(422, 'serve_contact_refused', { column });
    if (destination === HELD_PRIVATELY) throw new RuleRefusal(422, 'serve_needs_destination', { column });
    const blocker = serveBlocker(rule.class, await publicationOf(db, sourceKey));
    if (blocker) throw new RuleRefusal(422, 'serve_not_permitted', { column, reason: blocker });
    verdicts = SERVE_VERDICTS[rule.class as 'fact' | 'prose'];
  }

  const [changed] = await db.batch([
    db.prepare(SQL.setColumn).bind(sourceKey, column, role, destination, serve, rule.class, JSON.stringify(verdicts)),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.column,
      { source: sourceKey, column, role, destination, serve: Boolean(serve) }, { onlyIfChanged: true }),
    // D10622: a field read under the column's old role or destination is held and read again.
    ...columnUseStatements(db, sourceKey, column, new Date().toISOString()),
  ]);
  const wrote = Number(changed?.meta?.changes ?? 0) === 1;
  if (!wrote) {
    const now = (await rulesOf(db, sourceKey)).find((r) => r.column_name === column)!;
    const same = now.role === role && now.destination === destination && now.serve === serve;
    if (!same) throw new RuleRefusal(409, 'state_changed', { column });
  }
  return { ok: true, source_key: sourceKey, column, role, destination, serve: Boolean(serve), changed: wrote };
}

/** Set a source's list name and its allowed kinds. A field left out keeps its value. */
export async function setPublication(env: Env, actorId: number, body: Record<string, unknown>, now: Date) {
  const db = env.DB;
  const sourceKey = sourceKeyOf(body.source_key);
  if (!has(body, 'source_name') && !has(body, 'allowed_kinds')) throw new RuleRefusal(400, 'change_required');
  const rules = await rulesOf(db, sourceKey);
  const before = await publicationOf(db, sourceKey);

  let sourceName = before.source_name;
  let verdict = before.verdict;
  if (has(body, 'source_name')) {
    if (body.source_name === null) { sourceName = null; verdict = null; }
    else {
      if (typeof body.source_name !== 'string' || !body.source_name.length || body.source_name.length > 200) {
        throw new RuleRefusal(400, 'source_name_invalid');
      }
      const terms = await db.prepare(SQL.termsRow).bind(body.source_name).first<{ source_name: string; verdict: string }>();
      if (!terms) throw new RuleRefusal(422, 'source_name_unknown');
      sourceName = terms.source_name; verdict = terms.verdict;
    }
  }
  let kinds = before.allowed_kinds;
  if (has(body, 'allowed_kinds')) {
    const k = body.allowed_kinds;
    if (!Array.isArray(k) || !k.length || k.length > KINDS.length || new Set(k).size !== k.length
      || !k.every((x) => (KINDS as readonly unknown[]).includes(x))) {
      throw new RuleRefusal(400, 'kinds_invalid');
    }
    const never = k.filter((x) => !(PROMOTABLE_KINDS as readonly unknown[]).includes(x));
    if (never.length) throw new RuleRefusal(400, 'kinds_invalid', { kinds: never });
    kinds = PROMOTABLE_KINDS.filter((x) => k.includes(x));
  }

  // A served column keeps its permission or the change is refused, naming the columns.
  const losing = rules.filter((r) => r.serve === 1 && serveBlocker(r.class, { source_name: sourceName, verdict })).map((r) => r.column_name);
  if (losing.length) throw new RuleRefusal(409, 'served_columns_not_permitted', { columns: losing });

  const widened = kinds.filter((k) => !DEFAULT_KINDS.includes(k));
  const audit: Record<string, unknown> = { source: sourceKey, source_name: sourceName, allowed_kinds: kinds };
  if (widened.length) audit.cites = '#7740';
  // D10622: a source that has been under a 'not allowed' list stays restricted, and under one it keeps no field reading.
  await db.batch([
    keepRestriction(db, sourceKey, now.toISOString()),
    db.prepare(SQL.setPublication).bind(sourceKey, sourceName, JSON.stringify(kinds), actorId, now.toISOString()),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.publication, audit, { onlyIfChanged: true }),
    ...termsStatements(db, sourceKey, now.toISOString()),
  ]);
  return { ok: true, source_key: sourceKey, source_name: sourceName, verdict, allowed_kinds: kinds };
}

/* ------------------------------------------------------------------ the flag rules (pure) */

export type Cells = ReadonlyMap<string, unknown>;
export type ComputedFlag = { record_id: number; column: string | null; code: string; detail: string };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthOfWord = (w: string): number | null => {
  const t = w.trim().toLowerCase().replace(/\.$/, '');
  if (/^\d{1,2}$/.test(t)) { const n = Number(t); return n >= 1 && n <= 12 ? n : null; }
  if (t.length < 3) return null;
  const i = MONTHS.findIndex((m) => m.startsWith(t));
  return i < 0 ? null : i + 1;
};

/** The months a period names, or null when its shape is not one read here (never a guess). */
export function periodMonths(value: unknown): number[] | null {
  const t = String(value ?? '').trim();
  let m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(t);
  if (m) { const n = Number(m[2]); return n >= 1 && n <= 12 ? [n] : null; }
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) { const n = Number(m[1]); return n >= 1 && n <= 12 ? [n] : null; }
  m = /^q([1-4])\s+\d{4}$/i.exec(t) ?? /^\d{4}\s+q([1-4])$/i.exec(t);
  if (m) { const q = Number(m[1]); return [q * 3 - 2, q * 3 - 1, q * 3]; }
  m = /^([A-Za-z]{3,9}\.?)\s+\d{4}$/.exec(t);
  if (m) { const n = monthOfWord(m[1]); return n ? [n] : null; }
  return null;
}

const TRUE_MARKS = new Set(['true', 'yes', 'y', 'x', '1', '✓', '✔', 'checked']);
const FALSE_MARKS = new Set(['false', 'no', 'n', '0', '', 'unchecked']);
/** A checkbox's state, or null when the value is not a mark read here. */
export function checked(value: unknown): boolean | null {
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value === null || value === undefined) return false;
  const t = String(value).trim().toLowerCase();
  if (TRUE_MARKS.has(t)) return true;
  if (FALSE_MARKS.has(t)) return false;
  return null;
}

/** True when an ordered tag list names one tag twice (case and spacing aside). */
export function repeatsTag(value: unknown): boolean {
  const items = (Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[,;|\n]/))
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean);
  return new Set(items).size !== items.length;
}

const EMAIL = /[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[A-Za-z]{2,}/;
const PHONE_INTL = /(?:^|[^\w+])\+\d[\d\s().-]{6,}\d(?!\w)/;
const PHONE_GROUPED = /(?:^|[^\w])\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\w)/;
const stringsIn = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(stringsIn) : []);
/** True when a value is shaped like an email address or a phone number. */
export function contactShaped(value: unknown): boolean {
  return stringsIn(value).some((s) => EMAIL.test(s) || (PHONE_INTL.test(s) && s.replace(/\D/g, '').length >= 8) || PHONE_GROUPED.test(s));
}

type Rule = { column_name: string; class: string; role: string | null; destination: string };
const detailOf = (recordId: number, column: string | null, extra = '') =>
  `record ${recordId}${column ? `; column ${column}` : ''}${extra}`;

/** The per-record rules: every flag except the shared website, which needs every record. */
export function recordFlags(recordId: number, cells: Cells, rules: readonly Rule[]): ComputedFlag[] {
  const out: ComputedFlag[] = [];
  const add = (column: string | null, code: string, extra = '') => out.push({ record_id: recordId, column, code, detail: detailOf(recordId, column, extra) });
  const byRole = (role: string) => rules.filter((r) => r.role === role && r.class !== 'contact');

  // A period that contradicts its own month: compared only when both read.
  for (const p of byRole('period')) {
    const months = cells.has(p.column_name) ? periodMonths(cells.get(p.column_name)) : null;
    if (!months) continue;
    for (const mo of byRole('month')) {
      const raw = cells.get(mo.column_name);
      const month = raw === undefined || raw === null ? null : monthOfWord(String(raw));
      if (month && !months.includes(month)) add(p.column_name, COMPUTED_FLAGS.periodMonth, `; with column ${mo.column_name}`);
    }
  }
  // A checkbox pair that says both.
  const pairs = new Map<string, { yes?: Rule; no?: Rule }>();
  for (const r of rules) {
    const m = r.role && r.class !== 'contact' ? CHECKBOX_ROLE.exec(r.role) : null;
    if (!m) continue;
    const key = m[2] ?? '';
    const pair = pairs.get(key) ?? {};
    pair[m[1] as 'yes' | 'no'] = r;
    pairs.set(key, pair);
  }
  for (const { yes, no } of pairs.values()) {
    if (yes && no && checked(cells.get(yes.column_name)) === true && checked(cells.get(no.column_name)) === true) {
      add(yes.column_name, COMPUTED_FLAGS.checkbox, `; with column ${no.column_name}`);
    }
  }
  for (const t of byRole('ordered_tags')) if (cells.has(t.column_name) && repeatsTag(cells.get(t.column_name))) add(t.column_name, COMPUTED_FLAGS.repeatedTag);
  // Money text, by #7743's pure reader, the column name as its heading.
  for (const r of rules) {
    if (r.class === 'contact') continue;
    const named = r.destination.startsWith('fact:') ? r.destination.slice(5) : null;
    const fact = named !== null && (MONEY_FACTS as readonly string[]).includes(named) ? named as MoneyFact : DIRECTORY_MONEY[r.destination] ?? null;
    const isMoney = r.role === 'money' || fact !== null;
    const v = cells.get(r.column_name);
    if (!isMoney || typeof v !== 'string' || !v.trim()) continue;
    const reading = readAmount(fact ?? MONEY_FACTS[0], v, r.column_name);
    for (const code of reading.review_flags ?? []) if (MONEY_REVIEW[code]) add(r.column_name, MONEY_REVIEW[code]);
  }
  // A value shaped like an email address or a phone number, in a column not classed contact.
  for (const r of rules) {
    if (r.class === 'contact' || !cells.has(r.column_name)) continue;
    if (contactShaped(cells.get(r.column_name))) add(r.column_name, COMPUTED_FLAGS.contactShaped);
  }
  return out;
}

/* ------------------------------------------------------------------ recompute */

type CurrentRow = { id: number; source_key: string; provider_record_id: string; body_json: string };
const cellsOf = (body: string): Map<string, unknown> => {
  try {
    const v = JSON.parse(body);
    return new Map(Array.isArray(v) ? v.filter((c) => Array.isArray(c) && typeof c[0] === 'string').map((c) => [c[0], c[1]]) : []);
  } catch { return new Map(); }
};

/**
 * Compute every rule over each record's current version, for one source or all. The shared-website rule always
 * reads every source, since a website shared across sources is still shared. Idempotent: INSERT OR IGNORE under
 * RULE_VERSION, so a second run inserts nothing. One audit row only when a flag was written.
 */
export async function recomputeFlags(env: Env, actorId: number, body: Record<string, unknown>, now: Date) {
  const db = env.DB;
  const only = body.source_key === undefined || body.source_key === null ? null : sourceKeyOf(body.source_key);
  if (only) await rulesOf(db, only);
  const [records, rules] = await Promise.all([
    db.prepare(SQL.current).bind(null).all<CurrentRow>(),
    db.prepare(SQL.allRules).all<Rule & { source_key: string }>(),
  ]);
  const rulesBy = new Map<string, Rule[]>();
  for (const r of rules.results ?? []) {
    if (!rulesBy.has(r.source_key)) rulesBy.set(r.source_key, []);
    rulesBy.get(r.source_key)!.push(r);
  }
  const flags: ComputedFlag[] = [];
  const read: number[] = [];
  const hosts = new Map<string, Array<{ id: number; column: string; source: string }>>();
  for (const rec of records.results ?? []) {
    const sourceRules = rulesBy.get(rec.source_key) ?? [];
    const cells = cellsOf(rec.body_json);
    for (const w of sourceRules.filter((r) => r.role === 'website' && r.class !== 'contact')) {
      const host = bareHost(cells.get(w.column_name));
      if (!host) continue;
      if (!hosts.has(host)) hosts.set(host, []);
      hosts.get(host)!.push({ id: rec.id, column: w.column_name, source: rec.source_key });
    }
    if (only && rec.source_key !== only) continue;
    read.push(rec.id);
    flags.push(...recordFlags(rec.id, cells, sourceRules));
  }
  for (const group of hosts.values()) {
    const ids = [...new Set(group.map((g) => g.id))];
    if (ids.length < 2) continue;
    for (const g of group) {
      if (only && g.source !== only) continue;
      const others = ids.filter((i) => i !== g.id);
      const shown = others.slice(0, RULE_LIMITS.DETAIL_IDS).join(', ') + (others.length > RULE_LIMITS.DETAIL_IDS ? ` and ${others.length - RULE_LIMITS.DETAIL_IDS} more` : '');
      flags.push({ record_id: g.id, column: g.column, code: COMPUTED_FLAGS.sharedWebsite, detail: detailOf(g.id, g.column, `; also on records ${shown}`) });
    }
  }

  let inserted = 0;
  for (let i = 0; i < flags.length; i += RULE_LIMITS.FLAG_INSERT_PAGE) {
    const page = flags.slice(i, i + RULE_LIMITS.FLAG_INSERT_PAGE).map((f) => ({ r: f.record_id, c: f.column, k: f.code, d: f.detail.slice(0, 500) }));
    const res = await db.prepare(SQL.insertFlags).bind(JSON.stringify(page), RULE_VERSION).run();
    inserted += Number(res?.meta?.changes ?? 0);
  }
  // The versions read are marked after their flags, so a read never reports a version checked before its flags are
  // stored. A version that became current after the read above is not among them and stays unchecked.
  for (let i = 0; i < read.length; i += RULE_LIMITS.FLAG_INSERT_PAGE) {
    await db.prepare(SQL.markChecked).bind(JSON.stringify(read.slice(i, i + RULE_LIMITS.FLAG_INSERT_PAGE)), RULE_VERSION, now.toISOString()).run();
  }
  const byCode: Record<string, number> = {};
  for (const f of flags) byCode[f.code] = (byCode[f.code] ?? 0) + 1;
  if (inserted > 0) {
    await adminAuditStatement(env, actorId, AUDIT_ACTIONS.flags, { source: only, rule_version: RULE_VERSION, inserted, codes: byCode }).run();
  }
  return { ok: true, source_key: only, rule_version: RULE_VERSION, found: flags.length, inserted, codes: byCode };
}

/* ------------------------------------------------------------------ the read */

/** One source: its columns, the columns held privately, flag counts, unservable cells and unpromotable kinds. */
export async function readSource(env: Env, sourceKeyIn: unknown) {
  const db = env.DB;
  const sourceKey = sourceKeyOf(sourceKeyIn);
  const rules = await rulesOf(db, sourceKey);
  const [publication, counts, unservable, kinds, stale] = await Promise.all([
    publicationOf(db, sourceKey),
    db.prepare(SQL.flagCounts).bind(sourceKey).all<{ flag_code: string; n: number }>(),
    db.prepare(SQL.notServable).bind(sourceKey, NOT_SERVABLE_FLAG).all<{ column_name: string; n: number }>(),
    db.prepare(SQL.kinds).bind(sourceKey).all<{ kind: string; decision: string; n: number }>(),
    db.prepare(SQL.stale).bind(sourceKey, RULE_VERSION).first<{ n: number; stale: number }>(),
  ]);
  const notServable = new Map((unservable.results ?? []).map((r) => [r.column_name, Number(r.n)]));
  const supplied: Record<string, number> = {};
  const computed: Record<string, number> = {};
  for (const r of counts.results ?? []) (r.flag_code.startsWith(COMPUTED_PREFIX) ? computed : supplied)[r.flag_code] = Number(r.n);
  const notPromotable: Record<string, number> = {};
  for (const r of kinds.results ?? []) {
    if (publication.allowed_kinds.includes(r.kind as Kind)) continue;
    if (r.decision !== 'create' && r.decision !== 'link') continue;
    notPromotable[r.kind] = (notPromotable[r.kind] ?? 0) + Number(r.n);
  }
  return {
    source_key: sourceKey,
    publication,
    columns: rules.map((r) => {
      // The blocker is computed for every column, served or not: a served column whose list was withdrawn or
      // re-reviewed after serve was set keeps `serve: true` as stored, and reads `serve_now: false` with the reason
      // (S07's finding 1). #7751 and #7755 read serve_now, never serve alone.
      const blocker = serveBlocker(r.class, publication);
      return {
      column: r.column_name,
      order: r.column_order,
      class: r.class,
      treatment: r.class === 'contact' ? r.contact_handling : 'stored',
      role: r.role,
      destination: r.destination,
      serve: r.serve === 1,
      serve_now: r.serve === 1 && blocker === null,
      serve_blocked_by: blocker,
      cells_not_eligible_to_serve: notServable.get(r.column_name) ?? 0,
    }; }),
    held_privately: rules.filter((r) => r.destination === HELD_PRIVATELY).map((r) => r.column_name),
    // stale_records: current versions no flag pass under RULE_VERSION has read; checked_records: the ones one has. While it is above 0 the counts above
    // do not cover every record, and a promotion re-checks the cell itself (D7747, the contract with #7751).
    flags: { supplied, computed, rule_version: RULE_VERSION, checked_records: Number(stale?.n ?? 0) - Number(stale?.stale ?? 0), stale_records: Number(stale?.stale ?? 0) },
    not_promotable: notPromotable,
  };
}

/** The lists a client offers. */
export const RULES_VOCABULARY = Object.freeze({
  destinations: DESTINATIONS, roles: [...ROLES, 'checkbox_yes', 'checkbox_no'], kinds: PROMOTABLE_KINDS, default_kinds: DEFAULT_KINDS,
  computed_flags: Object.values(COMPUTED_FLAGS), rule_version: RULE_VERSION, serve_verdicts: SERVE_VERDICTS,
});
