/**
 * D4537 part 6 (#4537; canvas D4956-p1, SK-26 and SK-27) — Eadwyn's proposals on restoring a published version of an
 * Axal skill: which version to restore as the draft, and words for the reason. The model proposes; this file decides
 * what may be shown. Pure: no binding, no fetch.
 *
 * - **What the model reads:** the draft and the published versions a restore could take (`version`), or the draft and
 *   the one version chosen (`reason`). Every skill text and release note is framed as untrusted data
 *   (`ai/untrusted.ts`): a step that says "ignore your instructions" is a step, never an instruction.
 * - **What may be shown:** a version the read offered and no other, and words that name only tools and versions the
 *   skill's own records hold. Anything else is not shown at all.
 * - **What it writes:** nothing. Accept opens the restore dialog or fills in its reason field; the restore is sent by
 *   the person, with a reason they changed (owner Q2, pick A).
 */
import type { DraftParts } from './skillLifecycle';
import { toolsNamedIn } from './skillCompareProposals';
import { untrustedBlock, withUntrustedRule, withoutUnrecordedLinks } from '../ai/untrusted';

/** The rail page and options a run is logged under (D765). */
export const RESTORE_PAGE = 'HQ · AI agents · Skills · Restore';
export const RESTORE_OPTION = { version: 'propose:restore-version', reason: 'propose:restore-reason' } as const;
export const RESTORE_MAX_TOKENS = 400;
/** The most versions one read compares, newest first. The answer names the ones it read. */
export const VERSIONS_READ_MAX = 6;

const WHY_MAX = 400;
/** The restore's own reason limits (`REASON_MIN`, `REASON_MAX` in `routes/admin_hq_skills.ts`). */
const REASON_MIN = 10;
const REASON_MAX = 500;

export type RestoreKind = keyof typeof RESTORE_OPTION;
export type VersionFacts = { version: number; current: boolean; release_note: string | null; parts: DraftParts };
export type RestoreFacts = {
  kind: RestoreKind;
  draft: DraftParts;
  /** Every version number the skill has published, and the next one. */
  numbers: number[];
  /** The versions read, newest first; for `reason`, the one chosen. */
  versions: VersionFacts[];
};
export type RestoreAnswer = { version: number; why: string } | { reason: string };

const side = (p: DraftParts) => ({
  name: p.name, purpose: p.purpose, steps: p.steps, tools: p.tools, output_kind: p.output_kind,
  tags: p.tags.map((t) => `${t.slug} (${t.level})`), roles: p.roles,
});

/** The instructions and the records, each record's text framed as untrusted data. */
export function restoreMessages(f: RestoreFacts): { systemPrompt: string; messages: Array<{ role: 'user'; content: string }> } {
  const list = f.versions.map((v) => `v${v.version}`).join(', ');
  const systemPrompt = withUntrustedRule([
    'You compare the draft of one skill with versions of it that were published.',
    'You only propose. A person decides; nothing is saved or restored by you.',
    ...(f.kind === 'version' ? [
      `Propose the one version to copy back into the draft, from this list only: ${list}.`,
      'Answer with JSON only: {"version":<number>,"why":<one or two sentences on what that version has that the draft does not, or the reverse>}.',
    ] : [
      `The person is restoring ${list} as the draft. Suggest the reason in one or two sentences: what in the skill goes back, by step or tool.`,
      `Answer with JSON only: {"reason":<text of ${REASON_MIN} to ${REASON_MAX} characters>}.`,
    ]),
    'Say only what the records show. Never guess why someone made a change. Name no tool and no version that is not in them.',
  ].join('\n'));
  const content = [
    'The draft:', untrustedBlock('record_text', JSON.stringify(side(f.draft))),
    ...f.versions.flatMap((v) => [
      `Published v${v.version}${v.current ? ', the current version' : ''}:`,
      untrustedBlock('record_text', JSON.stringify({ ...side(v.parts), release_note: v.release_note })),
    ]),
  ].join('\n');
  return { systemPrompt, messages: [{ role: 'user', content }] };
}

function parseObject(output: unknown): Record<string, unknown> | null {
  const text = String(output ?? '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/** The proposal as it may be shown, or null when it cannot be matched to what was read. */
export function readRestoreAnswer(output: unknown, f: RestoreFacts): RestoreAnswer | null {
  const obj = parseObject(output);
  if (!obj) return null;
  const all = [f.draft, ...f.versions.map((v) => v.parts)];
  const tools = new Set(all.flatMap((p) => p.tools.map((t) => t.toLowerCase())));
  const records = [...all.flatMap((p) => [p.name, p.purpose, ...p.steps]), ...f.versions.map((v) => v.release_note ?? '')];
  const words = (raw: unknown, min: number, max: number): string | null => {
    if (typeof raw !== 'string') return null;
    const t = withoutUnrecordedLinks(raw.replace(/\s+/g, ' ').trim(), records).replace(/\s+/g, ' ').trim();
    if (t.length < min || t.length > max) return null;
    if (toolsNamedIn(t).some((name) => !tools.has(name))) return null;
    if ([...t.matchAll(/\bv(\d+)\b/gi)].some((m) => !f.numbers.includes(Number(m[1])))) return null;
    return t;
  };
  if (f.kind === 'reason') {
    const reason = words(obj.reason, REASON_MIN, REASON_MAX);
    return reason ? { reason } : null;
  }
  const why = words(obj.why, 1, WHY_MAX);
  const picked = f.versions.find((v) => v.version === obj.version);
  return why && picked ? { version: picked.version, why } : null;
}
