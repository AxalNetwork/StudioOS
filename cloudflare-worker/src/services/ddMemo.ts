/**
 * D10650 part 2 (#10650) — the diligence memo's list parts and its versions.
 *
 * `dd_case_memos` is the working memo. When the case goes to committee, `freezeMemo` copies it into a version, every
 * text encrypted again for the version's own row, and nothing here changes a version's text afterwards. A save and a
 * freeze each name the save they read (`save_uid`) and write in one batch, so neither can take half of another's.
 */
import type { Env } from '../types';
import { decryptColumn, encryptColumn } from './columnCipher';

export const MEMO_FIELDS = ['summary', 'verified', 'on_trust', 'conditions'] as const;
export type MemoField = (typeof MEMO_FIELDS)[number];
export const MEMO_ITEMS_MAX = 50;
export const MEMO_ITEM_CHARS = 2000;
/** A hand-off that stopped half way is given up on after this long, and the next one starts again. */
export const HANDOFF_SECONDS = 120;

export type Assumption = { uid: string; text: string | null; material: boolean; unreadable?: true };
export type MissingAnswer = { uid: string; text: string | null; owner_user_id: number | null; owner_name: string | null; unreadable?: true };
type Kind = 'assumption' | 'missing_answer';
type NewItem = { kind: Kind; uid: string; text: string; material: boolean; owner: number | null };
export type MemoRefusal = { ok: false; status: 400 | 409 | 503; code: string; error: string };

const refusal = (status: MemoRefusal['status'], code: string, error: string): MemoRefusal => ({ ok: false, status, code, error });
const newUid = () => crypto.randomUUID().replace(/-/g, '');
const changed = (r: any) => Number(r?.meta?.changes ?? 0);

/** A stored text, or `unreadable` when the row holds one that does not decrypt. The two are never told as one. */
async function readText(env: Env, table: string, column: string, row: string | number, stored: string | null): Promise<{ text: string | null; unreadable: boolean }> {
  if (!stored) return { text: null, unreadable: false };
  const text = await decryptColumn(env, table, column, row, stored).catch(() => null);
  return { text, unreadable: text === null };
}

const ITEMS_SQL = `SELECT i.uid, i.item_uid, i.kind, i.body_enc, i.material, i.owner_user_id, u.name AS owner_name
     FROM dd_memo_items i LEFT JOIN users u ON u.id = i.owner_user_id
    WHERE i.case_id = ? AND COALESCE(i.version_id, 0) = ? ORDER BY i.position, i.id`;

/** The list parts of the working memo (`versionId` 0) or of one version. */
async function readItems(env: Env, caseId: number, versionId: number): Promise<{ assumptions: Assumption[]; missing_answers: MissingAnswer[]; unreadable: boolean }> {
  const rows = await env.DB.prepare(ITEMS_SQL).bind(caseId, versionId).all<any>();
  const assumptions: Assumption[] = [], missing: MissingAnswer[] = [];
  let bad = false;
  for (const r of rows.results || []) {
    const { text, unreadable } = await readText(env, 'dd_memo_items', 'body', String(r.uid), r.body_enc);
    bad ||= unreadable;
    const mark = unreadable ? { unreadable: true as const } : {};
    if (r.kind === 'assumption') assumptions.push({ uid: String(r.item_uid), text, material: Number(r.material) === 1, ...mark });
    else missing.push({ uid: String(r.item_uid), text, owner_user_id: r.owner_user_id == null ? null : Number(r.owner_user_id), owner_name: r.owner_name ?? null, ...mark });
  }
  return { assumptions, missing_answers: missing, unreadable: bad };
}

/** What the working memo adds to its four parts: the list parts, its revision and the versions that went to committee. */
export async function memoExtras(env: Env, caseId: number, row: Record<string, any>, sent: boolean) {
  const { assumptions, missing_answers } = await readItems(env, caseId, 0);
  const versions = await env.DB.prepare(
    `SELECT v.version_no, v.frozen_at, u.name AS frozen_by_name FROM dd_memo_versions v LEFT JOIN users u ON u.id = v.frozen_by
      WHERE v.case_id = ? AND v.sent_at IS NOT NULL ORDER BY v.version_no DESC`,
  ).bind(caseId).all<any>();
  const list = (versions.results || []).map((v: any) => ({ version: Number(v.version_no), frozen_at: String(v.frozen_at), frozen_by_name: v.frozen_by_name ?? null }));
  return {
    memo: { revision: row.save_uid ?? null, assumptions, missing_answers },
    versions: list,
    // `sent` with no version: the case went to committee before versions were kept, or with no memo. The page says Not recorded.
    committee: { sent, version: list[0]?.version ?? null },
  };
}

/** One version that went to committee, or null. */
export async function readVersion(env: Env, caseId: number, versionNo: number) {
  const row = await env.DB.prepare(
    `SELECT v.*, u.name AS frozen_by_name FROM dd_memo_versions v LEFT JOIN users u ON u.id = v.frozen_by
      WHERE v.case_id = ? AND v.version_no = ? AND v.sent_at IS NOT NULL LIMIT 1`,
  ).bind(caseId, versionNo).first<any>();
  if (!row) return null;
  const parts: Record<string, string | null> = {}, unreadable: string[] = [];
  for (const f of MEMO_FIELDS) {
    const got = await readText(env, 'dd_memo_versions', f, String(row.uid), row[`${f}_enc`]);
    parts[f] = got.text;
    if (got.unreadable) unreadable.push(f);
  }
  const { assumptions, missing_answers } = await readItems(env, caseId, Number(row.id));
  return { version: Number(row.version_no), frozen_at: String(row.frozen_at), frozen_by_name: row.frozen_by_name ?? null, ...parts, unreadable, assumptions, missing_answers };
}

/** Who may owe an answer: the lead, who opened the case, and its section reviewers. */
async function answerers(env: Env, cs: Record<string, unknown>): Promise<Set<number>> {
  const rows = await env.DB.prepare('SELECT DISTINCT user_id FROM dd_reviewers WHERE case_id = ?').bind(Number(cs.id)).all<{ user_id: number }>();
  return new Set([cs.lead_user_id, cs.owner_user_id, ...(rows.results || []).map((r) => r.user_id)].filter((v) => v != null).map(Number));
}

/** The lists a save sends, checked. A list left out (an older page sends neither) is `undefined` and stays as it is. */
export async function parseItems(env: Env, cs: Record<string, unknown>, body: any): Promise<{ ok: true; items: Partial<Record<Kind, NewItem[]>> } | MemoRefusal> {
  const items: Partial<Record<Kind, NewItem[]>> = {};
  const now = await env.DB.prepare('SELECT item_uid, kind, owner_user_id FROM dd_memo_items WHERE case_id = ? AND version_id IS NULL').bind(Number(cs.id)).all<any>();
  const known = new Map((now.results || []).map((r: any) => [`${r.kind}:${r.item_uid}`, r.owner_user_id == null ? null : Number(r.owner_user_id)]));
  const seen = new Set<string>();
  let allowed: Set<number> | null = null;
  for (const [key, kind, name] of [['assumptions', 'assumption', 'assumption'], ['missing_answers', 'missing_answer', 'missing answer']] as const) {
    const list = body?.[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return refusal(400, 'memo_list_invalid', `Send the ${name}s as a list.`);
    if (list.length > MEMO_ITEMS_MAX) return refusal(400, 'memo_list_too_long', `A memo holds at most ${MEMO_ITEMS_MAX} ${name}s.`);
    const out: NewItem[] = [];
    for (const raw of list) {
      const text = typeof raw?.text === 'string' ? raw.text.trim() : '';
      if (!text) return refusal(400, 'memo_item_empty', `Write each ${name}, or remove the empty one.`);
      if (text.length > MEMO_ITEM_CHARS) return refusal(400, 'memo_item_too_long', `Each ${name} is at most ${MEMO_ITEM_CHARS} characters.`);
      // An id is kept only when it names an item this memo already has; any other becomes a new item.
      const asked = `${kind}:${raw.uid}`;
      const kept = known.has(asked);
      if (kept && seen.has(asked)) return refusal(400, 'memo_item_twice', `The same ${name} was sent twice.`);
      seen.add(asked);
      let owner: number | null = null;
      if (kind === 'missing_answer') {
        owner = Number.isInteger(raw.owner_user_id) ? raw.owner_user_id : null;
        if (owner == null) return refusal(400, 'memo_owner_required', 'Choose who owes each missing answer.');
        // Someone who has left the case keeps what they already owed until it is given to another person.
        if (!(kept && known.get(asked) === owner)) {
          allowed ??= await answerers(env, cs);
          if (!allowed.has(owner)) return refusal(400, 'memo_owner_not_on_case', 'A missing answer goes to someone on this case.');
        }
      }
      out.push({ kind, uid: kept ? String(raw.uid) : newUid(), text, material: kind === 'assumption' && raw.material === true, owner });
    }
    items[kind] = out;
  }
  return { ok: true, items };
}

/**
 * Saves the working memo as one step: its four parts, and each list that was sent. `readRevision` is the save the
 * author read; when the memo has been saved since, nothing is written.
 */
export async function saveMemo(env: Env, args: {
  caseId: number; memoId: number; userId: number; readRevision: string | null;
  parts: Record<MemoField, string | null>; items: Partial<Record<Kind, NewItem[]>>;
}): Promise<{ ok: true; revision: string } | MemoRefusal> {
  const { caseId, memoId } = args;
  const save = newUid();
  const enc = await Promise.all(MEMO_FIELDS.map((f) => (args.parts[f] ? encryptColumn(env, 'dd_case_memos', f, memoId, args.parts[f]!) : null)));
  const batch = [env.DB.prepare(
    `UPDATE dd_case_memos SET summary_enc = ?, verified_enc = ?, on_trust_enc = ?, conditions_enc = ?, updated_by = ?, updated_at = datetime('now'), save_uid = ?
      WHERE id = ? AND save_uid IS ?`,
  ).bind(...enc, args.userId, save, memoId, args.readRevision)];
  // Every later statement runs only when the first one was ours.
  for (const kind of Object.keys(args.items) as Kind[]) {
    batch.push(env.DB.prepare(
      `DELETE FROM dd_memo_items WHERE case_id = ? AND version_id IS NULL AND kind = ? AND EXISTS (SELECT 1 FROM dd_case_memos WHERE id = ? AND save_uid = ?)`,
    ).bind(caseId, kind, memoId, save));
    for (const [position, it] of args.items[kind]!.entries()) {
      const uid = newUid();
      batch.push(env.DB.prepare(
        `INSERT INTO dd_memo_items (uid, case_id, version_id, item_uid, kind, position, body_enc, material, owner_user_id)
         SELECT ?, ?, NULL, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM dd_case_memos WHERE id = ? AND save_uid = ?)`,
      ).bind(uid, caseId, it.uid, kind, position, await encryptColumn(env, 'dd_memo_items', 'body', uid, it.text), it.material ? 1 : 0, it.owner, memoId, save));
    }
  }
  const [first] = await env.DB.batch(batch);
  if (!changed(first)) return refusal(409, 'memo_changed', 'Someone else saved this memo after you opened it. Reload it, then make your change again.');
  return { ok: true, revision: save };
}

/** A hand-off that stopped before its record was made. A version's items go with it (ON DELETE CASCADE). */
const dropAbandoned = (env: Env, caseId: number) => env.DB.prepare(
  `DELETE FROM dd_memo_versions WHERE case_id = ? AND sent_at IS NULL AND datetime(frozen_at) <= datetime('now', ?)
      AND NOT EXISTS (SELECT 1 FROM ic_decisions d WHERE d.dd_case_id = dd_memo_versions.case_id)`,
).bind(caseId, `-${HANDOFF_SECONDS} seconds`);

const pendingVersion = (env: Env, caseId: number) =>
  env.DB.prepare('SELECT 1 AS x FROM dd_memo_versions WHERE case_id = ? AND sent_at IS NULL').bind(caseId).first();
const alreadySending = () => refusal(409, 'already_sending', 'This case is being sent to IC. Reload it in a moment.');

/** No memo to copy: an older hand-off's version must not be read later as the one this record was made from. */
async function freezeNothing(env: Env, caseId: number): Promise<{ ok: true; uid: null } | MemoRefusal> {
  await dropAbandoned(env, caseId).run();
  return (await pendingVersion(env, caseId)) ? alreadySending() : { ok: true, uid: null };
}

/**
 * Copies the working memo into the next version, before the committee record is made. `uid` is null when there is no
 * memo to copy. A text that cannot be read stops the hand-off: the committee is never given a memo with a silent gap.
 */
export async function freezeMemo(env: Env, caseId: number, userId: number): Promise<{ ok: true; uid: string | null } | MemoRefusal> {
  const memo = await env.DB.prepare('SELECT * FROM dd_case_memos WHERE case_id = ? LIMIT 1').bind(caseId).first<any>();
  if (!memo) return freezeNothing(env, caseId);
  const uid = newUid();
  const enc: Array<string | null> = [];
  for (const f of MEMO_FIELDS) {
    const got = await readText(env, 'dd_case_memos', f, Number(memo.id), memo[`${f}_enc`]);
    if (got.unreadable) return refusal(503, 'memo_unreadable', 'A part of the memo could not be read, so the case was not sent. Try again.');
    enc.push(got.text ? await encryptColumn(env, 'dd_memo_versions', f, uid, got.text) : null);
  }
  const items = await readItems(env, caseId, 0);
  if (items.unreadable) return refusal(503, 'memo_unreadable', 'A part of the memo could not be read, so the case was not sent. Try again.');
  const all = [...items.assumptions.map((a) => ({ ...a, kind: 'assumption', owner: null as number | null, flag: a.material ? 1 : 0 })),
    ...items.missing_answers.map((m) => ({ ...m, kind: 'missing_answer', owner: m.owner_user_id, flag: 0 }))];
  if (enc.every((v) => v === null) && !all.length) return freezeNothing(env, caseId);

  const batch = [
    dropAbandoned(env, caseId),
    env.DB.prepare(
      `INSERT INTO dd_memo_versions (uid, case_id, version_no, memo_save_uid, summary_enc, verified_enc, on_trust_enc, conditions_enc, frozen_by)
       SELECT ?, m.case_id, (SELECT COALESCE(MAX(version_no), 0) + 1 FROM dd_memo_versions WHERE case_id = m.case_id), m.save_uid, ?, ?, ?, ?, ?
         FROM dd_case_memos m WHERE m.id = ? AND m.save_uid IS ?
          AND NOT EXISTS (SELECT 1 FROM dd_memo_versions p WHERE p.case_id = m.case_id AND p.sent_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM ic_decisions d WHERE d.dd_case_id = m.case_id)`,
    ).bind(uid, ...enc, userId, Number(memo.id), memo.save_uid ?? null),
  ];
  for (const [position, it] of all.entries()) {
    const row = newUid();
    batch.push(env.DB.prepare(
      `INSERT INTO dd_memo_items (uid, case_id, version_id, item_uid, kind, position, body_enc, material, owner_user_id)
       SELECT ?, v.case_id, v.id, ?, ?, ?, ?, ?, ? FROM dd_memo_versions v WHERE v.uid = ?`,
    ).bind(row, it.uid, it.kind, position, await encryptColumn(env, 'dd_memo_items', 'body', row, it.text!), it.flag, it.owner, uid));
  }
  const res = await env.DB.batch(batch);
  if (changed(res[1])) return { ok: true, uid };
  // Checked again here because another request may have finished since the caller looked.
  const sent = await env.DB.prepare('SELECT 1 AS x FROM ic_decisions WHERE dd_case_id = ? LIMIT 1').bind(caseId).first();
  if (sent) return refusal(409, 'already_sent', 'This case is already with IC.');
  return (await pendingVersion(env, caseId)) ? alreadySending()
    : refusal(409, 'memo_changed', 'The memo was saved while you were sending the case. Reload it, then send it again.');
}

/** The committee record was refused: the version it was for was never given to anyone. */
export async function dropUnsentVersion(env: Env, uid: string): Promise<void> {
  await env.DB.prepare('DELETE FROM dd_memo_versions WHERE uid = ? AND sent_at IS NULL').bind(uid).run();
}

/**
 * Ties the waiting version to the case's committee record. Safe to run again: a hand-off that stopped after the record
 * was made is finished by the next request to send, or by the next read of the memo. A record made after the hand-off
 * was given up on, by a later hand-off or in IC itself, was not made from this version, so it never takes it.
 */
export async function markVersionSent(env: Env, caseId: number): Promise<number | null> {
  const row = await env.DB.prepare(
    `UPDATE dd_memo_versions SET sent_at = datetime('now'), ic_decision_id = made.id
       FROM (SELECT v.id AS version_id, MIN(d.id) AS id FROM dd_memo_versions v JOIN ic_decisions d ON d.dd_case_id = v.case_id
              WHERE v.case_id = ? AND v.sent_at IS NULL AND datetime(d.created_at) <= datetime(v.frozen_at, ?) GROUP BY v.id) made
      WHERE dd_memo_versions.id = made.version_id AND dd_memo_versions.sent_at IS NULL
      RETURNING version_no`,
  ).bind(caseId, `+${HANDOFF_SECONDS} seconds`).first<{ version_no: number }>();
  return row ? Number(row.version_no) : null;
}
