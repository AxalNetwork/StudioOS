-- D10449 (#10449): how much of a document the Deck Reviewer's extraction kept. One JSON object
-- (chars_converted, chars_kept, blocks_found, blocks_kept, blocks_shortened, cut). NULL on every row written
-- before this column, which the reviewer reads as "coverage not recorded", never as complete.
-- `extraction_status` is plain TEXT with no CHECK, so its new value `partial` needs no table rebuild.
ALTER TABLE deck_reviews ADD COLUMN extraction_coverage_json TEXT;
