-- D10646 part 3 (#10646) — what a venture says it used of a perk, and what a reviewer verified.
--
-- One row is one statement about one claim, never edited after it is sent. `usage` states the credits used to date;
-- `correction` asks to change a verified report and carries the figures as they would then read. Only a `verified`
-- row counts, and a claim has at most one: verifying a newer one supersedes it.
--
-- `avoided_cents` and `credits_expire_on` are NULL when the founder said they do not know. The two `_unknown` columns
-- hold that answer, so it is never confused with a claim nobody has reported on (no row at all).
--
-- No BEGIN/COMMIT: D1 applies a migration file as one batch.

CREATE TABLE IF NOT EXISTS perk_use_reports (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uid                 TEXT UNIQUE NOT NULL,
    claim_id            INTEGER NOT NULL REFERENCES perk_claims(id) ON DELETE CASCADE,
    project_id          INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    kind                TEXT NOT NULL CHECK (kind IN ('usage', 'correction')),
    corrects_report_id  INTEGER REFERENCES perk_use_reports(id) ON DELETE SET NULL,
    asked_field         TEXT CHECK (asked_field IS NULL OR asked_field IN ('used', 'avoided')),
    reason              TEXT,
    used_cents          INTEGER NOT NULL CHECK (used_cents >= 0),
    used_from           TEXT NOT NULL CHECK (used_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    used_to             TEXT NOT NULL CHECK (used_to GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    avoided_cents       INTEGER CHECK (avoided_cents IS NULL OR avoided_cents >= 0),
    avoided_unknown     INTEGER NOT NULL CHECK (avoided_unknown IN (0, 1)),
    credits_expire_on   TEXT CHECK (credits_expire_on IS NULL OR credits_expire_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    expiry_unknown      INTEGER NOT NULL CHECK (expiry_unknown IN (0, 1)),
    evidence_url        TEXT,
    status              TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'verified', 'rejected', 'superseded')),
    created_by_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    decided_by_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at          TEXT,
    decision_note       TEXT,
    CHECK ((avoided_cents IS NULL) = (avoided_unknown = 1)),
    CHECK ((credits_expire_on IS NULL) = (expiry_unknown = 1)),
    CHECK (used_from <= used_to),
    CHECK (kind = 'usage' OR (asked_field IS NOT NULL AND reason IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_perk_use_one_waiting ON perk_use_reports(claim_id) WHERE status = 'waiting';
CREATE UNIQUE INDEX IF NOT EXISTS idx_perk_use_one_verified ON perk_use_reports(claim_id) WHERE status = 'verified';
CREATE INDEX IF NOT EXISTS idx_perk_use_status ON perk_use_reports(status, id);
