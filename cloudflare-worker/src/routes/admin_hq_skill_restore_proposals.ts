/**
 * D4537 part 6 (#4537; canvas D4956-p1, SK-26 and SK-27) — Eadwyn's proposals on restoring a published version of an
 * Axal skill as its draft. Mounted at `/api/admin/ai-agents/skills`, beside `admin_hq_skills.ts`. Super Admins only.
 *
 *   POST /:uid/restore/proposals { kind: 'version' }                    which version to restore
 *   POST /:uid/restore/proposals { kind: 'reason', from_version }       words for the reason, for one version
 *     with { estimate: true }                      → { estimate: { hold_microusd, model }, basis }: runs and writes nothing
 *     with { quote: { hold_microusd, model } }     → { basis, proposal: { version, why } | { reason }, receipt }
 *
 * One `workspace_explain` run through `services/aiRouter.ts`, quoted first and pinned to that quote, as D8827's
 * proposals are; nothing else calls a model. `basis` names the draft (`draft_hash`) and the versions it read, so the
 * page can tell when the draft has moved on.
 *
 * It proposes only a version `POST /:uid/restore` could take: published, not what the draft already holds, and still
 * accepted by today's draft rules. It stores nothing and restores nothing.
 *
 * Refusals: 401; 403 for anyone but a Super Admin, `support_session_refused`; 404 `not_found`; 409 `retired` |
 * `nothing_to_propose` | `already_restored` | `quote_changed`; 400 `kind_invalid` | `version_unknown` | a draft rule's
 * own code; 403 `assist_off`, 402 a budget stop and 422/503 the guard, each in its own words (`refuseRun`); 503
 * `proposals_unavailable` (not reached, nothing charged) and `proposals_unmatched` (the answer named something the
 * records do not hold, so it is not shown).
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireSuperAdmin, selectJwt } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import { railFor, refuseRun } from '../util/railContext';
import type { RouteMount } from '../util/routeRegistry';
import { run as aiRun, quoteRun, type RunOptions } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { draftHash } from '../services/agents/skillLifecycle';
import { skillByUid, type SkillRow, type VersionRow } from '../services/agents/skillLinks';
import { draftPartsOf } from '../services/agents/skillPublish';
import { checkVersion, versionParts } from '../services/agents/skillRecovery';
import {
  RESTORE_MAX_TOKENS, RESTORE_OPTION, RESTORE_PAGE, VERSIONS_READ_MAX, readRestoreAnswer, restoreMessages,
  type RestoreFacts, type RestoreKind, type VersionFacts,
} from '../services/agents/skillRestoreProposals';
import { chargedOf } from './team_skill_proposals';

type C = Context<{ Bindings: Env }>;
type Deps = { runner: typeof aiRun; quoter: typeof quoteRun };
const LIVE: Deps = { runner: aiRun, quoter: quoteRun };

const say = (c: C, status: number, code: string, message: string, extra?: Record<string, unknown>) => refuse(c, status, { code, message, extra });

type Basis = { draft_hash: string; versions: number[] };

/** What one run reads, or the refusal. */
async function factsFor(c: C, s: SkillRow, kind: RestoreKind, from: unknown): Promise<{ facts: RestoreFacts; basis: Basis } | Response> {
  const draft = await draftPartsOf(c.env, s);
  const hash = await draftHash(draft);
  const rows = (await c.env.DB.prepare('SELECT * FROM agent_skill_versions WHERE skill_id = ? ORDER BY version DESC').bind(s.id).all<VersionRow & { release_note?: string | null }>()).results ?? [];
  const holds = async (v: VersionRow) => (await draftHash(versionParts(v))) === hash;
  const read: VersionFacts[] = [];
  const add = (v: VersionRow & { release_note?: string | null }) => read.push({ version: v.version, current: v.version === s.current_version, release_note: v.release_note ?? null, parts: versionParts(v) });
  if (kind === 'reason') {
    const v = Number.isSafeInteger(from) ? rows.find((r) => r.version === from) : undefined;
    if (!v) return say(c, 400, 'version_unknown', 'Choose a version this skill published. Nothing was run.');
    const checked = await checkVersion(c.env, s, v);
    if (!checked.ok) return say(c, 400, checked.code, `v${v.version} cannot be the draft as it was: ${checked.message} Nothing was run.`, checked.tool ? { tool: checked.tool } : undefined);
    if (await holds(v)) return say(c, 409, 'already_restored', `The draft already holds v${v.version}'s definition. Nothing was run.`);
    add(v);
  } else {
    for (const v of rows) {
      if (read.length >= VERSIONS_READ_MAX) break;
      if (!(await holds(v)) && (await checkVersion(c.env, s, v)).ok) add(v);
    }
    if (!read.length) return say(c, 409, 'nothing_to_propose', 'No published version can be restored now, so Eadwyn has nothing to propose. Nothing was run.');
  }
  return {
    facts: { kind, draft, numbers: [...rows.map((r) => r.version), s.current_version + 1], versions: read },
    basis: { draft_hash: hash, versions: read.map((v) => v.version) },
  };
}

function runOptions(c: C, user: User, uid: string, f: RestoreFacts): RunOptions {
  const { systemPrompt, messages } = restoreMessages(f);
  return {
    task: 'workspace_explain', userId: Number(user.id), systemPrompt, messages, maxTokens: RESTORE_MAX_TOKENS, temperature: 0.2,
    surface: AI_SURFACE.hqSkillRestore, rail: railFor(c, { page: RESTORE_PAGE, option: RESTORE_OPTION[f.kind] }, `skill:${uid}`),
  };
}

async function propose(c: C, deps: Deps): Promise<Response> {
  const user = await requireSuperAdmin(c);
  if ((await selectJwt(c))?.payload.impersonated_by) return say(c, 403, 'support_session_refused', 'Eadwyn does not run inside a support session. Nothing was run.');
  const s = await skillByUid(c.env, c.req.param('uid') ?? '');
  if (!s || s.scope !== 'hq') return say(c, 404, 'not_found', 'There is no such Axal skill.');
  const b = await readJsonObject<Record<string, any>>(c);
  if (b instanceof Response) return b;
  if (b.kind !== 'version' && b.kind !== 'reason') return say(c, 400, 'kind_invalid', 'Ask for a version or for a reason. Nothing was run.');
  if (s.status === 'retired') return say(c, 409, 'retired', 'A retired skill is not restored. Its replacement carries on.');
  const got = await factsFor(c, s, b.kind, b.from_version);
  if (got instanceof Response) return got;
  const opts = runOptions(c, user, s.uid, got.facts);
  const q = await deps.quoter(c.env, opts);
  if (!q.ok) return refuseRun(c, q) ?? say(c, 503, 'proposals_unavailable', 'Eadwyn is not available right now. Nothing was run, and nothing was charged.');
  const estimate = { hold_microusd: q.hold_microusd, model: q.model };
  if (b.estimate === true) return c.json({ estimate, basis: got.basis });
  // No run without the quote the person saw.
  if (!b.quote || b.quote.hold_microusd !== q.hold_microusd || b.quote.model !== q.model) {
    return say(c, 409, 'quote_changed', 'The cost of this read changed. Check the new hold, then ask again. Nothing was run.', { estimate });
  }
  const r = await deps.runner(c.env, {
    ...opts, task: opts.task, surface: opts.surface, rail: opts.rail, model: q.model, pinMicrousd: q.hold_microusd,
  });
  const stop = refuseRun(c, r);
  if (stop) return stop;
  if (!r.ok) return say(c, 503, 'proposals_unavailable', 'Eadwyn could not be reached. Nothing was proposed, and nothing was charged.');
  const proposal = readRestoreAnswer(r.output, got.facts);
  if (!proposal) return say(c, 503, 'proposals_unmatched', 'Eadwyn’s answer could not be matched to this skill’s versions, so it is not shown. The read itself was charged.');
  return c.json({ basis: got.basis, proposal, receipt: { held_microusd: q.hold_microusd, charged_microusd: await chargedOf(c.env, Number(user.id), r.usageLogId) } });
}

/** The same route over a stub model and quote, for tests. */
export function createSkillRestoreProposalsRouter(deps: Partial<Deps> = {}) {
  const d: Deps = { ...LIVE, ...deps };
  const router = new Hono<{ Bindings: Env }>();
  router.post('/:uid/restore/proposals', (c) => propose(c, d));
  return router;
}

// The explicit route on the mounted router, so the auth inventory and the API drift scanner read it.
const hqSkillRestoreProposals = new Hono<{ Bindings: Env }>();
hqSkillRestoreProposals.post('/:uid/restore/proposals', (c) => propose(c, LIVE));
export default hqSkillRestoreProposals;

export const mount: RouteMount = { path: '/api/admin/ai-agents/skills', router: hqSkillRestoreProposals };
