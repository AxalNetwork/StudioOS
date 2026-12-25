/**
 * D10613 part 2 (#10613): decision packets. The only file that reads or writes the `research_packet*` tables.
 *
 * Who sees what:
 *   - the producer (the study's owner): everything, with the draft and their notes (`research_packet_desk`);
 *   - the reviewer: the frozen versions, the decisions, never the desk;
 *   - the recipient: one summary (`renditionOf`), frozen as a private R2 object when a version is taken and read back
 *     only when its SHA-256 still matches the row. It never holds the notes, a return's reason or an earlier version.
 *
 * A decision is written by one INSERT that holds every rule at the moment it runs: the version is the packet's latest,
 * the caller is its live reviewer and still a teammate, the study is not archived, a recipient is recorded for an
 * accept, and no decision stands on that version. Zero rows written means one of them stopped being true.
 */
import type { Env } from '../types';
import { putRecordOrThrow } from './recordStore';
import { eraseRecordObjects } from './recordErasure';

export const ITEM_KINDS = ['evidence', 'assumption', 'question'] as const;
export const DECISION_KINDS = ['accept', 'return', 'decline'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const PACKET_LIMITS = { packets: 50, versions: 200, items: 60, rubric: 12, title: 200, purpose: 500, criterion: 300,
  item_title: 200, body: 2000, source_label: 300, gap: 500, summary: 4000, next_action: 1000, notes: 8000, reason: 2000, minutes: 100_000 } as const;

export type PacketItem = { key: string; kind: (typeof ITEM_KINDS)[number]; title: string | null; body: string | null; source_label: string | null;
  source_date: string | null; gap: string | null; owner_user_id: number | null; due_on: string | null };
export type PacketDraft = { report_version: number | null; summary: string | null; next_action: string | null; work_minutes: number | null; items: PacketItem[] };
export type PacketRow = { id: number; uid: string; project_id: number; title: string; purpose: string; recipient_user_id: number | null; recipient_name: string | null;
  rubric_json: string; revision: number; created_at: string; project_uid: string; owner_user_id: number; owner_name: string | null; status: string;
  reviewer_user_id: number | null; reviewer_name: string | null; reviewer_named_at: string | null };
export type VersionRow = { id: number; uid: string; version: number; report_id: number; report_version: number; title: string; purpose: string; question: string | null;
  recipient_user_id: number | null; recipient_name: string | null; rubric_json: string; rendition_key: string; rendition_sha256: string;
  work_minutes: number | null; frozen_at: string };
export type DecisionRow = { id: number; uid: string; version: number; reviewer_user_id: number; reviewer_name: string | null; kind: DecisionKind; item_key: string | null;
  item_title: string | null; reason: string | null; next_owner_user_id: number | null; next_owner_name: string | null; rubric_met_json: string;
  request_sha256: string; recorded_at: string; reopened_at: string | null; reopened_by: string | null; reopen_reason: string | null };

const rows = async <T>(stmt: D1PreparedStatement) => ((await stmt.all<T>()).results ?? []) as T[];
export const parseList = (json: string): string[] => { try { const v = JSON.parse(json); return Array.isArray(v) ? v : []; } catch { return []; } };
export const EMPTY_DRAFT: PacketDraft = { report_version: null, summary: null, next_action: null, work_minutes: null, items: [] };

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ reads */

export const packetByUid = (env: Env, uid: string) => env.DB.prepare(`SELECT k.id, k.uid, k.project_id, k.title, k.purpose, k.recipient_user_id, ru.name AS recipient_name,
    k.rubric_json, k.revision, k.created_at, p.uid AS project_uid, p.owner_user_id, ou.name AS owner_name, p.status,
    w.reviewer_user_id, wu.name AS reviewer_name, w.named_at AS reviewer_named_at
  FROM research_packets k JOIN research_projects p ON p.id = k.project_id JOIN users ou ON ou.id = p.owner_user_id
  LEFT JOIN users ru ON ru.id = k.recipient_user_id
  LEFT JOIN research_packet_reviewers w ON w.packet_id = k.id AND w.ended_at IS NULL LEFT JOIN users wu ON wu.id = w.reviewer_user_id
 WHERE k.uid = ?`).bind(uid).first<PacketRow>();

export const packetUidsOf = async (env: Env, projectId: number) =>
  (await rows<{ uid: string }>(env.DB.prepare('SELECT uid FROM research_packets WHERE project_id = ? ORDER BY id DESC').bind(projectId))).map((r) => r.uid);

/** The packets that name this person, live reviewer or recipient, and hold at least one frozen version. */
export const packetUidsNaming = async (env: Env, userId: number) =>
  (await rows<{ uid: string }>(env.DB.prepare(`SELECT k.uid FROM research_packets k
     WHERE (k.recipient_user_id = ?1 OR EXISTS (SELECT 1 FROM research_packet_reviewers w WHERE w.packet_id = k.id AND w.reviewer_user_id = ?1 AND w.ended_at IS NULL))
       AND EXISTS (SELECT 1 FROM research_packet_versions v WHERE v.packet_id = k.id) ORDER BY k.id DESC`).bind(userId))).map((r) => r.uid);

/** When this person's last turn as reviewer ended, or null: never named, or named now. */
export async function replacedAt(env: Env, packetId: number, userId: number): Promise<string | null> {
  const r = await env.DB.prepare(`SELECT ended_at FROM research_packet_reviewers WHERE packet_id = ? AND reviewer_user_id = ? ORDER BY id DESC LIMIT 1`)
    .bind(packetId, userId).first<{ ended_at: string | null }>();
  return r?.ended_at ?? null;
}

export const versionsOf = (env: Env, packetId: number) => rows<VersionRow>(env.DB.prepare(`SELECT v.id, v.uid, v.version, v.report_id, r.version AS report_version, v.title,
    v.purpose, v.question, v.recipient_user_id, u.name AS recipient_name, v.rubric_json, v.rendition_key, v.rendition_sha256, v.work_minutes, v.frozen_at
  FROM research_packet_versions v JOIN research_study_reports r ON r.id = v.report_id LEFT JOIN users u ON u.id = v.recipient_user_id
 WHERE v.packet_id = ? ORDER BY v.version DESC`).bind(packetId));

export const itemsOf = (env: Env, versionId: number) => rows<PacketItem & { owner_name: string | null }>(env.DB.prepare(`SELECT i.item_key AS key, i.kind, i.title, i.body,
    i.source_label, i.source_date, i.gap, i.owner_user_id, u.name AS owner_name, i.due_on
  FROM research_packet_items i LEFT JOIN users u ON u.id = i.owner_user_id WHERE i.version_id = ? ORDER BY i.position`).bind(versionId));

export const decisionsOf = (env: Env, packetId: number) => rows<DecisionRow>(env.DB.prepare(`SELECT d.id, d.uid, v.version, d.reviewer_user_id, u.name AS reviewer_name, d.kind,
    d.item_key, COALESCE(i.title, i.body) AS item_title, d.reason, d.next_owner_user_id, n.name AS next_owner_name, d.rubric_met_json, d.request_sha256, d.recorded_at,
    o.reopened_at, ou.name AS reopened_by, o.reason AS reopen_reason
  FROM research_packet_decisions d JOIN research_packet_versions v ON v.id = d.version_id JOIN users u ON u.id = d.reviewer_user_id
  LEFT JOIN research_packet_items i ON i.version_id = d.version_id AND i.item_key = d.item_key LEFT JOIN users n ON n.id = d.next_owner_user_id
  LEFT JOIN research_packet_reopenings o ON o.decision_id = d.id LEFT JOIN users ou ON ou.id = o.reopened_by
 WHERE d.packet_id = ? ORDER BY d.id DESC`).bind(packetId));

/** The producer's own table. Called by the producer's routes only. */
export async function deskOf(env: Env, packetId: number): Promise<{ draft: PacketDraft; notes: string | null }> {
  const r = await env.DB.prepare('SELECT draft_json, notes FROM research_packet_desk WHERE packet_id = ?').bind(packetId).first<{ draft_json: string | null; notes: string | null }>();
  return { draft: r?.draft_json ? { ...EMPTY_DRAFT, ...JSON.parse(r.draft_json) } : EMPTY_DRAFT, notes: r?.notes ?? null };
}

/* ------------------------------------------------------------------ what each reader is shown */

export const decisionDto = (d: DecisionRow) => ({ receipt_uid: d.uid, kind: d.kind, version: Number(d.version), reviewer_name: d.reviewer_name || `User ${d.reviewer_user_id}`,
  item: d.item_key == null ? null : { key: d.item_key, title: d.item_title ?? null }, reason: d.reason ?? null, next_owner_name: d.next_owner_name ?? null,
  rubric_met: parseList(d.rubric_met_json).map(Number), recorded_at: d.recorded_at,
  reopened: d.reopened_at ? { at: d.reopened_at, by: d.reopened_by ?? null, reason: d.reopen_reason ?? null } : null });

/** The decision that stands on a version: the newest one nobody has reopened. */
export const standing = (all: DecisionRow[], version: number) => all.find((d) => Number(d.version) === version && !d.reopened_at) ?? null;

/**
 * Five records that never stand in for each other. Work and the verdict come from the packet's own rows. StudioOS has
 * no store for a buyer's acceptance, a payment or an investment decision on a packet, so each says so.
 */
export function stagesOf(head: VersionRow | undefined, all: DecisionRow[]) {
  const d = head ? standing(all, Number(head.version)) : null;
  const none = { state: 'not_recorded' as const };
  return {
    work: head ? { state: 'done' as const, at: head.frozen_at, version: Number(head.version) } : { state: 'not_yet' as const },
    verdict: d ? { state: d.kind, at: d.recorded_at, version: Number(d.version) } : { state: 'not_yet' as const },
    buyer_acceptance: none, payment: none, investment_decision: none,
  };
}

/** Minutes recorded over every version, and how many versions recorded none. Never a zero for a blank. */
export function workOf(versions: VersionRow[]) {
  const known = versions.filter((v) => v.work_minutes != null);
  return { minutes: known.length ? known.reduce((n, v) => n + Number(v.work_minutes), 0) : null, versions_without: versions.length - known.length };
}

export const versionDto = (v: VersionRow) => ({ version: Number(v.version), frozen_at: v.frozen_at, report_version: Number(v.report_version), title: v.title, purpose: v.purpose,
  question: v.question ?? null, recipient_name: v.recipient_user_id == null ? null : v.recipient_name || `User ${v.recipient_user_id}`, rubric: parseList(v.rubric_json) });

const SHOWN = ['kind', 'title', 'body', 'source_label', 'source_date', 'gap', 'owner_user_id', 'due_on'] as const;
/** Two versions item by item, by key: what stayed, changed (and which fields), left or arrived. `shown` names the fields compared. */
export function compareItems<T extends { key: string }>(before: T[], after: T[], shown: readonly string[] = SHOWN) {
  const was = new Map(before.map((i) => [i.key, i]));
  const is = new Map(after.map((i) => [i.key, i]));
  const at = (i: T, f: string) => (i as Record<string, unknown>)[f] ?? null;
  const fields = (a: T, b: T) => shown.filter((f) => at(a, f) !== at(b, f));
  return {
    before: before.map((i) => { const n = is.get(i.key); return { ...i, change: !n ? 'removed' : fields(i, n).length ? 'changed' : 'unchanged' }; }),
    after: after.map((i) => { const o = was.get(i.key); const changed = o ? fields(o, i) : []; return { ...i, change: !o ? 'added' : changed.length ? 'changed' : 'unchanged', fields: changed }; }),
  };
}

/** What the recipient receives. Every field is named here; nothing from the desk or a decision has a place in it. */
export function renditionOf(p: { title: string; purpose: string; question: string | null }, draft: PacketDraft) {
  const evidence = draft.items.filter((i) => i.kind === 'evidence');
  return { title: p.title, purpose: p.purpose, question: p.question, summary: draft.summary, next_action: draft.next_action,
    entries: evidence.map((i) => ({ title: i.title, source_label: i.source_label, source_date: i.source_date })),
    gaps: evidence.filter((i) => i.gap).map((i) => ({ title: i.title, gap: i.gap })) };
}
export type Rendition = ReturnType<typeof renditionOf>;

/** The frozen summary, or null when the object is missing, changed since it was frozen, or cannot be read. */
export async function readRendition(env: Env, v: VersionRow): Promise<Rendition | null> {
  try {
    const obj = env.FILES ? await env.FILES.get(v.rendition_key) : null;
    const text = obj ? await obj.text() : null;
    return text != null && (await sha256Hex(text)) === v.rendition_sha256 ? JSON.parse(text) as Rendition : null;
  } catch { return null; }
}

/* ------------------------------------------------------------------ writes */

// Every producer write tests the revision it was given, and that the study is still the caller's and not archived, in
// its own SQL. The conditions are written out in each statement: a query's text is one literal (check-sql-prepare).

export async function createPacket(env: Env, a: { uid: string; projectId: number; ownerId: number; title: string; purpose: string; recipient: number | null; reviewer: number; rubric: string[] }) {
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO research_packets (uid, project_id, title, purpose, recipient_user_id, rubric_json, created_by)
      SELECT ?, p.id, ?, ?, ?, ?, ? FROM research_projects p WHERE p.id = ? AND p.owner_user_id = ? AND p.status <> 'archived'
        AND (SELECT COUNT(*) FROM research_packets WHERE project_id = p.id) < ?`)
      .bind(a.uid, a.title, a.purpose, a.recipient, JSON.stringify(a.rubric), a.ownerId, a.projectId, a.ownerId, PACKET_LIMITS.packets),
    env.DB.prepare('INSERT INTO research_packet_reviewers (packet_id, reviewer_user_id, named_by) SELECT id, ?, ? FROM research_packets WHERE uid = ?').bind(a.reviewer, a.ownerId, a.uid),
    env.DB.prepare('INSERT INTO research_packet_desk (packet_id) SELECT id FROM research_packets WHERE uid = ?').bind(a.uid),
  ]);
  return r[0].meta.changes > 0;
}

type Cas = { packetId: number; ownerId: number; revision: number };
/** The compare-and-set every producer write ends with. The writes before it in the batch test the same revision. */
const bump = (env: Env, w: Cas) => env.DB.prepare(`UPDATE research_packets AS k SET revision = k.revision + 1, updated_at = datetime('now')
  WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived')`).bind(w.packetId, w.revision, w.ownerId);

export async function saveDetails(env: Env, w: Cas, purpose: string, recipient: number | null) {
  const r = await env.DB.prepare(`UPDATE research_packets AS k SET purpose = ?, recipient_user_id = ?, revision = k.revision + 1, updated_at = datetime('now')
    WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived')`).bind(purpose, recipient, w.packetId, w.revision, w.ownerId).run();
  return r.meta.changes > 0;
}

export async function saveDesk(env: Env, w: Cas, change: { draft: PacketDraft } | { notes: string | null }) {
  const set = 'draft' in change
    ? env.DB.prepare(`UPDATE research_packet_desk SET draft_json = ?, updated_at = datetime('now') WHERE packet_id = ? AND EXISTS (SELECT 1 FROM research_packets k WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived'))`).bind(JSON.stringify(change.draft), w.packetId, w.packetId, w.revision, w.ownerId)
    : env.DB.prepare(`UPDATE research_packet_desk SET notes = ?, updated_at = datetime('now') WHERE packet_id = ? AND EXISTS (SELECT 1 FROM research_packets k WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived'))`).bind(change.notes, w.packetId, w.packetId, w.revision, w.ownerId);
  const r = await env.DB.batch([set, bump(env, w)]);
  return r[1].meta.changes > 0;
}

export async function replaceReviewer(env: Env, w: Cas, reviewer: number) {
  const r = await env.DB.batch([
    env.DB.prepare(`UPDATE research_packet_reviewers SET ended_at = datetime('now') WHERE packet_id = ? AND ended_at IS NULL AND EXISTS (SELECT 1 FROM research_packets k WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived'))`).bind(w.packetId, w.packetId, w.revision, w.ownerId),
    env.DB.prepare(`INSERT INTO research_packet_reviewers (packet_id, reviewer_user_id, named_by) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM research_packets k WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived'))`)
      .bind(w.packetId, reviewer, w.ownerId, w.packetId, w.revision, w.ownerId),
    bump(env, w),
  ]);
  return r[2].meta.changes > 0;
}

/**
 * Freezes the draft as the next version, unless an accept or a decline stands on the latest one (a return does not hold
 * the next version back). The summary is stored first; it is removed again only when no version row names it.
 */
export async function freezeVersion(env: Env, w: Cas, a: { packet: PacketRow; question: string | null; reportId: number; draft: PacketDraft; uid: string }) {
  const text = JSON.stringify(renditionOf({ title: a.packet.title, purpose: a.packet.purpose, question: a.question }, a.draft));
  const key = `research/${w.ownerId}/packets/${a.packet.uid}/${a.uid}.json`;
  await putRecordOrThrow(env.FILES!, key, text, { httpMetadata: { contentType: 'application/json' } });
  // An error can hide a commit, so the row is looked for before its object goes. A failed look keeps the object.
  const drop = async () => {
    try {
      const kept = await env.DB.prepare('SELECT 1 AS yes FROM research_packet_versions WHERE uid = ?').bind(a.uid).first();
      if (!kept) await eraseRecordObjects(env.FILES!, key, 'unreferenced', { db: env.DB, actor: 'member' });
    } catch (e) { console.warn('[research_packets] rendition clean-up failed', (e as Error)?.message); }
  };
  try {
    const r = await env.DB.batch([
      env.DB.prepare(`INSERT INTO research_packet_versions (uid, packet_id, version, report_id, title, purpose, question, recipient_user_id, rubric_json,
          rendition_key, rendition_sha256, work_minutes, frozen_by)
        SELECT ?, k.id, COALESCE((SELECT MAX(version) FROM research_packet_versions WHERE packet_id = k.id), 0) + 1, r.id, k.title, k.purpose, ?, k.recipient_user_id,
          k.rubric_json, ?, ?, ?, ? FROM research_packets k JOIN research_study_reports r ON r.id = ? AND r.project_id = k.project_id
         WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived')
           AND NOT EXISTS (SELECT 1 FROM research_packet_decisions d JOIN research_packet_versions v ON v.id = d.version_id
             WHERE v.packet_id = k.id AND v.version = (SELECT MAX(version) FROM research_packet_versions WHERE packet_id = k.id) AND d.kind <> 'return'
               AND NOT EXISTS (SELECT 1 FROM research_packet_reopenings o WHERE o.decision_id = d.id))
           AND (SELECT COUNT(*) FROM research_packet_versions WHERE packet_id = k.id) < ?`)
        .bind(a.uid, a.question, key, await sha256Hex(text), a.draft.work_minutes, w.ownerId, a.reportId, w.packetId, w.revision, w.ownerId, PACKET_LIMITS.versions),
      env.DB.prepare(`INSERT INTO research_packet_items (version_id, position, item_key, kind, title, body, source_label, source_date, gap, owner_user_id, due_on)
        SELECT v.id, j.key + 1, json_extract(j.value, '$.key'), json_extract(j.value, '$.kind'), json_extract(j.value, '$.title'), json_extract(j.value, '$.body'),
          json_extract(j.value, '$.source_label'), json_extract(j.value, '$.source_date'), json_extract(j.value, '$.gap'), json_extract(j.value, '$.owner_user_id'),
          json_extract(j.value, '$.due_on') FROM research_packet_versions v, json_each(?) j WHERE v.uid = ?`).bind(JSON.stringify(a.draft.items), a.uid),
      // The next draft starts from this one, with its own time.
      env.DB.prepare(`UPDATE research_packet_desk SET draft_json = ?, updated_at = datetime('now') WHERE packet_id = ? AND EXISTS (SELECT 1 FROM research_packet_versions WHERE uid = ?)`)
        .bind(JSON.stringify({ ...a.draft, work_minutes: null }), w.packetId, a.uid),
      env.DB.prepare(`UPDATE research_packets SET revision = revision + 1, updated_at = datetime('now') WHERE id = ? AND EXISTS (SELECT 1 FROM research_packet_versions WHERE uid = ?)`)
        .bind(w.packetId, a.uid),
    ]);
    if (r[0].meta.changes > 0) return true;
  } catch (e) { await drop(); throw e; }
  await drop();
  return false;
}

export async function reopenDecision(env: Env, w: Cas, decisionId: number, reason: string) {
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO research_packet_reopenings (packet_id, decision_id, reason, reopened_by) SELECT ?, d.id, ?, ? FROM research_packet_decisions d
      WHERE d.id = ? AND d.packet_id = ? AND NOT EXISTS (SELECT 1 FROM research_packet_reopenings o WHERE o.decision_id = d.id) AND EXISTS (SELECT 1 FROM research_packets k WHERE k.id = ? AND k.revision = ? AND EXISTS (SELECT 1 FROM research_projects p WHERE p.id = k.project_id AND p.owner_user_id = ? AND p.status <> 'archived'))`)
      .bind(w.packetId, reason, w.ownerId, decisionId, w.packetId, w.packetId, w.revision, w.ownerId),
    bump(env, w),
  ]);
  return r[0].meta.changes > 0;
}

export type Decision = { version: number; kind: DecisionKind; item_key: string | null; reason: string | null; next_owner_user_id: number | null; rubric_met: number[]; review_minutes: number | null };

export const requestSha = (packetUid: string, d: Decision) =>
  sha256Hex(JSON.stringify([packetUid, d.version, d.kind, d.item_key, d.reason, d.next_owner_user_id, d.rubric_met,
    // Only when written, so a request sent before the field existed keeps its digest.
    ...(d.review_minutes === null ? [] : [d.review_minutes])]));

/** The receipt an earlier send of this request already made, whatever has changed since. */
export const decisionByRequest = (env: Env, reviewerId: number, requestId: string) =>
  env.DB.prepare('SELECT packet_id, uid, request_sha256 FROM research_packet_decisions WHERE reviewer_user_id = ? AND request_id = ?')
    .bind(reviewerId, requestId).first<{ packet_id: number; uid: string; request_sha256: string }>();

export async function recordDecision(env: Env, a: { uid: string; packetId: number; reviewerId: number; ventureId: number; requestId: string; sha: string; decision: Decision }) {
  const d = a.decision;
  const r = await env.DB.prepare(`INSERT INTO research_packet_decisions (uid, packet_id, version_id, reviewer_user_id, kind, item_key, reason, next_owner_user_id, rubric_met_json,
      request_id, request_sha256, review_minutes)
    SELECT ?, k.id, v.id, w.reviewer_user_id, ?, ?, ?, ?, ?, ?, ?, ?
      FROM research_packets k
      JOIN research_projects p ON p.id = k.project_id AND p.status <> 'archived'
      JOIN research_studies s ON s.project_id = p.id AND s.venture_project_id = ?
      JOIN projects g ON g.id = s.venture_project_id AND g.deleted_at IS NULL
      JOIN research_packet_reviewers w ON w.packet_id = k.id AND w.reviewer_user_id = ? AND w.ended_at IS NULL
      JOIN users u ON u.id = w.reviewer_user_id AND u.is_active = 1 AND ((u.founder_id IS NOT NULL AND u.founder_id = g.founder_id)
        OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = g.id AND m.user_id = u.id AND m.status = 'accepted' AND m.role IN ('owner', 'cofounder')))
      JOIN research_packet_versions v ON v.packet_id = k.id AND v.version = ?
     WHERE k.id = ? AND v.version = (SELECT MAX(version) FROM research_packet_versions WHERE packet_id = k.id)
       AND (? <> 'accept' OR v.recipient_user_id IS NOT NULL)
       AND (? IS NULL OR EXISTS (SELECT 1 FROM research_packet_items i WHERE i.version_id = v.id AND i.item_key = ?))
       AND NOT EXISTS (SELECT 1 FROM research_packet_decisions x WHERE x.version_id = v.id
         AND NOT EXISTS (SELECT 1 FROM research_packet_reopenings o WHERE o.decision_id = x.id))`)
    .bind(a.uid, d.kind, d.item_key, d.reason, d.next_owner_user_id, JSON.stringify(d.rubric_met), a.requestId, a.sha, d.review_minutes,
      a.ventureId, a.reviewerId, d.version, a.packetId, d.kind, d.item_key, d.item_key).run();
  return r.meta.changes > 0;
}

/**
 * One row per frozen version and each decision on it, for the accounts whose first version was frozen in
 * [from, to). `services/acceptedWork.ts` counts them (#10615). It names no title, reason or person: ids only.
 */
export type PacketFact = { packet_id: number; account_id: number; account_role: string; version: number; frozen_at: string;
  decision_kind: DecisionKind | null; decided_at: string | null; reopened_at: string | null; review_minutes: number | null };
export const packetFactsBetween = (env: Env, from: string, to: string) => rows<PacketFact>(env.DB.prepare(`WITH firsts AS (
    SELECT p.owner_user_id AS account_id FROM research_packet_versions v
      JOIN research_packets k ON k.id = v.packet_id JOIN research_projects p ON p.id = k.project_id
     GROUP BY p.owner_user_id HAVING datetime(MIN(v.frozen_at)) >= datetime(?1) AND datetime(MIN(v.frozen_at)) < datetime(?2))
  SELECT k.id AS packet_id, p.owner_user_id AS account_id, u.role AS account_role, v.version, v.frozen_at,
         d.kind AS decision_kind, d.recorded_at AS decided_at, o.reopened_at, d.review_minutes
    FROM firsts f JOIN research_projects p ON p.owner_user_id = f.account_id
    JOIN users u ON u.id = f.account_id
    JOIN research_packets k ON k.project_id = p.id
    JOIN research_packet_versions v ON v.packet_id = k.id
    LEFT JOIN research_packet_decisions d ON d.version_id = v.id
    LEFT JOIN research_packet_reopenings o ON o.decision_id = d.id
   WHERE datetime(v.frozen_at) < datetime(?2)
   ORDER BY k.id, v.version, d.id`).bind(from, to));
