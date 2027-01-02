/**
 * D10629 part 2 (#10629): a member's saved onboarding answers, one draft per role.
 *
 * `onboarding_progress` holds the flow the app's onboarding gate resumes, one row per member.
 * `onboarding_role_drafts` keeps a copy for each role, so a role switch loses nothing. The member's
 * own role writes both, in one batch; a second licence the member also holds writes only its draft,
 * so it never sends them back to a wizard they did not open.
 */
import type { Env } from '../types';

export const DRAFT_FLOWS = ['founder', 'investor', 'partner'] as const;
export type DraftFlow = (typeof DRAFT_FLOWS)[number];
export const isDraftFlow = (v: unknown): v is DraftFlow => (DRAFT_FLOWS as readonly unknown[]).includes(v);

export type OnboardingDraft = {
  flow: DraftFlow; step: number; total_steps: number; data: Record<string, unknown>; revision: number;
  completed_at: string | null; saved_at: string | null; project_id: number | null;
};
type Row = { step: number | null; total_steps: number | null; data: string | null; completed_at: string | null; updated_at: string | null };

/** Stored answers as an object. Text that is not one throws: unreadable answers must not read as "nothing saved". */
function answers(raw: string | null): Record<string, unknown> {
  if (raw == null || raw === '') return {};
  const v = JSON.parse(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Onboarding answers unreadable');
  return v;
}

/** The member's draft for one role, or null when nothing was ever saved. Throws when it cannot be read. */
export async function readDraft(env: Env, userId: number, flow: DraftFlow): Promise<OnboardingDraft | null> {
  const [active, kept] = await env.DB.batch<any>([
    env.DB.prepare('SELECT step, total_steps, data, completed_at, updated_at FROM onboarding_progress WHERE user_id = ? AND flow = ?').bind(userId, flow),
    env.DB.prepare('SELECT step, total_steps, data, completed_at, updated_at, revision, project_id FROM onboarding_role_drafts WHERE user_id = ? AND flow = ?').bind(userId, flow),
  ]);
  const copy = kept.results[0] as (Row & { revision: number; project_id: number | null }) | undefined;
  // The active row wins for its own flow: sign-up and admin role changes write only that one.
  const row = (active.results[0] as Row | undefined) ?? copy;
  if (!row) return null;
  return {
    flow, step: Number(row.step) || 0, total_steps: Number(row.total_steps) || 0, data: answers(row.data),
    revision: Number(copy?.revision ?? 0), completed_at: row.completed_at ?? null, saved_at: row.updated_at ?? null,
    project_id: copy?.project_id ?? null,
  };
}

/** Copies the active row into its role's draft. A flow with no wizard (chat, licence, advisor) copies nothing. */
export function keepActiveDraft(env: Env, userId: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO onboarding_role_drafts (user_id, flow, step, total_steps, data, completed_at, updated_at)
     SELECT p.user_id, p.flow, MAX(0, COALESCE(p.step, 0)), MAX(0, COALESCE(p.total_steps, 0)), COALESCE(p.data, '{}'), p.completed_at, COALESCE(p.updated_at, datetime('now'))
       FROM onboarding_progress p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND p.flow IN ('founder', 'investor', 'partner')
     ON CONFLICT(user_id, flow) DO UPDATE SET step = excluded.step, total_steps = excluded.total_steps, data = excluded.data,
       completed_at = excluded.completed_at, updated_at = excluded.updated_at, revision = onboarding_role_drafts.revision + 1`,
  ).bind(userId);
}

/**
 * Opens one role's setup from its first step, for an account Axal has just given that role: what the active row holds is
 * kept in its own role's draft, then the new role's own answers are opened, never another role's. Run both in one batch.
 */
export function openRoleSetup(env: Env, userId: number, flow: DraftFlow): D1PreparedStatement[] {
  return [keepActiveDraft(env, userId), env.DB.prepare(
    `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, data, completed_at, updated_at)
     SELECT u.id, ?2, 0, COALESCE(d.total_steps, 0), COALESCE(d.data, '{}'), NULL, datetime('now')
       FROM users u LEFT JOIN onboarding_role_drafts d ON d.user_id = u.id AND d.flow = ?2 WHERE u.id = ?1
     ON CONFLICT(user_id) DO UPDATE SET flow = excluded.flow, step = 0, total_steps = excluded.total_steps,
       data = excluded.data, completed_at = NULL, updated_at = datetime('now')`,
  ).bind(userId, flow)];
}

export type DraftSave = {
  step: number; total_steps: number; data: string;
  /** The revision the page read, or null when it did not say (a page from before this release). */
  revision: number | null;
  /** The venture the founder has selected; undefined leaves the stored one. */
  project_id?: number | null;
};

/**
 * Saves one role's answers. The draft is written first and only when its revision is still the one the
 * page read; the active row follows in the same batch, and only when the draft was written. Returns the
 * new revision, or null when a newer copy exists and nothing was written.
 */
export async function saveDraft(env: Env, userId: number, flow: DraftFlow, save: DraftSave, active: boolean): Promise<number | null> {
  const setProject = save.project_id === undefined ? 0 : 1;
  const project = save.project_id ?? null;
  const statements = [
    env.DB.prepare(
      `INSERT INTO onboarding_role_drafts (user_id, flow, step, total_steps, data, project_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE ?7 IS NULL OR ?7 = COALESCE((SELECT revision FROM onboarding_role_drafts WHERE user_id = ?1 AND flow = ?2), 0)
       ON CONFLICT(user_id, flow) DO UPDATE SET step = excluded.step, total_steps = excluded.total_steps, data = excluded.data,
         project_id = CASE WHEN ?8 = 1 THEN excluded.project_id ELSE onboarding_role_drafts.project_id END,
         revision = onboarding_role_drafts.revision + 1, updated_at = datetime('now')
       RETURNING revision`,
    ).bind(userId, flow, save.step, save.total_steps, save.data, project, save.revision, setProject),
  ];
  if (active) {
    statements.push(env.DB.prepare(
      `INSERT INTO onboarding_progress (user_id, flow, step, total_steps, data, updated_at)
       SELECT ?, ?, ?, ?, ?, datetime('now') WHERE changes() = 1
       ON CONFLICT(user_id) DO UPDATE SET flow = excluded.flow, step = excluded.step, total_steps = excluded.total_steps,
         data = excluded.data, updated_at = datetime('now')`,
    ).bind(userId, flow, save.step, save.total_steps, save.data));
  }
  const [written] = await env.DB.batch<{ revision: number }>(statements);
  return written.results[0] ? Number(written.results[0].revision) : null;
}

type Field = { key: string; label: string; step: string; when?: (d: Record<string, any>) => boolean };
const formedAlready = (d: Record<string, any>) => d.stage === 'formed';
/**
 * The answers each wizard asks for before it lets a member go on, in the wizard's order and by its own step
 * keys. `frontend/test/onboarding_setup_10629.test.mjs` holds this list to the pages' own checks.
 */
export const REQUIRED: Record<DraftFlow, readonly Field[]> = {
  founder: [
    { key: 'stage', label: 'Where the company is', step: 'stage' },
    { key: 'origin', label: 'Where the company comes from', step: 'origin', when: (d) => !formedAlready(d) },
    { key: 'institution', label: 'Institution', step: 'origin', when: (d) => !formedAlready(d) && !!d.origin && d.origin !== 'independent' },
    { key: 'company_name', label: 'Company name', step: 'company' },
    { key: 'primary_need', label: 'Primary need', step: 'company' },
  ],
  investor: [
    { key: 'investor_type', label: 'How you work with Axal VC', step: 'profile' },
    { key: 'accreditation_status', label: 'Accreditation', step: 'accreditation' },
    { key: 'country', label: 'Country of residence', step: 'accreditation' },
    { key: 'check_size', label: 'Typical check size', step: 'check' },
    { key: 'stages', label: 'Stages', step: 'check' },
    { key: 'sectors', label: 'Sectors', step: 'sectors' },
    { key: 'geos', label: 'Regions', step: 'sectors' },
  ],
  partner: [
    { key: 'firm_name', label: 'Firm name', step: 'firm' },
    { key: 'services', label: 'Services', step: 'catalog' },
  ],
};
const answered = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== '');

/** The required answers still missing. Keys and labels only: no answer is ever returned. */
export function missingAnswers(flow: DraftFlow, data: Record<string, unknown>) {
  return REQUIRED[flow].filter((f) => (!f.when || f.when(data)) && !answered(data[f.key]))
    .map(({ key, label, step }) => ({ key, label, step }));
}

/** Answers in different steps that cannot both be true. */
export function contradictions(flow: DraftFlow, data: Record<string, unknown>) {
  if (flow !== 'founder' || data.stage !== 'not_formed') return [];
  return data.stage_detail === 'Revenue' || data.stage_detail === 'Scaling'
    ? [{ key: 'stage_detail', step: 'company', with_key: 'stage', with_step: 'stage',
      message: `Stage “${data.stage_detail}” contradicts step 1, “Not formed yet”.` }]
    : [];
}
