-- D5987 (#5987): an episode recovers only after a later deployed version and
-- fresh healthy evidence for its operation. The deployed version comes from
-- the D5673 Cloudflare source store (cf_source_cursors, cf_source_receipts),
-- the one source of deployment truth; nothing here copies its history.
-- When the episode (re)opened and when it was last seen, in epoch milliseconds.
ALTER TABLE section_incident_outbox ADD COLUMN opened_ms INTEGER;
ALTER TABLE section_incident_outbox ADD COLUMN last_seen_ms INTEGER;
-- 1 while the incident is open; 0 once recovered. A later occurrence reopens
-- the same row, so the Slack thread and the GitHub issue are kept.
ALTER TABLE section_incident_outbox ADD COLUMN is_open INTEGER NOT NULL DEFAULT 1;
-- The deployment and version the latest recovery was granted on.
ALTER TABLE section_incident_outbox ADD COLUMN recovered_deployment TEXT;
ALTER TABLE section_incident_outbox ADD COLUMN recovered_version TEXT;
ALTER TABLE section_incident_outbox ADD COLUMN recovered_ms INTEGER;
-- The last recovery decision as JSON: its state, and for 'unknown' exactly
-- what the deployment store or the evidence could not supply.
ALTER TABLE section_incident_outbox ADD COLUMN recovery_check TEXT;
-- The recovery generation whose fixed-text note the public issue carries, and
-- one sent whose outcome is not yet confirmed (checked, never resent).
ALTER TABLE section_incident_outbox ADD COLUMN github_recovery_noted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE section_incident_outbox ADD COLUMN github_recovery_pending INTEGER;
