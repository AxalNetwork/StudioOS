/**
 * D5457 part 2 (#5457, ADP-03) — the admin source picker for one preparation's package: resolves the preparation the
 * caller may read, then pages that preparation's own issuer project through D5457's `pickSources`. The readiness
 * read needs no wrapper: `readPackageReadiness` already checks the caller and the row.
 *
 * SCOPE FROM THE ROW, NEVER FROM THE REQUEST. The project a picker pages is the preparation's `project_id`; a caller
 * cannot name another project, so one studio's package cannot list another's files.
 *
 * REFUSE BEFORE READING. Without D5454 `read` on this deployment nothing is read and the answer is `not_found`, the
 * same as a preparation that does not exist. A failed read is `unreadable`, never an empty page.
 */
import type { Env, User } from '../types';
import { type CapabilityContext, deploymentScope, isMissingPreparationTable, preparationCapabilities } from './dealPreparation';
import type { SourceKind } from './dealPackageManifest';
import { type PickerPage, pickSources } from './dealPackageSources';

export type PreparationSourcesRead =
  | { ok: true; page: PickerPage }
  | { ok: false; code: 'not_found' | 'unreadable' };

/** One page of sources of `kind` from the preparation's own issuer project, for a caller holding `read`. */
export async function pickPreparationSources(
  env: Env, user: User | null | undefined, preparationUid: string, kind: SourceKind, ctx: CapabilityContext,
  opts: { cursor?: unknown; limit?: unknown; q?: unknown } = {},
): Promise<PreparationSourcesRead> {
  if (!preparationCapabilities(env, user, null, ctx).has('read')) return { ok: false, code: 'not_found' };
  let prep: { scope_code: string; project_id: number } | null;
  try {
    prep = await env.DB.prepare(`SELECT scope_code, project_id FROM deal_preparations WHERE uid = ? AND scope_code = ? LIMIT 1`)
      .bind(preparationUid, deploymentScope(env)).first<{ scope_code: string; project_id: number }>();
  } catch (e) {
    return { ok: false, code: isMissingPreparationTable(e) ? 'not_found' : 'unreadable' };
  }
  if (!prep || !preparationCapabilities(env, user, prep, ctx).has('read')) return { ok: false, code: 'not_found' };
  const page = await pickSources(env, Number(prep.project_id), kind, opts);
  return page.state === 'unreadable' ? { ok: false, code: 'unreadable' } : { ok: true, page };
}
