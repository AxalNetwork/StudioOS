/**
 * D9763 (#9763) — the founder's interview summary never carries the
 * interviewee's email address or phone number (owner decision 1A on #9400).
 *
 * ONE STEP BETWEEN THE TRANSCRIPT AND THE SUMMARY. Every string the summary
 * path stores or returns under `text`, `quote` or `who` — the summary's
 * sentences and their citation quotes, the digest's overview, key quotes,
 * decisions and next steps — passes through `redactContacts`. The transcript
 * itself (`interview_transcript_segments`, `discovery_interviews.transcript`)
 * keeps the original, and a citation's `from`/`to` still point into it: a
 * quote shown to the founder is a substring of the transcript once the same
 * redaction is applied to the transcript.
 *
 * WHAT IT MATCHES.
 *   - An email address written as one: `local@domain.tld`.
 *   - A phone number written with digits: 7 to 15 digits in one run, which may
 *     open with `+` and use spaces, dots, dashes and brackets between groups:
 *     "(555) 010-0142", "+44 20 7946 0958", "555.010.0142", "5550100142".
 * WHAT IT DOES NOT.
 *   - An address or number spelled out ("sasha dot example at example dot
 *     invalid", "five five five oh one…"), or split by words.
 *   - A run of fewer than 7 digits (a year, a count, an amount), an ISO date
 *     ("2026-11-20"), a range of years ("2025-2026"), or digits right after
 *     a currency sign or a letter.
 *   - A bare run of 7 to 15 digits is taken for a number even when it is an
 *     invoice or order number: it is removed from the summary, never from the
 *     transcript.
 *
 * Pure: no I/O, so the routes and the tests share it.
 */

export const EMAIL_PLACEHOLDER = '[email removed]';
export const PHONE_PLACEHOLDER = '[phone removed]';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}/g;
// Groups of digits joined by a single space, dot or dash, or by brackets; it starts on a digit
// (or an opening bracket / plus) and ends on a digit. Every joiner is at least one character, so
// a run of digits can be split into groups only one way: no catastrophic backtracking (CodeQL
// js/redos on #9932; `contact_redaction_9763.test.ts` holds it to a bounded time).
const PHONE = /(?<![\w$£€¥@.,+])\+?(?:\(\d{1,5}\)[ .-]?)?\d+(?:(?:\)[ .-]?\(?|[ .-]\(?|\()\d+)*(?![\w@])/g;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RANGE = /^(?:19|20)\d{2} ?- ?(?:19|20)\d{2}$/;

function phoneOrNot(match: string): string {
  const digits = match.replace(/\D/g, '').length;
  if (digits < 7 || digits > 15 || ISO_DATE.test(match) || YEAR_RANGE.test(match)) return match;
  return PHONE_PLACEHOLDER;
}

/** The text with every email address and phone number replaced by its placeholder. */
export function redactContacts(text: string): string {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(EMAIL, EMAIL_PLACEHOLDER).replace(PHONE, phoneOrNot);
}

const REDACTED_KEYS = new Set(['text', 'quote', 'who']);

/**
 * A copy of a summary or digest value with `redactContacts` applied to every
 * string under `text`, `quote` or `who`, at any depth. Spans, ids, hashes,
 * models and times are left as they are.
 */
export function redactSummaryValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redactSummaryValue(v)) as T;
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = typeof v === 'string' && REDACTED_KEYS.has(k) ? redactContacts(v) : redactSummaryValue(v);
  }
  return out as T;
}

/** The same, over a stored JSON string; text that is not JSON is redacted as text. */
export function redactSummaryJson(json: string | null | undefined): string | null {
  if (json == null) return null;
  try { return JSON.stringify(redactSummaryValue(JSON.parse(json))); } catch { return redactContacts(json); }
}
