/**
 * D9406 (#9406, child of #5026): HQ's CSV exports of Axal VC package decisions and package versions,
 * after the Program Grants export (D1126). Read only: the routes write one audit row each, and this
 * module writes nothing.
 *
 *   · `offerDecisionsCsv`: one row per `licence_package_events` row on a licence's offers, oldest first.
 *     The fee is the accepted fee on an acceptance (its receipt) and the offer's recommended fee
 *     otherwise, with `fee_kind` saying which.
 *   · `packageVersionsCsv`: one row per version and included program (`program_packages` ×
 *     `program_package_items`), oldest version first. Who published or retired a version, when and why
 *     come from the audit rows the publish and retire routes write (`licence_package_published`,
 *     `licence_package_retired`, and a publish's `retired_version`); a version nobody published or
 *     retired through them has those cells empty, never a guess.
 *
 * Every value goes through `toSafeCsv` (`services/csv.ts`): quoted where it must be, and a cell a
 * spreadsheet would run as a formula (a leading `=`, `+`, `-`, `@`) is prefixed with an apostrophe.
 * Money is integer cents with its currency; nothing is summed or converted, and a missing fee is empty.
 */
import type { Env } from '../types';
import { toSafeCsv } from './csv';

export const OFFER_DECISIONS_HEADER = [
  'offer_uid', 'package_key', 'package_version', 'action', 'from_state', 'to_state', 'revision',
  'fee_kind', 'annual_fee_cents', 'currency', 'reason', 'actor_user_id', 'created_at',
] as const;

export const PACKAGE_VERSIONS_HEADER = [
  'package_key', 'version', 'status', 'effective_from', 'effective_to', 'base_annual_fee_cents', 'currency',
  'program_key', 'included_by_default', 'created_by', 'created_at',
  'published_by', 'published_at', 'publish_reason', 'retired_by', 'retired_at', 'retire_reason',
] as const;

type Row = Record<string, any>;
const json = (v: unknown): Row => { try { const o = JSON.parse(String(v ?? '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
const cents = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
const whole = (v: unknown): number | null => (Number.isSafeInteger(Number(v)) && v !== null && v !== '' ? Number(v) : null);

/** The states an event moved the offer between. `created` starts a draft; every other action is the state it set. */
export function eventStates(action: string, detail: Row): { from: string | null; to: string | null } {
  if (action === 'created') return { from: null, to: 'draft' };
  if (action === 'accepted') return { from: 'offered', to: 'accepted' };
  return { from: typeof detail.from_state === 'string' ? detail.from_state : null, to: action };
}

export async function offerDecisionsCsv(env: Env, licenceUid: string): Promise<{ body: string; rows: number }> {
  const events = (await env.DB.prepare(
    `SELECT e.offer_uid, e.action, e.reason, e.actor_user_id, e.created_at, e.detail_json,
            o.package_key, o.package_version, o.currency, o.recommended_annual_fee_cents
       FROM licence_package_events e
       JOIN licence_package_offers o ON o.uid = e.offer_uid
      WHERE o.licence_uid = ? AND e.licence_uid = ?
      ORDER BY e.id`,
  ).bind(licenceUid, licenceUid).all<Row>()).results || [];
  const rows = events.map((e) => {
    const detail = json(e.detail_json);
    const { from, to } = eventStates(String(e.action), detail);
    const accepted = e.action === 'accepted';
    const fee = accepted ? cents(detail.accepted_annual_fee_cents) : cents(e.recommended_annual_fee_cents);
    return [
      e.offer_uid, e.package_key, e.package_version, e.action, from, to,
      e.action === 'created' ? 0 : whole(detail.revision),
      fee == null ? null : accepted ? 'accepted' : 'recommended', fee,
      (accepted && typeof detail.currency === 'string' ? detail.currency : e.currency) ?? null,
      e.reason, e.actor_user_id, e.created_at,
    ];
  });
  return { body: toSafeCsv(OFFER_DECISIONS_HEADER, rows), rows: rows.length };
}

/** `null` when no version of the key exists. */
export async function packageVersionsCsv(env: Env, packageKey: string): Promise<{ body: string; rows: number } | null> {
  const versions = (await env.DB.prepare(
    `SELECT uid, package_key, version, status, effective_from, effective_to, base_annual_fee_cents, currency, created_by, created_at
       FROM program_packages WHERE package_key = ? ORDER BY version`,
  ).bind(packageKey).all<Row>()).results || [];
  if (!versions.length) return null;
  const items = (await env.DB.prepare(
    `SELECT i.package_uid, i.program_key, i.included_by_default
       FROM program_package_items i JOIN program_packages p ON p.uid = i.package_uid
      WHERE p.package_key = ? ORDER BY i.package_uid, i.position, i.program_key`,
  ).bind(packageKey).all<Row>()).results || [];
  // The audit rows the publish and retire routes write. `json_extract` keeps the read to this key's rows.
  const audit = (await env.DB.prepare(
    `SELECT action, user_id, created_at, details FROM activity_logs
      WHERE action IN ('licence_package_published', 'licence_package_retired')
        AND json_valid(details) AND json_extract(details, '$.package_key') = ?
      ORDER BY id`,
  ).bind(packageKey).all<Row>()).results || [];
  const published = new Map<number, Row>(), retired = new Map<number, Row>();
  for (const a of audit) {
    const d = json(a.details);
    const who = { by: a.user_id ?? null, at: a.created_at ?? null, reason: typeof d.reason === 'string' ? d.reason : null };
    if (a.action === 'licence_package_published') {
      if (whole(d.version) != null) published.set(Number(d.version), who);
      // Publishing retires the key's previous active version, with the same actor, time and reason.
      if (whole(d.retired_version) != null) retired.set(Number(d.retired_version), who);
    } else if (whole(d.version) != null) retired.set(Number(d.version), who);
  }
  const rows: unknown[][] = [];
  for (const v of versions) {
    const p = published.get(Number(v.version)), r = retired.get(Number(v.version));
    const lead = [v.package_key, v.version, v.status, v.effective_from, v.effective_to, cents(v.base_annual_fee_cents), v.currency];
    const tail = [v.created_by, v.created_at, p?.by ?? null, p?.at ?? null, p?.reason ?? null, r?.by ?? null, r?.at ?? null, r?.reason ?? null];
    const mine = items.filter((i) => i.package_uid === v.uid);
    if (!mine.length) { rows.push([...lead, null, null, ...tail]); continue; }
    for (const i of mine) rows.push([...lead, i.program_key, Number(i.included_by_default) === 1 ? 'yes' : 'no', ...tail]);
  }
  return { body: toSafeCsv(PACKAGE_VERSIONS_HEADER, rows), rows: rows.length };
}
