/**
 * D5585 part 10 (#5585, WorkGraph P1 under the #5577 epic) — what the signed-in reviewer routes
 * (`routes/release_reviews.ts`) act in: one person's release context in one tenant and company, and the
 * manifests awaiting that person's decision there. The decisions and attestations themselves are recorded by part 1's
 * `decideRelease` and `attestComponent`, unchanged. Decision: `documentation/architecture/decisions/D5585-p10.md`.
 *
 * THE CONTEXT. A reviewer's authorities come only from part 8's store, for exactly (tenant, company, reviewer)
 * (`resolveReleaseAuthorities`): nobody else's are resolved, and being a Super Admin adds none. Revoked people
 * (`users.is_active = 0`) come from part 9's resolver (`RELEASE_ADMIN_DEPS.revokedUsers`), so the services refuse a
 * revoked reviewer `revoked_author` even if a session were still live.
 *
 * THE PENDING LIST. The newest unpublished manifests of the scope (at most `REVIEW_LIMITS.scan`), each kept only if:
 * the person did not author it (an author cannot approve their own manifest); some policy profile in it is one the
 * person can decide (an authority they hold now approves it, per `POLICY_PROFILES`); the person has no live decision
 * for that profile (their latest row is absent or a `withdraw`); and no applied takedown covers it (part 2's
 * `takedownsCovering`). Ids, digests, audience and the profile and authority names only; never a body.
 *
 * THE RENDER ASKS (part 17, D5585-p17). Beside it, the manifests whose render approval this person is asked for: a
 * manifest of the scope they did not author, not taken down, that pins a piece a render builds on (a video, image or
 * brand asset, part 12's kinds) while that revision is still its asset's head, under a profile the person can decide
 * and holds no live `render` decision for. Deciding one is part 15's render approval, with its ceiling, on the same
 * decision route. Published manifests count too: a render's approval is about spend, not publication.
 *
 * THE RELEASE READ (part 21, D5585-p21). A reviewer opens one manifest read-only before deciding: the same evaluation
 * the Super Admin read returns, under the scope's full authority context (so another reviewer's approval counts or
 * not exactly as it does there), plus `mine` (`reviewerView`): the reader's authorities, the profiles of this manifest
 * they can decide, and their own live decisions with whether each counts. Names are of linked people only.
 */
import type { Env } from '../types';
import type { Scope } from './workGraphContracts';
import type { Cost } from './workGraphRevisions';
import {
  Meter, POLICY_PROFILES, RENDER_KINDS, readComponents, takedownsCovering, type Audience, type DecisionNotCountedReason, type ManifestBody,
  type ProfileName, type ReleaseContext, type ReleaseState,
} from './workGraphReleases';
import { resolveReleaseAuthorities } from './workGraphReleaseAuthorities';
import { RELEASE_ADMIN_DEPS, type ReleaseAdminEnv } from './workGraphReleaseAdmin';
import { releasePeople } from './workGraphReleaseDirectory';

export const REVIEW_LIMITS = Object.freeze({
  /** Unpublished manifests one pending read considers at most, newest first. */
  scan: 200,
  /** Rows a pending read answers at most. */
  listMax: 100,
});

export interface ReviewerContext {
  ctx: ReleaseContext;
  /** The release authorities the reviewer holds now in this tenant and company, sorted. */
  held: string[];
  revoked: boolean;
}

/** One reviewer's context: their own authorities in the scope (nobody else's), and the scope's revoked people. */
export async function reviewerContext(env: ReleaseAdminEnv, scope: Scope, userId: number): Promise<ReviewerContext> {
  const [held, revokedUserIds, renderAdmissions] = await Promise.all([
    resolveReleaseAuthorities(env, { tenantId: scope.tenantId, companyId: scope.companyId, userId }),
    RELEASE_ADMIN_DEPS.revokedUsers(env, scope),
    // Part 12 (D5585-p12): the swarm state behind `render_unadmitted`, read from the coordinator (part 13); null is not read.
    RELEASE_ADMIN_DEPS.renderAdmissions(env, scope),
  ]);
  return {
    ctx: { scope, authorities: new Map([[userId, held]]), revokedUserIds, renderAdmissions },
    held,
    revoked: revokedUserIds.has(userId),
  };
}

/** The policy profiles an authority set can decide: those any of its authorities approves. */
export function decidableProfiles(held: readonly string[]): ProfileName[] {
  return (Object.keys(POLICY_PROFILES) as ProfileName[]).filter((p) => POLICY_PROFILES[p].authorities.some((a) => held.includes(a))).sort();
}

export interface PendingItem {
  manifestUid: string; lineAssetUid: string; digest: string; audience: Audience;
  /** Part 11: who cut the manifest (named in the answer's `people` only if linked to the company). */
  authorUserId: number;
  /** The profiles of this manifest the person can decide and has no live decision on. */
  profiles: ProfileName[];
  /** For each of those profiles, the authorities the person holds that approve it. */
  authorities: Partial<Record<ProfileName, string[]>>;
}

/** The manifests of one scope awaiting this person's decision, newest first. */
export async function pendingReleaseDecisions(
  env: Pick<Env, 'DB'>, scope: Scope, userId: number, held: readonly string[], limit: number,
): Promise<{ pending: PendingItem[]; cost: Cost }> {
  const m = new Meter(env);
  const can = decidableProfiles(held);
  if (!can.length) return { pending: [], cost: { ...m.cost } };
  const rows = await m.all<{ manifest_uid: string; line_asset_uid: string; manifest_digest: string; audience: Audience; body_json: string; actor_user_id: number }>(env.DB.prepare(
    `SELECT mf.manifest_uid, mf.line_asset_uid, mf.manifest_digest, mf.audience, mf.body_json, mf.actor_user_id
       FROM work_graph_release_manifests mf JOIN work_graph_assets a ON a.asset_uid = mf.line_asset_uid
      WHERE mf.tenant_id = ? AND mf.company_id = ? AND mf.actor_user_id <> ?
        AND a.head_revision_uid IS NOT mf.manifest_uid
      ORDER BY mf.created_at DESC, mf.manifest_uid
      LIMIT ?`,
  ).bind(scope.tenantId, scope.companyId, userId, REVIEW_LIMITS.scan));
  // The person's live decision of each (manifest, profile): their latest row, unless it is a withdrawal.
  const mine = await m.all<{ manifest_uid: string; profile: string; decision: string }>(env.DB.prepare(
    `SELECT d.manifest_uid, d.profile, d.decision FROM work_graph_release_decisions d
      WHERE d.tenant_id = ? AND d.company_id = ? AND d.reviewer_user_id = ? AND d.purpose = 'publish'
        AND d.id = (SELECT MAX(x.id) FROM work_graph_release_decisions x
                     WHERE x.manifest_uid = d.manifest_uid AND x.purpose = 'publish' AND x.profile = d.profile
                       AND x.reviewer_user_id = d.reviewer_user_id)`,
  ).bind(scope.tenantId, scope.companyId, userId));
  const decided = new Set(mine.filter((d) => d.decision !== 'withdraw').map((d) => `${d.manifest_uid} ${d.profile}`));
  const pending: PendingItem[] = [];
  for (const r of rows) {
    if (pending.length >= limit) break;
    const body = JSON.parse(r.body_json) as ManifestBody;
    const inManifest = new Set(body.components.flatMap((c) => c.profiles));
    const profiles = can.filter((p) => inManifest.has(p) && !decided.has(`${r.manifest_uid} ${p}`));
    if (!profiles.length) continue;
    if ((await takedownsCovering(env, m, scope.tenantId, scope.companyId, r.manifest_uid)).length) continue;
    const authorities: PendingItem['authorities'] = {};
    for (const p of profiles) authorities[p] = POLICY_PROFILES[p].authorities.filter((a) => held.includes(a));
    pending.push({
      manifestUid: r.manifest_uid, lineAssetUid: r.line_asset_uid, digest: r.manifest_digest, audience: r.audience,
      authorUserId: Number(r.actor_user_id), profiles, authorities,
    });
  }
  return { pending, cost: { ...m.cost } };
}

/** Part 17: one piece of a render ask, which a render can still build on. */
export interface RenderAskPiece { asset: string; revision: string; kind: string; role: string; profiles: ProfileName[] }
/** Part 17: a manifest whose render approval this person is asked for. */
export interface RenderAskItem {
  manifestUid: string; lineAssetUid: string; digest: string; audience: Audience; authorUserId: number;
  /** The pieces a render can build on: render kinds, still their asset's head. */
  pieces: RenderAskPiece[];
  /** Their profiles the person can decide and has no live render decision on. */
  profiles: ProfileName[];
  authorities: Partial<Record<ProfileName, string[]>>;
}

/** Part 17: the manifests of one scope asking this person for a render approval, newest first. */
export async function pendingRenderApprovals(
  env: Pick<Env, 'DB'>, scope: Scope, userId: number, held: readonly string[], limit: number,
): Promise<{ renderPending: RenderAskItem[]; cost: Cost }> {
  const m = new Meter(env);
  const can = decidableProfiles(held);
  if (!can.length) return { renderPending: [], cost: { ...m.cost } };
  const rows = await m.all<{ manifest_uid: string; line_asset_uid: string; manifest_digest: string; audience: Audience; body_json: string; actor_user_id: number }>(env.DB.prepare(
    `SELECT mf.manifest_uid, mf.line_asset_uid, mf.manifest_digest, mf.audience, mf.body_json, mf.actor_user_id
       FROM work_graph_release_manifests mf
      WHERE mf.tenant_id = ? AND mf.company_id = ? AND mf.actor_user_id <> ?
      ORDER BY mf.created_at DESC, mf.manifest_uid
      LIMIT ?`,
  ).bind(scope.tenantId, scope.companyId, userId, REVIEW_LIMITS.scan));
  const bodies = rows.map((r) => ({ r, body: JSON.parse(r.body_json) as ManifestBody }));
  const revs = [...new Set(bodies.flatMap(({ body }) => body.components.filter((c) => RENDER_KINDS.includes(c.kind)).map((c) => c.revision)))];
  if (!revs.length) return { renderPending: [], cost: { ...m.cost } };
  const now = await readComponents(env, m, revs);
  const mine = await m.all<{ manifest_uid: string; profile: string; decision: string }>(env.DB.prepare(
    `SELECT d.manifest_uid, d.profile, d.decision FROM work_graph_release_decisions d
      WHERE d.tenant_id = ? AND d.company_id = ? AND d.reviewer_user_id = ? AND d.purpose = 'render'
        AND d.id = (SELECT MAX(x.id) FROM work_graph_release_decisions x
                     WHERE x.manifest_uid = d.manifest_uid AND x.purpose = 'render' AND x.profile = d.profile
                       AND x.reviewer_user_id = d.reviewer_user_id)`,
  ).bind(scope.tenantId, scope.companyId, userId));
  const decided = new Set(mine.filter((d) => d.decision !== 'withdraw').map((d) => `${d.manifest_uid} ${d.profile}`));
  const renderPending: RenderAskItem[] = [];
  for (const { r, body } of bodies) {
    if (renderPending.length >= limit) break;
    const pieces: RenderAskPiece[] = body.components
      .filter((c) => RENDER_KINDS.includes(c.kind) && now.get(c.revision)?.head_revision_uid === c.revision && now.get(c.revision)?.tombstoned_at === null)
      .map((c) => ({ asset: c.asset, revision: c.revision, kind: c.kind, role: c.role, profiles: [...c.profiles] }));
    const wanted = new Set(pieces.flatMap((p) => p.profiles));
    const profiles = can.filter((p) => wanted.has(p) && !decided.has(`${r.manifest_uid} ${p}`));
    if (!profiles.length) continue;
    if ((await takedownsCovering(env, m, scope.tenantId, scope.companyId, r.manifest_uid)).length) continue;
    const authorities: RenderAskItem['authorities'] = {};
    for (const p of profiles) authorities[p] = POLICY_PROFILES[p].authorities.filter((a) => held.includes(a));
    renderPending.push({
      manifestUid: r.manifest_uid, lineAssetUid: r.line_asset_uid, digest: r.manifest_digest, audience: r.audience,
      authorUserId: Number(r.actor_user_id), pieces: pieces.filter((p) => p.profiles.some((x) => profiles.includes(x))), profiles, authorities,
    });
  }
  return { renderPending, cost: { ...m.cost } };
}

/**
 * Part 11 (D5585-p11): the names a reviewer may see beside the pending list's authors — only people linked to the
 * reviewer's company, never an email (#3841); anyone else is null. One statement, none for an empty list.
 */
export async function pendingPeople(env: Pick<Env, 'DB'>, scope: Scope, items: readonly { authorUserId: number }[]) {
  const m = new Meter(env);
  return { people: await releasePeople(env, m, items.map((i) => i.authorUserId), { linkedTo: scope.companyId }), cost: m.cost };
}

/**
 * Part 11, moved here by part 21: every person a release evaluation names — its author, the reviewers who count and
 * those who do not (whoever asked for changes is among the latter) — and, part 14 (D5585-p14), every attester of a
 * pinned piece, or the person an attesting agent run acted for.
 */
export const releasePeopleIds = (rel: ReleaseState | null): number[] => (rel ? [
  rel.authorUserId, ...rel.approvals.map((a) => a.reviewerUserId), ...rel.notCounted.map((d) => d.reviewerUserId),
  ...rel.components.flatMap((c) => c.attestations.map((a) => a.userId)),
] : []);

/** Part 21: one of the reader's own live decisions on the manifest, and whether it counts (with the one reason if not). */
export interface MyDecision {
  profile: ProfileName; decision: string; authority: string; decidedAt: string;
  counts: boolean; reason: DecisionNotCountedReason | null;
}
export interface ReviewerView {
  /** The release authorities the reader holds now in this tenant and company. */
  authorities: string[];
  /** The policy profiles of this manifest an authority they hold approves. */
  decidable: ProfileName[];
  /** Whether they cut it: an author cannot approve their own manifest. */
  author: boolean;
  /** Their live decisions on it, by profile. */
  decisions: MyDecision[];
}

/** Part 21: the reader's own place in a release evaluation, derived from it alone (no further read). */
export function reviewerView(rel: ReleaseState, userId: number, held: readonly string[]): ReviewerView {
  const inManifest = new Set(rel.components.flatMap((c) => c.profiles));
  const decisions: MyDecision[] = [
    ...rel.approvals.filter((a) => a.reviewerUserId === userId)
      .map((a) => ({ profile: a.profile, decision: 'approve', authority: a.authority, decidedAt: a.decidedAt, counts: true, reason: null })),
    ...rel.notCounted.filter((d) => d.reviewerUserId === userId)
      .map((d) => ({ profile: d.profile, decision: d.decision, authority: d.authority, decidedAt: d.decidedAt, counts: false, reason: d.reason })),
  ].sort((a, b) => (a.profile < b.profile ? -1 : a.profile > b.profile ? 1 : 0));
  return {
    authorities: [...held],
    decidable: decidableProfiles(held).filter((p) => inManifest.has(p)),
    author: rel.authorUserId === userId,
    decisions,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Part 28 (D5585-p28): the reviewer's own companies with release records, for the reviewer page and the Inbox count

/** One company the person is linked to that has release records, in the tenant those records live under. */
export interface MyReleaseCompany {
  tenantId: number; companyId: number; companyUid: string; companyName: string;
  /** The release authorities the person holds there now, sorted. */
  authorities: string[];
  /** True while the person's account is revoked: nothing is counted for them, and they cannot decide. */
  revoked: boolean;
  /** Releases awaiting their publish decision, and render approvals asked of them; at most `REVIEW_LIMITS.listMax` each. */
  pending: number;
  renderPending: number;
}

/** At most this many companies one `mine` read answers; a person linked to more is told so (`truncated`). */
export const MINE_MAX = 20;

/**
 * The companies the person is linked to (not archived) that have release lines or release authorities, each in the
 * tenant its release records live under, with what waits for them there. A company with records under two tenants is
 * listed once per tenant. Only the person's own authorities are read, and every count uses the reviewer reads above.
 */
export async function myReleaseCompanies(env: ReleaseAdminEnv, userId: number): Promise<{ companies: MyReleaseCompany[]; truncated: boolean; cost: Cost }> {
  const m = new Meter(env);
  const rows = await m.all<{ tenant_id: number; company_id: number; uid: string; company_name: string }>(env.DB.prepare(
    `SELECT s.tenant_id, s.company_id, cp.uid, cp.company_name
       FROM (SELECT tenant_id, company_id FROM work_graph_release_lines
             UNION SELECT tenant_id, company_id FROM work_graph_release_authority_events) s
       JOIN user_company_links l ON l.company_id = s.company_id AND l.user_id = ?
       JOIN company_profiles cp ON cp.id = s.company_id AND cp.archived_at IS NULL
      ORDER BY cp.company_name COLLATE NOCASE, s.company_id, s.tenant_id
      LIMIT ?`,
  ).bind(userId, MINE_MAX + 1));
  const cost: Cost = { ...m.cost };
  const add = (c: Cost) => { cost.d1Statements += c.d1Statements; cost.d1Batches += c.d1Batches; };
  const companies: MyReleaseCompany[] = [];
  for (const r of rows.slice(0, MINE_MAX)) {
    const scope: Scope = { tenantId: Number(r.tenant_id), companyId: Number(r.company_id), projectId: null };
    const rc = await reviewerContext(env, scope, userId);
    const item: MyReleaseCompany = {
      tenantId: scope.tenantId, companyId: scope.companyId, companyUid: r.uid, companyName: r.company_name, authorities: rc.held, revoked: rc.revoked, pending: 0, renderPending: 0,
    };
    if (!rc.revoked && rc.held.length) {
      const p = await pendingReleaseDecisions(env, scope, userId, rc.held, REVIEW_LIMITS.listMax);
      const a = await pendingRenderApprovals(env, scope, userId, rc.held, REVIEW_LIMITS.listMax);
      add(p.cost); add(a.cost);
      item.pending = p.pending.length;
      item.renderPending = a.renderPending.length;
    }
    companies.push(item);
  }
  return { companies, truncated: rows.length > MINE_MAX, cost };
}
