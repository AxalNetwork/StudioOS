/**
 * Phase 0.2 / Task #23 — Per-role onboarding wizards.
 *
 * Persists wizard step state per user so login can resume the right
 * step. Mirrors backend/app/api/routes/onboarding.py — same response
 * shapes so the frontend wizard works against either backend.
 *
 *   GET  /api/onboarding/progress   (`?flow=` reads one role's saved draft, D10629)
 *   PUT  /api/onboarding/progress   {flow, step, total_steps, data, revision?, project_id?}
 *   POST /api/onboarding/complete   {flow}
 *   POST /api/onboarding/licence    {licence}  — Auth v2 licence picker (A2)
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { ensureExploringSchema, getSuggestedRole, upsertSuggestedRole } from '../services/exploringSchema';
import { draftInvestorThesis, saveInvestorProfile } from './investor_signals';
import { isLicence, holdsLicence } from '../services/accountLicences';
import { canAccessProject } from '../services/projectAccess';
import { isDraftFlow, keepActiveDraft, readDraft, saveDraft, type DraftFlow } from '../services/onboardingDrafts';
import { refuse } from '../util/refusal';

const onboarding = new Hono<{ Bindings: Env }>();

const VALID_FLOWS = new Set(['founder', 'investor', 'partner']);
const VALID_LICENCES = new Set(['founder', 'investor', 'advisor', 'partner']);
const WIZARD_LICENCES = new Set(['founder', 'investor', 'partner']);

async function enforceFlowMatch(
  env: Env,
  user: any,
  flow: string,
): Promise<{ ok: true; active: boolean } | { ok: false; status: number; error: string }> {
  // Server-side role-flow binding. Admins can write any flow (seeding,
  // impersonation); everyone else may only touch their own role's
  // wizard. Exploring users may run the wizard for their chosen licence
  // (stored as suggested_role) while membership is under review.
  const role = String(user?.role || '').toLowerCase();
  // D10629: `active` says whether this flow is the one the app's onboarding gate resumes. A second licence the
  // member also holds has a draft of its own and never becomes the active flow.
  if (role === 'admin') return { ok: true, active: true };
  if (role === flow) return { ok: true, active: true };
  if (role === 'exploring') {
    const suggested = await getSuggestedRole(env, user.id);
    if (suggested === flow) return { ok: true, active: true };
  } else if (isLicence(flow) && holdsLicence(user, flow)) {
    return { ok: true, active: false };
  }
  return { ok: false, status: 403, error: 'flow does not match your role' };
}

async function ensureSchema(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS onboarding_progress (
         user_id INTEGER PRIMARY KEY,
         flow TEXT NOT NULL,
         step INTEGER NOT NULL DEFAULT 0,
         total_steps INTEGER NOT NULL DEFAULT 0,
         data TEXT,
         completed_at TEXT,
         created_at TEXT DEFAULT (datetime('now')),
         updated_at TEXT DEFAULT (datetime('now'))
       )`
    ).run();
  } catch (e: any) {
    console.error('onboarding_progress schema:', e?.message);
  }
}

/** Marks a second licence's draft finished, keeping the date of the first time. `data` null leaves the answers. */
function finishDraft(env: Env, userId: number, flow: DraftFlow, data: string | null) {
  return env.DB.prepare(
    `INSERT INTO onboarding_role_drafts (user_id, flow, data, completed_at) VALUES (?1, ?2, COALESCE(?3, '{}'), datetime('now'))
     ON CONFLICT(user_id, flow) DO UPDATE SET data = COALESCE(?3, onboarding_role_drafts.data),
       completed_at = COALESCE(onboarding_role_drafts.completed_at, excluded.completed_at),
       revision = onboarding_role_drafts.revision + 1, updated_at = datetime('now')`,
  ).bind(userId, flow, data);
}

function rowToDto(row: any) {
  if (!row) return { flow: null, step: 0, total_steps: 0, data: {}, completed_at: null };
  let data: any = {};
  if (row.data) {
    try { data = JSON.parse(row.data); } catch { data = {}; }
  }
  return {
    flow: row.flow,
    step: row.step || 0,
    total_steps: row.total_steps || 0,
    data,
    completed_at: row.completed_at || null,
  };
}

onboarding.get('/progress', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const asked = c.req.query('flow');
  if (asked !== undefined) {
    // One role's own draft. A read that fails says so: "nothing saved" would invite the member to start again.
    if (!isDraftFlow(asked)) return refuse(c, 400, { code: 'invalid_flow', message: 'Ask for the founder, investor or partner setup.' });
    c.header('Cache-Control', 'private, no-store');
    try {
      const draft = await readDraft(c.env, user.id, asked);
      return c.json(draft ?? { ...rowToDto(null), flow: asked, revision: 0, saved_at: null, project_id: null });
    } catch (e) {
      return refuse(c, 503, { code: 'draft_unreadable', message: 'Your saved answers could not be read. Try again in a moment.', raw: e });
    }
  }
  const row = await c.env.DB.prepare(
    `SELECT flow, step, total_steps, data, completed_at FROM onboarding_progress WHERE user_id = ?`
  ).bind((user as any).id).first<any>();
  // Task #24 — admins are never subject to the onboarding chatbot. A
  // leftover incomplete flow='chat' row (e.g. account created as a partner,
  // then promoted) must not report as an active chat flow, or the SPA gate
  // would pin the admin to /onboarding/chat. Treat it as no active flow.
  const role = String((user as any).role || '').toLowerCase();
  if (role === 'admin' && row?.flow === 'chat' && !row.completed_at) {
    return c.json(rowToDto(null));
  }
  return c.json(rowToDto(row));
});

onboarding.post('/investor/thesis-draft', async (c) => {
  const user = await requireAuth(c);
  const guard = await enforceFlowMatch(c.env, user, 'investor');
  if (!guard.ok) return c.json({ error: guard.error }, 403);
  c.header('Cache-Control', 'private, no-store');
  await ensureSchema(c.env);
  const answer = (await readDraft(c.env, user.id, 'investor').catch(() => null))?.data;
  const draft = answer ? draftInvestorThesis(answer) : null;
  if (!draft) return c.json({ error: 'Save your stages and sectors before drafting a thesis.' }, 409);
  return c.json({ draft });
});

onboarding.put('/progress', async (c) => {
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  if (!VALID_FLOWS.has(body.flow)) return c.json({ error: 'invalid flow' }, 400);
  const guard = await enforceFlowMatch(c.env, user, body.flow);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status as any);
  const step = Math.max(0, Number(body.step) || 0);
  const totalSteps = Math.max(0, Number(body.total_steps) || 0);
  const dataJson = JSON.stringify(body.data || {});
  if (dataJson.length > 64_000) return c.json({ error: 'data too large' }, 400);

  // D10629: a page that read a draft names its revision; one that did not (an older page) saves as before.
  const revision = body.revision ?? null;
  if (revision !== null && (!Number.isSafeInteger(revision) || revision < 0)) {
    return refuse(c, 400, { code: 'invalid_revision', message: 'Reload your saved answers and try again.' });
  }
  let projectId: number | null | undefined;
  if (body.project_id !== undefined) {
    projectId = body.project_id;
    if (projectId !== null) {
      const project = Number.isSafeInteger(projectId)
        ? await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(projectId).first<{ id: number; founder_id: number | null }>()
        : null;
      if (!project || !(await canAccessProject(c.env, user, project))) {
        return refuse(c, 404, { code: 'venture_not_found', message: 'That venture is not available to you.' });
      }
    }
  }

  await ensureSchema(c.env);
  const saved = await saveDraft(c.env, user.id, body.flow, { step, total_steps: totalSteps, data: dataJson, revision, project_id: projectId }, guard.active);
  if (saved === null) {
    return refuse(c, 409, { code: 'draft_changed', message: 'These answers were changed somewhere else. Load the newer copy before you continue.' });
  }
  return c.json({ ok: true, revision: saved });
});

onboarding.post('/complete', async (c) => {
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  if (!VALID_FLOWS.has(body?.flow)) return c.json({ error: 'invalid flow' }, 400);
  const guardC = await enforceFlowMatch(c.env, user, body.flow);
  if (!guardC.ok) return c.json({ error: guardC.error }, guardC.status as any);
  await ensureSchema(c.env);
  let profile;
  if (body.flow === 'investor') {
    const data = body.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return c.json({ error: 'Reload onboarding and review your answers before finishing.' }, 409);
    }
    const rawTarget = data.lp_target_usd;
    const target = rawTarget == null || rawTarget === '' ? null
      : typeof rawTarget === 'number' || typeof rawTarget === 'string' ? Number(rawTarget) : NaN;
    if (target !== null && (!Number.isSafeInteger(target) || target < 0)) {
      return c.json({ error: 'Enter the optional fund target as whole US dollars.' }, 422);
    }
    const progress = JSON.stringify({ ...data, _investor_onboarding_version: 2 });
    if (progress.length > 64_000) return c.json({ error: 'data too large' }, 400);
    const completion = !guardC.active ? finishDraft(c.env, user.id, 'investor', progress) : c.env.DB.prepare(
      `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, data, completed_at, updated_at)
       VALUES (?, 'investor', 7, 8, ?, datetime('now'), datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         flow=excluded.flow, step=excluded.step, total_steps=excluded.total_steps, data=excluded.data,
         completed_at=CASE WHEN onboarding_progress.flow='investor'
           THEN COALESCE(onboarding_progress.completed_at, excluded.completed_at) ELSE excluded.completed_at END,
         updated_at=excluded.updated_at`,
    ).bind(user.id, progress);
    try {
      // Undefined answers stay omitted in the canonical writer. Explicitly
      // skipped optional answers use null or [] so Review and the store agree.
      profile = await saveInvestorProfile(c.env, user, {
        investor_type: data.investor_type, accreditation_status: data.accreditation_status, country: data.country,
        ticket_band: data.check_size, stages: data.stages, sectors: data.sectors, geos: data.geos,
        anti_thesis_sectors: data.anti_thesis_sectors ?? [], anti_thesis_stages: data.anti_thesis_stages ?? [],
        firm_name: data.firm_name ?? null, thesis_text: data.thesis_text ?? null,
        ...(typeof data.contribute_to_signals === 'boolean' ? { contribute_to_signals: data.contribute_to_signals } : {}),
        lp_intent: data.lp_intent ?? null, lp_target_usd: target, notes: data.notes ?? null,
      }, completion);
    } catch {
      return c.json({ error: 'Could not finish your investor profile. Your saved answers are still available.' }, 503);
    }
    if (!profile) return c.json({ error: 'Complete the required answers before finishing your investor profile.' }, 422);
  } else if (!guardC.active) {
    await finishDraft(c.env, user.id, body.flow, null).run();
  } else {
    await c.env.DB.prepare(
      `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at)
       VALUES (?, ?, 0, 0, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET completed_at=datetime('now'), updated_at=datetime('now')`
    ).bind(user.id, body.flow).run();
  }
  // D10629: the finished flow's own draft says so too, so a later role switch still finds it finished.
  if (guardC.active) await keepActiveDraft(c.env, user.id).run();
  // Task #5 — flip users.assistant_enabled so the Dashboard surfaces the
  // pinned personal-assistant chat for first-time post-onboarding users.
  // Best-effort: column may not yet exist on a partially-migrated dev
  // DB, in which case we swallow and move on (assistant route's
  // ensureSchema will add it lazily on first use).
  try {
    await c.env.DB.prepare(
      `UPDATE users SET assistant_enabled = 1 WHERE id = ?`
    ).bind((user as any).id).run();
  } catch (e: any) {
    if (!/no such column/i.test(e?.message || '')) {
      console.warn('[onboarding] assistant_enabled flip skipped:', e?.message);
    }
  }

  // Project the founder's answers onto their real project record. Until this
  // existed, `onboarding_progress.data` was written on every step and read back
  // only by the wizard rehydrating itself — so the moment a founder finished,
  // their problem / solution / why-now went unreachable and the next surface
  // asked for them again as empty textareas.
  //
  // Deliberately after `completed_at` is stamped, and deliberately swallowing:
  // onboarding is finished either way, and no projection failure may strand a
  // founder in the wizard. `applyFounderOnboarding` already returns outcomes
  // instead of throwing; the catch is for the dynamic import itself.
  let projection: string | undefined;
  if (body.flow === 'founder') {
    try {
      const { applyFounderOnboarding } = await import('../services/onboardingProjection');
      const outcome = await applyFounderOnboarding(c.env, user as any);
      projection = outcome.status;
      if (outcome.status === 'error') {
        console.warn('[onboarding] project projection failed:', outcome.reason);
      }
    } catch (e: any) {
      console.warn('[onboarding] project projection unavailable:', e?.message);
    }
  }
  return c.json({ ok: true, completed_at: true, ...(projection ? { projection } : {}), ...(profile ? { profile } : {}) });
});

// Auth & Onboarding v2 — licence picker (A2). Records the user's chosen
// licence as suggested_role and advances onboarding_progress out of the
// `licence` gate into the role wizard (or marks complete for advisor).
onboarding.post('/licence', async (c) => {
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const licence = String(body.licence || '').toLowerCase();
  if (!VALID_LICENCES.has(licence)) return c.json({ error: 'invalid licence' }, 400);

  // THE CONSENT IS REQUIRED, NOT OPTIONAL. This gate is the one screen every
  // fresh signup passes whatever the auth method, so it is where acceptance of
  // the terms and privacy policy is actually collected — `/register` is skipped
  // entirely by Google and magic-link arrivals. Rejecting the request when the
  // flag is absent is the point: a crafted POST must not be able to take the
  // licence and skip the record, which would put the account back in the state
  // this change exists to end (accepted in theory, recorded nowhere).
  if (body.accepted_terms !== true) {
    return c.json({ error: 'terms_acceptance_required' }, 400);
  }

  await ensureExploringSchema(c.env);
  await upsertSuggestedRole(c.env, user.id, licence);
  await ensureSchema(c.env);

  // D10629: keep the answers of the role being left, then open the chosen role where it was left.
  const keep = keepActiveDraft(c.env, user.id);
  if (WIZARD_LICENCES.has(licence)) {
    await c.env.DB.batch([keep, c.env.DB.prepare(
      `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, data, completed_at, updated_at)
       SELECT u.id, ?2, COALESCE(d.step, 0), COALESCE(d.total_steps, 0), COALESCE(d.data, '{}'), NULL, datetime('now')
         FROM users u LEFT JOIN onboarding_role_drafts d ON d.user_id = u.id AND d.flow = ?2 WHERE u.id = ?1
       ON CONFLICT(user_id) DO UPDATE SET
         flow = excluded.flow,
         step = excluded.step,
         total_steps = excluded.total_steps,
         data = excluded.data,
         completed_at = NULL,
         updated_at = datetime('now')`
    ).bind(user.id, licence)]);
  } else {
    await keep.run();
    // Advisor — no dedicated wizard; licence step is complete.
    await c.env.DB.prepare(
      `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, data, completed_at, updated_at)
       VALUES (?, 'advisor', 0, 0, '{}', datetime('now'), datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         flow = 'advisor',
         step = 0,
         total_steps = 0,
         completed_at = datetime('now'),
         updated_at = datetime('now')`
    ).bind(user.id).run();
  }

  // Record the acceptance and let the obligations follow. Deliberately AFTER the
  // licence is stored: the obligation rows are seeded per role, so recording
  // first could satisfy rows that the role change then prunes. Wrapped because a
  // bookkeeping failure must not cost the person their licence choice — they
  // would land back on this gate with no way past it. The next call reconciles.
  try {
    const { recordTermsAcceptance } = await import('../services/trust');
    await recordTermsAcceptance(c.env, user.id, {
      surface: 'onboarding_licence',
      ip: c.req.header('cf-connecting-ip') || null,
      ua: c.req.header('user-agent') || null,
    });
  } catch (e) {
    console.warn('[onboarding] recordTermsAcceptance failed', e);
  }

  return c.json({ ok: true, licence, suggested_role: licence });
});

export default onboarding;
