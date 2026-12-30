/**
 * D10614 part 3 (#10614): which statements of an Ask answer rest on a source that has changed or can no longer be read.
 *
 * Worked out from the answer's own text and its citations as they are served now (`servable`), so nothing is stored and
 * no model is asked. A statement is the text a bracketed reference closes: "A paid 4 [1], and B paid 2 [2]." holds two.
 * Where the references sit inside a sentence, the sentence is one statement resting on every one of them.
 *
 * WHAT A STATE SAYS. Only whether the cited sources moved. A reference is not proof that a passage supports the
 * statement (D4613), so `intact` never means the statement is right.
 */
import { citedNumbers, type CitedSource } from './researchCitations';

/** `independent`: a source it cites moved, and it also cites another document that did not. */
export const CONCLUSION_STATES = ['affected', 'independent', 'intact', 'unchecked'] as const;
export type ConclusionState = typeof CONCLUSION_STATES[number];
/** What is known now about one cited source. `lost`: its passage is withheld. `unknown`: it could not be compared. */
export type SupportState = 'same' | 'changed' | 'lost' | 'unknown';
export interface Conclusion { text: string; state: ConclusionState; refs: Array<{ n: number; state: SupportState }> }

const REF = String.raw`\[\d{1,4}(?:\s*[,;–-]\s*\d{1,4})*\]`;
const GROUP = String.raw`${REF}(?:(?:\s*[,;]\s*|\s+and\s+|\s*)${REF})*`;
/** A sentence, with any references that follow its full stop. A stop ends one only before a new start, so "4.1" does not. */
const SENTENCE = new RegExp(String.raw`[^\n]+?(?:[.!?]["'”’)]*(?:\s*${GROUP}[.!?]?)?(?=\s+["'“‘(]?[\p{Lu}\d\[*-]|\s*$)|$)`, 'gmu');

const plain = (s: string) => s.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').replace(/^[\s*#>•-]+/, '').trim();
const words = (s: string) => plain(s.replace(new RegExp(`\\s*${GROUP}`, 'g'), ''))
  .replace(/^[\s,;:.–—]+/, '').replace(/^(?:and|but|while)\s+/i, '').replace(/[\s,;:]+$/, '').trim();

/** Every sentence of the answer as written, references included, in order. */
export const sentencesOf = (answer: string | null | undefined): string[] => [...String(answer || '').matchAll(SENTENCE)].map((m) => m[0]).filter((s) => s.trim());

/** The answer's cited statements in order, each with its groups of adjacent references. */
export function citedStatements(answer: string | null | undefined): Array<{ text: string; groups: number[][] }> {
  const out: Array<{ text: string; groups: number[][] }> = [];
  for (const [sentence] of String(answer || '').matchAll(SENTENCE)) {
    const found = [...sentence.matchAll(new RegExp(GROUP, 'g'))];
    if (!found.length) continue;
    const groups = found.map((m) => citedNumbers(m[0]));
    const last = found[found.length - 1];
    let from = 0;
    const parts = found.map((m) => { const part = words(sentence.slice(from, m.index)); from = m.index + m[0].length; return part; });
    const after = words(sentence.slice(last.index + last[0].length)).replace(/[.!?"'”’)]+$/, '');
    if (after || parts.some((part) => !part)) out.push({ text: plain(sentence), groups });
    else parts.forEach((text, i) => out.push({ text, groups: [groups[i]] }));
  }
  return out;
}

type Served = CitedSource & { document_uid?: unknown; passage?: unknown; withheld?: { reason?: unknown } | null; source_version?: { state?: unknown } | null };

function supportOf(c: Served): SupportState {
  if (c.withheld) return c.withheld.reason === 'unreadable' ? 'unknown' : 'lost';
  const state = c.source_version?.state;
  if (state === 'same' || state === 'changed') return state;
  if (state) return 'unknown';
  // Nothing to compare with. The member's own upload, from before citations named a document or since removed, was
  // written once, and the passage it left is what the answer read. Without a passage nothing can be said.
  if (typeof c.document_uid !== 'string' || !c.document_uid) return 'same';
  return typeof c.passage === 'string' && c.passage ? 'same' : 'unknown';
}

/** The state of one group of adjacent references, which back the same statement. */
function groupState(refs: Array<{ state: SupportState; source: string }>): ConclusionState {
  const moved = new Set(refs.filter((r) => r.state === 'changed' || r.state === 'lost').map((r) => r.source));
  const holds = refs.some((r) => r.state === 'same' && !moved.has(r.source));
  if (moved.size) return holds ? 'independent' : 'affected';
  return holds ? 'intact' : 'unchecked';
}

/**
 * Each cited statement with its state now. A reference to a source the answer was never given is left out, and so is a
 * statement with no other (`referenceCheck` reports those).
 */
export function conclusionsOf(answer: string | null | undefined, citations: Served[]): Conclusion[] {
  const byNumber = new Map<number, Served>();
  citations.forEach((c, i) => {
    const n = Number.isInteger(c?.n) && (c.n as number) > 0 ? (c.n as number) : i + 1;
    if (!byNumber.has(n)) byNumber.set(n, c);
  });
  const out: Conclusion[] = [];
  for (const { text, groups } of citedStatements(answer)) {
    const known = groups.map((group) => group.flatMap((n) => {
      const c = byNumber.get(n);
      return c ? [{ n, state: supportOf(c), source: typeof c.document_uid === 'string' && c.document_uid ? c.document_uid : `n:${n}` }] : [];
    })).filter((group) => group.length);
    if (!known.length) continue;
    // Apart in one sentence, references may back different halves of it, so the worst of them decides.
    const states = known.map(groupState);
    const state = (['affected', 'unchecked', 'independent', 'intact'] as const).find((s) => states.includes(s))!;
    const refs = new Map(known.flat().map((r) => [r.n, { n: r.n, state: r.state }]));
    out.push({ text, state, refs: [...refs.values()] });
  }
  return out;
}
