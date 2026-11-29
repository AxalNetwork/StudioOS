/**
 * D7721 (#7721): the study-reference registry. It imports every module's resolver file — the four built here and the
 * three placeholders #7722 and #7724 fill — and answers which kinds exist. It reads each file's `kinds` array when
 * asked, so a kind a follow-on issue adds to its own file is addable with no edit here, to the route or to the
 * migration.
 */
import type { Env, User } from '../../types';
import type { StoredStudyRef, StudyRefKind, StudyRefResolution } from './types';
import * as observation from './observation';
import * as sizing from './sizing';
import * as reading from './reading';
import * as market from './market';
import * as validate from './validate';
import * as grow from './grow';
import * as competitor from './competitor';

/** One entry per source module, in a fixed order. */
export const STUDY_REF_MODULES: readonly { module: string; kinds: StudyRefKind[] }[] = [
  { module: 'observation', kinds: observation.kinds },
  { module: 'sizing', kinds: sizing.kinds },
  { module: 'reading', kinds: reading.kinds },
  { module: 'market', kinds: market.kinds },
  { module: 'validate', kinds: validate.kinds },
  { module: 'grow', kinds: grow.kinds },
  { module: 'competitor', kinds: competitor.kinds },
];

/** The kind's declaration, or null for a kind no module declares. */
export function studyRefKind(kind: string): StudyRefKind | null {
  for (const m of STUDY_REF_MODULES) for (const k of m.kinds) if (k.kind === kind) return k;
  return null;
}

/** Every declared kind, with its topics and whether it is built. */
export function studyRefCatalogue() {
  return STUDY_REF_MODULES.flatMap((m) => m.kinds.map((k) => ({ module: m.module, kind: k.kind, topics: [...k.topics], available: k.available })));
}

/**
 * Resolve one page of references: one `resolve` call per kind, so the statements grow with the kinds on the page and
 * not with its references. A kind no module builds reads `not_available`; a resolver that throws makes its batch
 * `unreadable` (logged with the kind only), never gone or refused.
 */
export async function resolveStudyRefs(env: Env, viewer: User, refs: readonly StoredStudyRef[]): Promise<Map<number, StudyRefResolution>> {
  const out = new Map<number, StudyRefResolution>();
  const byKind = new Map<string, StoredStudyRef[]>();
  for (const r of refs) byKind.set(r.kind, [...(byKind.get(r.kind) ?? []), r]);
  for (const [kind, batch] of byKind) {
    const k = studyRefKind(kind);
    if (!k || !k.available) { for (const r of batch) out.set(r.id, { state: 'not_available' }); continue; }
    let answers: Map<number, StudyRefResolution>;
    try {
      answers = await k.resolve(env, viewer, batch);
    } catch (e) {
      console.warn('[studyRefs] resolve failed', kind, (e as Error)?.message);
      answers = new Map();
    }
    for (const r of batch) out.set(r.id, answers.get(r.id) ?? { state: 'unreadable' });
  }
  return out;
}
