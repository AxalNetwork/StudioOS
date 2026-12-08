/**
 * D7724 (#7724): a study's alternatives at `/api/research/projects/:uid/study/alternatives` — what the customer could
 * choose instead (a direct competitor, an adjacent product, an in-house solution, the status quo), each claim tied to
 * one of the study's references (#7721), and their prices set side by side only on the same stated terms. Owner scope
 * through `checkProjectOwner`; a write on an archived project is 409 and a support session reads only. Each change
 * commits with its receipt, which never holds the text.
 *
 *   GET    /:uid/study/alternatives                          the comparison read
 *   POST   /:uid/study/alternatives                          add one alternative
 *   PATCH  /:uid/study/alternatives/:altUid                  edit one, naming the revision it read; raises the revision
 *   DELETE /:uid/study/alternatives/:altUid                  mark one removed; the row stays
 *   POST   /:uid/study/alternatives/:altUid/links            tie one field to one of the study's references
 *   DELETE /:uid/study/alternatives/:altUid/links/:linkUid   untie it; the row stays
 *
 * A price reaches an alternative only through a `price` link to a `price_observation` reference; nothing is matched by
 * name. Two prices share a line only when every term in `PRICE_LINE_TERMS` is equal; nothing is converted,
 * annualised, averaged or summed. Willingness to pay (D7724-p2) lists the referenced Validate demand records that state
 * both an amount and a period, each in its own units, read only through the study-reference registry (#7722's
 * resolver); it is never averaged, converted or summed, names no person, and a record the reader may not read is
 * withheld with its uid, kind and state only.
 */
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { readText } from './research_studies';
import { newStudyUid, studyBody, studyError, studyWriteRefusal, validVersion, type StudyContext } from './research_study_questions';
import { refuse } from '../util/refusal';
import { hashEmail } from '../util/hashEmail';
import type { RouteMount } from '../util/routeRegistry';
import { resolveStudyRefs } from '../services/studyRefs/registry';
import type { StoredStudyRef, StudyRefResolution } from '../services/studyRefs/types';
import { ALTERNATIVE_TEXT_FIELDS, PRICE_LINE_TERMS } from '../services/studyRefs/competitor';

const alternatives = new Hono<{ Bindings: Env }>();
export const ALTERNATIVE_KINDS = ['direct_competitor', 'adjacent_product', 'in_house', 'status_quo'] as const;
/** Kinds that name no company: the customer builds it, or keeps doing what they do. */
const NO_COMPANY_KINDS = new Set(['in_house', 'status_quo']);
export const ALTERNATIVE_LINK_FIELDS = [...ALTERNATIVE_TEXT_FIELDS, 'price', 'revenue', 'market_share', 'willingness_to_pay'] as const;
export const ALTERNATIVE_TEXT_LIMIT = 2000;
const NAME_LIMIT = 200;
/** Reference kinds that may back a field other than `price`; a price observation backs only `price`. */
const PRICE_KIND = 'price_observation';
/** The reference kinds a `willingness_to_pay` link may name: #7722's Validate demand records (D7722). */
export const WILLINGNESS_TO_PAY_KINDS = ['validate_demand_signal', 'validate_payment'] as const;
const WTP_KINDS: ReadonlySet<string> = new Set(WILLINGNESS_TO_PAY_KINDS);

const REFUSALS = {
  invalid_alternative: 'The alternative needs a kind, a name of up to 200 characters, and text fields of up to 2,000 characters.',
  alternative_company_not_allowed: 'An in-house solution or the status quo names no company.',
  alternative_company_conflict: 'Name the competitor by a name key or by one of the project’s company subjects, not both.',
  alternative_subject_not_found: 'That company is not one of this project’s subjects.',
  alternative_segment_not_found: 'That segment is not a live segment of this study.',
  alternative_not_found: 'There is no such live alternative on this project.',
  alternative_changed: 'This alternative was edited since you read it. Read it again before saving.',
  alternative_revision_required: 'Name the revision of the alternative you read.',
  study_alternative_limit: 'This project already holds the most live alternatives it can.',
  invalid_alternative_link: 'A link names one of the alternative’s fields and one of the study’s live references.',
  alternative_link_ref_not_found: 'That is not a live reference of this study.',
  alternative_price_needs_price_ref: 'A price is linked only to a referenced price observation.',
  alternative_price_ref_field: 'A referenced price observation backs the price field only.',
  alternative_wtp_needs_demand_ref: 'Willingness to pay is linked only to a referenced Validate demand signal or payment.',
  alternative_link_exists: 'That reference already backs this field.',
  study_alternative_link_limit: 'This alternative already holds the most live links it can.',
  alternative_link_not_found: 'There is no such live link on this alternative.',
} as const;
type RefusalCode = keyof typeof REFUSALS;
const altError = (c: StudyContext, code: RefusalCode, status: 400 | 404 | 409 = 400, extra?: Record<string, unknown>) =>
  refuse(c, status, { code, message: REFUSALS[code], extra });

/** The receipt, in the same batch as the change and written only when it changed a row. No text, no name. */
async function receipt(env: Env, user: User, action: string, details: Record<string, unknown>) {
  return env.DB.prepare('INSERT INTO activity_logs (action, details, actor, user_id) SELECT ?, ?, ?, ? WHERE changes() > 0')
    .bind(action, JSON.stringify(details), await hashEmail(String(user.email || '')), user.id);
}

type TextField = (typeof ALTERNATIVE_TEXT_FIELDS)[number];
interface AlternativeInput {
  kind: string; name: string; competitor_key: string | null; subject_directory_uid: string | null; segment_uid: string | null;
  text: Record<TextField, string | null>;
}
const competitorKeyOf = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');

/** One alternative from a body over a base (the stored row on an edit, empty on a create). A key not sent keeps the base. */
function readAlternative(b: Record<string, unknown>, base: AlternativeInput | null): { value?: AlternativeInput; error?: RefusalCode } {
  const has = (k: string) => base == null || Object.prototype.hasOwnProperty.call(b, k);
  const kind = has('kind') ? b.kind : base!.kind;
  if (typeof kind !== 'string' || !(ALTERNATIVE_KINDS as readonly string[]).includes(kind)) return { error: 'invalid_alternative' };
  const nameRaw = has('name') ? b.name : base!.name;
  if (typeof nameRaw !== 'string' || !nameRaw.trim() || nameRaw.trim().length > NAME_LIMIT) return { error: 'invalid_alternative' };
  const opt = (k: 'competitor_key' | 'subject_directory_uid' | 'segment_uid', max: number): string | null | undefined => {
    const v = has(k) ? b[k] : base![k];
    if (v == null || v === '') return null;
    return typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : undefined;
  };
  const key = opt('competitor_key', NAME_LIMIT);
  const subject = opt('subject_directory_uid', 64);
  const segment = opt('segment_uid', 64);
  if (key === undefined || subject === undefined || segment === undefined) return { error: 'invalid_alternative' };
  const text = {} as Record<TextField, string | null>;
  for (const f of ALTERNATIVE_TEXT_FIELDS) {
    if (!has(f)) { text[f] = base!.text[f]; continue; }
    const t = readText(f, b[f], ALTERNATIVE_TEXT_LIMIT);
    if (t.error) return { error: 'invalid_alternative' };
    text[f] = t.value ?? null;
  }
  if (key && subject) return { error: 'alternative_company_conflict' };
  if (NO_COMPANY_KINDS.has(kind) && (key || subject)) return { error: 'alternative_company_not_allowed' };
  return { value: { kind, name: nameRaw.trim(), competitor_key: key ? competitorKeyOf(key) : null, subject_directory_uid: subject, segment_uid: segment, text } };
}

/** The subject and segment ids an input names, or the refusal for the one that is not this project's. */
async function placeOf(env: Env, projectId: number, input: AlternativeInput): Promise<{ subjectId: number | null; segmentId: number | null } | RefusalCode> {
  let subjectId: number | null = null;
  let segmentId: number | null = null;
  if (input.subject_directory_uid) {
    const s = await env.DB.prepare("SELECT id FROM research_project_subjects WHERE project_id = ? AND kind = 'company' AND directory_uid = ?")
      .bind(projectId, input.subject_directory_uid).first<{ id: number }>();
    if (!s) return 'alternative_subject_not_found';
    subjectId = Number(s.id);
  }
  if (input.segment_uid) {
    const s = await env.DB.prepare('SELECT id FROM research_study_segments WHERE project_id = ? AND uid = ? AND archived_at IS NULL')
      .bind(projectId, input.segment_uid).first<{ id: number }>();
    if (!s) return 'alternative_segment_not_found';
    segmentId = Number(s.id);
  }
  return { subjectId, segmentId };
}

interface AlternativeRow extends Record<string, unknown> {
  id: number; uid: string; kind: string; name: string; competitor_key: string | null; subject_directory_uid: string | null;
  subject_name: string | null; segment_uid: string | null; revision: number; created_at: string; updated_at: string;
}
/** The project's live alternatives, or the one named. Every write carries the same row guard: the project is still the caller's and not archived. */
const alternativeRows = (env: Env, projectId: number, uid: string | null) => env.DB.prepare(`SELECT a.id, a.uid, a.kind, a.name,
    a.competitor_key, s.directory_uid AS subject_directory_uid, s.name AS subject_name, g.uid AS segment_uid, a.target_customer,
    a.distribution, a.buying_process, a.implementation_cost, a.switching_cost, a.reason_to_switch, a.differentiation_claim,
    a.revision, a.created_at, a.updated_at
  FROM research_study_alternatives a
  LEFT JOIN research_project_subjects s ON s.id = a.subject_id
  LEFT JOIN research_study_segments g ON g.id = a.segment_id
  WHERE a.project_id = ? AND a.removed_at IS NULL AND (? IS NULL OR a.uid = ?) ORDER BY a.id`).bind(projectId, uid, uid);
const liveAlternative = (env: Env, projectId: number, uid: string) => alternativeRows(env, projectId, uid).first<AlternativeRow>();
const inputOf = (row: AlternativeRow): AlternativeInput => ({
  kind: row.kind, name: row.name, competitor_key: row.competitor_key, subject_directory_uid: row.subject_directory_uid,
  segment_uid: row.segment_uid, text: Object.fromEntries(ALTERNATIVE_TEXT_FIELDS.map((f) => [f, (row[f] as string | null) ?? null])) as Record<TextField, string | null>,
});

// ---------------------------------------------------------------------------
// The comparison read
// ---------------------------------------------------------------------------

interface LinkRow extends StoredStudyRef {
  link_uid: string; alternative_id: number; field: string; ref_uid: string; ref_removed_at: string | null;
}
type Pinned = Record<string, unknown>;

/** One piece of evidence. A reference the reader may not read is its uid, kind and state and nothing else. */
function evidenceOf(l: LinkRow, res: StudyRefResolution, withPinned: boolean) {
  if (l.ref_removed_at != null) return { link_uid: l.link_uid, ref_uid: l.ref_uid, kind: l.kind, state: 'reference_removed' as const };
  if (res.state === 'refused') return { link_uid: l.link_uid, ref_uid: l.ref_uid, kind: l.kind, state: 'refused' as const };
  if (res.state !== 'ok') return { link_uid: l.link_uid, ref_uid: l.ref_uid, kind: l.kind, state: res.state };
  return { link_uid: l.link_uid, ref_uid: l.ref_uid, kind: l.kind, state: 'ok' as const, label: res.label,
    pinned_version: res.pinned_version, current_version: res.current_version, is_current: res.current_version === res.pinned_version,
    ...(withPinned ? { pinned: res.pinned } : {}) };
}

/** #7723's value for a term the source did not state (`billing_period`, `contract_term`). */
const NOT_STATED = 'not_stated';
const termsKey = (p: Pinned) => JSON.stringify(PRICE_LINE_TERMS.map((t) => p[t] ?? null));
const termsOf = (p: Pinned) => Object.fromEntries(PRICE_LINE_TERMS.map((t) => [t, p[t] ?? null]));

/**
 * The study's prices in lines. A line holds prices whose every term in `PRICE_LINE_TERMS` is equal, as stated (text
 * compared as text: nothing converted, annualised, averaged or summed). A price that shares its terms with no other
 * stands alone, marked not comparable, with the terms on which it differs from the nearest other price. A term the
 * source left `not_stated` matches nothing, not even another `not_stated`: an unknown term is not an equal one. One
 * observation linked to several alternatives is one price, listed once with every alternative that links it.
 */
export function priceLines(input: { alternative_uid: string; ref_uid: string; price: Pinned }[]) {
  const byRef = new Map<string, { alternative_uid: string; alternative_uids: string[]; ref_uid: string; price: Pinned }>();
  for (const p of input) {
    const seen = byRef.get(p.ref_uid);
    if (seen) { if (!seen.alternative_uids.includes(p.alternative_uid)) seen.alternative_uids.push(p.alternative_uid); continue; }
    byRef.set(p.ref_uid, { ...p, alternative_uids: [p.alternative_uid] });
  }
  const prices = [...byRef.values()];
  const unstated = (p: Pinned) => PRICE_LINE_TERMS.filter((t) => p[t] === NOT_STATED);
  const groups = new Map<string, typeof prices>();
  for (const p of prices) {
    // A price with a term not stated stands alone: its key is its own reference.
    const key = unstated(p.price).length ? `unstated:${p.ref_uid}` : termsKey(p.price);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const entry = (p: (typeof prices)[number]) => ({
    alternative_uid: p.alternative_uid, alternative_uids: p.alternative_uids, ref_uid: p.ref_uid, competitor_name: p.price.competitor_name, product: p.price.product,
    plan: p.price.plan, amount: p.price.amount, region: p.price.region, captured_on: p.price.captured_on, source_kind: p.price.source_kind,
    source_url: p.price.source_url,
  });
  const lines: { terms: Record<string, unknown>; prices: ReturnType<typeof entry>[] }[] = [];
  const notComparable: (ReturnType<typeof entry> & { terms: Record<string, unknown>; reason: string; differs_on: string[]; nearest_ref_uid: string | null })[] = [];
  for (const group of groups.values()) {
    const terms = termsOf(group[0].price);
    if (group.length > 1) { lines.push({ terms, prices: group.map(entry) }); continue; }
    // The reason is told against the nearest other price: the one it differs from on the fewest terms.
    let nearest: { ref_uid: string; differs: string[] } | null = null;
    for (const o of prices) {
      if (o === group[0]) continue;
      const differs = PRICE_LINE_TERMS.filter((t) => (o.price[t] ?? null) !== (group[0].price[t] ?? null));
      if (!nearest || differs.length < nearest.differs.length) nearest = { ref_uid: o.ref_uid, differs };
    }
    const notStated = unstated(group[0].price);
    notComparable.push({ ...entry(group[0]), terms, reason: notStated.length ? 'term_not_stated' : nearest ? 'terms_differ' : 'no_other_price',
      differs_on: notStated.length ? notStated : nearest?.differs ?? [], nearest_ref_uid: nearest?.ref_uid ?? null });
  }
  return { lines, not_comparable: notComparable };
}

/** One demand reference in a willingness-to-pay block: the reference row and, on an alternative, the link that names it. */
interface WtpRef { link_uid?: string; ref_uid: string; kind: string; removed: boolean; res: StudyRefResolution }
const recorded = (v: unknown) => v != null && !(typeof v === 'string' && v.trim() === '');

/**
 * The willingness-to-pay block (D7724-p2). A readable demand record is listed only when it states both an amount and a
 * period (D7722: use them only when both are recorded), with its own amount, currency, period, kind, status and date as
 * the source holds them; one without is counted under `omitted` and not shown. A reference the reader may not read is
 * `withheld` with its uid, kind and state only; one that could not be read (unreadable, gone, no resolver, reference
 * removed) is in `not_read` with its own state, never as an empty or zero figure. Nothing is averaged, converted or
 * summed, and no person's name, interview or segment travels: only the fields below leave the pinned record.
 */
export function willingnessToPay(refs: readonly WtpRef[]) {
  const listed: Record<string, unknown>[] = [];
  const omitted = { no_amount: 0, no_period: 0 };
  const withheld: Record<string, unknown>[] = [];
  const notRead: Record<string, unknown>[] = [];
  for (const r of refs) {
    const id = { ...(r.link_uid ? { link_uid: r.link_uid } : {}), ref_uid: r.ref_uid, ref_kind: r.kind };
    if (r.removed) { notRead.push({ ...id, state: 'reference_removed' }); continue; }
    if (r.res.state === 'refused') { withheld.push({ ...id, state: 'withheld' }); continue; }
    if (r.res.state !== 'ok') { notRead.push({ ...id, state: r.res.state }); continue; }
    const p = r.res.pinned;
    if (!recorded(p.amount_cents)) { omitted.no_amount += 1; continue; }
    if (!recorded(p.period)) { omitted.no_period += 1; continue; }
    listed.push({ ...id, kind: p.kind ?? null, status: p.status ?? null, amount_cents: p.amount_cents, currency: p.currency ?? null,
      period: p.period, date: p.date ?? null, is_current: r.res.current_version === r.res.pinned_version });
  }
  const state = refs.length === 0 ? 'no_references' : withheld.length || notRead.length ? 'incomplete' : 'read';
  return { state, listed, omitted, withheld: { count: withheld.length, refs: withheld }, not_read: { count: notRead.length, refs: notRead } };
}

async function comparison(env: Env, user: User, projectId: number) {
  const alts = (await alternativeRows(env, projectId, null).all<AlternativeRow>()).results ?? [];
  const links = (await env.DB.prepare(`SELECT l.uid AS link_uid, l.alternative_id, l.field, r.id, r.uid AS ref_uid, r.owner_user_id, r.kind,
      r.source_key, r.venture_project_id, r.pinned_version, r.pinned_summary, r.removed_at AS ref_removed_at
    FROM research_study_alternative_links l JOIN research_study_refs r ON r.id = l.ref_id
    JOIN research_study_alternatives a ON a.id = l.alternative_id
    WHERE l.project_id = ? AND l.removed_at IS NULL AND a.removed_at IS NULL ORDER BY l.id`).bind(projectId).all<LinkRow>()).results ?? [];
  // Every live demand reference of the study, linked or not, for the study-level willingness-to-pay block.
  const demandRefs = (await env.DB.prepare(`SELECT r.id, r.uid AS ref_uid, r.owner_user_id, r.kind, r.source_key, r.venture_project_id,
      r.pinned_version, r.pinned_summary FROM research_study_refs r
    WHERE r.project_id = ? AND r.removed_at IS NULL AND r.kind IN (SELECT value FROM json_each(?)) ORDER BY r.id`)
    .bind(projectId, JSON.stringify(WILLINGNESS_TO_PAY_KINDS)).all<StoredStudyRef & { ref_uid: string }>()).results ?? [];
  const live = links.filter((l) => l.ref_removed_at == null);
  const unique = [...new Map([...live, ...demandRefs].map((l) => [l.id, l])).values()];
  // Every record is read through its own module's resolver and rule; nothing here reads a source table.
  const answers = await resolveStudyRefs(env, user, unique);
  const resOf = (l: LinkRow): StudyRefResolution => answers.get(l.id) ?? { state: 'unreadable' };

  let withheld = 0;
  const allPrices: { alternative_uid: string; ref_uid: string; price: Pinned }[] = [];
  const items = alts.map((a) => {
    const mine = links.filter((l) => Number(l.alternative_id) === Number(a.id));
    const of = (field: string) => mine.filter((l) => l.field === field);
    const fields = Object.fromEntries(ALTERNATIVE_TEXT_FIELDS.map((f) => {
      const evidence = of(f).map((l) => evidenceOf(l, resOf(l), false));
      const support = evidence.length === 0 ? 'unsupported' : evidence.some((e) => e.state === 'ok') ? 'supported' : 'not_readable';
      return [f, { value: a[f] ?? null, support, evidence }];
    }));
    const prices = of('price').map((l) => {
      const res = resOf(l);
      // A price the reader may not read: withheld, with no amount, source or name.
      if (l.ref_removed_at == null && res.state === 'refused') { withheld += 1; return { link_uid: l.link_uid, ref_uid: l.ref_uid, state: 'withheld' as const }; }
      const e = evidenceOf(l, res, true);
      if (e.state === 'ok') {
        const p = (e as { pinned: Pinned }).pinned;
        if (!p.withdrawn) allPrices.push({ alternative_uid: a.uid, ref_uid: l.ref_uid, price: p });
      }
      return e;
    });
    return {
      uid: a.uid, kind: a.kind, name: a.name, competitor_key: a.competitor_key,
      subject: a.subject_directory_uid ? { directory_uid: a.subject_directory_uid, name: a.subject_name } : null,
      segment_uid: a.segment_uid, revision: Number(a.revision), created_at: a.created_at, updated_at: a.updated_at,
      fields, prices,
      revenue: of('revenue').map((l) => evidenceOf(l, resOf(l), true)),
      market_share: of('market_share').map((l) => evidenceOf(l, resOf(l), true)),
      willingness_to_pay: willingnessToPay(of('willingness_to_pay').map((l) => ({ link_uid: l.link_uid, ref_uid: l.ref_uid, kind: l.kind,
        removed: l.ref_removed_at != null, res: resOf(l) }))),
    };
  });
  const wtp = willingnessToPay(demandRefs.map((r) => ({ ref_uid: r.ref_uid, kind: r.kind, removed: false, res: answers.get(r.id) ?? { state: 'unreadable' } })));
  return { alternatives: items, price_comparison: { ...priceLines(allPrices), terms_matched: PRICE_LINE_TERMS },
    withheld: { prices: withheld, willingness_to_pay: wtp.withheld.count }, willingness_to_pay: wtp };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** The owner's project and whether a write may go ahead. */
async function ownedForWrite(c: StudyContext) {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid') ?? '', user.id);
  if (!project) return { response: studyError(c, 'project_not_found', 404) };
  const refused = studyWriteRefusal(c, user, project);
  if (refused) return { response: refused };
  return { user, project };
}

alternatives.get('/:uid/study/alternatives', async (c) => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  return c.json(await comparison(c.env, user, project.id));
});

alternatives.post('/:uid/study/alternatives', async (c) => {
  const w = await ownedForWrite(c); if ('response' in w) return w.response;
  const { user, project } = w;
  const b = await studyBody(c);
  if (!b) return altError(c, 'invalid_alternative');
  const parsed = readAlternative(b, null);
  if (!parsed.value) return altError(c, parsed.error!);
  const input = parsed.value;
  const place = await placeOf(c.env, project.id, input);
  if (typeof place === 'string') return altError(c, place, 404);
  const uid = newStudyUid();
  try {
    const r = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO research_study_alternatives (uid, project_id, kind, name, competitor_key, subject_id, segment_id,
          target_customer, distribution, buying_process, implementation_cost, switching_cost, reason_to_switch, differentiation_claim, created_by)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived')`)
        .bind(uid, project.id, input.kind, input.name, input.competitor_key, place.subjectId, place.segmentId,
          ...ALTERNATIVE_TEXT_FIELDS.map((f) => input.text[f]), user.id, project.id, user.id),
      await receipt(c.env, user, 'research_study_alternative_added', { project_uid: project.uid, alternative_uid: uid, kind: input.kind }),
    ]);
    if (!r[0].meta.changes) return studyError(c, 'study_changed', 409);
  } catch (e) {
    if (String(e).includes('study_alternative_limit')) return altError(c, 'study_alternative_limit', 409);
    throw e;
  }
  return c.json({ alternative: await liveAlternative(c.env, project.id, uid).then((row) => row && publicRow(row)) }, 201);
});

const publicRow = ({ id: _id, ...row }: AlternativeRow) => ({ ...row, revision: Number(row.revision) });

alternatives.patch('/:uid/study/alternatives/:altUid', async (c) => {
  const w = await ownedForWrite(c); if ('response' in w) return w.response;
  const { user, project } = w;
  const b = await studyBody(c);
  if (!b) return altError(c, 'invalid_alternative');
  const header = c.req.header('If-Match');
  const base = header != null && header.trim() !== '' ? Number(header.trim().replace(/^W\//, '').replace(/^"|"$/g, '')) : b.revision;
  if (!validVersion(base)) return altError(c, 'alternative_revision_required');
  const row = await liveAlternative(c.env, project.id, c.req.param('altUid') ?? '');
  if (!row) return altError(c, 'alternative_not_found', 404);
  if (Number(row.revision) !== base) return altError(c, 'alternative_changed', 409, { revision: Number(row.revision) });
  const parsed = readAlternative(b, inputOf(row));
  if (!parsed.value) return altError(c, parsed.error!);
  const input = parsed.value;
  const place = await placeOf(c.env, project.id, input);
  if (typeof place === 'string') return altError(c, place, 404);
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE research_study_alternatives SET kind = ?, name = ?, competitor_key = ?, subject_id = ?, segment_id = ?,
        target_customer = ?, distribution = ?, buying_process = ?, implementation_cost = ?, switching_cost = ?, reason_to_switch = ?,
        differentiation_claim = ?, revision = revision + 1, updated_at = datetime('now')
      WHERE project_id = ? AND uid = ? AND revision = ? AND removed_at IS NULL AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived')`)
      .bind(input.kind, input.name, input.competitor_key, place.subjectId, place.segmentId, ...ALTERNATIVE_TEXT_FIELDS.map((f) => input.text[f]),
        project.id, row.uid, base, project.id, user.id),
    await receipt(c.env, user, 'research_study_alternative_edited', { project_uid: project.uid, alternative_uid: row.uid, revision: base + 1 }),
  ]);
  if (!r[0].meta.changes) {
    const now = await liveAlternative(c.env, project.id, row.uid);
    return now ? altError(c, 'alternative_changed', 409, { revision: Number(now.revision) }) : altError(c, 'alternative_not_found', 404);
  }
  const after = await liveAlternative(c.env, project.id, row.uid);
  return c.json({ alternative: after && publicRow(after) });
});

alternatives.delete('/:uid/study/alternatives/:altUid', async (c) => {
  const w = await ownedForWrite(c); if ('response' in w) return w.response;
  const { user, project } = w;
  const altUid = c.req.param('altUid');
  // The revision stays: a reference pinned to it still resolves, as removed.
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE research_study_alternatives SET removed_at = datetime('now')
      WHERE project_id = ? AND uid = ? AND removed_at IS NULL AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived')`).bind(project.id, altUid, project.id, user.id),
    await receipt(c.env, user, 'research_study_alternative_removed', { project_uid: project.uid, alternative_uid: altUid }),
  ]);
  if (!r[0].meta.changes) return altError(c, 'alternative_not_found', 404);
  return c.json({ removed: altUid });
});

alternatives.post('/:uid/study/alternatives/:altUid/links', async (c) => {
  const w = await ownedForWrite(c); if ('response' in w) return w.response;
  const { user, project } = w;
  const b = await studyBody(c);
  if (!b || !(ALTERNATIVE_LINK_FIELDS as readonly string[]).includes(String(b.field)) || typeof b.ref_uid !== 'string'
    || b.ref_uid.length < 1 || b.ref_uid.length > 64) return altError(c, 'invalid_alternative_link');
  const field = String(b.field);
  const alt = await liveAlternative(c.env, project.id, c.req.param('altUid') ?? '');
  if (!alt) return altError(c, 'alternative_not_found', 404);
  const ref = await c.env.DB.prepare('SELECT id, kind FROM research_study_refs WHERE project_id = ? AND uid = ? AND removed_at IS NULL')
    .bind(project.id, b.ref_uid).first<{ id: number; kind: string }>();
  if (!ref) return altError(c, 'alternative_link_ref_not_found', 404);
  if (field === 'willingness_to_pay' && !WTP_KINDS.has(ref.kind)) return altError(c, 'alternative_wtp_needs_demand_ref');
  if (field === 'price' && ref.kind !== PRICE_KIND) return altError(c, 'alternative_price_needs_price_ref');
  if (field !== 'price' && ref.kind === PRICE_KIND) return altError(c, 'alternative_price_ref_field');
  const uid = newStudyUid();
  try {
    // The alternative and the reference must both still be live: a raced removal writes nothing.
    const r = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO research_study_alternative_links (uid, project_id, alternative_id, field, ref_id, created_by)
        SELECT ?, a.project_id, a.id, ?, r.id, ? FROM research_study_alternatives a
          JOIN research_study_refs r ON r.id = ? AND r.project_id = a.project_id AND r.removed_at IS NULL
        WHERE a.id = ? AND a.project_id = ? AND a.removed_at IS NULL AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived')`)
        .bind(uid, field, user.id, ref.id, alt.id, project.id, project.id, user.id),
      await receipt(c.env, user, 'research_study_alternative_linked', { project_uid: project.uid, alternative_uid: alt.uid, link_uid: uid, field }),
    ]);
    if (!r[0].meta.changes) return studyError(c, 'study_changed', 409);
  } catch (e) {
    const m = String(e);
    if (m.includes('study_alternative_link_limit')) return altError(c, 'study_alternative_link_limit', 409);
    if (m.includes('UNIQUE constraint failed')) return altError(c, 'alternative_link_exists', 409);
    throw e;
  }
  return c.json({ link: { uid, alternative_uid: alt.uid, field, ref_uid: b.ref_uid } }, 201);
});

alternatives.delete('/:uid/study/alternatives/:altUid/links/:linkUid', async (c) => {
  const w = await ownedForWrite(c); if ('response' in w) return w.response;
  const { user, project } = w;
  const linkUid = c.req.param('linkUid');
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE research_study_alternative_links SET removed_at = datetime('now')
      WHERE project_id = ? AND uid = ? AND removed_at IS NULL
        AND alternative_id = (SELECT id FROM research_study_alternatives WHERE project_id = ? AND uid = ? AND removed_at IS NULL)
        AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived')`).bind(project.id, linkUid, project.id, c.req.param('altUid'), project.id, user.id),
    await receipt(c.env, user, 'research_study_alternative_unlinked', { project_uid: project.uid, alternative_uid: c.req.param('altUid'), link_uid: linkUid }),
  ]);
  if (!r[0].meta.changes) return altError(c, 'alternative_link_not_found', 404);
  return c.json({ removed: linkUid });
});

export const mount: RouteMount = { path: '/api/research/projects', router: alternatives };
export default alternatives;
