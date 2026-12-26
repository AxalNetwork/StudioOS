/**
 * D10647 part 2 (#10647): the round revisions' own reads and writes.
 *
 * Writes only this feature's four tables and one audit line each. `raise_rounds`, the cap table, the plan, the books
 * and the commitments are read, never written.
 *
 * TWO WRITERS. A revision's number is taken inside its INSERT, only while the latest is still the one the caller
 * opened, and UNIQUE refuses a second taker. The loser gets 409 with the number the round is at now, and nothing of
 * theirs is stored. A gap is written the same way by its `version`. A request sent twice with one `request_key` makes
 * one row, and the second answer is the first one's.
 */
import type { Env } from '../../types';
import { liveFiles } from '../dataRoomTrash';
import { isDay } from '../runwayBridge/dates';
import { readRecord } from '../capTableRecord';
import { peopleOn } from './access';
import type { Scope } from './position';
import { outstanding, snapshot, stateNow, type RecordRead, type TermName, type TermRow } from './instruments';
import { RoundRefusal, invalid } from './refusal';
import { TERM_FIELDS, changedParts, readTerms, words, type Terms } from './terms';

export type Round = { id: number; uid: string; name: string | null; close_date: string | null };
export type RevisionRow = {
  id: number; uid: string; round_id: number; revision: number; target_minor: number; currency: string; period_start: string | null; period_end: string | null;
  close_on: string | null; price_per_share_micros: number | null; pool_top_up_shares: number | null; milestones_json: string; required_evidence_json: string;
  returned_from_id: number | null; returned_from: number | null; request_hash: string; made_by_user_id: number; made_by_name: string | null; made_at: string;
  review_state: 'in_review' | 'withdrawn' | null; review_seq: number; review_at: string | null; latest: number;
};
const REVISIONS_LISTED = 100;
const GAPS_MAX = 100;

const REVISION = `SELECT r.*, u.name AS made_by_name, (SELECT f.revision FROM raise_round_revisions f WHERE f.id = r.returned_from_id) AS returned_from,
    e.state AS review_state, COALESCE(e.seq, 0) AS review_seq, e.created_at AS review_at,
    r.revision = (SELECT MAX(m.revision) FROM raise_round_revisions m WHERE m.round_id = r.round_id) AS latest
  FROM raise_round_revisions r LEFT JOIN users u ON u.id = r.made_by_user_id
  LEFT JOIN raise_round_revision_events e ON e.revision_id = r.id AND e.seq = (SELECT MAX(x.seq) FROM raise_round_revision_events x WHERE x.revision_id = r.id)
  WHERE r.project_id = ?`;

export async function activeRound(env: Env, projectId: number): Promise<Round | null> {
  return env.DB.prepare(`SELECT id, uid, name, close_date FROM raise_rounds WHERE project_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1`).bind(projectId).first<Round>();
}
async function openRound(env: Env, s: Scope): Promise<Round> {
  const r = await activeRound(env, s.projectId);
  if (!r) throw new RoundRefusal(409, 'no_active_round', 'This venture has no active round. Start one on the Raise page first.');
  return r;
}
export async function revisionsOf(env: Env, projectId: number, roundId: number) {
  const [rows, count] = await Promise.all([
    env.DB.prepare(`${REVISION} AND r.round_id = ? ORDER BY r.revision DESC LIMIT ?`).bind(projectId, roundId, REVISIONS_LISTED).all<RevisionRow>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM raise_round_revisions WHERE project_id = ? AND round_id = ?').bind(projectId, roundId).first<{ n: number }>(),
  ]);
  const list = rows.results ?? [];
  return { list, not_listed: Math.max(0, Number(count?.n ?? list.length) - list.length) };
}
export async function revisionByUid(env: Env, projectId: number, uid: string): Promise<RevisionRow> {
  const r = await env.DB.prepare(`${REVISION} AND r.uid = ?`).bind(projectId, uid).first<RevisionRow>();
  if (!r) throw new RoundRefusal(404, 'revision_not_found', 'That revision is not on this venture.');
  return r;
}
const latestOf = (env: Env, projectId: number, roundId: number) => env.DB.prepare(`${REVISION} AND r.round_id = ? ORDER BY r.revision DESC LIMIT 1`).bind(projectId, roundId).first<RevisionRow>();

const list = <T>(raw: string): T[] => {
  const v = JSON.parse(raw);
  if (!Array.isArray(v)) throw new Error('not a list');
  return v as T[];
};
/** A revision's terms. A stored list that cannot be read throws: it is unreadable, never empty. */
export const termsOf = (r: RevisionRow): Terms => ({
  target_minor: Number(r.target_minor), currency: r.currency, period_start: r.period_start, period_end: r.period_end, close_on: r.close_on,
  price_per_share_micros: r.price_per_share_micros, pool_top_up_shares: r.pool_top_up_shares, milestones: list(r.milestones_json), required_evidence: list(r.required_evidence_json),
});
/** Draft, In review or Withdrawn, and Superseded once a later revision exists. There is no accepted or issued state here. */
export const stateOf = (r: RevisionRow) => (!r.latest ? 'superseded' as const : r.review_state ?? 'draft' as const);

export async function termRows(env: Env, projectId: number, revisionId: number): Promise<TermRow[]> {
  return (await env.DB.prepare('SELECT instrument_uid, term, state, none, value FROM raise_round_term_states WHERE project_id = ? AND revision_id = ? ORDER BY id').bind(projectId, revisionId).all<TermRow>()).results ?? [];
}

// ─────────────────────────────────────────────────────────────── writes

const KEY = /^[A-Za-z0-9_-]{8,64}$/;
function requestKey(body: Record<string, unknown>): string {
  if (typeof body.request_key !== 'string' || !KEY.test(body.request_key)) throw new RoundRefusal(400, 'request_key_required', 'Send a request_key, so the same request is never saved twice.');
  return body.request_key;
}
const known = (body: Record<string, unknown>, keys: readonly string[]) => {
  const extra = Object.keys(body).find((k) => !keys.includes(k));
  if (extra) throw invalid('The request has a field a round revision does not use.', extra.slice(0, 40));
};
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
async function hashOf(v: unknown): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(sorted(v))));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const isUnique = (e: unknown) => /UNIQUE/i.test(String((e as Error)?.message ?? e));
const reused = () => new RoundRefusal(409, 'request_key_reused', 'That request_key was already used for a different change. Nothing was saved.');
const moved = (now: number) => new RoundRefusal(409, 'revision_changed', `This round is at r${now} now. Nothing of yours was saved. Read it, then make your change again.`, { current_revision: now });

async function recordFor(env: Env, projectId: number): Promise<RecordRead> {
  try { return await readRecord(env, projectId); }
  catch { throw new RoundRefusal(503, 'cap_table_unreadable', 'The cap table could not be read, so the state of its instruments is not known. Nothing was saved. Try again.'); }
}
const audit = (env: Env, s: Scope, action: string, details: string, uid: string) => env.DB.prepare(
  `INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor) SELECT ?, ?, 'raise.round-revision', ?, ?, ?, ? WHERE changes() > 0`,
).bind(s.projectId, s.user.id, uid, action, details, `user:${s.user.id}`);

/** The next revision, from the request (`readTerms`) or from an earlier revision's terms (Q1 A). */
async function append(env: Env, s: Scope, body: Record<string, unknown>, from: RevisionRow | null) {
  const key = requestKey(body), hash = await hashOf({ ...body, from: from?.uid ?? null });
  const again = async () => {
    const r = await env.DB.prepare(`${REVISION} AND r.request_key = ?`).bind(s.projectId, key).first<RevisionRow>();
    if (r && r.request_hash !== hash) throw reused();
    return r ? { state: 'repeated' as const, uid: r.uid, revision: r.revision } : null;
  };
  const done = await again();
  if (done) return done;
  const expected = body.expected_revision;
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) throw new RoundRefusal(400, 'expected_revision_required', 'Say which revision you opened (0 when there is none yet).');
  const round = await openRound(env, s);
  if (from && from.round_id !== round.id) throw new RoundRefusal(409, 'other_round', 'That revision belongs to an earlier round. Its terms are kept there.');
  const latest = await latestOf(env, s.projectId, round.id);
  if ((latest?.revision ?? 0) !== expected) throw moved(latest?.revision ?? 0);
  const [record, prior] = await Promise.all([recordFor(env, s.projectId), latest ? termRows(env, s.projectId, latest.id) : []]);
  const before = latest ? termsOf(latest) : null;
  const terms = from ? termsOf(from) : readTerms(body, before);
  // What is known of an instrument is a fact about today, so a return takes it from the latest revision, not the old one.
  const rows = snapshot(record, body.instruments, prior);
  const line = (r: TermRow) => `${r.instrument_uid} ${r.term} ${r.state} ${r.none} ${r.value}`;
  if (latest && before && JSON.stringify(before) === JSON.stringify(terms) && JSON.stringify(prior.map(line).sort()) === JSON.stringify(rows.map(line).sort())) {
    return { state: 'unchanged' as const, uid: latest.uid, revision: latest.revision };
  }
  const uid = crypto.randomUUID(), parts = before ? changedParts(before, terms) : [];
  const statements = [
    env.DB.prepare(`INSERT INTO raise_round_revisions (uid, project_id, round_id, revision, target_minor, currency, period_start, period_end, close_on,
          price_per_share_micros, pool_top_up_shares, milestones_json, required_evidence_json, returned_from_id, request_key, request_hash, made_by_user_id)
        SELECT ?, r.project_id, r.id, m.n + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM raise_rounds r, (SELECT COALESCE(MAX(revision), 0) AS n FROM raise_round_revisions WHERE round_id = ?) m
         WHERE r.id = ? AND r.project_id = ? AND r.status = 'active' AND m.n = ?`)
      .bind(uid, terms.target_minor, terms.currency, terms.period_start, terms.period_end, terms.close_on, terms.price_per_share_micros, terms.pool_top_up_shares,
        JSON.stringify(terms.milestones), JSON.stringify(terms.required_evidence), from?.id ?? null, key, hash, s.user.id, round.id, round.id, s.projectId, expected),
    audit(env, s, from ? 'round_revision_returned' : 'round_revision_saved', from ? `Saved round r${expected + 1} with the terms of r${from.revision}.` : `Saved round r${expected + 1}.`, uid),
    env.DB.prepare(`INSERT INTO raise_round_term_states (project_id, revision_id, instrument_uid, term, state, none, value)
        SELECT r.project_id, r.id, json_extract(j.value, '$.instrument_uid'), json_extract(j.value, '$.term'), json_extract(j.value, '$.state'), json_extract(j.value, '$.none'), json_extract(j.value, '$.value')
          FROM raise_round_revisions r, json_each(?) j WHERE r.uid = ?`).bind(JSON.stringify(rows), uid),
  ];
  if (latest) {
    // Each gap goes on with the round. When its part changed, or the recorded term it is about did, it gives up its evidence, which was for the old terms, and opens if it was done.
    // `was` is the term as the last revision recorded it, `o` as this one holds it. An open gap that still waits for its term keeps what is attached.
    statements.push(env.DB.prepare(`WITH prior AS (
          SELECT g.*, g.about IN (SELECT value FROM json_each(?))
              OR (o.id IS NOT NULL AND (g.state = 'done' OR was.id IS NOT NULL) AND NOT (was.id IS NOT NULL AND o.state = 'recorded' AND o.value IS was.value)) AS moved,
            n.id AS next_id
          FROM raise_round_gaps g JOIN raise_round_revisions n ON n.uid = ?
          LEFT JOIN raise_round_term_states o ON o.revision_id = n.id AND o.instrument_uid = g.instrument_uid AND o.term = g.term
          LEFT JOIN raise_round_term_states was ON was.revision_id = g.revision_id AND was.instrument_uid = g.instrument_uid AND was.term = g.term AND was.state = 'recorded'
          WHERE g.revision_id = ?)
        INSERT INTO raise_round_gaps (uid, project_id, revision_id, carried_from_id, label, about, holds_up, instrument_uid, term, evidence_ref, assignee_user_id, due_on, state, created_by_user_id, updated_by_user_id)
        SELECT lower(hex(randomblob(16))), project_id, next_id, id, label, about, holds_up, instrument_uid, term, CASE WHEN moved THEN NULL ELSE evidence_ref END,
            assignee_user_id, due_on, CASE WHEN moved AND state = 'done' THEN 'open' ELSE state END, created_by_user_id, ?
          FROM prior ORDER BY id`).bind(JSON.stringify(parts), uid, latest.id, s.user.id));
    // A request to review the old terms does not carry over to new ones.
    statements.push(env.DB.prepare(`INSERT INTO raise_round_revision_events (project_id, revision_id, seq, state, actor_user_id)
        SELECT e.project_id, e.revision_id, e.seq + 1, 'withdrawn', ? FROM raise_round_revision_events e
         WHERE e.revision_id = ? AND e.seq = (SELECT MAX(seq) FROM raise_round_revision_events WHERE revision_id = ?) AND e.state = 'in_review'
           AND EXISTS (SELECT 1 FROM raise_round_revisions n WHERE n.uid = ?)`).bind(s.user.id, latest.id, latest.id, uid));
  }
  let wrote = 0;
  try { wrote = Number((await env.DB.batch(statements))[0].meta.changes); }
  catch (e) { if (!isUnique(e)) throw e; }
  if (wrote) return { state: 'created' as const, uid, revision: expected + 1 };
  // Someone took the number first: the same request sent twice, or another change.
  const twin = await again();
  if (twin) return twin;
  throw moved((await latestOf(env, s.projectId, round.id))?.revision ?? 0);
}

export function saveRevision(env: Env, s: Scope, body: Record<string, unknown>) {
  known(body, [...TERM_FIELDS, 'instruments', 'expected_revision', 'request_key']);
  return append(env, s, body, null);
}
export async function returnTo(env: Env, s: Scope, uid: string, body: Record<string, unknown>) {
  known(body, ['expected_revision', 'request_key']);
  return append(env, s, body, await revisionByUid(env, s.projectId, uid));
}

/** Ask for a review of the latest revision, or withdraw that request. Nobody is told, and nothing here can accept it. */
export async function setReview(env: Env, s: Scope, uid: string, body: Record<string, unknown>) {
  known(body, ['state', 'expected_seq']);
  const to = body.state;
  if (to !== 'in_review' && to !== 'withdrawn') throw new RoundRefusal(400, 'state_invalid', 'A revision can be sent for review, or that request withdrawn. Accepting one is a reviewer’s decision and is not made here.');
  if (typeof body.expected_seq !== 'number' || !Number.isInteger(body.expected_seq) || body.expected_seq < 0) throw new RoundRefusal(400, 'expected_seq_required', 'Read the revision again, then change it.');
  const r = await revisionByUid(env, s.projectId, uid);
  if (r.latest && r.review_state === to) return { state: 'unchanged' as const, uid, review: to, seq: r.review_seq };
  if (!r.latest) throw new RoundRefusal(409, 'revision_superseded', 'A later revision exists. Only the latest one can be sent for review.');
  if (to === 'withdrawn' && r.review_state !== 'in_review') throw new RoundRefusal(409, 'not_in_review', 'This revision is not in review, so there is no request to withdraw.');
  const changed = () => new RoundRefusal(409, 'revision_changed', 'This revision changed since you opened it. Nothing was saved. Read it again.');
  try {
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO raise_round_revision_events (project_id, revision_id, seq, state, actor_user_id)
          SELECT r.project_id, r.id, m.n + 1, ?, ? FROM raise_round_revisions r JOIN raise_rounds d ON d.id = r.round_id AND d.status = 'active',
              (SELECT COALESCE(MAX(seq), 0) AS n FROM raise_round_revision_events WHERE revision_id = ?) m
           WHERE r.id = ? AND r.project_id = ? AND m.n = ? AND r.revision = (SELECT MAX(revision) FROM raise_round_revisions WHERE round_id = r.round_id)`)
        .bind(to, s.user.id, r.id, r.id, s.projectId, body.expected_seq),
      audit(env, s, to === 'in_review' ? 'round_revision_sent_for_review' : 'round_revision_review_withdrawn', to === 'in_review' ? `Sent round r${r.revision} for review.` : `Withdrew the review request for round r${r.revision}.`, uid),
    ]);
    if (!ins.meta.changes) throw changed();
  } catch (e) { if (isUnique(e)) throw changed(); throw e; }
  return { state: 'saved' as const, uid, review: to, seq: body.expected_seq + 1 };
}

// ─────────────────────────────────────────────────────────────── readiness gaps

export const ABOUT = ['target', 'period', 'price', 'pool', 'milestones', 'evidence', 'costs', 'cash', 'instrument', 'other'] as const;
export type GapRow = {
  id: number; uid: string; revision_id: number; label: string; about: string; holds_up: string; instrument_uid: string | null; term: string | null; evidence_ref: string | null;
  assignee_user_id: number | null; due_on: string | null; state: 'open' | 'in_progress' | 'done'; version: number; request_hash: string | null; carried_from_id: number | null; updated_at: string;
};
const GAP = `SELECT id, uid, revision_id, label, about, holds_up, instrument_uid, term, evidence_ref, assignee_user_id, due_on, state, version, request_hash, carried_from_id, updated_at FROM raise_round_gaps WHERE project_id = ?`;
export const gapRows = async (env: Env, projectId: number, revisionId: number) => (await env.DB.prepare(`${GAP} AND revision_id = ? ORDER BY id`).bind(projectId, revisionId).all<GapRow>()).results ?? [];

const REF = /^(data_room_files|legal_documents):([1-9][0-9]{0,14})$/;
/** Whether each reference is still this venture's own document. */
export async function evidenceThere(env: Env, projectId: number, refs: string[]): Promise<Set<string>> {
  const ids = (kind: string) => JSON.stringify(refs.map((r) => REF.exec(r)).filter((m) => m?.[1] === kind).map((m) => Number(m![2])));
  const [files, legal] = refs.length ? await Promise.all([
    env.DB.prepare(`SELECT id FROM data_room_files WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))${await liveFiles(env.DB)}`).bind(projectId, ids('data_room_files')).all<{ id: number }>(),
    env.DB.prepare('SELECT l.id FROM legal_documents l JOIN deals d ON d.id = l.deal_id WHERE d.project_id = ? AND l.id IN (SELECT value FROM json_each(?))').bind(projectId, ids('legal_documents')).all<{ id: number }>(),
  ]) : [{ results: [] }, { results: [] }];
  return new Set([...(files.results ?? []).map((f) => `data_room_files:${f.id}`), ...(legal.results ?? []).map((f) => `legal_documents:${f.id}`)]);
}

type GapFields = Pick<GapRow, 'label' | 'holds_up' | 'evidence_ref' | 'assignee_user_id' | 'due_on' | 'state'>;
async function gapFields(env: Env, s: Scope, body: Record<string, unknown>, was: GapFields): Promise<GapFields> {
  const out = { ...was };
  if (body.label !== undefined) out.label = words(body.label, 'label', 'A gap', 160);
  if (body.holds_up !== undefined) out.holds_up = words(body.holds_up, 'holds_up', 'What it holds up', 200);
  if (body.due_on !== undefined) {
    if (body.due_on !== null && !isDay(body.due_on)) throw invalid('The due date is a date like 2027-01-12.', 'due_on');
    out.due_on = body.due_on as string | null;
  }
  if (body.state !== undefined) {
    if (body.state !== 'open' && body.state !== 'in_progress' && body.state !== 'done') throw invalid('A gap is open, in_progress or done.', 'state');
    out.state = body.state;
  }
  if (body.evidence_ref !== undefined) {
    const ref = body.evidence_ref;
    if (ref !== null && (typeof ref !== 'string' || !REF.test(ref))) throw invalid('Evidence is data_room_files:<id> or legal_documents:<id>.', 'evidence_ref');
    out.evidence_ref = ref as string | null;
  }
  // Checked when it is attached and when the gap is marked done. Assigning or dating a gap whose document has gone still works: it reads as open.
  if (out.evidence_ref && (body.evidence_ref !== undefined || body.state === 'done') && !(await evidenceThere(env, s.projectId, [out.evidence_ref])).has(out.evidence_ref)) {
    throw new RoundRefusal(400, 'unknown_document', 'That document is not one of this venture’s.', { field: 'evidence_ref' });
  }
  if (out.state === 'done' && !out.evidence_ref) throw new RoundRefusal(409, 'evidence_required', 'Attach the evidence first. A gap is never marked done without it.');
  if (body.assignee_user_id !== undefined) {
    const id = body.assignee_user_id;
    if (id !== null) {
      const people = await peopleOn(env, { id: s.projectId, founder_id: s.founderId });
      if (typeof id !== 'number' || !people.some((p) => p.user_id === id)) throw new RoundRefusal(400, 'assignee_cannot_reach', 'Choose one of the founders on this venture. Nobody else can open its round.', { field: 'assignee_user_id' });
    }
    out.assignee_user_id = id as number | null;
  }
  return out;
}
/**
 * A gap that waits for a term is done only once the term is recorded on its revision and on the cap table. An
 * instrument that has converted or was voided is no longer outstanding, so nothing waits for its terms.
 */
async function termRecorded(env: Env, s: Scope, g: Pick<GapRow, 'revision_id' | 'instrument_uid' | 'term'>) {
  const [record, rows] = await Promise.all([recordFor(env, s.projectId), termRows(env, s.projectId, g.revision_id)]);
  const i = outstanding(record).find((x) => x.uid === g.instrument_uid);
  if (!i) return;
  const state = stateNow(i, g.term as TermName, rows.find((r) => r.instrument_uid === g.instrument_uid && r.term === g.term));
  if (state !== 'recorded') throw new RoundRefusal(409, 'term_missing', 'Record the term on the cap table and save a new revision first. Done is never set over a missing term.', { term: g.term });
}
const GAP_FIELDS = ['label', 'holds_up', 'evidence_ref', 'assignee_user_id', 'due_on', 'state'];
const LATEST = 'SELECT 1 FROM raise_round_revisions r JOIN raise_rounds d ON d.id = r.round_id AND d.status = \'active\' WHERE r.id = ? AND r.revision = (SELECT MAX(revision) FROM raise_round_revisions WHERE round_id = r.round_id)';
const superseded = () => new RoundRefusal(409, 'revision_superseded', 'A later revision exists, or its round has ended. This one’s readiness list is kept as it was.');

export async function addGap(env: Env, s: Scope, revisionUid: string, body: Record<string, unknown>) {
  known(body, [...GAP_FIELDS, 'about', 'instrument_uid', 'term', 'request_key']);
  const key = requestKey(body), hash = await hashOf({ ...body, revision: revisionUid });
  const again = async () => {
    const g = await env.DB.prepare(`${GAP} AND request_key = ?`).bind(s.projectId, key).first<GapRow>();
    if (g && g.request_hash !== hash) throw reused();
    return g ? { state: 'repeated' as const, uid: g.uid, version: g.version } : null;
  };
  const done = await again();
  if (done) return done;
  const r = await revisionByUid(env, s.projectId, revisionUid);
  if (!r.latest) throw superseded();
  const about = body.about ?? 'other';
  if (!ABOUT.includes(about as typeof ABOUT[number])) throw invalid('Say which part of the round the gap is about.', 'about');
  const instrument = body.instrument_uid ?? null, term = body.term ?? null;
  if ((about === 'instrument') !== (instrument !== null && term !== null) || (instrument === null) !== (term === null)) throw invalid('A gap about an instrument names the instrument and its term, and no other gap does.', 'instrument_uid');
  if (instrument !== null && !(await termRows(env, s.projectId, r.id)).some((t) => t.instrument_uid === instrument && t.term === term)) throw new RoundRefusal(400, 'unknown_instrument', 'That instrument and term are not on this revision.', { field: 'instrument_uid' });
  const f = await gapFields(env, s, { label: null, holds_up: null, ...body }, { label: '', holds_up: '', evidence_ref: null, assignee_user_id: null, due_on: null, state: 'open' });
  if (f.state === 'done' && term !== null) await termRecorded(env, s, { revision_id: r.id, instrument_uid: String(instrument), term: String(term) });
  const uid = crypto.randomUUID();
  let wrote = 0;
  try {
    const [ins] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO raise_round_gaps (uid, project_id, revision_id, label, about, holds_up, instrument_uid, term, evidence_ref, assignee_user_id, due_on, state, request_key, request_hash, created_by_user_id, updated_by_user_id)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${LATEST}) AND (SELECT COUNT(*) FROM raise_round_gaps WHERE revision_id = ?) < ?`)
        .bind(uid, s.projectId, r.id, f.label, about, f.holds_up, instrument, term, f.evidence_ref, f.assignee_user_id, f.due_on, f.state, key, hash, s.user.id, s.user.id, r.id, r.id, GAPS_MAX),
      audit(env, s, 'round_gap_added', `Added a readiness gap to round r${r.revision}.`, uid),
    ]);
    wrote = Number(ins.meta.changes);
  } catch (e) { if (!isUnique(e)) throw e; }
  if (wrote) return { state: 'created' as const, uid, version: 1 };
  const twin = await again();
  if (twin) return twin;
  if (!(await revisionByUid(env, s.projectId, revisionUid)).latest) throw superseded();
  throw new RoundRefusal(409, 'gap_not_added', `A revision holds up to ${GAPS_MAX} gaps and its round must be active. Nothing was added.`);
}

export async function updateGap(env: Env, s: Scope, uid: string, body: Record<string, unknown>) {
  known(body, [...GAP_FIELDS, 'expected_version']);
  const g = await env.DB.prepare(`${GAP} AND uid = ?`).bind(s.projectId, uid).first<GapRow>();
  if (!g) throw new RoundRefusal(404, 'gap_not_found', 'That gap is not on this venture.');
  if (typeof body.expected_version !== 'number' || !Number.isInteger(body.expected_version)) throw new RoundRefusal(400, 'expected_version_required', 'Read the gap again, then change it.');
  const changed = (now: number) => new RoundRefusal(409, 'gap_changed', 'Someone changed this gap since you opened it. Nothing of yours was saved. Read it, then make your change again.', { current_version: now });
  if (g.version !== body.expected_version) throw changed(g.version);
  const f = await gapFields(env, s, body, g);
  if (body.state === 'done' && g.term !== null) await termRecorded(env, s, g);
  const [upd] = await env.DB.batch([
    env.DB.prepare(`UPDATE raise_round_gaps SET label = ?, holds_up = ?, evidence_ref = ?, assignee_user_id = ?, due_on = ?, state = ?, version = version + 1, updated_by_user_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND project_id = ? AND version = ? AND EXISTS (${LATEST})`)
      .bind(f.label, f.holds_up, f.evidence_ref, f.assignee_user_id, f.due_on, f.state, s.user.id, g.id, s.projectId, g.version, g.revision_id),
    audit(env, s, 'round_gap_changed', 'Changed a readiness gap.', uid),
  ]);
  if (upd.meta.changes) return { state: 'saved' as const, uid, version: g.version + 1 };
  const now = await env.DB.prepare(`${GAP} AND uid = ?`).bind(s.projectId, uid).first<GapRow>();
  if (now && now.version !== g.version) throw changed(now.version);
  throw superseded();
}
