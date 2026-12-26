/**
 * D10642 part 2 (#10642): a Grow campaign's claims, the evidence behind each, the wording each placement carries, one
 * claim's withdrawal, and the public copies a person still has to correct by hand. Nothing publishes, sends or approves.
 *
 * EVIDENCE. A claim points at a Library document of the person who attached it. Whether that document can still be read,
 * and whether it still holds the version attached, is asked of `citedPassages.ts` on every read, for that person and not
 * for the reader. No state is stored, and neither the passage nor the file is ever served here.
 *
 * STATES. A placement's state follows from its claim, so withdrawing one claim suspends its placements and can reach no
 * other claim's. `draft` is the most a placement can be: approval has no record yet, and no answer here says approved.
 */
import type { Env, User } from '../types';
import { citedSources, sourceVersion, withheldReason, type CitedSources, type SourceVersion, type WithheldReason } from './citedPassages';
import { calendarDay } from './growKpis';
import { Refused } from './growWriters';
import { canAccessProject } from './projectAccess';
import { sha256Hex } from './subscriptionBooklet';

export const CLAIM_CHANNELS = ['homepage', 'landing_page', 'email', 'linkedin', 'other_social'] as const;
export const EVIDENCE_CLASSES = ['measured', 'customer_quote_consented', 'third_party_report', 'synthetic_demonstration'] as const;
export const SYNTHETIC = 'synthetic_demonstration';
export const SYNTHETIC_LABEL = 'Synthetic demonstration · not a customer';
/** Worst first. `draft` says only that nothing stops the placement: approval is not built. */
export const PLACEMENT_STATES = ['suspended', 'evidence_missing', 'evidence_unavailable', 'evidence_unreadable', 'lapsed', 'draft'] as const;
export type PlacementState = typeof PLACEMENT_STATES[number];

type Body = Record<string, unknown>;
export type Venture = { id: number; founder_id: number | null };
type Campaign = { id: number; uid: string; name: string; status: string; archived_at: string | null; created_by: number | null };
type Claim = {
  id: number; uid: string; label: string; created_at: string; created_by_name: string | null; campaign_id: number;
  withdrawn_at: string | null; withdraw_reason: string | null; withdrawn_by_name: string | null;
};
type Wording = { revision_no: number; wording: string; wording_sha256: string; created_at: string; created_by_name: string | null };
type ClaimRevision = Wording & {
  claim_id: number; channels_json: string | null; audience: string | null; caveat: string | null; call_to_action: string | null; next_action: string | null;
};
type Evidence = {
  id: number; uid: string; claim_id: number; evidence_class: typeof EVIDENCE_CLASSES[number]; document_uid: string | null; document_version: number | null;
  valid_until: string | null; attached_by: number; attached_by_name: string | null; created_at: string;
};
type Placement = { id: number; uid: string; claim_id: number; channel: string; label: string; created_at: string };
type PlacementRevision = Wording & { placement_id: number; claim_revision_no: number; subject: string | null };
type Correction = { uid: string; claim_id: number; place: string; correction: string; created_at: string; done_at: string | null; done_by_name: string | null };

const newUid = () => crypto.randomUUID().replace(/-/g, '');
const missing = (what: string): never => { throw new Refused(404, `No such ${what}.`); };
const today = () => new Date().toISOString().slice(0, 10);

function text(b: Body, field: string, max: number): string {
  const v = b[field];
  if (typeof v !== 'string' || !v.trim() || [...v.trim()].length > max) throw new Refused(400, `${field} must have 1 to ${max} characters`, field);
  return v.trim();
}
/** Absent, null and blank all mean nobody recorded it. */
function optional(b: Body, field: string, max: number): string | null {
  const v = b[field];
  return v == null || (typeof v === 'string' && !v.trim()) ? null : text(b, field, max);
}
function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new Refused(400, `${field} must be one of ${allowed.join(', ')}`, field);
  return v as T;
}
function channels(b: Body): string | null {
  if (b.channels == null) return null;
  if (!Array.isArray(b.channels) || !b.channels.length) throw new Refused(400, 'channels must list at least one channel, or be null', 'channels');
  const chosen = new Set(b.channels.map((v) => oneOf(v, 'channels', CLAIM_CHANNELS)));
  return JSON.stringify(CLAIM_CHANNELS.filter((c) => chosen.has(c)));
}
function base(b: Body, field = 'base_revision', is = 'the revision you edited'): number {
  const v = b[field];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Refused(400, `${field} must be ${is}`, field);
  return v;
}

async function rows<T>(env: Env, sql: string, ...args: unknown[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...args).all<T>()).results || [];
}
async function campaignOf(env: Env, pid: number, uid: string): Promise<Campaign> {
  const row = await env.DB.prepare('SELECT id, uid, name, status, archived_at, created_by FROM grow_campaigns WHERE uid = ? AND project_id = ?').bind(uid, pid).first<Campaign>();
  return row ?? missing('campaign');
}
async function claimOf(env: Env, pid: number, uid: string): Promise<{ claim: Claim; campaign: Campaign }> {
  const found = await env.DB.prepare(
    `SELECT c.uid FROM grow_campaign_claims l JOIN grow_campaigns c ON c.id = l.campaign_id WHERE l.uid = ? AND c.project_id = ?`,
  ).bind(uid, pid).first<{ uid: string }>();
  if (!found) return missing('claim');
  const campaign = await campaignOf(env, pid, found.uid);
  return { campaign, claim: (await claimRows(env, campaign.id)).find((c) => c.uid === uid) ?? missing('claim') };
}
const claimRows = (env: Env, campaignId: number) => rows<Claim>(env,
  `SELECT l.id, l.uid, l.label, l.created_at, l.campaign_id, l.withdrawn_at, l.withdraw_reason, a.name AS created_by_name, w.name AS withdrawn_by_name
     FROM grow_campaign_claims l LEFT JOIN users a ON a.id = l.created_by LEFT JOIN users w ON w.id = l.withdrawn_by
    WHERE l.campaign_id = ? ORDER BY l.id`, campaignId);

/** New words and new evidence stop with the campaign. A withdrawal and a correction never do: the copy may still be public. */
function open(c: Campaign) {
  if (c.archived_at) throw new Refused(409, 'Archived campaigns cannot be changed');
  if (c.status === 'ended') throw new Refused(409, 'Ended campaigns cannot be changed');
}
function live(claim: Claim, campaign: Campaign) {
  open(campaign);
  if (claim.withdrawn_at) throw new Refused(409, 'This claim was withdrawn');
}
/** Held inside each write, so a withdrawal, an archive or an end between the read and the write is not lost. */
const LIVE = `EXISTS (SELECT 1 FROM grow_campaign_claims l JOIN grow_campaigns c ON c.id = l.campaign_id
  WHERE l.id = ? AND l.withdrawn_at IS NULL AND c.archived_at IS NULL AND c.status != 'ended')`;
const moved = (): never => { throw new Refused(409, 'This changed while you were editing; read it again'); };

/** In the same batch, and only if the statement before it changed something. Never the wording or the reason. */
const audit = (env: Env, pid: number, user: User, uid: string, action: string) => env.DB.prepare(
  "INSERT INTO activity_logs (project_id, user_id, entity_type, entity_id, action, details, actor) SELECT ?, ?, 'grow.distribution', ?, ?, 'Campaign claim changed', ? WHERE changes() > 0",
).bind(pid, user.id, uid, action, `user:${user.id}`);

/**
 * D10642, open question drawn as option A: the campaign owner withdraws, and no reviewer is recorded yet. A campaign with
 * no owner, or whose owner can no longer change the venture, falls to the venture's own founder.
 */
export async function mayWithdraw(env: Env, user: User, venture: Venture, campaign: Pick<Campaign, 'created_by'>): Promise<boolean> {
  if (campaign.created_by === user.id) return true;
  if (!user.founder_id || user.founder_id !== venture.founder_id) return false;
  if (campaign.created_by == null) return true;
  const owner = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(campaign.created_by).first<User>();
  return !owner || !(await canAccessProject(env, owner, venture, { write: true }));
}

type EvidenceView = {
  uid: string; class: Evidence['evidence_class']; synthetic: boolean; title: string | null; title_reason: string | null;
  version: number | null; version_reason: string | null; valid_until: string | null; valid_until_reason: string | null; lapsed: boolean;
  attached_by: string | null; attached_at: string; document_uid: string | null;
  /** Why the document cannot be relied on now, or null while it can be read. */
  unavailable: WithheldReason | null; source: SourceVersion | null; consent_reason: string | null;
};

/**
 * One state per link. `sources` was read for the attacher: null means it could not be read at all. A document with no
 * entry is gone, whoever uploaded it. `withheldReason` keeps an answer's own-upload passage in that case, because it was
 * copied into the answer; a claim has no copy, so here nothing backs it.
 */
export function evidenceView(e: Evidence, reader: number, sources: CitedSources | null, titles: Map<string, string> | null, day: string): EvidenceView {
  const cited = { document_uid: e.document_uid, version: e.document_version };
  const gone = e.document_uid !== null && sources !== null && !sources.has(e.document_uid);
  const unavailable = e.document_uid === null ? null : gone ? 'removed_from_library' : withheldReason(cited, sources);
  const held = e.document_uid === null ? null : titles?.get(e.document_uid) ?? null;
  // A room file's name must not outlive the access behind it for the rest of the venture.
  const hidden = held !== null && unavailable !== null && e.attached_by !== reader;
  const title = hidden ? null : held;
  return {
    uid: e.uid, class: e.evidence_class, synthetic: e.evidence_class === SYNTHETIC,
    title, title_reason: title !== null ? null : hidden ? 'Not shown: this document cannot be read now.' : e.document_uid === null ? 'Not recorded: no document is attached.' : titles ? 'Not recorded: the document is no longer in the Library.' : 'Unreadable: the document could not be read.',
    version: e.document_version, version_reason: e.document_version === null ? 'Not recorded: the document had no recorded version when it was attached.' : null,
    valid_until: e.valid_until, valid_until_reason: e.valid_until === null ? 'Not recorded: no end date was given.' : null,
    lapsed: e.valid_until !== null && e.valid_until < day,
    attached_by: e.attached_by_name, attached_at: e.created_at,
    // Only the person whose document it is can open it.
    document_uid: e.attached_by === reader ? e.document_uid : null,
    unavailable, source: unavailable ? null : sourceVersion(cited, sources),
    consent_reason: e.evidence_class === 'customer_quote_consented' ? 'Not recorded: StudioOS does not hold the consent itself yet.' : null,
  };
}

export function placementState(withdrawn: boolean, evidence: EvidenceView | null): PlacementState {
  if (withdrawn) return 'suspended';
  if (!evidence) return 'evidence_missing';
  if (evidence.unavailable === 'unreadable') return 'evidence_unreadable';
  if (evidence.unavailable) return 'evidence_unavailable';
  return evidence.lapsed ? 'lapsed' : 'draft';
}

/** What the Library holds now, for each person who attached something. */
async function evidenceNow(env: Env, links: Evidence[]) {
  const people = [...new Set(links.map((e) => e.attached_by))];
  return new Map(await Promise.all(people.map(async (id) => {
    const mine = links.filter((e) => e.attached_by === id && e.document_uid);
    const sources = await citedSources(env, id, mine);
    let titles: Map<string, string> | null = null;
    try {
      titles = new Map((await rows<{ uid: string; title: string }>(env, 'SELECT uid, title FROM research_documents WHERE owner_user_id = ? AND uid IN (SELECT value FROM json_each(?))',
        id, JSON.stringify(mine.map((e) => e.document_uid)))).map((r) => [r.uid, r.title]));
    } catch (e) { console.error('[growClaims] titles unreadable', (e as Error)?.message); }
    return [id, { sources, titles }] as const;
  })));
}

const groups = <T, K extends keyof T>(list: T[], key: K) => {
  const out = new Map<T[K], T[]>();
  for (const item of list) out.set(item[key], [...(out.get(item[key]) ?? []), item]);
  return out;
};
const wordingOf = (r: Wording) => ({ revision: r.revision_no, wording: r.wording, wording_sha256: r.wording_sha256, saved_at: r.created_at, saved_by: r.created_by_name });

/** Every claim of one campaign. An archived campaign still reads: its copy may still be public. */
export async function campaignClaims(env: Env, venture: Venture, user: User, campaignUid: string, canEdit: boolean) {
  const campaign = await campaignOf(env, venture.id, campaignUid);
  const of = 'IN (SELECT id FROM grow_campaign_claims WHERE campaign_id = ?)';
  const [claims, revisions, evidence, placements, placementRevisions, corrections] = await Promise.all([
    claimRows(env, campaign.id),
    rows<ClaimRevision>(env, `SELECT r.*, u.name AS created_by_name FROM grow_campaign_claim_revisions r LEFT JOIN users u ON u.id = r.created_by WHERE r.claim_id ${of} ORDER BY r.claim_id, r.revision_no DESC`, campaign.id),
    rows<Evidence>(env, `SELECT e.*, u.name AS attached_by_name FROM grow_campaign_claim_evidence e LEFT JOIN users u ON u.id = e.attached_by WHERE e.claim_id ${of} ORDER BY e.claim_id, e.id DESC`, campaign.id),
    rows<Placement>(env, `SELECT id, uid, claim_id, channel, label, created_at FROM grow_campaign_claim_placements WHERE claim_id ${of} ORDER BY id`, campaign.id),
    rows<PlacementRevision>(env, `SELECT r.*, u.name AS created_by_name FROM grow_campaign_placement_revisions r JOIN grow_campaign_claim_placements p ON p.id = r.placement_id LEFT JOIN users u ON u.id = r.created_by WHERE p.claim_id ${of} ORDER BY r.placement_id, r.revision_no DESC`, campaign.id),
    rows<Correction>(env, `SELECT k.uid, k.claim_id, k.place, k.correction, k.created_at, k.done_at, u.name AS done_by_name FROM grow_campaign_claim_corrections k LEFT JOIN users u ON u.id = k.done_by WHERE k.claim_id ${of} ORDER BY k.id`, campaign.id),
  ]);
  const now = await evidenceNow(env, evidence);
  const day = today();
  const by = { revisions: groups(revisions, 'claim_id'), evidence: groups(evidence, 'claim_id'), placements: groups(placements, 'claim_id'), words: groups(placementRevisions, 'placement_id'), corrections: groups(corrections, 'claim_id') };
  const editable = canEdit && !campaign.archived_at && campaign.status !== 'ended';
  return {
    campaign: { uid: campaign.uid, name: campaign.name, status: campaign.status, archived: campaign.archived_at !== null },
    can_edit: editable, can_withdraw: canEdit && await mayWithdraw(env, user, venture, campaign), can_correct: canEdit,
    approval_reason: 'Not recorded: claims are not approved in StudioOS yet.',
    claims: claims.map((claim) => {
      const saved = (by.revisions.get(claim.id) ?? []).map((r) => ({
        ...wordingOf(r), channels: r.channels_json ? JSON.parse(r.channels_json) as string[] : null,
        audience: r.audience, caveat: r.caveat, call_to_action: r.call_to_action, next_action: r.next_action,
      }));
      const links = (by.evidence.get(claim.id) ?? []).map((e) => evidenceView(e, user.id, now.get(e.attached_by)?.sources ?? null, now.get(e.attached_by)?.titles ?? null, day));
      const [current, ...earlier] = saved;
      const state = placementState(claim.withdrawn_at !== null, links[0] ?? null);
      return {
        uid: claim.uid, label: claim.label, created_at: claim.created_at, created_by: claim.created_by_name,
        synthetic_label: links[0]?.synthetic ? SYNTHETIC_LABEL : null,
        current, earlier_revisions: earlier, evidence: links[0] ?? null, earlier_evidence: links.slice(1),
        withdrawal: claim.withdrawn_at ? { at: claim.withdrawn_at, by: claim.withdrawn_by_name, reason: claim.withdraw_reason } : null,
        placements: (by.placements.get(claim.id) ?? []).map((p) => {
          const [words, ...before] = (by.words.get(p.id) ?? []).map((r) => ({ ...wordingOf(r), subject: r.subject, claim_revision: r.claim_revision_no }));
          return {
            uid: p.uid, channel: p.channel, label: p.label, created_at: p.created_at, state, synthetic_label: links[0]?.synthetic ? SYNTHETIC_LABEL : null,
            current: words, earlier_revisions: before,
            same_wording_as_claim: words.wording_sha256 === current.wording_sha256, claim_changed_since: words.claim_revision !== current.revision,
            channel_permitted: current.channels === null ? null : current.channels.includes(p.channel),
          };
        }),
        corrections: (by.corrections.get(claim.id) ?? []).map((k) => ({ uid: k.uid, place: k.place, correction: k.correction, recorded_at: k.created_at, state: k.done_at ? 'done' : 'outstanding', done_at: k.done_at, done_by: k.done_by_name })),
      };
    }),
  };
}

async function revision(b: Body) {
  const wording = text(b, 'wording', 1000);
  return [wording, await sha256Hex(wording), channels(b), optional(b, 'audience', 200), optional(b, 'caveat', 300), optional(b, 'call_to_action', 120), optional(b, 'next_action', 300)];
}
const REVISION = 'INSERT INTO grow_campaign_claim_revisions (claim_id, revision_no, wording, wording_sha256, channels_json, audience, caveat, call_to_action, next_action, created_by)';

export async function createClaim(env: Env, pid: number, user: User, campaignUid: string, b: Body) {
  const campaign = await campaignOf(env, pid, campaignUid); open(campaign);
  const label = text(b, 'label', 120); const values = await revision(b); const uid = newUid();
  const result = await env.DB.batch([
    env.DB.prepare("INSERT INTO grow_campaign_claims (uid, campaign_id, label, created_by) SELECT ?, id, ?, ? FROM grow_campaigns WHERE id = ? AND archived_at IS NULL AND status != 'ended'").bind(uid, label, user.id, campaign.id),
    env.DB.prepare(`${REVISION} SELECT id, 1, ?, ?, ?, ?, ?, ?, ?, ? FROM grow_campaign_claims WHERE uid = ?`).bind(...values, user.id, uid),
    audit(env, pid, user, uid, 'grow_claim_created'),
  ]);
  if (!result[0].meta.changes) return moved();
  return { uid, campaign: campaign.uid };
}

export async function reviseClaim(env: Env, pid: number, user: User, uid: string, b: Body) {
  const { claim, campaign } = await claimOf(env, pid, uid); live(claim, campaign);
  const from = base(b); const values = await revision(b);
  const result = await env.DB.batch([
    env.DB.prepare(`${REVISION} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = (SELECT MAX(revision_no) FROM grow_campaign_claim_revisions WHERE claim_id = ?) AND ${LIVE}`)
      .bind(claim.id, from + 1, ...values, user.id, from, claim.id, claim.id),
    audit(env, pid, user, uid, 'grow_claim_revised'),
  ]);
  if (!result[0].meta.changes) return moved();
  return { uid, campaign: campaign.uid };
}

/** The caller's own Library document, as it stands now. Its version is recorded only when the Library holds that file read. */
export async function attachEvidence(env: Env, pid: number, user: User, uid: string, b: Body) {
  const { claim, campaign } = await claimOf(env, pid, uid); live(claim, campaign);
  const kind = oneOf(b.class, 'class', EVIDENCE_CLASSES);
  const until = b.valid_until == null || b.valid_until === '' ? null : calendarDay(b.valid_until);
  if (b.valid_until && !until) throw new Refused(400, 'valid_until must be a real YYYY-MM-DD date or null', 'valid_until');
  let document: string | null = null; let version: number | null = null;
  if (b.document_uid == null) {
    if (kind !== SYNTHETIC) throw new Refused(400, 'Choose the Library document that backs this claim', 'document_uid');
  } else {
    if (typeof b.document_uid !== 'string') throw new Refused(400, 'document_uid must be text', 'document_uid');
    document = b.document_uid;
    const sources = await citedSources(env, user.id, [{ document_uid: document }]);
    if (!sources) throw new Refused(503, 'The Library could not be read. Try again.', 'document_uid');
    const source = sources.get(document);
    if (!source) throw new Refused(404, 'No such document in your Library.', 'document_uid');
    if (source.withheld === 'unreadable') throw new Refused(503, 'The document could not be checked. Try again.', 'document_uid');
    if (source.withheld) throw new Refused(409, 'You can no longer read this document, so it cannot back a claim', 'document_uid', { reason: source.withheld });
    if (source.read) version = (await env.DB.prepare(
      'SELECT MAX(v.version_no) AS n FROM research_document_versions v JOIN research_documents d ON d.id = v.document_id WHERE d.uid = ? AND d.owner_user_id = ?',
    ).bind(document, user.id).first<{ n: number | null }>())?.n ?? null;
  }
  const result = await env.DB.batch([
    // Once synthetic, always synthetic: another document must not take "not a customer" off the claim's placements.
    env.DB.prepare(`INSERT INTO grow_campaign_claim_evidence (uid, claim_id, evidence_class, document_uid, document_version, valid_until, attached_by)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${LIVE} AND (? = ? OR NOT EXISTS (SELECT 1 FROM grow_campaign_claim_evidence WHERE claim_id = ? AND evidence_class = ?))`)
      .bind(newUid(), claim.id, kind, document, version, until, user.id, claim.id, kind, SYNTHETIC, claim.id, SYNTHETIC),
    audit(env, pid, user, uid, 'grow_claim_evidence_attached'),
  ]);
  if (!result[0].meta.changes) {
    const again = await claimOf(env, pid, uid); live(again.claim, again.campaign);
    throw new Refused(409, 'This claim is a synthetic demonstration. Add a separate claim for real evidence', 'class');
  }
  return { uid, campaign: campaign.uid };
}

const placed = (b: Body, channel: string) => {
  const subject = optional(b, 'subject', 200);
  if (subject && channel !== 'email') throw new Refused(400, 'Only an email placement has a subject', 'subject');
  return { subject, wording: text(b, 'wording', 3000) };
};
const PLACED = 'INSERT INTO grow_campaign_placement_revisions (placement_id, revision_no, claim_revision_no, subject, wording, wording_sha256, created_by)';

/** The placement carries its own words from the start, and records which claim revision they were written from. */
export async function createPlacement(env: Env, pid: number, user: User, uid: string, b: Body) {
  const { claim, campaign } = await claimOf(env, pid, uid); live(claim, campaign);
  const channel = oneOf(b.channel, 'channel', CLAIM_CHANNELS); const label = text(b, 'label', 120); const { subject, wording } = placed(b, channel);
  const from = base(b); const placement = newUid();
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO grow_campaign_claim_placements (uid, claim_id, channel, label, created_by)
      SELECT ?, ?, ?, ?, ? WHERE ? = (SELECT MAX(revision_no) FROM grow_campaign_claim_revisions WHERE claim_id = ?) AND ${LIVE}`).bind(placement, claim.id, channel, label, user.id, from, claim.id, claim.id),
    env.DB.prepare(`${PLACED} SELECT id, 1, ?, ?, ?, ?, ? FROM grow_campaign_claim_placements WHERE uid = ?`).bind(from, subject, wording, await sha256Hex(wording), user.id, placement),
    audit(env, pid, user, uid, 'grow_claim_placement_added'),
  ]);
  if (!result[0].meta.changes) return moved();
  return { uid: placement, campaign: campaign.uid };
}

/** Names both revisions: the placement's own, and the claim wording its author had in view. */
export async function revisePlacement(env: Env, pid: number, user: User, uid: string, b: Body) {
  const p = await env.DB.prepare(
    `SELECT p.id, p.channel, l.uid AS claim FROM grow_campaign_claim_placements p JOIN grow_campaign_claims l ON l.id = p.claim_id
       JOIN grow_campaigns c ON c.id = l.campaign_id WHERE p.uid = ? AND c.project_id = ?`,
  ).bind(uid, pid).first<{ id: number; channel: string; claim: string }>();
  if (!p) return missing('placement');
  const { claim, campaign } = await claimOf(env, pid, p.claim); live(claim, campaign);
  const from = base(b); const seen = base(b, 'claim_revision', 'the claim revision you wrote from'); const { subject, wording } = placed(b, p.channel);
  const result = await env.DB.batch([
    env.DB.prepare(`${PLACED} SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE ? = (SELECT MAX(revision_no) FROM grow_campaign_placement_revisions WHERE placement_id = ?)
        AND ? = (SELECT MAX(revision_no) FROM grow_campaign_claim_revisions WHERE claim_id = ?) AND ${LIVE}`)
      .bind(p.id, from + 1, seen, subject, wording, await sha256Hex(wording), user.id, from, p.id, seen, claim.id, claim.id),
    audit(env, pid, user, uid, 'grow_claim_placement_revised'),
  ]);
  if (!result[0].meta.changes) return moved();
  return { uid, campaign: campaign.uid };
}

/** One claim, once. Asked again it changes nothing: the first reason, person and time stay. */
export async function withdrawClaim(env: Env, venture: Venture, user: User, uid: string, b: Body) {
  const { claim, campaign } = await claimOf(env, venture.id, uid);
  if (!(await mayWithdraw(env, user, venture, campaign))) throw new Refused(403, 'Only the campaign owner can withdraw a claim');
  const reason = text(b, 'reason', 1000);
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE grow_campaign_claims SET withdrawn_at = datetime('now'), withdrawn_by = ?, withdraw_reason = ? WHERE id = ? AND withdrawn_at IS NULL").bind(user.id, reason, claim.id),
    audit(env, venture.id, user, uid, 'grow_claim_withdrawn'),
  ]);
  return { uid, campaign: campaign.uid, already_withdrawn: !result[0].meta.changes };
}

export async function recordCorrection(env: Env, pid: number, user: User, uid: string, b: Body) {
  const { claim, campaign } = await claimOf(env, pid, uid);
  const place = text(b, 'place', 300); const correction = text(b, 'correction', 1000); const id = newUid();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO grow_campaign_claim_corrections (uid, claim_id, place, correction, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, claim.id, place, correction, user.id),
    audit(env, pid, user, uid, 'grow_claim_correction_recorded'),
  ]);
  return { uid: id, campaign: campaign.uid };
}

/** A person says the public copy was corrected. StudioOS did not do it and does not check it. */
export async function finishCorrection(env: Env, pid: number, user: User, uid: string) {
  const row = await env.DB.prepare(
    `SELECT k.id, c.uid AS campaign FROM grow_campaign_claim_corrections k JOIN grow_campaign_claims l ON l.id = k.claim_id
       JOIN grow_campaigns c ON c.id = l.campaign_id WHERE k.uid = ? AND c.project_id = ?`,
  ).bind(uid, pid).first<{ id: number; campaign: string }>();
  if (!row) return missing('correction');
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE grow_campaign_claim_corrections SET done_at = datetime('now'), done_by = ? WHERE id = ? AND done_at IS NULL").bind(user.id, row.id),
    audit(env, pid, user, uid, 'grow_claim_correction_done'),
  ]);
  return { uid, campaign: row.campaign, already_done: !result[0].meta.changes };
}
