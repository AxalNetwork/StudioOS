/**
 * D7846 (#7846): the partnership prospect store — one account keeps a Research › Companies company as a
 * prospective partner, with an objective, a partnership state, a status and a next action.
 *
 * Every read and write here is scoped to the owner: another account's prospect, an admin's included, is
 * absent (D7846 Q1 option A). The company is named by `research_company_directory.uid` and the name as saved;
 * its current state is read from the served rows (#7819) and never changes the saved name. Nothing here writes
 * a `network_*` table, a Grow store or a competitor store, sends a message, or fetches a link.
 */
import type { Env } from '../types';
import { REACHABLE_COMPANIES } from './researchCompanyRead';
import { hostOf, identityForRead } from './competitorDirectoryLink';

export const PROSPECT_OBJECTIVES = Object.freeze([
  'integration',
  'distribution',
  'referral',
  'implementation',
  'service_delivery',
  'manufacturing_or_supply',
  'co_marketing',
  'other',
] as const);
export type ProspectObjective = (typeof PROSPECT_OBJECTIVES)[number];

export const OBJECTIVE_LABELS: Readonly<Record<ProspectObjective, string>> = Object.freeze({
  integration: 'Integration',
  distribution: 'Distribution',
  referral: 'Referral',
  implementation: 'Implementation',
  service_delivery: 'Service delivery',
  manufacturing_or_supply: 'Manufacturing or supply',
  co_marketing: 'Co-marketing',
  other: 'Other',
});

/** The store's closed set. 'authorized_overlap' is refused by every write today (D7846 §3). */
export const PARTNERSHIP_STATES = Object.freeze([
  'proposed',
  'publicly_reported',
  'privately_confirmed',
  'authorized_overlap',
] as const);
export type PartnershipState = (typeof PARTNERSHIP_STATES)[number];

export const PARTNERSHIP_STATE_LABELS: Readonly<Record<PartnershipState, string>> = Object.freeze({
  proposed: 'Proposed',
  publicly_reported: 'Publicly reported',
  privately_confirmed: 'Privately confirmed',
  authorized_overlap: 'Authorized overlap',
});

/** The states a member may set. */
export const SETTABLE_PARTNERSHIP_STATES: readonly PartnershipState[] = Object.freeze([
  'proposed',
  'publicly_reported',
  'privately_confirmed',
]);

export const STATUS_LABELS = Object.freeze({ open: 'Open', closed: 'Closed' });

export const PROSPECT_LIMITS = Object.freeze({
  links: 20,
  pageDefault: 25,
  pageMax: 100,
  exportCap: 1000,
  body: 32_000,
  objectiveOther: 200,
  basisUrl: 2000,
  basisPassage: 1000,
  basisNote: 1000,
  rationale: 4000,
  notes: 8000,
  nextAction: 300,
  linkLabel: 200,
  /** The caller's own analyses read for the overlap line, newest first, as the saved list reads them. */
  overlapAnalyses: 100,
  overlapCandidates: 2000,
});

/** The words a missing value is written as, in the API's labels and the export (D7811). */
export const NOT_RECORDED = 'Not recorded';
export const WITHHELD_NOT_AUTHOR = 'Withheld: written by another account';

/** The company's current state, as the served rows answer it now. */
export const COMPANY_STATE_LABELS = Object.freeze({
  listed: 'Listed',
  listed_reviewed: 'Listed, reviewed',
  held: 'Held for review',
  withdrawn: 'Withdrawn from the directory',
  excluded: 'Excluded from the directory',
  not_found: 'No longer in the directory',
  unreadable: 'Could not be read',
});
export type CompanyState = keyof typeof COMPANY_STATE_LABELS;

export class ProspectInputError extends Error {
  readonly code: string;
  readonly sentence: string;
  readonly status: 400 | 409 | 413 | 422;
  constructor(code: string, sentence: string, status: 400 | 409 | 413 | 422 = 400) {
    super(code);
    this.code = code;
    this.sentence = sentence;
    this.status = status;
  }
}

const bad = (code: string, sentence: string, status: 400 | 409 | 422 = 400): never => {
  throw new ProspectInputError(code, sentence, status);
};

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Trimmed text, null when blank; refused past `max`. `undefined` when the key is absent. */
function text(body: Record<string, unknown>, key: string, max: number): string | null | undefined {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null) return null;
  if (typeof v !== 'string') return bad('invalid_field', `${key} must be text.`);
  const t = v.trim();
  if (!t) return null;
  if (t.length > max) return bad('field_too_long', `${key} is longer than ${max} characters.`);
  return t;
}

/** An http or https URL, as typed. Stored, never fetched. */
export function httpUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) return bad('invalid_link', `${field} must be a web address.`, 422);
  const raw = value.trim();
  if (raw.length > PROSPECT_LIMITS.basisUrl) return bad('field_too_long', `${field} is longer than ${PROSPECT_LIMITS.basisUrl} characters.`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return bad('invalid_link', `${field} must be a web address starting with http:// or https://.`, 422);
  }
  // The protocol and the two slashes, as the store's CHECK reads them: `http:x` parses but is not stored.
  if (!/^https?:\/\//i.test(raw) || (url.protocol !== 'http:' && url.protocol !== 'https:'))
    return bad('link_not_http', `${field} must start with http:// or https://.`, 422);
  return raw;
}

export type LinkInput = { url: string; label: string | null };

function links(value: unknown, field = 'links'): LinkInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return bad('invalid_field', `${field} must be a list.`);
  if (value.length > PROSPECT_LIMITS.links) return bad('too_many_links', `A prospect keeps at most ${PROSPECT_LIMITS.links} links.`, 422);
  return value.map((item, i) => {
    const obj = typeof item === 'string' ? { url: item } : item;
    if (!obj || typeof obj !== 'object') return bad('invalid_field', `${field}[${i}] must be a link.`);
    const label = text(obj as Record<string, unknown>, 'label', PROSPECT_LIMITS.linkLabel) ?? null;
    return { url: httpUrl((obj as any).url, `${field}[${i}].url`), label };
  });
}

function objectiveOf(body: Record<string, unknown>): { objective: ProspectObjective; objective_other: string | null } {
  const objective = body.objective;
  if (typeof objective !== 'string' || !(PROSPECT_OBJECTIVES as readonly string[]).includes(objective))
    return bad('invalid_objective', `objective must be one of: ${PROSPECT_OBJECTIVES.join(', ')}.`);
  const other = text(body, 'objective_other', PROSPECT_LIMITS.objectiveOther) ?? null;
  if (objective === 'other' && !other)
    return bad('objective_other_required', 'An objective of other needs a description in objective_other.', 422);
  return { objective: objective as ProspectObjective, objective_other: objective === 'other' ? other : null };
}

function dueOf(body: Record<string, unknown>, key: string): string | null | undefined {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null || v === '') return null;
  if (typeof v !== 'string' || !isRealDate(v)) return bad('invalid_date', `${key} must be a date written YYYY-MM-DD.`);
  return v;
}

export type CreateInput = {
  company_uid: string;
  objective: ProspectObjective;
  objective_other: string | null;
  venture_id: number | null;
  rationale: string | null;
  notes: string | null;
  next_action: string | null;
  next_action_due: string | null;
  links: LinkInput[];
};

export function parseCreate(body: unknown): CreateInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('invalid_body', 'The request body must be a JSON object.');
  const b = body as Record<string, unknown>;
  const uid = typeof b.company_uid === 'string' ? b.company_uid.trim() : '';
  if (!uid || uid.length > 64) return bad('invalid_company_uid', 'company_uid must name a Research › Companies record.');
  if ('partnership_state' in b && b.partnership_state !== 'proposed' && b.partnership_state != null)
    return bad('partnership_state_on_create', 'A new partnership prospect starts as proposed; change its partnership state after saving it.', 422);
  let venture: number | null = null;
  const rawVenture = b.venture_id ?? null;
  if (rawVenture !== null) {
    const n = Number(rawVenture);
    if (!Number.isSafeInteger(n) || n <= 0) return bad('invalid_venture', 'venture_id must name one of your ventures.');
    venture = n;
  }
  return {
    company_uid: uid,
    ...objectiveOf(b),
    venture_id: venture,
    rationale: text(b, 'rationale', PROSPECT_LIMITS.rationale) ?? null,
    notes: text(b, 'notes', PROSPECT_LIMITS.notes) ?? null,
    next_action: text(b, 'next_action', PROSPECT_LIMITS.nextAction) ?? null,
    next_action_due: ('due_on' in b ? dueOf(b, 'due_on') : dueOf(b, 'next_action_due')) ?? null,
    links: links(b.links),
  };
}

export type PatchInput = {
  version: number;
  objective?: { objective: ProspectObjective; objective_other: string | null };
  partnership_state?: PartnershipState;
  state_basis_url?: string | null;
  state_basis_passage?: string | null;
  state_basis_note?: string | null;
  rationale?: string | null;
  notes?: string | null;
  next_action?: string | null;
  next_action_due?: string | null;
  status?: 'open' | 'closed';
  links_add: LinkInput[];
  links_remove: number[];
};

export function parseVersion(body: Record<string, unknown>): number {
  const v = Number(body.version);
  if (!Number.isSafeInteger(v) || v < 1) return bad('version_required', 'Send the version you last read, so a newer change is not overwritten.');
  return v;
}

export function parsePatch(body: unknown): PatchInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('invalid_body', 'The request body must be a JSON object.');
  const b = body as Record<string, unknown>;
  for (const key of ['company_uid', 'venture_id', 'owner_user_id', 'uid'])
    if (key in b) return bad('field_not_editable', `${key} cannot be changed; save a new partnership prospect instead.`, 422);
  const out: PatchInput = { version: parseVersion(b), links_add: links(b.links_add, 'links_add'), links_remove: [] };
  if ('objective' in b || 'objective_other' in b) {
    if (!('objective' in b)) return bad('invalid_objective', 'Send objective with objective_other.');
    out.objective = objectiveOf(b);
  }
  if ('partnership_state' in b) {
    const s = b.partnership_state;
    if (typeof s !== 'string' || !(PARTNERSHIP_STATES as readonly string[]).includes(s))
      return bad('invalid_partnership_state', `partnership_state must be one of: ${SETTABLE_PARTNERSHIP_STATES.join(', ')}.`);
    out.partnership_state = s as PartnershipState;
  }
  if ('state_basis_url' in b) out.state_basis_url = b.state_basis_url == null || b.state_basis_url === '' ? null : httpUrl(b.state_basis_url, 'state_basis_url');
  const passage = text(b, 'state_basis_passage', PROSPECT_LIMITS.basisPassage);
  if (passage !== undefined) out.state_basis_passage = passage;
  const note = text(b, 'state_basis_note', PROSPECT_LIMITS.basisNote);
  if (note !== undefined) out.state_basis_note = note;
  const rationale = text(b, 'rationale', PROSPECT_LIMITS.rationale);
  if (rationale !== undefined) out.rationale = rationale;
  const notes = text(b, 'notes', PROSPECT_LIMITS.notes);
  if (notes !== undefined) out.notes = notes;
  const next = text(b, 'next_action', PROSPECT_LIMITS.nextAction);
  if (next !== undefined) out.next_action = next;
  const due = 'due_on' in b ? dueOf(b, 'due_on') : dueOf(b, 'next_action_due');
  if (due !== undefined) out.next_action_due = due;
  if ('status' in b) {
    if (b.status !== 'open' && b.status !== 'closed') return bad('invalid_status', 'status must be open or closed.');
    out.status = b.status;
  }
  if ('links_remove' in b) {
    if (!Array.isArray(b.links_remove) || b.links_remove.length > PROSPECT_LIMITS.links)
      return bad('invalid_field', `links_remove must be a list of at most ${PROSPECT_LIMITS.links} link ids.`);
    out.links_remove = b.links_remove.map((v) => {
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n <= 0) return bad('invalid_field', 'links_remove must hold link ids.');
      return n;
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The partnership state rule (D7846 §3)
// ---------------------------------------------------------------------------

type Basis = { state_basis_url: string | null; state_basis_passage: string | null; state_basis_note: string | null };

/**
 * The basis kept for a state. Proposed keeps none; publicly reported keeps the link and passage and is refused
 * without both; privately confirmed keeps the note and is refused without it; authorized overlap is always refused.
 */
export function stateBasis(state: PartnershipState, merged: Basis): Basis {
  if (state === 'authorized_overlap')
    return bad(
      'partnership_state_not_available',
      'Authorized overlap needs private account mapping, which is not available. Choose proposed, publicly reported or privately confirmed.',
      422,
    );
  if (state === 'publicly_reported') {
    if (!merged.state_basis_url || !merged.state_basis_passage)
      return bad(
        'partnership_basis_required',
        'Publicly reported needs the link and the passage that report the partnership, in state_basis_url and state_basis_passage.',
        422,
      );
    return { state_basis_url: merged.state_basis_url, state_basis_passage: merged.state_basis_passage, state_basis_note: null };
  }
  if (state === 'privately_confirmed') {
    if (!merged.state_basis_note)
      return bad('partnership_note_required', 'Privately confirmed needs your note of who confirmed it and when, in state_basis_note.', 422);
    return { state_basis_url: null, state_basis_passage: null, state_basis_note: merged.state_basis_note };
  }
  return { state_basis_url: null, state_basis_passage: null, state_basis_note: null };
}

// ---------------------------------------------------------------------------
// SQL — every statement names the owner
// ---------------------------------------------------------------------------

const COLUMNS = `id, uid, owner_user_id, venture_project_id, company_uid, company_saved_name, objective, objective_other,
  partnership_state, state_basis_url, state_basis_passage, state_basis_note, rationale, rationale_author_id, notes,
  notes_author_id, status, closed_on, next_action, next_action_due, version, created_at, updated_at`;

/** A version fence the batch statements share: the prospect is the caller's and still at the version they read. */
const AT_VERSION = `EXISTS (SELECT 1 FROM research_partnership_prospects p WHERE p.id = ?1 AND p.owner_user_id = ?2 AND p.version = ?3)`;

export const SQL = Object.freeze({
  insert: `INSERT INTO research_partnership_prospects (uid, owner_user_id, venture_project_id, company_uid,
      company_saved_name, objective, objective_other, partnership_state, rationale, rationale_author_id, notes,
      notes_author_id, status, next_action, next_action_due, version, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'proposed', ?8, CASE WHEN ?8 IS NULL THEN NULL ELSE ?2 END, ?9,
      CASE WHEN ?9 IS NULL THEN NULL ELSE ?2 END, 'open', ?10, ?11, 1, ?12, ?12)
    ON CONFLICT DO NOTHING`,
  insertLinksForNew: `INSERT INTO research_partnership_prospect_links (prospect_id, url, label, added_on, added_by)
    SELECT p.id, json_extract(j.value, '$.url'), json_extract(j.value, '$.label'), ?3, ?2
    FROM research_partnership_prospects p, json_each(?4) j WHERE p.uid = ?1 AND p.owner_user_id = ?2
    ORDER BY j.key`,
  byUid: `SELECT ${COLUMNS} FROM research_partnership_prospects WHERE uid = ? AND owner_user_id = ?`,
  byKey: `SELECT ${COLUMNS} FROM research_partnership_prospects
    WHERE owner_user_id = ? AND COALESCE(venture_project_id, 0) = COALESCE(?, 0) AND company_uid = ? AND objective = ?`,
  linksFor: `SELECT l.id, l.url, l.label, l.added_on FROM research_partnership_prospect_links l
    JOIN research_partnership_prospects p ON p.id = l.prospect_id
    WHERE l.prospect_id = ? AND p.owner_user_id = ? ORDER BY l.id`,
  /** The links this prospect keeps once the named ones are gone; an id it does not hold removes nothing. */
  linksKept: `SELECT COUNT(*) AS n FROM research_partnership_prospect_links
    WHERE prospect_id = ? AND id NOT IN (SELECT value FROM json_each(?))`,
  page: `SELECT ${COLUMNS} FROM research_partnership_prospects
    WHERE owner_user_id = ?1 AND (?2 IS NULL OR status = ?2)
    ORDER BY datetime(updated_at) DESC, id DESC LIMIT ?3 OFFSET ?4`,
  pageCount: `SELECT COUNT(*) AS n FROM research_partnership_prospects WHERE owner_user_id = ?1 AND (?2 IS NULL OR status = ?2)`,
  exportRows: `SELECT ${COLUMNS} FROM research_partnership_prospects WHERE owner_user_id = ? ORDER BY datetime(created_at), id LIMIT ?`,
  removeLinks: `DELETE FROM research_partnership_prospect_links
    WHERE prospect_id = ?1 AND id IN (SELECT value FROM json_each(?4)) AND ${AT_VERSION}`,
  addLinks: `INSERT INTO research_partnership_prospect_links (prospect_id, url, label, added_on, added_by)
    SELECT ?1, json_extract(j.value, '$.url'), json_extract(j.value, '$.label'), ?4, ?2
    FROM json_each(?5) j WHERE ${AT_VERSION} ORDER BY j.key`,
  update: `UPDATE research_partnership_prospects SET objective = ?4, objective_other = ?5, partnership_state = ?6,
      state_basis_url = ?7, state_basis_passage = ?8, state_basis_note = ?9, rationale = ?10, rationale_author_id = ?11,
      notes = ?12, notes_author_id = ?13, status = ?14, closed_on = ?15, next_action = ?16, next_action_due = ?17,
      version = version + 1, updated_at = ?18
    WHERE id = ?1 AND owner_user_id = ?2 AND version = ?3`,
  venture: `SELECT id, founder_id FROM projects WHERE id = ?`,
  /** The company's current state for many uids in one read, through the served rows (#7819). */
  companyStates: `SELECT q.value AS uid, d.uid AS served_uid, d.name AS current_name, d.review_status, r.status AS saved_status
    FROM json_each(?) q LEFT JOIN ${REACHABLE_COMPANIES} d ON d.uid = q.value
    LEFT JOIN research_company_reviews r ON r.uid = q.value`,
  ownAnalyses: `SELECT id, title, subject_uid FROM competitor_analyses WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`,
  ownCandidates: `SELECT c.id, c.analysis_id, c.name, c.domain, c.url,
    c.directory_uid, c.directory_resolution, c.site_origin FROM competitor_candidates c
    WHERE c.analysis_id IN (SELECT value FROM json_each(?)) ORDER BY c.analysis_id, c.position, c.id LIMIT ?`,
});

export type ProspectRow = {
  id: number;
  uid: string;
  owner_user_id: number;
  venture_project_id: number | null;
  company_uid: string;
  company_saved_name: string;
  objective: ProspectObjective;
  objective_other: string | null;
  partnership_state: PartnershipState;
  state_basis_url: string | null;
  state_basis_passage: string | null;
  state_basis_note: string | null;
  rationale: string | null;
  rationale_author_id: number | null;
  notes: string | null;
  notes_author_id: number | null;
  status: 'open' | 'closed';
  closed_on: string | null;
  next_action: string | null;
  next_action_due: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};
export type LinkRow = { id: number; url: string; label: string | null; added_on: string };

const today = (now: Date) => now.toISOString().slice(0, 10);

function newUid(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `pp_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------
// Company state
// ---------------------------------------------------------------------------

export type CompanyStateRead = { state: CompanyState; label: string; current_name: string | null };

export function companyStateOf(row: { served_uid?: unknown; current_name?: unknown; review_status?: unknown; saved_status?: unknown } | undefined): CompanyStateRead {
  const saved = row?.saved_status;
  let state: CompanyState;
  if (saved === 'withdrawn') state = 'withdrawn';
  else if (saved === 'excluded') state = 'excluded';
  else if (!row?.served_uid) state = 'not_found';
  else if (row.review_status === 'held') state = 'held';
  else if (row.review_status === 'admitted') state = 'listed_reviewed';
  else state = 'listed';
  const served = state === 'listed' || state === 'listed_reviewed' || state === 'held';
  return { state, label: COMPANY_STATE_LABELS[state], current_name: served && typeof row?.current_name === 'string' ? row.current_name : null };
}

/** Each uid's current state; a failed read answers 'unreadable' for every uid, never 'not found'. */
export async function readCompanyStates(env: Pick<Env, 'DB'>, uids: readonly string[]): Promise<Map<string, CompanyStateRead>> {
  const out = new Map<string, CompanyStateRead>();
  const unique = [...new Set(uids)];
  try {
    for (let i = 0; i < unique.length; i += 500) {
      const res = await env.DB.prepare(SQL.companyStates).bind(JSON.stringify(unique.slice(i, i + 500))).all<Record<string, unknown>>();
      for (const row of res.results || []) out.set(String(row.uid), companyStateOf(row));
    }
  } catch {
    for (const uid of unique) out.set(uid, { state: 'unreadable', label: COMPANY_STATE_LABELS.unreadable, current_name: null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

export function present(row: ProspectRow, links: LinkRow[], viewerId: number, company?: CompanyStateRead) {
  const ownRationale = row.rationale_author_id === viewerId;
  const ownNotes = row.notes_author_id === viewerId;
  return {
    uid: row.uid,
    company: {
      uid: row.company_uid,
      saved_name: row.company_saved_name,
      current_name: company?.current_name ?? null,
      renamed: !!company?.current_name && company.current_name !== row.company_saved_name,
      state: company?.state ?? null,
      state_label: company?.label ?? null,
    },
    venture_id: row.venture_project_id,
    objective: row.objective,
    objective_label: OBJECTIVE_LABELS[row.objective],
    objective_other: row.objective_other,
    partnership_state: row.partnership_state,
    partnership_state_label: PARTNERSHIP_STATE_LABELS[row.partnership_state],
    partnership_state_basis: {
      url: row.state_basis_url,
      passage: row.state_basis_passage,
      note: row.state_basis_note,
      supplied_by: row.partnership_state === 'proposed' ? null : 'member',
      checked: false,
    },
    links: links.map((l) => ({ id: l.id, url: l.url, label: l.label, added_on: l.added_on, supplied_by: 'member', fetched: false })),
    rationale: ownRationale ? row.rationale : null,
    rationale_withheld: !ownRationale && row.rationale !== null,
    notes: ownNotes ? row.notes : null,
    notes_withheld: !ownNotes && row.notes !== null,
    status: row.status,
    status_label: STATUS_LABELS[row.status],
    closed_on: row.closed_on,
    next_action: row.next_action,
    next_action_due: row.next_action_due,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Reads and writes
// ---------------------------------------------------------------------------

export async function readOwn(env: Pick<Env, 'DB'>, ownerId: number, uid: string): Promise<ProspectRow | null> {
  if (!uid || uid.length > 64) return null;
  return (await env.DB.prepare(SQL.byUid).bind(uid, ownerId).first<ProspectRow>()) ?? null;
}

export async function readLinks(env: Pick<Env, 'DB'>, row: ProspectRow): Promise<LinkRow[]> {
  return ((await env.DB.prepare(SQL.linksFor).bind(row.id, row.owner_user_id).all<LinkRow>()).results || []) as LinkRow[];
}

export async function readVenture(env: Pick<Env, 'DB'>, id: number): Promise<{ id: number; founder_id: number | null } | null> {
  return (await env.DB.prepare(SQL.venture).bind(id).first<{ id: number; founder_id: number | null }>()) ?? null;
}

/** One per owner, venture or none, company and objective: a second create returns the first, unchanged. */
export async function createProspect(
  env: Pick<Env, 'DB'>,
  ownerId: number,
  input: CreateInput,
  savedName: string,
  now = new Date(),
): Promise<{ created: boolean; row: ProspectRow }> {
  const uid = newUid();
  const at = now.toISOString();
  const [insert] = await env.DB.batch([
    env.DB.prepare(SQL.insert).bind(
      uid, ownerId, input.venture_id, input.company_uid, savedName.slice(0, 300), input.objective, input.objective_other,
      input.rationale, input.notes, input.next_action, input.next_action_due, at,
    ),
    env.DB.prepare(SQL.insertLinksForNew).bind(uid, ownerId, today(now), JSON.stringify(input.links)),
  ]);
  const created = Number((insert as any)?.meta?.changes ?? 0) > 0;
  const row = created
    ? await readOwn(env, ownerId, uid)
    : await env.DB.prepare(SQL.byKey).bind(ownerId, input.venture_id, input.company_uid, input.objective).first<ProspectRow>();
  if (!row) throw new Error('prospect_not_read_back');
  return { created, row };
}

export type ListQuery = { status: 'open' | 'closed' | null; limit: number; offset: number };

export function parseList(q: Record<string, string | undefined>): ListQuery {
  const status = q.status ?? null;
  if (status !== null && status !== 'open' && status !== 'closed') return bad('invalid_status', 'status must be open or closed.');
  const limit = q.limit === undefined ? PROSPECT_LIMITS.pageDefault : Number(q.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > PROSPECT_LIMITS.pageMax)
    return bad('invalid_limit', `limit must be between 1 and ${PROSPECT_LIMITS.pageMax}.`);
  const offset = q.offset === undefined ? 0 : Number(q.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) return bad('invalid_offset', 'offset must be zero or more.');
  return { status, limit, offset };
}

export async function listOwn(env: Pick<Env, 'DB'>, ownerId: number, q: ListQuery) {
  const [rows, total] = await Promise.all([
    env.DB.prepare(SQL.page).bind(ownerId, q.status, q.limit, q.offset).all<ProspectRow>(),
    env.DB.prepare(SQL.pageCount).bind(ownerId, q.status).first<{ n: number }>(),
  ]);
  return { rows: (rows.results || []) as ProspectRow[], total: Number(total?.n ?? 0) };
}

export type UpdateOutcome = { ok: true; row: ProspectRow } | { ok: false; current: ProspectRow | null };

/**
 * One update under the version the caller read. The link changes and the row change are one batch, each fenced
 * on that version, so a stale request writes nothing and gets the current record back.
 */
export async function updateProspect(
  env: Pick<Env, 'DB'>,
  viewerId: number,
  current: ProspectRow,
  patch: PatchInput,
  now = new Date(),
): Promise<UpdateOutcome> {
  if (patch.version !== current.version) return { ok: false, current };
  const objective = patch.objective ?? { objective: current.objective, objective_other: current.objective_other };
  const state = patch.partnership_state ?? current.partnership_state;
  const basisTouched =
    patch.partnership_state !== undefined || patch.state_basis_url !== undefined ||
    patch.state_basis_passage !== undefined || patch.state_basis_note !== undefined;
  const basis = basisTouched
    ? stateBasis(state, {
        state_basis_url: patch.state_basis_url !== undefined ? patch.state_basis_url : current.state_basis_url,
        state_basis_passage: patch.state_basis_passage !== undefined ? patch.state_basis_passage : current.state_basis_passage,
        state_basis_note: patch.state_basis_note !== undefined ? patch.state_basis_note : current.state_basis_note,
      })
    : { state_basis_url: current.state_basis_url, state_basis_passage: current.state_basis_passage, state_basis_note: current.state_basis_note };
  const status = patch.status ?? current.status;
  const closedOn = status === 'closed' ? (current.status === 'closed' ? current.closed_on : today(now)) : null;
  if (patch.links_add.length) {
    const kept = Number((await env.DB.prepare(SQL.linksKept).bind(current.id, JSON.stringify(patch.links_remove)).first<{ n: number }>())?.n ?? 0);
    if (kept + patch.links_add.length > PROSPECT_LIMITS.links)
      bad('too_many_links', `A prospect keeps at most ${PROSPECT_LIMITS.links} links.`, 422);
  }
  const rationale = patch.rationale !== undefined ? patch.rationale : current.rationale;
  const rationaleAuthor = patch.rationale !== undefined ? (patch.rationale === null ? null : viewerId) : current.rationale_author_id;
  const notes = patch.notes !== undefined ? patch.notes : current.notes;
  const notesAuthor = patch.notes !== undefined ? (patch.notes === null ? null : viewerId) : current.notes_author_id;
  const v = patch.version;
  const statements = [];
  if (patch.links_remove.length)
    statements.push(env.DB.prepare(SQL.removeLinks).bind(current.id, current.owner_user_id, v, JSON.stringify(patch.links_remove)));
  if (patch.links_add.length)
    statements.push(env.DB.prepare(SQL.addLinks).bind(current.id, current.owner_user_id, v, today(now), JSON.stringify(patch.links_add)));
  statements.push(
    env.DB.prepare(SQL.update).bind(
      current.id, current.owner_user_id, v, objective.objective, objective.objective_other, state,
      basis.state_basis_url, basis.state_basis_passage, basis.state_basis_note, rationale, rationaleAuthor, notes,
      notesAuthor, status, closedOn, patch.next_action !== undefined ? patch.next_action : current.next_action,
      patch.next_action_due !== undefined ? patch.next_action_due : current.next_action_due, now.toISOString(),
    ),
  );
  let results;
  try {
    results = await env.DB.batch(statements);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(String((error as Error)?.message || error)))
      bad('prospect_exists', 'You already keep this company as a partnership prospect for that objective and venture.', 409);
    throw error;
  }
  const changed = Number((results[results.length - 1] as any)?.meta?.changes ?? 0) > 0;
  const after = await readOwn(env, current.owner_user_id, current.uid);
  return changed && after ? { ok: true, row: after } : { ok: false, current: after };
}

// ---------------------------------------------------------------------------
// The detail read's overlap line (the Competitors page's own link rule, D7836, imported)
// ---------------------------------------------------------------------------

export type OverlapMatch = {
  analysis_id: string;
  analysis_title: string | null;
  role: 'subject' | 'competitor';
  matched_by: 'directory_record' | 'stored_link' | 'website' | 'name';
  matched_by_label: string;
};
export type OverlapRead =
  | { state: 'possible_overlap'; label: string; matches: OverlapMatch[] }
  | { state: 'no_link_found'; label: string; matches: [] }
  | { state: 'unknown'; label: string; reason: string; matches: [] };

const MATCHED_BY_LABELS = {
  directory_record: 'Your analysis is about this directory record',
  stored_link: 'A competitor in your analysis is linked to this directory record',
  website: 'A competitor in your analysis has this company’s website',
  name: 'A competitor in your analysis has this company’s name',
} as const;

const unknownOverlap = (reason: string): OverlapRead => ({
  state: 'unknown',
  label: 'Overlap with your analyses is unknown',
  reason,
  matches: [],
});

/**
 * Whether one of the caller's own saved analyses links to this company: as its subject, or by a competitor whose
 * directory record is this one, read with `identityForRead` (D7836) as the Competitors page reads it. So a stored
 * link counts whatever the competitor is called, and one stored as unresolved is not matched by its name. A row
 * stored before D7836 is still matched on the read. A failed or partial read is unknown, never 'none'.
 */
export async function readOverlap(
  env: Pick<Env, 'DB'>,
  ownerId: number,
  company: { uid: string; website?: unknown },
): Promise<OverlapRead> {
  let analyses: { id: string; title: string | null; subject_uid: string | null }[];
  let moreAnalyses = false;
  let candidates: { id: string; analysis_id: string; name: string; domain: string | null; url: string | null; directory_uid: string | null; directory_resolution: string | null; site_origin: string | null }[];
  try {
    analyses = ((await env.DB.prepare(SQL.ownAnalyses).bind(ownerId, PROSPECT_LIMITS.overlapAnalyses + 1).all()).results || []) as any[];
    moreAnalyses = analyses.length > PROSPECT_LIMITS.overlapAnalyses;
    analyses = analyses.slice(0, PROSPECT_LIMITS.overlapAnalyses);
    candidates = analyses.length
      ? (((await env.DB.prepare(SQL.ownCandidates)
          .bind(JSON.stringify(analyses.map((a) => a.id)), PROSPECT_LIMITS.overlapCandidates + 1)
          .all()).results || []) as any[])
      : [];
  } catch {
    return unknownOverlap('Your saved analyses could not be read.');
  }
  const titles = new Map(analyses.map((a) => [a.id, a.title ?? null]));
  const matches: OverlapMatch[] = analyses
    .filter((a) => a.subject_uid === company.uid)
    .map((a) => ({ analysis_id: a.id, analysis_title: a.title ?? null, role: 'subject', matched_by: 'directory_record', matched_by_label: MATCHED_BY_LABELS.directory_record }));
  const truncated = candidates.length > PROSPECT_LIMITS.overlapCandidates;
  const checked = candidates.slice(0, PROSPECT_LIMITS.overlapCandidates);
  const linked = await identityForRead(env.DB as D1Database, checked);
  const companyHost = hostOf(company.website);
  const seen = new Set(matches.map((m) => m.analysis_id));
  for (const c of linked.rows) {
    if (c.directory_uid !== company.uid || seen.has(c.analysis_id)) continue;
    seen.add(c.analysis_id);
    const host = hostOf(c.domain) || hostOf(c.url);
    const by = c.directory_state === 'linked' ? 'stored_link' : host && companyHost && host === companyHost ? 'website' : 'name';
    matches.push({ analysis_id: c.analysis_id, analysis_title: titles.get(c.analysis_id) ?? null, role: 'competitor', matched_by: by, matched_by_label: MATCHED_BY_LABELS[by] });
  }
  if (matches.length) return { state: 'possible_overlap', label: 'Possible competitive overlap', matches };
  if (linked.status === 'unreadable')
    return unknownOverlap('The directory could not be read to link your analyses’ competitors.');
  if (moreAnalyses)
    return unknownOverlap(`You have more than ${PROSPECT_LIMITS.overlapAnalyses} saved analyses; only the newest were checked.`);
  if (truncated)
    return unknownOverlap(`You have more than ${PROSPECT_LIMITS.overlapCandidates} saved competitors; not all of them were checked.`);
  return { state: 'no_link_found', label: 'None of your saved analyses links to this company', matches: [] };
}

// ---------------------------------------------------------------------------
// Export (D7811 convention)
// ---------------------------------------------------------------------------

export const EXPORT_HEADER = Object.freeze([
  'Company uid',
  'Company name as saved',
  'Company current state',
  'Objective',
  'Objective description',
  'Partnership state',
  'Partnership state basis link',
  'Status',
  'Next action',
  'Next action due',
  'Closed on',
  'Created',
  'Updated',
  'Rationale',
  'Notes',
]);

const words = (v: unknown) => (v === null || v === undefined || v === '' ? NOT_RECORDED : v);

export function exportCells(row: ProspectRow, viewerId: number, company: CompanyStateRead | undefined): unknown[] {
  const own = (value: string | null, author: number | null) =>
    value === null ? NOT_RECORDED : author === viewerId ? value : WITHHELD_NOT_AUTHOR;
  return [
    row.company_uid,
    row.company_saved_name,
    company?.label ?? COMPANY_STATE_LABELS.unreadable,
    OBJECTIVE_LABELS[row.objective],
    row.objective === 'other' ? words(row.objective_other) : 'Not applicable',
    PARTNERSHIP_STATE_LABELS[row.partnership_state],
    row.partnership_state === 'publicly_reported' ? words(row.state_basis_url) : 'Not applicable',
    STATUS_LABELS[row.status],
    words(row.next_action),
    words(row.next_action_due),
    row.status === 'closed' ? words(row.closed_on) : 'Not applicable',
    row.created_at,
    row.updated_at,
    own(row.rationale, row.rationale_author_id),
    own(row.notes, row.notes_author_id),
  ];
}

export async function readExportRows(env: Pick<Env, 'DB'>, ownerId: number): Promise<{ rows: ProspectRow[]; over: boolean }> {
  const res = await env.DB.prepare(SQL.exportRows).bind(ownerId, PROSPECT_LIMITS.exportCap + 1).all<ProspectRow>();
  const rows = (res.results || []) as ProspectRow[];
  return { rows: rows.slice(0, PROSPECT_LIMITS.exportCap), over: rows.length > PROSPECT_LIMITS.exportCap };
}
