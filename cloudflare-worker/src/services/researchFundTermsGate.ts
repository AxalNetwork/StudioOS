/**
 * D7933 (#7933) — the one terms-review gate every shared Research Funds read uses: a list is served only
 * when `research_fund_sources` holds its review row with a verdict that permits it (`republish allowed`
 * or `cite only`). A list with no review row, or a verdict of `not allowed`, is withheld (#7740 Q4 A).
 *
 * D597 served a list that had no review row and said its terms were not reviewed. That fallback is gone:
 * the gate fails closed. A sources table that cannot be read fails the query, never serves every list.
 *
 * A module of its own, with no imports, so researchFundMandate.ts can build its statement literals at load
 * time without a cycle through researchFundDirectory.ts. Every fragment is a literal of this file; the
 * caller passes a column reference that is a literal of its own, never a request value.
 */

/** The verdicts that permit serving a list's rows. Every other state, a missing review included, withholds them. */
export const SERVING_VERDICTS = ['republish allowed', 'cite only'] as const;

/** The same list as SQL, a literal: `('republish allowed', 'cite only')`. */
export const SERVING_VERDICTS_SQL = `(${SERVING_VERDICTS.map((v) => `'${v}'`).join(', ')})`;

/**
 * SQL: the list named by `col` (a column reference that is a literal of the caller, such as `d.source_name`)
 * has a review row that permits serving it.
 */
export const servedSource = (col: string) =>
  `EXISTS (SELECT 1 FROM research_fund_sources tg WHERE tg.source_name = ${col} AND tg.verdict IN ${SERVING_VERDICTS_SQL})`;

/** Whether a review (or its absence) permits serving its list, in JavaScript. */
export const isServingVerdict = (verdict: unknown) => (SERVING_VERDICTS as readonly unknown[]).includes(verdict);

/** Why a fund of a list with no review row is withheld (D278: a sentence of this file, safe for a refusal body). */
export const SOURCE_WITHHELD_NOT_REVIEWED = 'Withheld: this list\'s terms have not been reviewed, so its records are not shown.';
