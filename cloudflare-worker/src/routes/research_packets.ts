/**
 * D10613 part 2 (#10613): the decision packet on a Market study. The study's owner writes a packet, names one reviewer
 * and one recipient, and freezes versions; the reviewer accepts, returns one item or declines the version in front of
 * them; the recipient reads a summary. The rows, the compare-and-set and the decision's one INSERT are in
 * services/researchPackets.ts.
 *
 * Producer, through `checkProjectOwner` (another person's project is 404 like one that does not exist):
 *   GET  /api/research/projects/:uid/study/packets                      the packets, and who can be named
 *   POST /api/research/projects/:uid/study/packets                      { title, purpose, recipient_user_id?, reviewer_user_id, rubric }
 *   GET  /api/research/projects/:uid/study/packets/:packet              with the draft, the notes and the recipient's preview
 *   PUT  /api/research/projects/:uid/study/packets/:packet/details      { purpose, recipient_user_id, expected_revision }
 *   PUT  /api/research/projects/:uid/study/packets/:packet/draft        { draft, expected_revision }
 *   PUT  /api/research/projects/:uid/study/packets/:packet/notes        { notes, expected_revision }
 *   POST /api/research/projects/:uid/study/packets/:packet/versions     { expected_revision }: freezes the saved draft
 *   POST /api/research/projects/:uid/study/packets/:packet/reviewer     { reviewer_user_id, expected_revision }
 *   POST /api/research/projects/:uid/study/packets/:packet/reopen       { reason, expected_revision }
 * Named people:
 *   GET  /api/research/packets                    the packets that name me, with my part in each
 *   GET  /api/research/packets/:packet            the latest version (reviewer), or my part and the stages (recipient)
 *   GET  /api/research/packets/:packet/compare    ?with=n: that version beside the latest (reviewer)
 *   GET  /api/research/packets/:packet/recipient  the summary the recipient receives (reviewer and recipient)
 *   POST /api/research/packets/:packet/decision   { version, kind, item_key?, reason?, next_owner_user_id?, rubric_met, request_id } (reviewer)
 *
 * Who can be named is D7728's teammate rule, used as is and checked again on every read and decision. A person who was
 * never named, or who is no longer a teammate, gets one 404 `packet_not_found`. A reviewer who was replaced is told so
 * (409 `packet_reassigned`) with the new reviewer's name. Every write is refused in a support session and on an
 * archived project. Receipts in the audit log hold ids and kinds, never a title, reason, note or item.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { newStudyUid, studyBody, studyError, studyWriteRefusal } from './research_study_questions';
import { candidates, studyVenture, teammate } from './research_study_reviews';
import { canAccessProject } from '../services/projectAccess';
import { logAdminAction } from '../services/adminAudit';
import {
  DECISION_KINDS, ITEM_KINDS, PACKET_LIMITS as L, compareItems, createPacket, decisionByRequest, decisionDto, decisionsOf, deskOf, freezeVersion, itemsOf,
  packetByUid, packetUidsNaming, packetUidsOf, parseList, readRendition, recordDecision, renditionOf, reopenDecision, replaceReviewer, replacedAt, requestSha,
  saveDesk, saveDetails, stagesOf, standing, versionDto, versionsOf, workOf,
  type Decision, type DecisionKind, type PacketDraft, type PacketItem, type PacketRow,
} from '../services/researchPackets';
import { hashEmail } from '../util/hashEmail';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type Ctx = Context<{ Bindings: Env }>;
const UID_RE = /^[a-f0-9]{32}$/;
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const bad = (c: Ctx, code: string, message: string) => refuse(c, 400, { code, message });
const packetNotFound = (c: Ctx) => refuse(c, 404, { code: 'packet_not_found', message: 'No packet is shared with you here.' });
const packetChanged = (c: Ctx) => refuse(c, 409, { code: 'packet_changed', message: 'This packet changed since you opened it. Read it again before saving.' });
const nameOf = (id: number | null, name: string | null) => (id == null ? null : name || `User ${id}`);

/** Trimmed text within its limit; null when blank; undefined when it is not text or is over the limit. */
function text(v: unknown, max: number): string | null | undefined {
  if (v == null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length > max ? undefined : t || null;
}
const realDate = (v: string) => DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const personId = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 1;

/* ------------------------------------------------------------------ the producer */

const producer = new Hono<{ Bindings: Env }>();
const base = '/:uid/study/packets';

async function scope(c: Ctx, write: boolean) {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid') ?? '', user.id);
  if (!project) return { refused: studyError(c, 'project_not_found', 404) };
  const refused = write ? studyWriteRefusal(c, user, project) : null;
  if (refused) return { refused };
  return { user, project };
}
async function packetScope(c: Ctx, write: boolean) {
  const s = await scope(c, write);
  if ('refused' in s) return { refused: s.refused as Response };
  const raw = c.req.param('packet') ?? '';
  const packet = UID_RE.test(raw) ? await packetByUid(c.env, raw) : null;
  if (!packet || Number(packet.project_id) !== s.project.id) return { refused: refuse(c, 404, { code: 'packet_not_found', message: 'This study has no such packet.' }) };
  if (!write) return { ...s, packet, body: {} as Record<string, unknown>, revision: 0 };
  const body = await studyBody(c) ?? {};
  if (!Number.isSafeInteger(body.expected_revision)) return { refused: bad(c, 'revision_required', 'Send the packet revision you opened.') };
  if (body.expected_revision !== Number(packet.revision)) return { refused: packetChanged(c) };
  return { ...s, packet, body, revision: Number(packet.revision) };
}
type Scoped = Exclude<Awaited<ReturnType<typeof packetScope>>, { refused: Response }>;
const cas = (s: Scoped) => ({ packetId: Number(s.packet.id), ownerId: s.user.id, revision: s.revision });

/** The people the owner can name now, or why there are none. Reading a packet never depends on it. */
async function people(env: Env, user: User, projectId: number) {
  const venture = await studyVenture(env, projectId);
  if (!venture) return { state: 'no_venture' as const, people: [] };
  if (!(await canAccessProject(env, user, venture))) return { state: 'venture_not_readable' as const, people: [] };
  return { state: 'ok' as const, people: await candidates(env, venture, user.id) };
}
/** Null when this person can be named, or the refusal. */
async function nameable(c: Ctx, user: User, projectId: number, id: number, who: 'reviewer' | 'recipient'): Promise<Response | null> {
  if (id === user.id) return bad(c, 'cannot_name_self', `You cannot name yourself as the ${who} of your own packet.`);
  const venture = await studyVenture(c.env, projectId);
  if (!venture) return refuse(c, 409, { code: 'study_has_no_venture', message: 'Link this study to a venture before you name anyone.' });
  if (!(await canAccessProject(c.env, user, venture))) return refuse(c, 403, { code: 'venture_not_readable', message: 'You cannot read the linked venture now, so you cannot name its teammates.' });
  return await teammate(c.env, venture, id) ? null : refuse(c, 403, { code: 'not_a_teammate', message: 'Name only the venture’s founder or an accepted co-founder.' });
}

async function producerDto(c: Ctx, user: User, project: { id: number; question: string | null }, uid: string) {
  const packet = (await packetByUid(c.env, uid))!;
  const [versions, decisions, desk, naming] = await Promise.all([versionsOf(c.env, packet.id), decisionsOf(c.env, packet.id), deskOf(c.env, packet.id), people(c.env, user, project.id)]);
  return {
    uid: packet.uid, title: packet.title, purpose: packet.purpose, revision: Number(packet.revision), rubric: parseList(packet.rubric_json), question: project.question ?? null,
    recipient: packet.recipient_user_id == null ? null : { user_id: Number(packet.recipient_user_id), name: nameOf(packet.recipient_user_id, packet.recipient_name) },
    reviewer: packet.reviewer_user_id == null ? null : { user_id: Number(packet.reviewer_user_id), name: nameOf(packet.reviewer_user_id, packet.reviewer_name), named_at: packet.reviewer_named_at },
    producer: { user_id: user.id, name: nameOf(user.id, packet.owner_name) }, naming,
    versions: versions.map((v) => ({ ...versionDto(v), work_minutes: v.work_minutes ?? null })), decisions: decisions.map(decisionDto), stages: stagesOf(versions[0], decisions),
    work: workOf(versions), draft: desk.draft, notes: desk.notes, preview: renditionOf({ title: packet.title, purpose: packet.purpose, question: project.question ?? null }, desk.draft),
  };
}
const answer = async (c: Ctx, s: Scoped, status: 200 | 201 = 200) => c.json(await producerDto(c, s.user, { id: s.project.id, question: s.project.question ?? null }, s.packet.uid), status);
const audit = (c: Ctx, user: User, action: string, details: Record<string, unknown>) => logAdminAction(c.env, user.id, user.email, action, details);

producer.get(base, async (c) => {
  const s = await scope(c, false);
  if ('refused' in s) return s.refused;
  const packets = [];
  for (const uid of await packetUidsOf(c.env, s.project.id)) {
    const p = await packetByUid(c.env, uid);
    if (!p) continue;
    const [versions, decisions] = await Promise.all([versionsOf(c.env, p.id), decisionsOf(c.env, p.id)]);
    packets.push({ uid, title: p.title, purpose: p.purpose, reviewer_name: nameOf(p.reviewer_user_id, p.reviewer_name), recipient_name: nameOf(p.recipient_user_id, p.recipient_name),
      latest_version: versions[0] ? Number(versions[0].version) : null, stages: stagesOf(versions[0], decisions) });
  }
  return c.json({ packets, limit: L.packets, naming: await people(c.env, s.user, s.project.id) });
});

producer.post(base, async (c) => {
  const s = await scope(c, true);
  if ('refused' in s) return s.refused;
  const body = await studyBody(c) ?? {};
  const title = text(body.title, L.title), purpose = text(body.purpose, L.purpose);
  if (!title) return bad(c, 'title_required', `Give the packet a title of up to ${L.title} characters.`);
  if (!purpose) return bad(c, 'purpose_required', `Say what the packet is for, in up to ${L.purpose} characters.`);
  const rubric = Array.isArray(body.rubric) ? body.rubric.map((r) => text(r, L.criterion)) : [];
  if (!rubric.length || rubric.length > L.rubric || rubric.some((r) => !r)) return bad(c, 'rubric_invalid', `Write 1 to ${L.rubric} criteria, each up to ${L.criterion} characters.`);
  if (!personId(body.reviewer_user_id)) return bad(c, 'reviewer_required', 'Choose one teammate as the reviewer.');
  if (body.recipient_user_id != null && !personId(body.recipient_user_id)) return bad(c, 'recipient_invalid', 'Choose one teammate as the recipient, or leave it for later.');
  const recipient = (body.recipient_user_id as number | null | undefined) ?? null;
  const refused = await nameable(c, s.user, s.project.id, body.reviewer_user_id, 'reviewer') ?? (recipient == null ? null : await nameable(c, s.user, s.project.id, recipient, 'recipient'));
  if (refused) return refused;
  if ((await packetUidsOf(c.env, s.project.id)).length >= L.packets) return refuse(c, 409, { code: 'packet_limit', message: `A study can hold at most ${L.packets} packets.` });
  const uid = newStudyUid();
  if (!(await createPacket(c.env, { uid, projectId: s.project.id, ownerId: s.user.id, title, purpose, recipient, reviewer: body.reviewer_user_id, rubric: rubric as string[] }))) return studyError(c, 'study_changed', 409);
  await audit(c, s.user, 'research_packet_created', { project_uid: s.project.uid, packet_uid: uid, reviewer_user_id: body.reviewer_user_id, recipient_user_id: recipient });
  return c.json(await producerDto(c, s.user, { id: s.project.id, question: s.project.question ?? null }, uid), 201);
});

producer.get(`${base}/:packet`, async (c) => {
  const s = await packetScope(c, false);
  return 'refused' in s ? s.refused : answer(c, s);
});

producer.put(`${base}/:packet/details`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  const purpose = text(s.body.purpose, L.purpose);
  if (!purpose) return bad(c, 'purpose_required', `Say what the packet is for, in up to ${L.purpose} characters.`);
  const id = s.body.recipient_user_id ?? null;
  if (id != null && !personId(id)) return bad(c, 'recipient_invalid', 'Choose one teammate as the recipient.');
  // A recipient already on the packet is kept as they are; only a new choice is checked.
  const refused = id == null || id === Number(s.packet.recipient_user_id) ? null : await nameable(c, s.user, s.project.id, id as number, 'recipient');
  if (refused) return refused;
  if (!(await saveDetails(c.env, cas(s), purpose, id as number | null))) return packetChanged(c);
  await audit(c, s.user, 'research_packet_details_saved', { project_uid: s.project.uid, packet_uid: s.packet.uid, recipient_user_id: id });
  return answer(c, s);
});

/** The draft as it will be stored, or the refusal that names what is wrong. */
function readDraft(c: Ctx, raw: unknown): PacketDraft | Response {
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!d) return bad(c, 'draft_invalid', 'Send the draft.');
  const summary = text(d.summary, L.summary), next_action = text(d.next_action, L.next_action);
  if (summary === undefined) return bad(c, 'summary_too_long', `Keep the summary under ${L.summary.toLocaleString('en-US')} characters.`);
  if (next_action === undefined) return bad(c, 'next_action_too_long', `Keep the next action under ${L.next_action.toLocaleString('en-US')} characters.`);
  const report_version = d.report_version ?? null, work_minutes = d.work_minutes ?? null;
  if (report_version !== null && !personId(report_version)) return bad(c, 'report_version_invalid', 'Choose one of the study’s report versions.');
  if (work_minutes !== null && !(Number.isSafeInteger(work_minutes) && Number(work_minutes) >= 0 && Number(work_minutes) <= L.minutes)) return bad(c, 'work_minutes_invalid', 'Write the time as whole minutes.');
  if (!Array.isArray(d.items) || d.items.length > L.items) return bad(c, 'items_invalid', `A packet holds at most ${L.items} items.`);
  const keys = new Set<string>();
  const items: PacketItem[] = [];
  for (const [n, value] of d.items.entries()) {
    const i = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const at = `Item ${n + 1}`;
    if (typeof i.key !== 'string' || !KEY_RE.test(i.key) || keys.has(i.key)) return bad(c, 'item_key_invalid', `${at} has no key of its own.`);
    keys.add(i.key);
    if (!ITEM_KINDS.includes(i.kind as PacketItem['kind'])) return bad(c, 'item_kind_invalid', `${at} must be evidence, an assumption or a question.`);
    const t = { title: text(i.title, L.item_title), body: text(i.body, L.body), source_label: text(i.source_label, L.source_label), gap: text(i.gap, L.gap) };
    if (Object.values(t).includes(undefined)) return bad(c, 'item_too_long', `${at} is too long in one of its fields.`);
    const source_date = text(i.source_date, 10), due_on = text(i.due_on, 10);
    if (source_date === undefined || due_on === undefined || (source_date && !realDate(source_date)) || (due_on && !realDate(due_on))) return bad(c, 'item_date_invalid', `${at} has a date that is not a real day.`);
    if (i.owner_user_id != null && !personId(i.owner_user_id)) return bad(c, 'item_owner_invalid', `${at} names an owner who cannot be found.`);
    items.push({ key: i.key, kind: i.kind as PacketItem['kind'], title: t.title!, body: t.body!, source_label: t.source_label!, source_date, gap: t.gap!,
      owner_user_id: (i.owner_user_id as number | null | undefined) ?? null, due_on });
  }
  return { report_version, summary, next_action, work_minutes: work_minutes as number | null, items };
}
/** The people an item or a return may name: the producer, and the teammates the producer could name today. */
const ownersOf = async (env: Env, projectId: number, producerId: number) => {
  const venture = await studyVenture(env, projectId);
  return new Set([producerId, ...(venture ? (await candidates(env, venture, producerId)).map((p) => p.user_id) : [])]);
};

producer.put(`${base}/:packet/draft`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  const draft = readDraft(c, s.body.draft);
  if (draft instanceof Response) return draft;
  const owners = await ownersOf(c.env, s.project.id, s.user.id);
  const stranger = draft.items.findIndex((i) => i.owner_user_id != null && !owners.has(i.owner_user_id));
  if (stranger >= 0) return refuse(c, 403, { code: 'not_a_teammate', message: `Item ${stranger + 1} names an owner who is not you or a venture teammate.` });
  return await saveDesk(c.env, cas(s), { draft }) ? answer(c, s) : packetChanged(c);
});

producer.put(`${base}/:packet/notes`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  const notes = text(s.body.notes, L.notes);
  if (notes === undefined) return bad(c, 'notes_too_long', `Keep your notes under ${L.notes.toLocaleString('en-US')} characters.`);
  return await saveDesk(c.env, cas(s), { notes }) ? answer(c, s) : packetChanged(c);
});

/** What a version needs before it can be frozen: the first thing missing, in words. */
function missing(d: PacketDraft): string | null {
  if (d.report_version == null) return 'Choose the report version this packet draws on.';
  if (!d.summary) return 'Write the summary the recipient will read.';
  if (!d.next_action) return 'Write the next action.';
  const evidence = d.items.filter((i) => i.kind === 'evidence');
  if (!evidence.length) return 'Add at least one piece of evidence.';
  const undated = evidence.find((i) => !i.title || !i.source_label || !i.source_date);
  if (undated) return `Give “${undated.title || 'an evidence item with no name'}” a name, a source and the date it was read.`;
  if (d.items.some((i) => i.kind !== 'evidence' && !i.body)) return 'Every assumption and question needs its words.';
  if (d.items.some((i) => i.kind === 'question' && i.owner_user_id == null)) return 'Every outstanding question needs an owner.';
  return null;
}

producer.post(`${base}/:packet/versions`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  if (!c.env.FILES) return refuse(c, 503, { code: 'packet_storage_unavailable', message: 'The version could not be stored. Nothing was frozen.' });
  const { draft } = await deskOf(c.env, s.packet.id);
  const gap = missing(draft);
  if (gap) return refuse(c, 409, { code: 'packet_incomplete', message: gap });
  const report = await c.env.DB.prepare('SELECT id FROM research_study_reports WHERE project_id = ? AND version = ?').bind(s.project.id, draft.report_version).first<{ id: number }>();
  if (!report) return refuse(c, 409, { code: 'report_version_not_found', message: 'The study has no report version with that number.' });
  const [versions, decisions] = await Promise.all([versionsOf(c.env, s.packet.id), decisionsOf(c.env, s.packet.id)]);
  const d = versions[0] ? standing(decisions, Number(versions[0].version)) : null;
  if (d && d.kind !== 'return') return refuse(c, 409, { code: 'packet_decided', message: `Version ${d.version} was ${d.kind === 'accept' ? 'accepted' : 'declined'}. Reopen the packet before you freeze another.` });
  if (versions.length >= L.versions) return refuse(c, 409, { code: 'packet_version_limit', message: `A packet can hold at most ${L.versions} versions.` });
  const uid = newStudyUid();
  if (!(await freezeVersion(c.env, cas(s), { packet: s.packet, question: s.project.question ?? null, reportId: Number(report.id), draft, uid }))) return packetChanged(c);
  await audit(c, s.user, 'research_packet_version_frozen', { project_uid: s.project.uid, packet_uid: s.packet.uid, version_uid: uid });
  return answer(c, s, 201);
});

producer.post(`${base}/:packet/reviewer`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  const id = s.body.reviewer_user_id;
  if (!personId(id)) return bad(c, 'reviewer_required', 'Choose one teammate as the reviewer.');
  if (id === Number(s.packet.reviewer_user_id)) return answer(c, s);
  const refused = await nameable(c, s.user, s.project.id, id, 'reviewer');
  if (refused) return refused;
  if (!(await replaceReviewer(c.env, cas(s), id))) return packetChanged(c);
  await audit(c, s.user, 'research_packet_reviewer_named', { project_uid: s.project.uid, packet_uid: s.packet.uid, reviewer_user_id: id, replaced_user_id: s.packet.reviewer_user_id ?? null });
  return answer(c, s);
});

producer.post(`${base}/:packet/reopen`, async (c) => {
  const s = await packetScope(c, true);
  if ('refused' in s) return s.refused;
  const reason = text(s.body.reason, L.reason);
  if (!reason) return bad(c, 'reason_required', `Say why you are reopening it, in up to ${L.reason.toLocaleString('en-US')} characters.`);
  const [versions, decisions] = await Promise.all([versionsOf(c.env, s.packet.id), decisionsOf(c.env, s.packet.id)]);
  const d = versions[0] ? standing(decisions, Number(versions[0].version)) : null;
  if (!d || d.kind === 'return') return refuse(c, 409, { code: 'nothing_to_reopen', message: 'Only an accepted or declined version can be reopened.' });
  if (!(await reopenDecision(c.env, cas(s), Number(d.id), reason))) return packetChanged(c);
  await audit(c, s.user, 'research_packet_reopened', { project_uid: s.project.uid, packet_uid: s.packet.uid, receipt_uid: d.uid });
  return answer(c, s);
});

/* ------------------------------------------------------------------ the named reviewer and recipient */

const named = new Hono<{ Bindings: Env }>();

/** My part in this packet today, or the refusal. Read on every request, so a change blocks the next one. */
async function mine(c: Ctx, user: User) {
  const raw = c.req.param('packet') ?? '';
  const packet = UID_RE.test(raw) ? await packetByUid(c.env, raw) : null;
  if (!packet) return { refused: packetNotFound(c) };
  const versions = await versionsOf(c.env, packet.id);
  const head = versions[0];
  const reviewer = Number(packet.reviewer_user_id) === user.id && packet.reviewer_user_id != null;
  const recipient = packet.recipient_user_id != null && Number(packet.recipient_user_id) === user.id && Number(head?.recipient_user_id) === user.id;
  const replaced = reviewer ? null : await replacedAt(c.env, packet.id, user.id);
  const venture = head && (reviewer || recipient || replaced) ? await studyVenture(c.env, Number(packet.project_id)) : null;
  if (!venture || !(await teammate(c.env, venture, user.id))) return { refused: packetNotFound(c) };
  return { packet, versions, head, ventureId: venture.id, reviewer, recipient, replaced };
}
const reassigned = async (c: Ctx, p: PacketRow) => refuse(c, 409, { code: 'packet_reassigned', message: 'Someone else is the reviewer of this packet now. Your decision was not applied.',
  extra: { reviewer_name: nameOf(p.reviewer_user_id, p.reviewer_name), reassigned_at: p.reviewer_named_at } });

async function logOpened(c: Ctx, user: User, packet: PacketRow, version: number, as: string) {
  try {
    const details = JSON.stringify({ packet_uid: packet.uid, version, user_id: user.id, as });
    await c.env.DB.prepare(`INSERT INTO activity_logs (action, details, actor, user_id) SELECT 'research_packet_opened', ?, ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM activity_logs WHERE action = 'research_packet_opened' AND user_id = ? AND details = ?)`).bind(details, await hashEmail(user.email || ''), user.id, user.id, details).run();
  } catch (e) { console.warn('[research_packets] read log failed', (e as Error)?.message); }
}

named.get('/', async (c) => {
  const user = await requireAuth(c);
  const packets = [];
  for (const uid of await packetUidsNaming(c.env, user.id)) {
    const p = await packetByUid(c.env, uid);
    const venture = p ? await studyVenture(c.env, Number(p.project_id)) : null;
    if (!p || !venture || !(await teammate(c.env, venture, user.id))) continue;
    const [versions, decisions] = await Promise.all([versionsOf(c.env, p.id), decisionsOf(c.env, p.id)]);
    const head = versions[0];
    const as = Number(p.reviewer_user_id) === user.id ? 'reviewer' : Number(head?.recipient_user_id) === user.id ? 'recipient' : null;
    if (!as) continue;
    const d = standing(decisions, Number(head.version));
    packets.push({ uid, title: head.title, version: Number(head.version), frozen_at: head.frozen_at, producer_name: nameOf(p.owner_user_id, p.owner_name), as,
      verdict: d ? { kind: d.kind, recorded_at: d.recorded_at } : null });
  }
  return c.json({ packets });
});

named.get('/:packet', async (c) => {
  const user = await requireAuth(c);
  const m = await mine(c, user);
  if ('refused' in m) return m.refused;
  if (!m.reviewer && !m.recipient) return reassigned(c, m.packet);
  const decisions = await decisionsOf(c.env, m.packet.id);
  const version = Number(m.head.version);
  await logOpened(c, user, m.packet, version, m.reviewer ? 'reviewer' : 'recipient');
  const shared = { uid: m.packet.uid, as: m.reviewer ? 'reviewer' : 'recipient', producer_name: nameOf(m.packet.owner_user_id, m.packet.owner_name),
    reviewer_name: nameOf(m.packet.reviewer_user_id, m.packet.reviewer_name), stages: stagesOf(m.head, decisions) };
  // The recipient's own answer: their part and the stages. A return's reason and the earlier versions are not in it.
  if (!m.reviewer) return c.json({ ...shared, version: { version, frozen_at: m.head.frozen_at, title: m.head.title, purpose: m.head.purpose } });
  const venture = await studyVenture(c.env, Number(m.packet.project_id));
  const owner = { user_id: Number(m.packet.owner_user_id), name: nameOf(m.packet.owner_user_id, m.packet.owner_name) };
  const locked = user.support_session ? 'support_read_only' : m.packet.status === 'archived' ? 'project_archived' : m.head.recipient_user_id == null ? 'recipient_not_recorded' : null;
  const now = standing(decisions, version);
  return c.json({ ...shared, version: versionDto(m.head), items: await itemsOf(c.env, m.head.id), earlier_versions: m.versions.slice(1).map((v) => ({ version: Number(v.version), frozen_at: v.frozen_at })),
    decision: now ? decisionDto(now) : null, history: decisions.filter((d) => d !== now).map(decisionDto), work: workOf(m.versions), locked,
    next_owners: [owner, ...(venture ? await candidates(c.env, venture, owner.user_id) : [])] });
});

named.get('/:packet/compare', async (c) => {
  const user = await requireAuth(c);
  const m = await mine(c, user);
  if ('refused' in m) return m.refused;
  if (!m.reviewer) return m.recipient ? refuse(c, 403, { code: 'not_the_reviewer', message: 'Only the named reviewer can compare versions.' }) : reassigned(c, m.packet);
  const other = m.versions.slice(1).find((v) => String(v.version) === c.req.query('with'));
  if (!other) return refuse(c, 404, { code: 'packet_version_not_found', message: 'This packet has no earlier version with that number.' });
  const [before, after] = await Promise.all([itemsOf(c.env, other.id), itemsOf(c.env, m.head.id)]);
  const diff = compareItems(before, after);
  return c.json({ before: { version: Number(other.version), frozen_at: other.frozen_at, items: diff.before }, after: { version: Number(m.head.version), frozen_at: m.head.frozen_at, items: diff.after } });
});

named.get('/:packet/recipient', async (c) => {
  const user = await requireAuth(c);
  const m = await mine(c, user);
  if ('refused' in m) return m.refused;
  if (!m.reviewer && !m.recipient) return reassigned(c, m.packet);
  const summary = await readRendition(c.env, m.head);
  if (!summary) return refuse(c, 503, { code: 'packet_unreadable', message: 'The summary could not be read. That is not a sign it is empty.' });
  if (m.recipient) await logOpened(c, user, m.packet, Number(m.head.version), 'recipient');
  return c.json({ version: Number(m.head.version), frozen_at: m.head.frozen_at, recipient_name: nameOf(m.head.recipient_user_id, m.head.recipient_name), summary });
});

function readDecision(c: Ctx, body: Record<string, unknown> | null, rubricSize: number): (Decision & { request_id: string }) | Response {
  if (!body || !DECISION_KINDS.includes(body.kind as DecisionKind)) return bad(c, 'decision_invalid', 'Choose Accept, Return one item or Decline.');
  if (!personId(body.version)) return bad(c, 'version_required', 'Send the version you are deciding on.');
  if (typeof body.request_id !== 'string' || !REQUEST_RE.test(body.request_id)) return bad(c, 'request_id_required', 'Send this decision’s own request id.');
  const met = body.rubric_met ?? [];
  if (!Array.isArray(met) || met.some((n) => !Number.isSafeInteger(n) || n < 0)) return bad(c, 'rubric_met_invalid', 'Send the criteria that are met by their position.');
  // The reviewer's own time, for HQ's median only (D10615). Blank stays null: it is never read as zero.
  const review_minutes = body.review_minutes ?? null;
  if (review_minutes !== null && !(Number.isSafeInteger(review_minutes) && Number(review_minutes) >= 0 && Number(review_minutes) <= L.minutes)) return bad(c, 'review_minutes_invalid', 'Write your review time as whole minutes, or leave it blank.');
  const time = { review_minutes: review_minutes as number | null };
  const kind = body.kind as DecisionKind;
  const rubric_met = [...new Set(met as number[])].filter((n) => n < rubricSize).sort((a, b) => a - b);
  if (kind === 'accept') return { kind, version: body.version, rubric_met, item_key: null, reason: null, next_owner_user_id: null, request_id: body.request_id, ...time };
  if (kind === 'return' && (typeof body.item_key !== 'string' || !KEY_RE.test(body.item_key))) return bad(c, 'item_required', 'Choose the item you are returning.');
  const reason = text(body.reason, L.reason);
  if (reason === undefined) return bad(c, 'reason_too_long', `Keep the reason under ${L.reason.toLocaleString('en-US')} characters.`);
  if (!reason) return bad(c, 'reason_required', 'Write the reason.');
  if (!personId(body.next_owner_user_id)) return bad(c, 'next_owner_required', 'Choose who acts next.');
  return { kind, version: body.version, rubric_met, item_key: kind === 'return' ? body.item_key as string : null, reason, next_owner_user_id: body.next_owner_user_id, request_id: body.request_id, ...time };
}

named.post('/:packet/decision', async (c) => {
  const user = await requireAuth(c);
  const m = await mine(c, user);
  if ('refused' in m) return m.refused;
  if (user.support_session) return refuse(c, 403, { code: 'support_read_only', message: 'Support sessions cannot record a decision.' });
  const d = readDecision(c, await studyBody(c), parseList(m.head.rubric_json).length);
  if (d instanceof Response) return d;
  const packetId = Number(m.packet.id);
  const sha = await requestSha(m.packet.uid, d);

  /** A decision this person already sent under this request id: its own receipt, or a refusal when the words differ. */
  const replay = async (): Promise<Response | null> => {
    const was = await decisionByRequest(c.env, user.id, d.request_id);
    if (!was) return null;
    if (Number(was.packet_id) !== packetId || was.request_sha256 !== sha) return refuse(c, 409, { code: 'request_id_reused', message: 'This request id was used for another decision. Send it again as a new one.' });
    const row = (await decisionsOf(c.env, packetId)).find((x) => x.uid === was.uid)!;
    return c.json({ replay: true, decision: decisionDto(row) });
  };
  // Before any check of what is true now: a lost answer is sent again to learn what was recorded then.
  const earlier = await replay();
  if (earlier) return earlier;
  /** Why the decision does not apply now, or null. Asked before the write, and again when the write finds the world changed. */
  const blocked = async (at: Exclude<Awaited<ReturnType<typeof mine>>, { refused: Response }>): Promise<Response | null> => {
    if (!at.reviewer) return at.recipient && !at.replaced ? refuse(c, 403, { code: 'not_the_reviewer', message: 'Only the named reviewer can decide on this packet.',
      extra: { reviewer_name: nameOf(at.packet.reviewer_user_id, at.packet.reviewer_name) } }) : reassigned(c, at.packet);
    if (at.packet.status === 'archived') return refuse(c, 409, { code: 'project_archived', message: 'This study is archived, so no decision can be recorded on it.' });
    const latest = Number(at.head.version);
    if (d.version !== latest) return refuse(c, 409, { code: 'packet_version_stale', message: `Version ${latest} is newer. Your decision on ${d.version} was not applied.`,
      extra: { latest_version: latest, frozen_at: at.head.frozen_at } });
    const now = standing(await decisionsOf(c.env, packetId), latest);
    if (now) return refuse(c, 409, { code: 'already_decided', message: `Version ${latest} already holds a decision. No second receipt was made.`, extra: { decision: decisionDto(now) } });
    if (d.kind === 'accept' && at.head.recipient_user_id == null) return refuse(c, 409, { code: 'recipient_not_recorded', message: 'This packet names no recipient, so it cannot be accepted yet.' });
    return null;
  };
  const no = await blocked(m);
  if (no) return no;
  if (d.item_key && !(await itemsOf(c.env, m.head.id)).some((i) => i.key === d.item_key)) return bad(c, 'item_required', 'Choose one of this version’s items.');
  if (d.next_owner_user_id != null && !(await ownersOf(c.env, Number(m.packet.project_id), Number(m.packet.owner_user_id))).has(d.next_owner_user_id)) {
    return bad(c, 'next_owner_required', 'Choose the producer or a venture teammate as the next owner.');
  }
  const uid = newStudyUid();
  let written = false;
  try {
    written = await recordDecision(c.env, { uid, packetId, reviewerId: user.id, ventureId: m.ventureId, requestId: d.request_id, sha, decision: d });
  } catch (e) {
    // The same request sent twice at once: the first one's receipt answers both.
    if (!/UNIQUE/i.test(String((e as Error)?.message))) throw e;
  }
  if (!written) {
    const twice = await replay();
    if (twice) return twice;
    const after = await mine(c, user);
    if ('refused' in after) return after.refused;
    return await blocked(after) ?? packetChanged(c);
  }
  await audit(c, user, 'research_packet_decided', { packet_uid: m.packet.uid, version: d.version, receipt_uid: uid, kind: d.kind, reviewer_user_id: user.id, next_owner_user_id: d.next_owner_user_id });
  const row = (await decisionsOf(c.env, packetId)).find((x) => x.uid === uid)!;
  return c.json({ replay: false, decision: decisionDto(row) }, 201);
});

export { named as packetNamedRouter, producer as packetProducerRouter };

export const mount: RouteMount[] = [
  { path: '/api/research/projects', router: producer },
  { path: '/api/research/packets', router: named },
];
