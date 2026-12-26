/**
 * D10632 part 2 (#10632) — the investor brief a founder writes for one venture, kept as versions, and the fund
 * directory query made from it.
 *
 * NOT A FUND'S MANDATE. `researchFundMandate.ts` reads what a fund says it does. This is what the founder is looking
 * for, so it has its own word and its own table (`founder_investor_briefs`). It uses that file's vocabulary and
 * parser, so Research's fund directory and Raise's Match read take the query as it is.
 *
 * WHAT THE DIRECTORY CANNOT APPLY IS SAID. It compares one cheque amount, one place and one market, and has no filter
 * for lead or follow, or for exclusions. A brief holding a range or a list applies nothing for it until the reader
 * names one value inside it; each part left out is in `not_applied` with why. A wider result is never shown as the
 * brief's own answer.
 */
import type { Env, User } from '../types';
import { parseMandateQuery } from './researchFundMandate';
import { ROUND_STAGES } from './researchFundObservations';

export class BriefError extends Error {
  status: 400 | 404 | 409; code: string; extra: Record<string, unknown>;
  constructor(status: 400 | 404 | 409, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message); this.name = 'BriefError'; this.status = status; this.code = code; this.extra = extra;
  }
}

export const ROLES = ['lead', 'follow', 'either'] as const;
export const LIST_MAX = 10, EXCLUSIONS_MAX = 20, EXCLUSION_CHARS = 200, VERSIONS_LISTED = 50;

export type Brief = {
  /** The first cheque sought, in whole units of its currency. One amount has `min` equal to `max`. */
  cheque: { min: number; max: number; currency: string } | null;
  stage: string | null;
  /** Two-letter countries and region words, as the directory's `invests_in` takes them. */
  invests_in: string[];
  /** Market slugs, as the directory's `focus` takes them. */
  focus: string[];
  role: typeof ROLES[number] | null;
  exclusions: string[];
};
const FIELDS = ['cheque', 'stage', 'invests_in', 'focus', 'role', 'exclusions'] as const;

const bad = (field: string, message: string) => new BriefError(400, 'invalid_brief', message, { field });
/** The one parser both directory reads use, over the named values. `none` and `worded` are filters, not criteria. */
function vocabulary(values: Record<string, string>, field: string) {
  if (Object.values(values).some((v) => ['none', 'worded'].includes(v.trim().toLowerCase()))) throw bad(field, 'Leave the field out when it is not decided.');
  return parseMandateQuery((k) => values[k], (_f, reason) => bad(field, `${reason}.`));
}
function list(raw: unknown, field: string, max: number): string[] {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > max || raw.some((x) => typeof x !== 'string' || !x.trim())) throw bad(field, `Send ${field} as a list of up to ${max} entries.`);
  return [...new Set((raw as string[]).map((x) => x.trim()))];
}

/** Reads and checks one brief. What is left out is not recorded, never a default. */
export function readBrief(b: Record<string, unknown>): Brief {
  let cheque: Brief['cheque'] = null;
  if (b.cheque != null) {
    const c = b.cheque as Record<string, unknown>;
    if (typeof c !== 'object' || Array.isArray(c)) throw bad('cheque', 'Send the first cheque as a lowest and highest amount with a currency.');
    if (typeof c.currency !== 'string' || !c.currency.trim()) throw bad('cheque', 'A cheque needs its currency: amounts are never compared across currencies.');
    const amount = (v: unknown) => {
      if (!Number.isSafeInteger(v) || (v as number) <= 0) throw bad('cheque', 'A cheque is a whole amount above zero.');
      const q = vocabulary({ cheque: String(v), cheque_currency: c.currency as string }, 'cheque');
      return { value: q.cheque as number, currency: q.cheque_currency as string };
    };
    const min = amount(c.min), max = amount(c.max);
    if (min.value > max.value) throw bad('cheque', 'The lowest cheque is above the highest.');
    cheque = { min: min.value, max: max.value, currency: min.currency };
  }
  let stage: string | null = null;
  if (b.stage != null) {
    if (typeof b.stage !== 'string' || !(ROUND_STAGES as readonly string[]).includes(b.stage)) throw bad('stage', `Choose one round: ${ROUND_STAGES.join(', ')}.`);
    stage = b.stage;
  }
  const invests_in = [...new Set(list(b.invests_in, 'invests_in', LIST_MAX)
    .map((x) => (vocabulary({ invests_in: x }, 'invests_in').invests_in as { term: string }).term))].sort();
  const focus = [...new Set(list(b.focus, 'focus', LIST_MAX).map((x) => x.toLowerCase()))].sort();
  if (b.role != null && !(ROLES as readonly unknown[]).includes(b.role)) throw bad('role', 'Choose lead, follow or either.');
  const exclusions = list(b.exclusions, 'exclusions', EXCLUSIONS_MAX);
  if (exclusions.some((x) => x.length > EXCLUSION_CHARS)) throw bad('exclusions', `Keep each exclusion to ${EXCLUSION_CHARS} characters.`);
  const brief: Brief = { cheque, stage, invests_in, focus, role: (b.role as Brief['role']) ?? null, exclusions };
  if (!cheque && !stage && !invests_in.length && !focus.length && !brief.role && !exclusions.length) throw new BriefError(400, 'empty_brief', 'Give at least one criterion.');
  return brief;
}

type Picks = { cheque?: string; invests_in?: string; focus?: string };
type NotApplied = { field: typeof FIELDS[number]; reason: string };

/** The directory query this brief makes, with each part it cannot carry and why. A pick must be inside the brief. */
export function directoryQuery(b: Brief, picks: Picks = {}): { query: Record<string, string>; not_applied: NotApplied[] } {
  const query: Record<string, string> = {};
  const not_applied: NotApplied[] = [];
  if (b.stage) query.stage = b.stage;
  if (picks.cheque !== undefined) {
    const n = /^\d{1,13}$/.test(picks.cheque) ? Number(picks.cheque) : NaN;
    if (!b.cheque || !(n >= b.cheque.min && n <= b.cheque.max)) throw new BriefError(400, 'outside_brief', 'Choose an amount inside the brief’s cheque.', { field: 'cheque' });
    query.cheque = String(n);
  } else if (b.cheque && b.cheque.min === b.cheque.max) query.cheque = String(b.cheque.min);
  else if (b.cheque) not_applied.push({ field: 'cheque', reason: 'The directory compares one amount, not a range. Choose an amount inside it.' });
  if (query.cheque) query.cheque_currency = b.cheque!.currency;
  for (const [field, word] of [['invests_in', 'place'], ['focus', 'market']] as const) {
    const pick = picks[field];
    if (pick !== undefined) {
      if (!b[field].includes(pick)) throw new BriefError(400, 'outside_brief', `Choose a ${word} that is in the brief.`, { field });
      query[field] = pick;
    } else if (b[field].length === 1) query[field] = b[field][0];
    else if (b[field].length) not_applied.push({ field, reason: `The directory filters by one ${word} at a time. Choose one.` });
  }
  if (b.role) not_applied.push({ field: 'role', reason: 'The directory cannot filter by lead or follow.' });
  if (b.exclusions.length) not_applied.push({ field: 'exclusions', reason: 'The directory cannot apply exclusions. Check them yourself.' });
  return { query, not_applied };
}

// ─────────────────────────────────────────────────────────────── versions

type Row = { uid: string; version: number; body_json: string; saved_by: number; saved_at: string };
const meta = (r: Pick<Row, 'uid' | 'version' | 'saved_at' | 'saved_by'>, me: number) => ({ uid: r.uid, version: r.version, saved_at: r.saved_at, saved_by_you: r.saved_by === me });
const view = (r: Row, me: number, picks?: Picks) => {
  const brief = JSON.parse(r.body_json) as Brief;
  return { ...meta(r, me), brief, not_recorded: FIELDS.filter((f) => brief[f] == null || (Array.isArray(brief[f]) && !(brief[f] as string[]).length)), directory: directoryQuery(brief, picks) };
};
const latestRow = (env: Env, projectId: number) =>
  env.DB.prepare(`SELECT uid, version, body_json, saved_by, saved_at FROM founder_investor_briefs WHERE project_id = ? ORDER BY version DESC LIMIT 1`).bind(projectId).first<Row>();

/** The current version with the directory query made from it, and the versions before it. */
export async function currentBrief(env: Env, projectId: number, me: number, picks: Picks) {
  const rows = (await env.DB.prepare('SELECT uid, version, saved_by, saved_at FROM founder_investor_briefs WHERE project_id = ? ORDER BY version DESC LIMIT ?')
    .bind(projectId, VERSIONS_LISTED + 1).all<Omit<Row, 'body_json'>>()).results ?? [];
  if (!rows.length) return { state: 'not_recorded' as const, current: null, versions: [], versions_cut: false };
  return {
    state: 'recorded' as const, current: await briefVersion(env, projectId, rows[0].version, me, picks),
    versions: rows.slice(0, VERSIONS_LISTED).map((r) => meta(r, me)), versions_cut: rows.length > VERSIONS_LISTED,
  };
}

export async function briefVersion(env: Env, projectId: number, version: number, me: number, picks: Picks = {}) {
  const r = await env.DB.prepare(`SELECT uid, version, body_json, saved_by, saved_at FROM founder_investor_briefs WHERE project_id = ? AND version = ?`).bind(projectId, version).first<Row>();
  if (!r) throw new BriefError(404, 'version_not_found', 'That version is not on this venture.');
  return view(r, me, picks);
}

/** Every market named must be one the platform knows, or the directory would answer an empty list for it. */
async function knownMarkets(env: Env, focus: string[]) {
  if (!focus.length) return;
  const known = new Set(((await env.DB.prepare('SELECT slug FROM research_market_directory WHERE slug IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(focus)).all<{ slug: string }>()).results ?? []).map((r) => r.slug));
  const unknown = focus.find((f) => !known.has(f));
  if (unknown) throw bad('focus', `${unknown.slice(0, 80)} is not one of the platform’s markets.`);
}

/** Saves the whole brief as the next version, over the version the writer read. The same content writes nothing. */
export async function saveBrief(env: Env, projectId: number, user: Pick<User, 'id'>, input: Record<string, unknown>) {
  const base = input.base_version;
  if (!Number.isSafeInteger(base) || (base as number) < 0) throw new BriefError(400, 'base_version_required', 'Send the version you read as base_version, or 0 for the first.');
  const brief = readBrief(input);
  await knownMarkets(env, brief.focus);
  const text = JSON.stringify(brief);
  const me = Number(user.id);
  const latest = await latestRow(env, projectId);
  if (latest?.body_json === text) return { state: 'unchanged' as const, ...view(latest, me) };
  const uid = crypto.randomUUID();
  let written = 0;
  try {
    // The number, and "the latest is still the one the writer read", are both decided inside the write.
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO founder_investor_briefs (uid, project_id, version, body_json, saved_by)
          SELECT ?, ?, m.n + 1, ?, ? FROM (SELECT COALESCE(MAX(version), 0) AS n FROM founder_investor_briefs WHERE project_id = ?) m WHERE m.n = ?`)
        .bind(uid, projectId, text, me, projectId, base),
      env.DB.prepare(`INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor)
          SELECT project_id, saved_by, 'raise.investor-brief', uid, 'investor_brief_saved', 'Saved investor brief v' || version || '.', ? FROM founder_investor_briefs WHERE uid = ?`)
        .bind(`user:${me}`, uid),
    ]);
    written = ins.meta.changes ?? 0;
  } catch (e) {
    if (!/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw e;
  }
  if (!written) {
    const now = await latestRow(env, projectId);
    throw new BriefError(409, 'brief_changed', `The investor brief is now at v${now?.version ?? 0}. Nothing was saved. Read it, then save again.`, { version: now?.version ?? 0 });
  }
  // Its own row, by uid: someone may have saved the next version since.
  const mine = await env.DB.prepare(`SELECT uid, version, body_json, saved_by, saved_at FROM founder_investor_briefs WHERE uid = ?`).bind(uid).first<Row>();
  return { state: 'created' as const, ...view(mine!, me) };
}
