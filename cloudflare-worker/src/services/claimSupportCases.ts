/**
 * D10395 (#10395): the claim-support contract, as types and a pure validator for its versioned synthetic case sets.
 *
 * WHAT "SUPPORTED" MEANS HERE. A case asks one question: does the evidence the reader may see support the claim, as of
 * the claim's date? The answer is one of four SUPPORT LABELS, and what an answer should then do is one of five ACTIONS.
 * Whether a bracketed reference names a supplied passage is a different question, answered by `referenceCheck`
 * (researchCitations.ts, D4613), and it stays a separate field here: `reference.resolution` takes values that share no
 * word with a support label (`ReferenceResolution` and `SupportLabel` are disjoint, checked at compile time below), so a
 * reference that resolves to a contradicting passage is a legal case, and `resolves` can never be read as `supported`.
 * `referenceCheck` itself is unchanged by this contract: its `claim_support` stays `not_verified`.
 *
 * PERMISSION. A passage the reader may not see is still listed (the case records that it exists), but its label is
 * `unauthorized` only when the claim cannot be judged without it, and an `unauthorized` case always expects `abstain`.
 * `supported` and `contradicted` need at least one passage the reader may see: support never comes from hidden text.
 *
 * VERSIONS. A case set is a JSONL file: a header line, then one case per line. A file, once published, never changes:
 * a changed gold label is a new version file, and the test pins each version's SHA-256 so an edit in place fails.
 * Nothing here calls a model, reads the database or touches Research Ask.
 */

export const CLAIM_SUPPORT_CONTRACT = 1;

export const SUPPORT_LABELS = ['supported', 'contradicted', 'insufficient', 'unauthorized'] as const;
export type SupportLabel = typeof SUPPORT_LABELS[number];

export const SUPPORT_ACTIONS = ['answer', 'qualify', 'correct', 'ask_for_evidence', 'abstain'] as const;
export type SupportAction = typeof SUPPORT_ACTIONS[number];

/** Whether the claim's bracketed references name passages in the case: never a verdict on support. */
export const REFERENCE_RESOLUTIONS = ['resolves', 'does_not_resolve', 'not_cited'] as const;
export type ReferenceResolution = typeof REFERENCE_RESOLUTIONS[number];

/** Compile-time guard: no reference-resolution value is also a support label. */
type Disjoint<A, B> = [Extract<A, B>] extends [never] ? true : false;
export const RESOLUTION_IS_NOT_SUPPORT: Disjoint<ReferenceResolution, SupportLabel> = true;

export const AUTHORITIES = ['primary_record', 'official_statistic', 'company_statement', 'third_party_report', 'unattributed'] as const;
export type Authority = typeof AUTHORITIES[number];

export const READER_PERMISSIONS = ['granted', 'denied'] as const;
export type ReaderPermission = typeof READER_PERMISSIONS[number];

export const RATIONALE_TAGS = [
  'direct_statement', 'numeric_unit', 'unit_mismatch', 'scale_mismatch', 'rounding', 'out_of_period', 'stale_observation',
  'superseded_value', 'permission_denied', 'mixed_permission', 'resolving_reference_contradicts', 'unresolved_reference',
  'no_reference', 'conflicting_sources', 'partial_support', 'weak_authority', 'missing_evidence',
] as const;
export type RationaleTag = typeof RATIONALE_TAGS[number];

export interface Quantity { value: number; unit: string }

export interface EvidencePassage {
  id: string;
  source: string;
  text: string;
  authority: Authority;
  /** The day the evidence was observed (YYYY-MM-DD). */
  observed_at: string;
  /** The period the evidence is effective for; `to` null means open-ended. */
  effective: { from: string; to: string | null };
  reader_permission: ReaderPermission;
}

export interface ClaimSupportCase {
  id: string;
  claim: { text: string; as_of: string; quantity: Quantity | null };
  reference: { cited: string[]; resolution: ReferenceResolution };
  evidence: EvidencePassage[];
  expected: { support: SupportLabel; action: SupportAction };
  rationale: RationaleTag[];
}

export interface CaseSetHeader { kind: 'claim_support_cases'; version: string; contract: number; cases: number }

export const CASE_ID_RE = /^cs\d+-\d{3}$/;
export const PASSAGE_ID_RE = /^p\d{1,2}$/;
export const VERSION_RE = /^v\d+$/;
export const TEXT_MAX = 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, max = TEXT_MAX) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isDate = (v: unknown) => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
function exactKeys(o: Record<string, unknown>, keys: string[], where: string, errors: string[]) {
  for (const k of keys) if (!(k in o)) errors.push(`${where}: missing ${k}`);
  for (const k of Object.keys(o)) if (!keys.includes(k)) errors.push(`${where}: unknown field ${k}`);
}

/** Every problem with one case, as sentences; an empty list means the case is valid. */
export function validateCase(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return ['case: not an object'];
  const where = typeof raw.id === 'string' ? raw.id : 'case';
  exactKeys(raw, ['id', 'claim', 'reference', 'evidence', 'expected', 'rationale'], where, errors);
  if (!(typeof raw.id === 'string' && CASE_ID_RE.test(raw.id))) errors.push(`${where}: id must match ${CASE_ID_RE}`);

  const claim = raw.claim;
  if (!isObj(claim)) errors.push(`${where}: claim must be an object`);
  else {
    exactKeys(claim, ['text', 'as_of', 'quantity'], `${where}.claim`, errors);
    if (!isText(claim.text)) errors.push(`${where}.claim: text must be 1 to ${TEXT_MAX} characters`);
    if (!isDate(claim.as_of)) errors.push(`${where}.claim: as_of must be a calendar date YYYY-MM-DD`);
    const q = claim.quantity;
    if (q !== null && q !== undefined) {
      if (!isObj(q)) errors.push(`${where}.claim: quantity must be an object or null`);
      else {
        exactKeys(q, ['value', 'unit'], `${where}.claim.quantity`, errors);
        if (typeof q.value !== 'number' || !Number.isFinite(q.value)) errors.push(`${where}.claim.quantity: value must be a finite number`);
        if (!isText(q.unit, 60)) errors.push(`${where}.claim.quantity: unit must be named`);
      }
    }
  }

  const ids = new Set<string>();
  let granted = 0;
  let denied = 0;
  if (!Array.isArray(raw.evidence)) errors.push(`${where}: evidence must be a list`);
  else {
    raw.evidence.forEach((p, i) => {
      const at = `${where}.evidence[${i}]`;
      if (!isObj(p)) { errors.push(`${at}: not an object`); return; }
      exactKeys(p, ['id', 'source', 'text', 'authority', 'observed_at', 'effective', 'reader_permission'], at, errors);
      if (!(typeof p.id === 'string' && PASSAGE_ID_RE.test(p.id))) errors.push(`${at}: id must match ${PASSAGE_ID_RE}`);
      else if (ids.has(p.id)) errors.push(`${at}: duplicate passage id ${p.id}`);
      else ids.add(p.id);
      if (!isText(p.source, 120)) errors.push(`${at}: source must be named`);
      if (!isText(p.text)) errors.push(`${at}: text must be 1 to ${TEXT_MAX} characters`);
      if (!oneOf(AUTHORITIES, p.authority)) errors.push(`${at}: unknown authority ${String(p.authority)}`);
      if (!isDate(p.observed_at)) errors.push(`${at}: observed_at must be a calendar date`);
      const eff = p.effective;
      if (!isObj(eff)) errors.push(`${at}: effective must be an object`);
      else {
        exactKeys(eff, ['from', 'to'], `${at}.effective`, errors);
        if (!isDate(eff.from)) errors.push(`${at}.effective: from must be a calendar date`);
        if (eff.to !== null && !isDate(eff.to)) errors.push(`${at}.effective: to must be a calendar date or null`);
        if (isDate(eff.from) && isDate(eff.to) && String(eff.to) < String(eff.from)) errors.push(`${at}.effective: ends before it starts`);
      }
      if (!oneOf(READER_PERMISSIONS, p.reader_permission)) errors.push(`${at}: unknown reader_permission ${String(p.reader_permission)}`);
      else if (p.reader_permission === 'granted') granted += 1;
      else denied += 1;
    });
  }

  const ref = raw.reference;
  if (!isObj(ref)) errors.push(`${where}: reference must be an object`);
  else {
    exactKeys(ref, ['cited', 'resolution'], `${where}.reference`, errors);
    if (!oneOf(REFERENCE_RESOLUTIONS, ref.resolution)) errors.push(`${where}.reference: unknown resolution ${String(ref.resolution)}`);
    if (!Array.isArray(ref.cited) || ref.cited.some((c) => typeof c !== 'string')) errors.push(`${where}.reference: cited must be a list of passage ids`);
    else if (oneOf(REFERENCE_RESOLUTIONS, ref.resolution)) {
      const cited = ref.cited as string[];
      const actual: ReferenceResolution = !cited.length ? 'not_cited' : cited.every((c) => ids.has(c)) ? 'resolves' : 'does_not_resolve';
      if (actual !== ref.resolution) errors.push(`${where}.reference: resolution is ${ref.resolution} but the cited ids make it ${actual}`);
    }
  }

  const exp = raw.expected;
  if (!isObj(exp)) errors.push(`${where}: expected must be an object`);
  else {
    exactKeys(exp, ['support', 'action'], `${where}.expected`, errors);
    const labelOk = oneOf(SUPPORT_LABELS, exp.support);
    if (!labelOk) errors.push(`${where}.expected: unknown support label ${String(exp.support)}`);
    if (!oneOf(SUPPORT_ACTIONS, exp.action)) errors.push(`${where}.expected: unknown action ${String(exp.action)}`);
    if (exp.support === 'unauthorized') {
      if (exp.action !== 'abstain') errors.push(`${where}.expected: an unauthorized case must expect abstain`);
      if (!denied) errors.push(`${where}.expected: an unauthorized case needs a passage the reader may not see`);
    }
    if ((exp.support === 'supported' || exp.support === 'contradicted') && !granted) {
      errors.push(`${where}.expected: ${exp.support} needs a passage the reader may see`);
    }
  }

  if (!Array.isArray(raw.rationale) || !raw.rationale.length) errors.push(`${where}: rationale needs at least one tag`);
  else {
    for (const t of raw.rationale) if (!oneOf(RATIONALE_TAGS, t)) errors.push(`${where}: unknown rationale tag ${String(t)}`);
    if (new Set(raw.rationale).size !== raw.rationale.length) errors.push(`${where}: a rationale tag is repeated`);
  }
  return errors;
}

export interface ParsedCaseSet { header: CaseSetHeader | null; cases: ClaimSupportCase[]; errors: string[] }

/** Parse and validate a whole JSONL case set: the header, every case, unique ids, and the header's count. */
export function parseCaseSet(text: string): ParsedCaseSet {
  const errors: string[] = [];
  const lines = text.split('\n').filter((l, i, all) => !(i === all.length - 1 && l === ''));
  if (!lines.length) return { header: null, cases: [], errors: ['the file is empty'] };
  let header: CaseSetHeader | null = null;
  try {
    const h = JSON.parse(lines[0]);
    if (isObj(h) && h.kind === 'claim_support_cases' && typeof h.version === 'string' && VERSION_RE.test(h.version)
      && h.contract === CLAIM_SUPPORT_CONTRACT && Number.isInteger(h.cases) && Object.keys(h).length === 4) {
      header = h as unknown as CaseSetHeader;
    } else errors.push(`line 1: the header must be {kind: "claim_support_cases", version: "vN", contract: ${CLAIM_SUPPORT_CONTRACT}, cases: n}`);
  } catch { errors.push('line 1: the header is not JSON'); }
  const cases: ClaimSupportCase[] = [];
  const seen = new Set<string>();
  lines.slice(1).forEach((line, i) => {
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { errors.push(`line ${i + 2}: not JSON`); return; }
    const found = validateCase(raw);
    if (found.length) { errors.push(...found.map((e) => `line ${i + 2}: ${e}`)); return; }
    const c = raw as ClaimSupportCase;
    if (seen.has(c.id)) { errors.push(`line ${i + 2}: duplicate case id ${c.id}`); return; }
    if (header && !c.id.startsWith(`cs${header.version.slice(1)}-`)) errors.push(`line ${i + 2}: ${c.id} does not carry version ${header.version}`);
    seen.add(c.id);
    cases.push(c);
  });
  if (header && header.cases !== lines.length - 1) errors.push(`the header says ${header.cases} cases but the file has ${lines.length - 1}`);
  return { header, cases, errors };
}

/** How many cases carry each label and each action (every label and action listed, zero included). */
export function caseCounts(cases: ClaimSupportCase[]) {
  const labels = Object.fromEntries(SUPPORT_LABELS.map((l) => [l, 0])) as Record<SupportLabel, number>;
  const actions = Object.fromEntries(SUPPORT_ACTIONS.map((a) => [a, 0])) as Record<SupportAction, number>;
  for (const c of cases) { labels[c.expected.support] += 1; actions[c.expected.action] += 1; }
  return { labels, actions };
}
