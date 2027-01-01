/**
 * D10647 part 2 (#10647): the reads of the round review: the round with its revisions, one revision with everything it
 * adds up to, and two scenarios side by side.
 */
import type { Env } from '../../types';
import { readRecord } from '../capTableRecord';
import { peopleOn, type Person } from './access';
import { block, cashOf, commitmentsOf, linesOf, usesOf, type Scope } from './position';
import { instrumentsView, outstanding, snapshot, type RecordRead, type TermRow } from './instruments';
import { differenceOf, sideOf, todayOf, type Ask, type Side } from './ownership';
import { moved, packetOf, readPacket } from './packet';
import { RoundRefusal } from './refusal';
import { activeRound, evidenceThere, gapRows, issuedOf, revisionByUid, revisionsOf, stateOf, termRows, termsOf, type GapRow, type RevisionRow } from './store';
import { changedParts, type Terms } from './terms';

const readable = (r: RevisionRow): Terms | null => { try { return termsOf(r); } catch { return null; } };
const BROKEN = 'This revision’s stored terms could not be read, so none of its figures are shown.';

/** The last request to review a revision, and its answer. */
const reviewOf = (r: RevisionRow) => ({
  state: r.review_state, seq: r.review_seq, at: r.review_at, uid: r.review_uid, reviewer: r.reviewer_user_id === null ? null : { user_id: r.reviewer_user_id, name: r.reviewer_name },
  verdict: r.verdict === null ? null : { verdict: r.verdict, reason: r.verdict_reason, at: r.verdict_at },
});

/** One revision as a history row. */
function summary(r: RevisionRow, before: RevisionRow | undefined) {
  const terms = readable(r), was = before ? readable(before) : null;
  return {
    uid: r.uid, revision: r.revision, state: stateOf(r), latest: !!r.latest, review: reviewOf(r), issued_at: r.issued_at,
    returned_from: r.returned_from, made_by: { user_id: r.made_by_user_id, name: r.made_by_name }, made_at: r.made_at,
    terms, terms_state: terms ? 'ok' as const : 'unreadable' as const, terms_reason: terms ? null : BROKEN,
    // Null when the revision before is not in hand, which is not "nothing changed".
    changed: r.revision === 1 ? [] : terms && was ? changedParts(was, terms) : null,
  };
}

async function gapsOf(env: Env, s: Scope, r: RevisionRow, people: Person[]) {
  const rows = await gapRows(env, s.projectId, r.id);
  const refs = [...new Set(rows.map((g) => g.evidence_ref).filter((x): x is string => !!x))];
  const there = await evidenceThere(env, s.projectId, refs);
  const shape = (g: GapRow) => {
    const gone = g.evidence_ref !== null && !there.has(g.evidence_ref);
    const who = g.assignee_user_id === null ? null : people.find((p) => p.user_id === g.assignee_user_id);
    return {
      uid: g.uid, label: g.label, about: g.about, holds_up: g.holds_up, instrument_uid: g.instrument_uid, term: g.term, due_on: g.due_on, version: g.version, carried: g.carried_from_id !== null, updated_at: g.updated_at,
      evidence: g.evidence_ref === null ? null : { ref: g.evidence_ref, state: gone ? 'gone' as const : 'attached' as const },
      assignee: g.assignee_user_id === null ? null : { user_id: g.assignee_user_id, name: who?.name ?? null, can_reach: !!who },
      // A document that has left the data room is no longer evidence, whatever was marked.
      state: g.state === 'done' && gone ? 'open' as const : g.state,
      reason: g.state === 'done' && gone ? 'Its evidence is no longer in the data room.' : null,
    };
  };
  const items = rows.map(shape);
  const n = (state: string) => items.filter((g) => g.state === state).length;
  return { state: 'ok' as const, items, counts: { total: items.length, open: n('open'), in_progress: n('in_progress'), done: n('done'), unassigned: items.filter((g) => !g.assignee?.can_reach && g.state !== 'done').length } };
}

type Table = { state: 'ok'; record: RecordRead } | { state: 'unreadable'; reason: string };
const table = (env: Env, projectId: number): Promise<Table> => block('The cap table', async () => ({ state: 'ok' as const, record: await readRecord(env, projectId) }));

async function detail(env: Env, s: Scope, r: RevisionRow, before: RevisionRow | undefined, today: string) {
  const terms = readable(r), row = summary(r, before);
  const [cap, rows, people] = await Promise.all([
    table(env, s.projectId), block('The term states', async () => ({ rows: await termRows(env, s.projectId, r.id) })),
    block('The people on this venture', async () => ({ state: 'ok' as const, items: await peopleOn(env, { id: s.projectId, founder_id: s.founderId }) })),
  ]);
  const gaps = 'items' in people ? await block('The readiness list', () => gapsOf(env, s, r, people.items)) : people;
  const broken = { state: 'unreadable' as const, reason: BROKEN };
  const uses = terms ? await block('The Use of funds plan', () => usesOf(env, s, terms)) : broken;
  const lines = await block('The commitments', () => linesOf(env, s));
  const [cash, commitments] = await Promise.all([
    terms ? block('The accounting balances', () => cashOf(env, s, terms, uses, lines, today)) : broken,
    'investors' in lines ? block('The commitments', () => commitmentsOf(env, s, lines)) : lines,
  ]);
  const failed = cap.state === 'unreadable' ? cap : 'reason' in rows ? rows : null;
  const ownershipRead = !terms ? broken : failed ?? ownership((cap as { record: RecordRead }).record, (rows as { rows: TermRow[] }).rows, terms);
  const live = packetOf({ ...row, ownership: ownershipRead, uses, gaps }), sent = r.review_uid ? readPacket(r.packet_json) : null;
  return {
    ...row, people, gaps, uses, cash, commitments, reviewers: reviewersOf(people, r, s),
    // `mine`: this caller is the reviewer it waits for. A withdrawn request has no reviewer on its row. `moved`: the figures are not the ones that were sent; null when that cannot be told.
    review: { ...row.review, mine: !!r.latest && !r.verdict && r.reviewer_user_id === s.user.id, packet: sent, moved: sent && live.ok ? moved(sent, live.packet) : null },
    instruments: failed ?? { state: 'ok' as const, items: instrumentsView(outstanding((cap as { record: RecordRead }).record), (rows as { rows: TermRow[] }).rows) },
    ownership: ownershipRead,
  };
}
function ownership(record: RecordRead, rows: TermRow[], terms: Terms) {
  return { state: 'ok' as const, currency: record.currency.code, before: todayOf(record), after: sideOf(record, rows, { kind: 'revision', terms }) };
}

/**
 * Who can review a revision (Q2, option A): somebody who can open the round and is neither the person who made it nor
 * the one who sends it, who is always the owner.
 */
type People = { state: 'ok'; items: Person[] } | { state: 'unreadable'; reason: string };
function reviewersOf(people: People, r: RevisionRow, s: Scope) {
  if (people.state === 'unreadable') return people;
  const items = people.items.filter((p) => p.user_id !== r.made_by_user_id && !(s.owner && p.user_id === s.user.id));
  return { state: 'ok' as const, items, reason: items.length ? null : `Nobody else can open this round, so nobody can review r${r.revision}. A revision is never reviewed by the person who made it. Add a co-founder to the venture first.` };
}

const NOT_SENT = 'It is a record in StudioOS: nobody is sent it, and no investor page shows it.';
/** The investor view: the last accepted revision the owner issued, with the figures its reviewer accepted. */
async function issuedView(env: Env, projectId: number, roundId: number) {
  const r = await issuedOf(env, projectId, roundId);
  if (!r) return { state: 'none' as const, reason: 'No revision is the investor view yet. Nothing on this page is shown to an investor.' };
  const packet = readPacket(r.packet_json);
  return {
    state: 'issued' as const, uid: r.uid, revision: r.revision, issued_at: r.issued_at, issued_by: { user_id: Number(r.issued_by_user_id), name: r.issued_by_name },
    review: reviewOf(r), packet, packet_reason: packet ? null : 'The figures its reviewer accepted could not be read.', reason: `r${r.revision} is the investor view. ${NOT_SENT}`,
  };
}

/** The cap table's saved scenarios a round can be compared with, newest first. */
const SCENARIOS_LISTED = 50;
async function scenariosOf(env: Env, projectId: number) {
  const rows = (await env.DB.prepare('SELECT uid, name FROM cap_table_scenarios WHERE project_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?').bind(projectId, SCENARIOS_LISTED + 1).all<{ uid: string; name: string | null }>()).results ?? [];
  return { state: 'ok' as const, items: rows.slice(0, SCENARIOS_LISTED), more: rows.length > SCENARIOS_LISTED };
}

export async function overview(env: Env, s: Scope, today: string) {
  const round = await activeRound(env, s.projectId);
  if (!round) return { today, round: null, round_reason: 'No active round is recorded.', revisions: [], revisions_not_listed: 0, scenarios: { state: 'ok' as const, items: [], more: false }, latest: null, issued: { state: 'none' as const, reason: 'No round is recorded, so no revision is the investor view.' } };
  const { list, not_listed } = await revisionsOf(env, s.projectId, round.id);
  return {
    today, round: { uid: round.uid, name: round.name, close_date: round.close_date }, round_reason: null, issued: await block('The investor view', () => issuedView(env, s.projectId, round.id)),
    revisions: list.map((r, i) => summary(r, list[i + 1])), revisions_not_listed: not_listed,
    scenarios: await block('The saved scenarios', () => scenariosOf(env, s.projectId)),
    latest: list[0] ? await detail(env, s, list[0], list[1], today) : null,
  };
}

export async function revisionRead(env: Env, s: Scope, uid: string, today: string) {
  const r = await revisionByUid(env, s.projectId, uid);
  const { list } = await revisionsOf(env, s.projectId, r.round_id);
  return { today, ...(await detail(env, s, r, list.find((x) => x.revision === r.revision - 1), today)) };
}

const parse = (raw: string | null) => { try { const v = JSON.parse(raw ?? ''); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };

/**
 * `revision:<uid>` is one of this round's revisions; `scenario:<uid>` a cap-table scenario saved for this venture;
 * `return:<uid>` what going back to that revision would save: its terms, with what is known of each instrument today.
 */
async function sideRead(env: Env, s: Scope, ref: string | undefined, record: RecordRead, latest: RevisionRow | undefined) {
  const m = /^(revision|scenario|return):([A-Za-z0-9-]{1,64})$/.exec(ref ?? '');
  if (!m) throw new RoundRefusal(400, 'side_invalid', 'Choose two of this venture’s revisions or saved scenarios to compare.');
  if (m[1] === 'revision') {
    const r = await revisionByUid(env, s.projectId, m[2]), terms = readable(r);
    const side: Side = terms ? sideOf(record, await termRows(env, s.projectId, r.id), { kind: 'revision', terms }) : { state: 'not_definitive', reason: BROKEN, missing: [], figures: null };
    return { ref, name: `r${r.revision}`, ...side };
  }
  if (m[1] === 'return') {
    const r = await revisionByUid(env, s.projectId, m[2]), terms = readable(r), now = latest ? readable(latest) : null;
    if (!latest || r.round_id !== latest.round_id) throw new RoundRefusal(409, 'other_round', 'That revision belongs to an earlier round. Its terms are kept there.');
    const side: Side = terms ? sideOf(record, snapshot(record, undefined, await termRows(env, s.projectId, latest.id)), { kind: 'revision', terms }) : { state: 'not_definitive', reason: BROKEN, missing: [], figures: null };
    return { ref, name: `r${latest.revision + 1}`, changed: terms && now ? changedParts(now, terms) : null, ...side };
  }
  const row = await env.DB.prepare('SELECT uid, name, inputs_json FROM cap_table_scenarios WHERE uid = ? AND project_id = ?').bind(m[2], s.projectId).first<{ uid: string; name: string | null; inputs_json: string | null }>();
  if (!row) throw new RoundRefusal(404, 'scenario_not_found', 'That scenario is not saved for this venture.');
  // A scenario says nothing of how sure each term is, so the round's latest revision does. With none yet, no term has been looked at.
  const terms = latest ? readable(latest) : null;
  const ask: Ask = { kind: 'scenario', inputs: parse(row.inputs_json), close_on: terms?.close_on ?? null };
  const rows = latest ? await termRows(env, s.projectId, latest.id) : [], side = sideOf(record, rows, ask), f = side.figures;
  // A revision adds its pool top-up after the new money. A scenario's may be paid before it, by the holders there now, so
  // the same price and top-up can read differently once saved. This is that reading, before anybody saves it.
  const saved = f && terms && terms.currency === record.currency.code
    ? sideOf(record, rows, { kind: 'revision', terms: { ...terms, price_per_share_micros: f.price_per_share_micros, pool_top_up_shares: f.pool_top_up_shares, target_minor: f.new_money_minor } }) : null;
  return { ref, name: row.name, ...side, as_revision: saved && { ...saved, same: JSON.stringify(saved.figures) === JSON.stringify(f) } };
}

export async function compareRead(env: Env, s: Scope, a: string | undefined, b: string | undefined) {
  const cap = await table(env, s.projectId);
  if (cap.state === 'unreadable') throw new RoundRefusal(503, 'cap_table_unreadable', 'The cap table could not be read, so nothing is compared. This is not a claim that nobody owns shares. Try again.');
  const round = await activeRound(env, s.projectId);
  const latest = round ? (await revisionsOf(env, s.projectId, round.id)).list[0] : undefined;
  const [x, y] = await Promise.all([sideRead(env, s, a, cap.record, latest), sideRead(env, s, b, cap.record, latest)]);
  const difference = differenceOf(x, y);
  return {
    currency: cap.record.currency.code, today: todayOf(cap.record), a: x, b: y, difference,
    difference_reason: difference ? null : 'One side is not definitive, so there is no difference to show.',
  };
}
