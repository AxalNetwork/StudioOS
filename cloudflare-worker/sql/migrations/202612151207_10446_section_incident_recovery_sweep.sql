-- D10446 (#10446): the recovery sweep keeps its position on the episode row.
-- `recovery_swept_ms` is the epoch millisecond of the pass that last evaluated
-- the episode; NULL means never evaluated, so new and never-reached episodes
-- are always visited before another pass re-reads the ones it already saw.
ALTER TABLE section_incident_outbox ADD COLUMN recovery_swept_ms INTEGER;
