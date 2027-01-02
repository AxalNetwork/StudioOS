-- D10107 (#10107), owner's answers 1A and 2A: a directory import run records the verified envelope of its first apply.
-- The four columns are written together, once, in the transaction that creates the run. Additive: all are nullable,
-- nothing is backfilled, and a run applied before this reads as not recorded.
ALTER TABLE network_directory_import_runs ADD COLUMN snapshot_sha256 TEXT;
ALTER TABLE network_directory_import_runs ADD COLUMN snapshot_record_count INTEGER;
ALTER TABLE network_directory_import_runs ADD COLUMN review_manifest_hash TEXT;
ALTER TABLE network_directory_import_runs ADD COLUMN applied_by INTEGER;
