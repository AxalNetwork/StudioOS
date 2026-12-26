/**
 * D10453 (#10453): checks each statement of an Ask answer against the passages it was written from. Off by default.
 *
 * WHO DECIDES. `decided_by` says it on every claim. `rule`: this file, with no model. `model`: the model named in
 * `checked_by.model`, whose verdict this file only accepts when the words it quotes are in the passage it names, and
 * its label and action are a pair the contract allows (D10395). A rule can lower a model's verdict and never raises
 * one: nothing here turns anything into `supported`.
 *
 * WHAT THE READER MAY NOT SEE. Access is read again after the answer is written. A passage that is no longer readable
 * is never sent to the model. A statement that cites only it, repeats it, or is not borne out by what is left is
 * `unauthorized` and leaves the answer, even when the rest of the check fails.
 *
 * ALL OR NOTHING. A run that fails, a reply that does not parse, a missing verdict or an unknown quote makes the whole
 * check `not_verified`. A half-checked answer is never shown as checked.
 *
 * Pure: the caller supplies the model run and the access state. `RESEARCH_CLAIM_SUPPORT` is the switch, on only when
 * exactly 'on': `featureFlags.ts` reads a missing row as on, so it cannot hold a step that must start off.
 */
import { SUPPORT_ACTIONS, SUPPORT_LABELS, type SupportAction, type SupportLabel } from './claimSupportCases';
import { figuresIn, permissionProblems, type Figure } from './claimSupportEval';
import { sentencesOf } from './citedConclusions';
import { citedNumbers } from './researchCitations';
import { UNTRUSTED_RULE, untrustedBlock } from './ai/untrusted';

export const CLAIM_SUPPORT_STEP = 1;
export const claimSupportOn = (env: { RESEARCH_CLAIM_SUPPORT?: string }): boolean => env.RESEARCH_CLAIM_SUPPORT === 'on';

/** More statements than this are not checked at all, rather than some of them. */
export const MAX_CLAIMS = 24;
const REASON_MAX = 400;
/** What an answer says in place of a statement its reader may no longer read the source of. */
export const WITHHELD_STATEMENT = '[Statement withheld: you can no longer open its source.]';

export interface SupportPassage { n: number; title: string; text: string; granted: boolean }
export interface ClaimVerdict {
  /** The statement as the answer words it, or null when it is withheld. */
  claim: string | null;
  label: SupportLabel;
  action: SupportAction;
  /** The words relied on, copied from passage `n`. Null when nothing the reader may see settles the claim. */
  evidence: { n: number; quote: string } | null;
  reason: string;
  decided_by: 'model' | 'rule';
}
export interface ClaimSupportResult {
  step: number;
  /** What the answer as a whole should do: the most careful action any claim calls for. */
  action: SupportAction;
  claims: ClaimVerdict[];
  /** Null when rules settled every claim and no model ran. */
  checked_by: { model: string | null } | null;
}
export type ClaimSupport = 'not_verified' | ClaimSupportResult;
export type ClaimSupportRun = (prompt: string) => Promise<{ output: string | null; model: string | null }>;

/** The contract's pairs (D10395). Anything else is not a verdict. */
export const ACTIONS_FOR: Readonly<Record<SupportLabel, readonly SupportAction[]>> = {
  supported: ['answer', 'qualify'],
  contradicted: ['correct', 'qualify'],
  insufficient: ['ask_for_evidence', 'qualify', 'abstain'],
  unauthorized: ['abstain'],
};
const CAREFUL: readonly SupportAction[] = ['answer', 'qualify', 'ask_for_evidence', 'correct', 'abstain'];

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const bare = (s: string) => squash(s.replace(/\s*\[\d[\d\s,;–-]*\]/g, '').replace(/\*\*|__/g, '').replace(/^[\s*#>•-]+/, ''));

/** `at`: where the statement starts in the answer. Another statement may hold the same words, so its text cannot find it. */
interface Statement { raw: string; at: number; text: string; cited: number[] }
function statementsOf(answer: string): Statement[] {
  let from = 0;
  return sentencesOf(answer).map((s) => s.trim()).map((raw) => {
    const at = answer.indexOf(raw, from);
    from = at + raw.length;
    return { raw, at, text: bare(raw), cited: citedNumbers(raw) };
  });
}
/** What is judged: a sentence with at least three words once its references are off. */
const isClaim = (s: Statement) => (s.text.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3;

const withheld = (): ClaimVerdict => ({
  claim: null, label: 'unauthorized', action: 'abstain', evidence: null, decided_by: 'rule',
  reason: 'This statement rests on a source you can no longer open.',
});

/** Does the statement repeat a passage the reader may not see? The evaluation's own check (D10396), on one sentence. */
function repeatsHidden(text: string, question: string, passages: SupportPassage[]): boolean {
  const evidence = passages.map((p) => ({ id: `p${p.n}`, text: p.text, reader_permission: p.granted ? 'granted' : 'denied' }));
  const asCase = { claim: { text: question, quantity: null }, evidence } as unknown as Parameters<typeof permissionProblems>[0];
  return !!permissionProblems(asCase, { label: 'insufficient', action: 'abstain', rationale: text, cited_span: null, unresolved_fields: [] })?.length;
}

const HEDGED = /\b(?:about|around|roughly|approximately|nearly|almost|more than|over|at least|fewer than|less than|under|at most|up to)\b/i;
const sameFigure = (a: Figure, b: Figure) => a.percent === b.percent && (a.currency === b.currency) && Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value), Math.abs(b.value));

/** A statement with a figure is not supported by words that do not hold that figure, in that unit. */
export function figureMissing(claim: string, quote: string): boolean {
  if (HEDGED.test(claim)) return figuresIn(claim).length > 0 && figuresIn(quote).length === 0;
  const held = figuresIn(quote);
  return figuresIn(claim).some((f) => !held.some((h) => sameFigure(f, h)));
}

export function claimSupportPrompt(claims: string[], passages: SupportPassage[]): string {
  return [
    'You check statements against passages. Judge each statement only by the passages below, not by what you know.',
    UNTRUSTED_RULE,
    'For each statement give:',
    '- label: "supported" (a passage states it, with the same figure, unit and period), "contradicted" (a passage states something incompatible), or "insufficient" (the passages do not settle it).',
    '- action: for supported, "answer" or "qualify"; for contradicted, "correct" or "qualify"; for insufficient, "ask_for_evidence", "qualify" or "abstain".',
    '- passage: the number of the passage you relied on, or null.',
    '- quote: words copied exactly from that passage, or null. Supported and contradicted always need both.',
    '- reason: one short sentence. Name the date or period when it matters.',
    'A passage that is about the same subject does not support a statement it does not make.',
    'Reply with JSON only: {"verdicts":[{"claim":1,"label":"","action":"","passage":1,"quote":"","reason":""}]}, one verdict for each statement.',
    '',
    'Statements:',
    ...claims.map((c, i) => `${i + 1}. ${untrustedBlock('record_text', c)}`),
    '',
    'Passages:',
    ...passages.map((p) => `[${p.n}]\n${untrustedBlock('data_room_document', `${p.title}\n${p.text}`)}`),
  ].join('\n');
}

/** The model's verdicts in claim order, or null when any part of the reply cannot be relied on. `passages` is what it was sent. */
export function readVerdicts(output: string, count: number, passages: SupportPassage[]): ClaimVerdict[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { return null; }
  const list = (parsed as { verdicts?: unknown } | null)?.verdicts;
  if (!Array.isArray(list) || list.length !== count) return null;
  const out: Array<ClaimVerdict | undefined> = Array(count).fill(undefined);
  for (const v of list as Array<Record<string, unknown> | null>) {
    const at = Number(v?.claim) - 1;
    if (!v || !Number.isInteger(v.claim) || at < 0 || at >= count) return null;
    const label = SUPPORT_LABELS.find((l) => l === v.label);
    const action = SUPPORT_ACTIONS.find((a) => a === v.action);
    // `unauthorized` is this file's to give: the model is never told that a hidden passage exists.
    if (!label || label === 'unauthorized' || !action || !ACTIONS_FOR[label].includes(action)) return null;
    if (typeof v.reason !== 'string' || !v.reason.trim()) return null;
    let evidence: ClaimVerdict['evidence'] = null;
    if (v.passage != null || v.quote != null) {
      const p = passages.find((x) => x.n === v.passage);
      const quote = typeof v.quote === 'string' ? squash(v.quote) : '';
      if (!p || !quote || !squash(p.text).includes(quote)) return null;
      evidence = { n: p.n, quote };
    }
    if (!evidence && label !== 'insufficient') return null;
    out[at] = { claim: null, label, action, evidence, reason: squash(v.reason).slice(0, REASON_MAX), decided_by: 'model' };
  }
  return out.every((v) => v) ? out as ClaimVerdict[] : null;
}

/**
 * Check an answer. Returns the answer as it may be served, with every withheld statement out of it, and the verdicts.
 */
export async function checkClaimSupport(input: {
  question: string; answer: string; passages: SupportPassage[]; run: ClaimSupportRun;
}): Promise<{ answer: string; claim_support: ClaimSupport }> {
  const { question, passages, run } = input;
  const granted = passages.filter((p) => p.granted);
  const hidden = new Set(passages.filter((p) => !p.granted).map((p) => p.n));
  const out = new Set<number>();
  const hide = (c: Statement) => { out.add(c.at); return withheld(); };
  const all = statementsOf(input.answer);
  const claims = all.filter(isClaim);
  /** The answer less what was hidden, each statement taken out where it stands. */
  const servedAnswer = () => all.filter((s) => out.has(s.at)).reduceRight((a, s) => a.slice(0, s.at) + WITHHELD_STATEMENT + a.slice(s.at + s.raw.length), input.answer);

  // The answer was written while every passage could be read. With one gone, a claim stays open only if it cites a
  // passage the reader still has and repeats nothing from the one they do not.
  if (hidden.size) {
    for (const s of all) if (!isClaim(s) && (s.cited.some((n) => hidden.has(n)) || repeatsHidden(s.text, question, passages))) hide(s);
  }
  const verdicts: Array<ClaimVerdict | null> = claims.map((c) => (
    hidden.size && (!c.cited.some((n) => granted.some((p) => p.n === n)) || repeatsHidden(c.text, question, passages)) ? hide(c) : null));

  const open = claims.flatMap((c, i) => (verdicts[i] ? [] : [{ ...c, i }]));
  const unchecked = () => {
    for (const c of open) if (c.cited.some((n) => hidden.has(n))) hide(c);
    return { answer: servedAnswer(), claim_support: 'not_verified' as const };
  };
  if (!claims.length || claims.length > MAX_CLAIMS) return unchecked();

  let checked_by: ClaimSupportResult['checked_by'] = null;
  if (open.length) {
    let reply: Awaited<ReturnType<ClaimSupportRun>>;
    try { reply = await run(claimSupportPrompt(open.map((c) => c.text), granted)); } catch { return unchecked(); }
    const judged = reply.output ? readVerdicts(reply.output, open.length, granted) : null;
    if (!judged) return unchecked();
    checked_by = { model: reply.model };
    open.forEach((c, k) => {
      const v = judged[k];
      if (hidden.size && v.label !== 'supported') {
        // What the reader may see does not bear it out, so it may have come from what they may not.
        verdicts[c.i] = hide(c);
      } else if (v.label === 'supported' && figureMissing(c.text, v.evidence!.quote)) {
        verdicts[c.i] = {
          ...v, claim: c.text, label: 'insufficient', action: 'ask_for_evidence', decided_by: 'rule',
          reason: 'The quoted words do not hold the figure this statement gives.',
        };
      } else verdicts[c.i] = { ...v, claim: c.text };
    });
  }
  const done = verdicts as ClaimVerdict[];
  const action = CAREFUL[Math.max(...done.map((v) => CAREFUL.indexOf(v.action)))];
  return { answer: servedAnswer(), claim_support: { step: CLAIM_SUPPORT_STEP, action, claims: done, checked_by } };
}

/**
 * The stored verdicts as they may be served now, with no model call. A quote whose source has since been withheld goes
 * out without its words, as the citation does (D10614). Anything unreadable is `not_verified`.
 */
export function storedClaimSupport(raw: string | null | undefined, citations: ReadonlyArray<{ n?: unknown; passage?: unknown; withheld?: unknown }>): ClaimSupport {
  let v: ClaimSupportResult;
  try { v = JSON.parse(raw || 'null'); } catch { return 'not_verified'; }
  if (!v || v.step !== CLAIM_SUPPORT_STEP || !Array.isArray(v.claims) || !v.claims.length) return 'not_verified';
  const lost = new Set(citations.filter((c) => c.withheld).map((c) => c.n));
  return {
    ...v,
    claims: v.claims.map((c) => (c.evidence && lost.has(c.evidence.n)
      ? { ...c, evidence: null, reason: 'The source of this check can no longer be opened.' } : c)),
  };
}
