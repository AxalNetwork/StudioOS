/**
 * D9818 (#9818): which surface wrote each version of an advisor's public
 * profile (`advisor_profile_changes`), and the change that made a private
 * draft stale. A draft is stale when the profile's `updated_at` is no longer
 * the `base_revision` it was saved on; the row keyed by that `updated_at` names
 * the write. The draft publish trigger writes no row: a publish removes the
 * advisor's only draft, so it never leaves a draft stale.
 */
import type { Env, User } from '../types';

export type ProfileChangeSource = 'profile_editor' | 'mentor_profile' | 'admin_support' | 'eadwyn';

/** The surface of a `POST /me` profile save: a support session first, then the mount it came through. */
export function profileSaveSource(user: User, path: string): ProfileChangeSource {
  if (user.support_session === true) return 'admin_support';
  return path.startsWith('/api/mentors/') ? 'mentor_profile' : 'profile_editor';
}

/**
 * Record that `source` set the profile's `updated_at` to `changedAt`. Called
 * after the write succeeded; a failure here is logged and leaves the change
 * "not recorded" (`source: null` on the draft) rather than undoing the save.
 */
export async function recordProfileChange(
  env: Env, advisorId: number, changedAt: string, source: ProfileChangeSource,
): Promise<void> {
  try {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO advisor_profile_changes (advisor_id, changed_at, source) VALUES (?, ?, ?)',
    ).bind(advisorId, changedAt, source).run();
  } catch (e) {
    console.error('[advisorProfileChanges] not recorded:', (e as Error).message);
  }
}

export type StaleSince = { at: string; source: ProfileChangeSource | null };

/**
 * For a stale draft, the change that replaced the profile it was based on: the
 * date is the profile's current `updated_at`; the source is null when no row
 * names it (a write before D9818, or one whose record failed). Null for a
 * draft that is not stale.
 */
export async function staleSince(
  env: Env, advisorId: number, baseRevision: string, publishedAt: string,
): Promise<StaleSince | null> {
  if (baseRevision === publishedAt) return null;
  const row = await env.DB.prepare(
    'SELECT source FROM advisor_profile_changes WHERE advisor_id = ? AND changed_at = ?',
  ).bind(advisorId, publishedAt).first<{ source: ProfileChangeSource }>().catch(() => null);
  return { at: publishedAt, source: row?.source ?? null };
}
