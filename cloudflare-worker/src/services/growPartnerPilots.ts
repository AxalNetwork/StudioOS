/**
 * D10644 part 2 (#10644) — a draft pilot on one Grow partner: exchange type, scope, accepted-work rule, cohort, rights,
 * capacity, baseline, follow-up window and who is responsible for what. It is always a draft: nothing records the
 * partner's confirmation yet, so activating refuses. Nothing here grants the partner access or sends it anything.
 */
import type { Env, User } from '../types';
import { calendarDay } from './growKpis';
import { channelMembers } from './growChannels';
import { logGrowWrite } from './growWriters';

type Body = Record<string, unknown>;

/** A refusal with its code (D278). `missing` names the parts with nothing recorded, when that is why. */
export class PilotRefused extends Error {
  status: number; code: string; sentence: string; extra: Record<string, unknown>;
  constructor(status: number, code: string, sentence: string, extra: Record<string, unknown> = {}) {
    super(code); this.status = status; this.code = code; this.sentence = sentence; this.extra = extra;
  }
}
const invalid = (field: string, sentence: string) => new PilotRefused(400, 'invalid_field', sentence, { field });

// ── The owner's open questions, built as option A (D10644.md) ───────────────
/** ⚑ 1: the partner's own named person confirms; the venture cannot confirm for them. */
export const PARTNER_CONFIRMATION = { code: 'partner_confirmation_missing', message: 'The partner’s confirmation is missing. The partner confirms its own parts, and StudioOS cannot record that yet, so this pilot stays a draft.' } as const;
/** ⚑ 2: the partner never sees the comparison, so this is not a right a draft can grant. */
export const NEVER_SHARED = ['direct_baseline', 'internal_hours', 'costs', 'collections'] as const;

export const EXCHANGE_TYPES = ['service_distribution', 'sponsorship', 'benefit_access'] as const;
/** The rights a pilot answers yes or no, and the column that holds each. */
const RIGHTS = { read_pilot: 'right_read_pilot', status_reports: 'right_status_reports', contact_referred: 'right_contact_referred', use_name: 'right_use_name' } as const;
type Right = keyof typeof RIGHTS;
const RIGHT_KEYS = Object.keys(RIGHTS) as Right[];
export const RESPONSIBILITIES_MAX = 30;

const TEXTS = { scope: [1000, 'The scope'], cohort: [300, 'The cohort'], accepted_work_rule: [1000, 'The accepted-work rule'], baseline: [1000, 'The baseline'] } as const;
const COUNTS = { partner_capacity_teams: [0, 10000, 'The partner’s capacity'], venture_review_minutes: [0, 10080, 'The venture’s review time in minutes a week'], follow_up_days: [1, 365, 'The follow-up window in days'] } as const;
const COLUMNS = ['exchange_type', 'scope', 'cohort', 'accepted_work_rule', ...Object.values(RIGHTS), 'partner_capacity_teams', 'venture_review_minutes', 'baseline', 'baseline_read_on', 'follow_up_days'] as const;
type Column = (typeof COLUMNS)[number];
type Fields = Partial<Record<Column, string | number | null>>;
type Responsibility = { work: string; venture_user_id: number | null; partner_person: string | null; deliverable: string | null };
type Partner = { id: number; uid: string; name: string; type: string; stage: string };
type PilotRow = Record<Column, string | number | null> & { id: number; uid: string; revision: number; created_at: string; updated_at: string };

/** Text that is refused when too long, never cut. */
function text(v: unknown, max: number, field: string, words: string): string | null {
  if (v == null) return null;
  if (typeof v !== 'string') throw invalid(field, `${words} is text.`);
  const s = v.trim();
  if (s.length > max) throw invalid(field, `${words} is at most ${max} characters.`);
  return s || null;
}
const isObject = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The fields a body sends, each checked. One it leaves out is not in the result; `null` clears one. */
function given(b: Body): Fields {
  const f: Fields = {};
  if (b.exchange_type !== undefined) {
    if (b.exchange_type !== null && !(EXCHANGE_TYPES as readonly unknown[]).includes(b.exchange_type)) throw invalid('exchange_type', 'Choose service distribution, sponsorship or benefit access.');
    f.exchange_type = b.exchange_type as string | null;
  }
  for (const [k, [max, words]] of Object.entries(TEXTS)) if (b[k] !== undefined) f[k as Column] = text(b[k], max, k, words);
  for (const [k, [min, max, words]] of Object.entries(COUNTS)) {
    if (b[k] === undefined) continue;
    if (b[k] !== null && !(Number.isInteger(b[k]) && Number(b[k]) >= min && Number(b[k]) <= max)) throw invalid(k, `${words} is a whole number from ${min} to ${max}.`);
    f[k as Column] = b[k] as number | null;
  }
  if (b.baseline_read_on !== undefined) {
    const day = b.baseline_read_on === null ? null : calendarDay(b.baseline_read_on);
    if (b.baseline_read_on !== null && !day) throw invalid('baseline_read_on', 'Give a real date, written YYYY-MM-DD.');
    f.baseline_read_on = day;
  }
  if (b.rights !== undefined) {
    if (!isObject(b.rights)) throw invalid('rights', 'Rights are answered one by one, yes or no.');
    for (const [k, v] of Object.entries(b.rights)) {
      if ((NEVER_SHARED as readonly string[]).includes(k)) throw new PilotRefused(400, 'never_shared', 'The baseline, internal hours, costs and collections are never shared with a partner.', { field: `rights.${k}` });
      if (!RIGHT_KEYS.includes(k as Right)) throw invalid(`rights.${k}`, 'That is not a right a pilot can hold.');
      if (v !== null && typeof v !== 'boolean') throw invalid(`rights.${k}`, 'Answer yes or no.');
      f[RIGHTS[k as Right]] = v === null ? null : Number(v);
    }
  }
  return f;
}

/** The whole responsibility table, which a save replaces. The venture's person is a member of this venture; the partner's is a name. */
async function responsibilities(env: Env, pid: number, v: unknown): Promise<Responsibility[] | undefined> {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > RESPONSIBILITIES_MAX) throw invalid('responsibilities', `Send up to ${RESPONSIBILITIES_MAX} responsibility rows.`);
  if (!v.length) return [];
  const members = new Set((await channelMembers(env, pid)).map((m) => Number(m.user_id)));
  return v.map((r, i) => {
    const at = `responsibilities.${i}`;
    if (!isObject(r)) throw invalid(at, 'A responsibility row names its work.');
    const work = text(r.work, 300, `${at}.work`, 'The work');
    if (!work) throw invalid(`${at}.work`, 'Say what the work is.');
    const who = r.venture_user_id ?? null;
    if (who !== null && !members.has(who as number)) throw invalid(`${at}.venture_user_id`, 'Choose a member of this venture.');
    const partnerPerson = text(r.partner_person, 160, `${at}.partner_person`, 'The partner’s person');
    if (who === null && !partnerPerson) throw invalid(at, 'Name who is responsible, on your side or the partner’s.');
    return { work, venture_user_id: who as number | null, partner_person: partnerPerson, deliverable: text(r.deliverable, 300, `${at}.deliverable`, 'The shared deliverable') };
  });
}

// ── Reads ───────────────────────────────────────────────────────────────────

/** A partner of this venture, or a 404 that is the same whether it is another venture's or nobody's. */
async function partnerOf(env: Env, pid: number, uid: string): Promise<Partner> {
  const p = await env.DB.prepare('SELECT id, uid, name, type, stage FROM growth_partners WHERE uid = ? AND project_id = ?').bind(uid, pid).first<Partner>();
  if (!p) throw new PilotRefused(404, 'partner_not_found', 'No such partner on this venture.');
  return p;
}
const pilotOf = (env: Env, partnerId: number) => env.DB.prepare('SELECT * FROM growth_partner_pilots WHERE partner_id = ?').bind(partnerId).first<PilotRow>();

type Named = Pick<Responsibility, 'venture_user_id' | 'partner_person'>;
/** The responsibility table is recorded when it has a row and every row still names someone: a departed person's row stays, naming nobody. */
const responsibilitiesRecorded = (rows: Named[]) => rows.length > 0 && rows.every((r) => r.venture_user_id != null || r.partner_person != null);

/** The six parts of PPD-02, and what each still needs. */
function missingParts(p: PilotRow, rows: Named[]): Array<{ part: string; missing: string[] }> {
  const blank = (...ks: Column[]) => ks.filter((k) => p[k] == null);
  return [
    { part: 'exchange_brief', missing: blank('exchange_type', 'scope', 'cohort', 'accepted_work_rule') },
    { part: 'responsibilities', missing: responsibilitiesRecorded(rows) ? [] : ['responsibilities'] },
    { part: 'rights', missing: RIGHT_KEYS.filter((k) => p[RIGHTS[k]] == null).map((k) => `rights.${k}`) },
    { part: 'capacity', missing: blank('partner_capacity_teams', 'venture_review_minutes') },
    { part: 'baseline', missing: blank('baseline', 'baseline_read_on') },
    { part: 'follow_up', missing: blank('follow_up_days') },
  ].filter((x) => x.missing.length);
}
const blocked = (p: PilotRow, rows: Named[]) => ({ allowed: false as const, ...PARTNER_CONFIRMATION, not_recorded: missingParts(p, rows) });

/** The draft and why it cannot be active. A blank field is null with "Not recorded". The partner's people are named to the venture's writers only, as on the partner's own record. */
export async function readPilot(env: Env, pid: number, partnerUid: string, canWrite: boolean) {
  const partner = await partnerOf(env, pid, partnerUid);
  const p = await pilotOf(env, partner.id);
  const head = { partner: { uid: partner.uid, name: partner.name, type: partner.type, stage: partner.stage }, can_write: canWrite };
  if (!p) return { ...head, pilot: null, pilot_reason: 'Not recorded' };
  const rows = (await env.DB.prepare(`SELECT r.work, r.venture_user_id, u.name AS venture_name, r.partner_person, r.deliverable
      FROM growth_partner_pilot_responsibilities r LEFT JOIN users u ON u.id = r.venture_user_id WHERE r.pilot_id = ? ORDER BY r.position`)
    .bind(p.id).all<Responsibility & { venture_name: string | null }>()).results ?? [];
  const { id: _id, ...rest } = p;
  const fields = Object.fromEntries(COLUMNS.filter((k) => !k.startsWith('right_')).map((k) => [k, rest[k]]));
  const not_recorded = Object.fromEntries(missingParts(p, rows).flatMap((x) => x.missing).map((k) => [k, 'Not recorded']));
  return {
    ...head,
    pilot: {
      uid: p.uid, state: 'draft' as const, revision: p.revision, ...fields,
      rights: Object.fromEntries(RIGHT_KEYS.map((k) => [k, p[RIGHTS[k]] == null ? null : p[RIGHTS[k]] === 1])),
      never_shared: NEVER_SHARED,
      // A typed baseline is what the person wrote, not a read of the venture's delivery records.
      baseline_source: p.baseline == null ? null : 'typed',
      responsibilities: rows.map((r) => ({
        work: r.work, deliverable: r.deliverable,
        venture_person: r.venture_user_id == null ? null : { user_id: r.venture_user_id, name: r.venture_name && !r.venture_name.includes('@') ? r.venture_name : null },
        ...(canWrite ? { partner_person: r.partner_person } : { partner_person_hidden: r.partner_person != null }),
      })),
      not_recorded, activation: blocked(p, rows), created_at: p.created_at, updated_at: p.updated_at,
    },
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

const ENDED = () => new PilotRefused(409, 'partner_ended', 'This partnership has ended, so its pilot cannot change.');
const STALE = () => new PilotRefused(409, 'stale_revision', 'Someone changed this pilot since you opened it. Reload before saving.');
const insertRows = (env: Env, rows: Responsibility[], where: string, ...binds: unknown[]) => env.DB.prepare(
  `INSERT INTO growth_partner_pilot_responsibilities (pilot_id, position, work, venture_user_id, partner_person, deliverable)
   SELECT p.id, j.key, json_extract(j.value, '$.work'), json_extract(j.value, '$.venture_user_id'), json_extract(j.value, '$.partner_person'), json_extract(j.value, '$.deliverable')
     FROM growth_partner_pilots p JOIN json_each(?) j ` + where).bind(JSON.stringify(rows), ...binds);

/** Start the partner's one pilot. Every field may be left for later. */
export async function createPilot(env: Env, pid: number, user: Pick<User, 'id'>, partnerUid: string, b: Body) {
  const partner = await partnerOf(env, pid, partnerUid);
  if (partner.stage === 'ended') throw ENDED();
  const f = given(b);
  const rows = await responsibilities(env, pid, b.responsibilities) ?? [];
  const uid = crypto.randomUUID().replace(/-/g, '');
  let done;
  try {
    [done] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO growth_partner_pilots (uid, partner_id, exchange_type, scope, cohort, accepted_work_rule, right_read_pilot, right_status_reports, right_contact_referred,
          right_use_name, partner_capacity_teams, venture_review_minutes, baseline, baseline_read_on, follow_up_days, created_by, updated_by)
        SELECT ?, g.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM growth_partners g WHERE g.id = ? AND g.project_id = ? AND g.stage <> 'ended'`)
        .bind(uid, ...COLUMNS.map((k) => f[k] ?? null), user.id, user.id, partner.id, pid),
      insertRows(env, rows, 'WHERE p.uid = ?', uid),
    ]);
  } catch (e) {
    if (String((e as Error).message).includes('growth_partner_pilots.partner_id')) throw new PilotRefused(409, 'pilot_exists', 'This partner already has a pilot draft. Open it to change it.');
    throw e;
  }
  if (!done.meta?.changes) throw ENDED();
  await logGrowWrite(env, pid, user.id, { module: 'partner-network', entityId: partnerUid, action: 'grow_partner_pilot_drafted', summary: 'Pilot draft started' });
  return { uid, revision: 1 };
}

/** Change the draft from the revision it was opened at. An older one, or an ended partner, is refused and nothing is written. */
export async function updatePilot(env: Env, pid: number, user: Pick<User, 'id'>, partnerUid: string, b: Body) {
  const partner = await partnerOf(env, pid, partnerUid);
  const was = await pilotOf(env, partner.id);
  if (!was) throw new PilotRefused(404, 'pilot_not_found', 'This partner has no pilot draft yet.');
  if (partner.stage === 'ended') throw ENDED();
  if (!Number.isInteger(b.revision)) throw new PilotRefused(400, 'revision_required', 'Say which revision this change was made from.', { field: 'revision' });
  const revision = Number(b.revision);
  if (revision !== was.revision) throw STALE();
  const f = given(b);
  const rows = await responsibilities(env, pid, b.responsibilities);
  if (!Object.keys(f).length && !rows) throw new PilotRefused(400, 'nothing_to_change', 'Nothing in this save changes the draft.');
  const next = { ...was, ...f };
  // One transaction: each statement asks for the revision and a partner that has not ended,
  // and the pilot itself moves on last, so a refused save writes no part.
  const results = await env.DB.batch([
    ...(rows ? [
      env.DB.prepare(`DELETE FROM growth_partner_pilot_responsibilities WHERE pilot_id = (SELECT p.id FROM growth_partner_pilots p
        WHERE p.id = ? AND p.revision = ? AND EXISTS (SELECT 1 FROM growth_partners g WHERE g.id = p.partner_id AND g.stage <> 'ended'))`).bind(was.id, revision),
      insertRows(env, rows, `WHERE p.id = ? AND p.revision = ? AND EXISTS (SELECT 1 FROM growth_partners g WHERE g.id = p.partner_id AND g.stage <> 'ended')`, was.id, revision),
    ] : []),
    env.DB.prepare(`UPDATE growth_partner_pilots AS p SET exchange_type = ?, scope = ?, cohort = ?, accepted_work_rule = ?, right_read_pilot = ?, right_status_reports = ?, right_contact_referred = ?,
        right_use_name = ?, partner_capacity_teams = ?, venture_review_minutes = ?, baseline = ?, baseline_read_on = ?, follow_up_days = ?, updated_by = ?, updated_at = datetime('now'), revision = revision + 1
      WHERE p.id = ? AND p.revision = ? AND EXISTS (SELECT 1 FROM growth_partners g WHERE g.id = p.partner_id AND g.stage <> 'ended')`).bind(...COLUMNS.map((k) => next[k] ?? null), user.id, was.id, revision),
  ]);
  if (!results[results.length - 1].meta?.changes) throw (await partnerOf(env, pid, partnerUid)).stage === 'ended' ? ENDED() : STALE();
  await logGrowWrite(env, pid, user.id, { module: 'partner-network', entityId: partnerUid, action: 'grow_partner_pilot_changed', summary: 'Pilot draft changed' });
  return { uid: was.uid, revision: revision + 1 };
}

/** Always refuses: nothing records the partner's confirmation (#11081, #11101, #11102). It also names the parts still blank. */
export async function activatePilot(env: Env, pid: number, partnerUid: string): Promise<never> {
  const partner = await partnerOf(env, pid, partnerUid);
  const p = await pilotOf(env, partner.id);
  if (!p) throw new PilotRefused(404, 'pilot_not_found', 'This partner has no pilot draft yet.');
  const rows = (await env.DB.prepare('SELECT venture_user_id, partner_person FROM growth_partner_pilot_responsibilities WHERE pilot_id = ?').bind(p.id).all<Named>()).results ?? [];
  const { code, message, not_recorded } = blocked(p, rows);
  throw new PilotRefused(409, code, message, { not_recorded });
}
