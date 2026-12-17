-- D10178 (#10178), owner's answer 1A: a directory import run records the last refusal of its apply.
-- A refused apply sets both columns on a run that is still planned; a later successful apply clears them.
-- Additive: both are nullable, existing runs read as never refused, and the status CHECK is unchanged.
ALTER TABLE network_directory_import_runs ADD COLUMN last_refusal_code TEXT;
ALTER TABLE network_directory_import_runs ADD COLUMN last_refused_at TEXT;
