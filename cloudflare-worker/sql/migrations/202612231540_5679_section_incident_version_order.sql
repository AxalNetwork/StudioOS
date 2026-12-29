-- D5679 part 3 (#5679): when the kept version was observed, in epoch milliseconds, so a version observation that
-- arrives late never replaces a newer one already recorded. NULL means the version was recorded before this column.
ALTER TABLE section_incident_outbox ADD COLUMN version_ms INTEGER;
