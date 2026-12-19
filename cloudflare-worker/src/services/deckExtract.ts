/**
 * Pitch Deck Reviewer — extraction, section mapping, and review generation.
 *
 * Extraction is Cloudflare-native: we use Workers AI `env.AI.toMarkdown()`
 * (the document-conversion binding) to turn PDF / DOC / DOCX into markdown,
 * including OCR for image-only PDFs. No paid third-party parsing API.
 *
 * Everything degrades gracefully: if conversion is unavailable or fails, we
 * return `status:'failed'` and the UI falls back to manual paste. The review
 * generator (Workers AI) also has a deterministic fallback so the reviewer is
 * always usable.
 */
import type { Env } from '../types';
import { convertToMarkdown, run as aiRun, type RailContext } from './aiRouter';
import { AI_SURFACE } from './aiSurfaces';
import { untrustedBlock, withUntrustedRule, withoutUnrecordedLinks } from './ai/untrusted';

export const DECK_SECTIONS: Array<{ key: string; label: string; keywords: string[] }> = [
  { key: 'problem', label: 'Problem', keywords: ['problem', 'pain', 'challenge', 'broken', 'struggle', 'today founders', 'status quo'] },
  { key: 'solution', label: 'Solution', keywords: ['solution', 'introducing', 'we built', 'our approach', 'how it works'] },
  { key: 'market', label: 'Market', keywords: ['market', 'tam', 'sam', 'som', 'market size', 'billion', 'opportunity'] },
  { key: 'product', label: 'Product', keywords: ['product', 'features', 'demo', 'platform', 'screenshots', 'how it works'] },
  { key: 'traction', label: 'Traction', keywords: ['traction', 'growth', 'users', 'revenue', 'mrr', 'arr', 'customers', 'retention', 'waitlist'] },
  { key: 'business_model', label: 'Business model', keywords: ['business model', 'pricing', 'revenue model', 'unit economics', 'ltv', 'cac', 'monetization'] },
  { key: 'competition', label: 'Competition', keywords: ['competition', 'competitors', 'landscape', 'alternatives', 'vs', 'moat', 'differentiation'] },
  { key: 'go_to_market', label: 'Go-to-market', keywords: ['go-to-market', 'gtm', 'distribution', 'channels', 'sales', 'marketing', 'acquisition'] },
  { key: 'team', label: 'Team', keywords: ['team', 'founders', 'ceo', 'cto', 'advisors', 'experience', 'we are'] },
  { key: 'financials', label: 'Financials', keywords: ['financials', 'projections', 'forecast', 'burn', 'runway', 'p&l', 'ebitda'] },
  { key: 'ask', label: 'Fundraising ask', keywords: ['raising', 'ask', 'seeking', 'round', 'use of funds', 'investment', 'valuation', 'safe'] },
  { key: 'other', label: 'Other / uncategorized', keywords: [] },
];

export interface DeckSection {
  key: string;
  label: string;
  content: string;
}

/**
 * D10449 (#10449): where a chunk sits in the markdown this extraction returned. `offset` and `length` index that
 * markdown (`markdown.slice(offset, offset + length) === text`), `quote` is an exact-quote selector (its first
 * characters, the same slice), and `page` is the converter's own page mark or `'none'`, never a guessed number.
 * `source_sha256` binds the locator to the source bytes it was read from (the pasted text, for a paste).
 */
export interface ChunkLocator {
  offset: number;
  length: number;
  quote: string;
  page: number | 'none';
  source_sha256: string | null;
}

export interface DeckChunk {
  idx: number;
  /** Kept for existing readers: the locator's page, or null when it is `'none'`. */
  page: number | null;
  text: string;
  /** Absent on chunks stored before D10449. */
  locator?: ChunkLocator;
}

/**
 * D10449: how much of the converted text the extraction kept. `cut` is true when any limit applied: the text past
 * `MAX_MD_CHARS`, blocks past `MAX_BLOCKS`, or a block shortened to `MAX_BLOCK_CHARS`. The limits themselves are
 * unchanged.
 */
export interface ExtractionCoverage {
  chars_converted: number;
  chars_kept: number;
  blocks_found: number;
  blocks_kept: number;
  blocks_shortened: number;
  cut: boolean;
}

export interface ExtractionResult {
  /** `partial` (D10449): text came back, but a limit cut some of it. */
  status: 'ok' | 'partial' | 'failed' | 'empty';
  markdown: string;
  chunks: DeckChunk[];
  coverage?: ExtractionCoverage;
  source_sha256?: string | null;
  error?: string;
}

export interface DeckReview {
  overall_score: number | null;
  summary: string;
  strengths: string[];
  weaknesses: string[];
  missing_sections: string[];
  red_flags: string[];
  section_suggestions: Array<{ section: string; suggestion: string }>;
  priority_fixes: string[];
  improved_wording: Array<{ section: string; before: string; after: string }>;
  fix_first: string;
}

export const MAX_MD_CHARS = 40_000;
export const MAX_BLOCKS = 200;
export const MAX_BLOCK_CHARS = 4000;
const QUOTE_CHARS = 80;

function parseJsonLoose<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  let s = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  let start = firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
  if (start === -1) return null;
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1)) as T;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Hex SHA-256 of the source bytes the locators point into. */
export async function sourceDigest(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const isPdf = (mime: string, filename: string) => /application\/pdf/i.test(mime || '') || /\.pdf$/i.test(filename || '');

/**
 * D10449: the converter's page marks, when they can be trusted. Workers AI `toMarkdown` heads each PDF page
 * "### Page N", in order from 1 (Cloudflare's documented PDF output, and `capTableDocumentRead.ts`). Only a PDF whose
 * "### Page N" headings run 1, 2, 3 … in order is read as paged; anything else (another format, a document whose own
 * text has such a heading out of order) has no page marks, and its chunks say `'none'`.
 */
export function pageMarks(md: string, pdf: boolean): Array<{ offset: number; page: number }> | null {
  if (!pdf) return null;
  const marks: Array<{ offset: number; page: number }> = [];
  for (const m of md.matchAll(/^### Page (\d+)[ \t]*$/gm)) marks.push({ offset: m.index ?? 0, page: Number(m[1]) });
  if (!marks.length || marks.some((m, i) => m.page !== i + 1)) return null;
  return marks;
}

/** The returned text, its chunks with locators, and the coverage, from the converter's whole output. */
export function extractionFrom(converted: string, opts: { pdf?: boolean; sourceSha256?: string | null } = {}): ExtractionResult {
  const full = String(converted || '').trim();
  const markdown = full.slice(0, MAX_MD_CHARS).trimEnd();
  if (!markdown) return { status: 'empty', markdown: '', chunks: [], source_sha256: opts.sourceSha256 ?? null };
  const { chunks, blocksFound, blocksShortened } = chunkWithLocators(markdown, { pdf: !!opts.pdf, sourceSha256: opts.sourceSha256 ?? null });
  const coverage: ExtractionCoverage = {
    chars_converted: full.length,
    chars_kept: markdown.length,
    blocks_found: blocksFound,
    blocks_kept: chunks.length,
    blocks_shortened: blocksShortened,
    cut: full.length > MAX_MD_CHARS || blocksFound > chunks.length || blocksShortened > 0,
  };
  return { status: coverage.cut ? 'partial' : 'ok', markdown, chunks, coverage, source_sha256: opts.sourceSha256 ?? null };
}

/**
 * Extract text from raw deck bytes using Workers AI document conversion.
 * Returns status:'failed' (never throws) so callers can offer manual paste.
 */
export async function extractDeck(env: Env, bytes: Uint8Array, mime: string, filename: string,
  who: { userId: number; surface?: string | null } = { userId: 0 }): Promise<ExtractionResult> {
  const ai = (env as unknown as { AI?: { toMarkdown?: (docs: unknown) => Promise<unknown> } }).AI;
  const sourceSha256 = await sourceDigest(bytes);
  if (!ai || typeof ai.toMarkdown !== 'function') {
    // Plain-text / markdown uploads can be decoded directly without the AI binding.
    if (/text\/(plain|markdown)/i.test(mime)) return extractionFrom(new TextDecoder('utf-8').decode(bytes), { sourceSha256 });
    return { status: 'failed', markdown: '', chunks: [], error: 'document_conversion_unavailable' };
  }
  // #3937 (D1478 task 3, part 2): through the router's metered conversion — a paused
  // member is refused, an image is refused (B (c)), and the read is one usage row.
  const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
  const r = await convertToMarkdown(env, who, [{ name: filename || 'deck', blob }]);
  if (!r.ok) return { status: 'failed', markdown: '', chunks: [], error: r.error || 'extraction_failed' };
  return extractionFrom(String(r.documents[0]?.data || ''), { pdf: isPdf(mime, filename), sourceSha256 });
}

/** The pieces of `md` between separator matches, each trimmed, with the offset of its first kept character. */
function piecesOf(md: string, sep: RegExp): Array<{ offset: number; text: string }> {
  const out: Array<{ offset: number; text: string }> = [];
  let start = 0;
  const push = (end: number) => {
    const raw = md.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text) out.push({ offset: start + lead, text });
  };
  for (const m of md.matchAll(sep)) { push(m.index ?? 0); start = (m.index ?? 0) + m[0].length; }
  push(md.length);
  return out;
}

/**
 * D10449: split markdown into chunks in text order, each with its locator, and count what the block limits cut. The
 * split is unchanged from `chunkMarkdown`: headings and runs of blank lines, else single blank lines.
 */
export function chunkWithLocators(md: string, opts: { pdf?: boolean; sourceSha256?: string | null } = {}) {
  const raw = piecesOf(md, /\n(?=#{1,3}\s)|\n\s*\n\s*\n/g);
  const blocks = raw.length ? raw : piecesOf(md, /\n\s*\n/g);
  const marks = pageMarks(md, !!opts.pdf);
  const kept = blocks.slice(0, MAX_BLOCKS);
  let blocksShortened = 0;
  const chunks: DeckChunk[] = kept.map((b, idx) => {
    if (b.text.length > MAX_BLOCK_CHARS) blocksShortened += 1;
    const text = b.text.slice(0, MAX_BLOCK_CHARS);
    let page: number | 'none' = 'none';
    if (marks) {
      const before = marks.filter((m) => m.offset <= b.offset);
      if (before.length) page = before[before.length - 1].page;
    }
    return {
      idx, page: page === 'none' ? null : page, text,
      locator: { offset: b.offset, length: text.length, quote: text.slice(0, QUOTE_CHARS), page, source_sha256: opts.sourceSha256 ?? null },
    };
  });
  return { chunks, blocksFound: blocks.length, blocksShortened };
}

/** Split markdown into traceable chunks (preserve original text order). */
export function chunkMarkdown(md: string): DeckChunk[] {
  return chunkWithLocators(md).chunks;
}

function scoreBlockForSection(block: string, keywords: string[]): number {
  if (!keywords.length) return 0;
  const b = block.toLowerCase();
  let score = 0;
  for (const kw of keywords) if (b.includes(kw)) score += kw.includes(' ') ? 2 : 1;
  return score;
}

/**
 * Deterministic first-pass section mapping from chunks. Optionally refined by
 * AI when the model is available (better boundaries + cleanup).
 */
export function mapSectionsHeuristic(chunks: DeckChunk[]): DeckSection[] {
  const buckets: Record<string, string[]> = {};
  for (const s of DECK_SECTIONS) buckets[s.key] = [];
  for (const chunk of chunks) {
    let best = 'other';
    let bestScore = 0;
    for (const s of DECK_SECTIONS) {
      const sc = scoreBlockForSection(chunk.text, s.keywords);
      if (sc > bestScore) {
        bestScore = sc;
        best = s.key;
      }
    }
    buckets[best].push(chunk.text);
  }
  return DECK_SECTIONS.map((s) => ({ key: s.key, label: s.label, content: (buckets[s.key] || []).join('\n\n').trim() }));
}

/** D765's page and option for a review run whose route names none (D778 part 7: the routes name their own). */
const REVIEW_RAIL: RailContext = { page: 'raise', option: 'review:pitch-deck' };

/** D1506: the section-mapping run's prompt: the uploaded deck as one untrusted block. */
export function sectionsPrompt(markdown: string): { system: string; user: string; deck: string } {
  const system = withUntrustedRule(
    'You organize raw pitch-deck text into standard sections. Respond ONLY with JSON: {"sections": [{"key": string, "content": string}]}. ' +
    'Use ONLY these keys: ' +
    DECK_SECTIONS.map((s) => s.key).join(', ') +
    '. Put verbatim/lightly-cleaned deck content under each. Leave a section content empty if the deck does not cover it. Do not invent facts.');
  // D1506: the uploaded deck is untrusted data; a link or email the deck does not hold never comes back.
  const deck = markdown.slice(0, 16_000);
  const user = `Raw deck text (markdown):\n${untrustedBlock('deck_import', deck)}`;
  return { system, user, deck };
}

/** The sections a mapping answer gives, links and emails the deck does not hold taken out; null when it gives none. */
export function sectionsFromModel(output: unknown, deck: string, heuristic: DeckSection[]): DeckSection[] | null {
  const parsed = parseJsonLoose<{ sections: Array<{ key: string; content: string }> }>(typeof output === 'string' ? output : '');
  if (!parsed?.sections?.length) return null;
  const byKey = new Map(parsed.sections.map((s) => [s.key, withoutUnrecordedLinks(String(s?.content || ''), [deck])]));
  return DECK_SECTIONS.map((s) => ({
    key: s.key,
    label: s.label,
    // Prefer AI content; fall back to heuristic bucket when AI left it blank.
    content: (byKey.get(s.key) || heuristic.find((h) => h.key === s.key)?.content || '').trim(),
  }));
}

export async function mapSections(env: Env, userId: number, markdown: string, chunks: DeckChunk[], rail: RailContext = REVIEW_RAIL): Promise<DeckSection[]> {
  const heuristic = mapSectionsHeuristic(chunks);
  const { system, user, deck } = sectionsPrompt(markdown);
  try {
    const res = await aiRun(env, {
      task: 'dd_synthesis',
      userId,
      surface: AI_SURFACE.raisePitchReview,
      // D765: the deck review's page; off there, the heuristic sections stand.
      rail,
      systemPrompt: system,
      messages: [{ role: 'user', content: user }],
      maxTokens: 1800,
      temperature: 0.2,
    });
    const mapped = sectionsFromModel(res.output, deck, heuristic);
    if (mapped) return mapped;
  } catch {
    /* fall through to heuristic */
  }
  return heuristic;
}

/** D1506: a review's every string with the links and emails the deck and context do not hold taken out. */
export function scrubReview(review: DeckReview, records: readonly unknown[]): DeckReview {
  const clean = (v: string) => withoutUnrecordedLinks(v, records);
  return {
    ...review,
    summary: clean(review.summary),
    strengths: review.strengths.map(clean),
    weaknesses: review.weaknesses.map(clean),
    missing_sections: review.missing_sections.map(clean),
    red_flags: review.red_flags.map(clean),
    section_suggestions: review.section_suggestions.map((x) => ({ ...x, suggestion: clean(x.suggestion) })),
    priority_fixes: review.priority_fixes.map(clean),
    improved_wording: review.improved_wording.map((x) => ({ ...x, after: clean(x.after) })),
    fix_first: clean(review.fix_first),
  };
}

export function normalizeReview(ai: Partial<DeckReview> | null, sections: DeckSection[]): DeckReview {
  const present = sections.filter((s) => s.key !== 'other' && s.content.trim()).map((s) => s.key);
  const missing = DECK_SECTIONS.filter((s) => s.key !== 'other' && !present.includes(s.key)).map((s) => s.label);
  const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean).slice(0, 12) : []);
  const returnedScore: unknown = ai?.overall_score;
  const score = typeof returnedScore === 'number' || (typeof returnedScore === 'string' && returnedScore.trim() !== '')
    ? Number(returnedScore) : NaN;
  return {
    overall_score: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : null,
    summary: typeof ai?.summary === 'string' && ai.summary.trim() ? ai.summary.trim() : `Deck covers ${present.length}/${DECK_SECTIONS.length - 1} standard sections.`,
    strengths: strArr(ai?.strengths).length ? strArr(ai?.strengths) : present.length ? [`Covers ${present.slice(0, 4).join(', ')}`] : [],
    weaknesses: strArr(ai?.weaknesses),
    missing_sections: strArr(ai?.missing_sections).length ? strArr(ai?.missing_sections) : missing,
    red_flags: strArr(ai?.red_flags),
    section_suggestions: Array.isArray(ai?.section_suggestions)
      ? (ai!.section_suggestions as Array<{ section: string; suggestion: string }>)
          .filter((x) => x && typeof x.suggestion === 'string')
          .map((x) => ({ section: String(x.section || ''), suggestion: String(x.suggestion) }))
          .slice(0, 12)
      : [],
    priority_fixes: strArr(ai?.priority_fixes),
    improved_wording: Array.isArray(ai?.improved_wording)
      ? (ai!.improved_wording as Array<{ section: string; before: string; after: string }>)
          .filter((x) => x && typeof x.after === 'string')
          .map((x) => ({ section: String(x.section || ''), before: String(x.before || ''), after: String(x.after) }))
          .slice(0, 8)
      : [],
    fix_first: typeof ai?.fix_first === 'string' && ai.fix_first.trim() ? ai.fix_first.trim() : '',
  };
}

/**
 * Generate an honest, investor-grade review from the mapped sections.
 * Deterministic fallback when the model refuses/times out.
 */
/** D1506: the review run's prompt: the deck's sections as one untrusted block. */
export function reviewPrompt(sections: DeckSection[], context?: { startup?: string }): { system: string; user: string; deckText: string } {
  const filled = sections.filter((s) => s.content.trim());
  const deckText = filled.map((s) => `## ${s.label}\n${s.content}`).join('\n\n').slice(0, 16_000);
  const system = withUntrustedRule(
    'You are a blunt but constructive seed-stage VC reviewing a founder\'s pitch deck. Be candid, specific, and useful — no fluff, no flattery, never rude. ' +
    'Respond ONLY with JSON matching this shape: {"overall_score": number (0-100), "summary": string, "strengths": string[], "weaknesses": string[], "missing_sections": string[], "red_flags": string[], "section_suggestions": [{"section": string, "suggestion": string}], "priority_fixes": string[], "improved_wording": [{"section": string, "before": string, "after": string}], "fix_first": string}. ' +
    'Ground every point in the deck text. Score harshly but fairly.');
  const user = [context?.startup ? `Startup context: ${context.startup}` : '', 'Pitch deck sections:', deckText ? untrustedBlock('deck_import', deckText) : '(deck text is empty)', '', 'Return the review JSON now.']
    .filter(Boolean)
    .join('\n');
  return { system, user, deckText };
}

/** The review a model's answer gives, every string scrubbed of links the deck and context do not hold. */
export function reviewFromModel(output: unknown, sections: DeckSection[], deckText: string, context?: { startup?: string }): DeckReview {
  return scrubReview(normalizeReview(parseJsonLoose<Partial<DeckReview>>(typeof output === 'string' ? output : ''), sections), [deckText, context?.startup]);
}

export async function generateReview(env: Env, userId: number, sections: DeckSection[], context?: { startup?: string }, rail: RailContext = REVIEW_RAIL): Promise<DeckReview> {
  const { system, user, deckText } = reviewPrompt(sections, context);
  try {
    const res = await aiRun(env, {
      task: 'dd_synthesis',
      userId,
      surface: AI_SURFACE.raisePitchReview,
      // D765: the deck review's page; off there, the heuristic sections stand.
      rail,
      systemPrompt: system,
      messages: [{ role: 'user', content: user }],
      maxTokens: 1800,
      temperature: 0.5,
    });
    if (res.ok && res.output) {
      return reviewFromModel(res.output, sections, deckText, context);
    }
  } catch {
    /* fall through */
  }
  return normalizeReview(null, sections);
}
