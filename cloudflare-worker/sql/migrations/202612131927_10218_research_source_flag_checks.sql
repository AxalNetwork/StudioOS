-- D10218 (#10218, the #7747 follow-up), S08's revert case on #10143 — which record versions a computed-flag pass has read, under which rule
-- version. Replaces the per-source "newest id read" mark in research_source_flag_passes: a source that states an
-- earlier version again makes that version current, and an id high-water mark would call it checked when no pass has
-- read it. A source's current version with no row here under the current rule version reads as `flags.stale_records`.
-- A row is written only after the pass's flags are stored, never moves, and goes with its version (ON DELETE CASCADE).
-- Public DDL, no rows. research_source_flag_passes is no longer read or written; dropping it is a later, separate
-- change the owner decides (a drop ships after the code that stops using it).
CREATE TABLE IF NOT EXISTS research_source_flag_checks (
  record_id    INTEGER NOT NULL REFERENCES research_source_records(id) ON DELETE CASCADE,
  rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 100),
  checked_at   TEXT NOT NULL,
  PRIMARY KEY (record_id, rule_version)
);
