/**
 * D10614 part 7 (#10614): the version hash of the source record behind a published fund fact, as SQL to select.
 *
 * Only files named researchSource* may name the source store's tables (#7742), so the saved-fund record
 * (`savedFundBasis.ts`) takes these two lookups from here. Each selects a row's hash and nothing else from the store.
 */

/** The record that created catalogue row `d`, whose columns are the directory's. NULL when no promotion created it. */
export const DIRECTORY_ROW_VERSION = `(SELECT o.row_hash FROM research_source_promotion_origins o
      WHERE o.catalogue_uid = d.uid AND o.mode = 'created' AND o.source_name = d.source_name)`;

/** The record that statement `o` came from, whose columns are the observations'. NULL when no promotion wrote it. */
export const STATEMENT_VERSION = `(SELECT p.row_hash FROM research_source_promotion_origins p
      WHERE p.catalogue_uid = o.fund_uid AND p.source_key || '/' || p.provider_record_id = o.source_record_ref)`;
