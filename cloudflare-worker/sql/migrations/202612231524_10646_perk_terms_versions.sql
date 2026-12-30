-- D10646 part 2 (#10646) — dated provider terms for a perk, and the terms a claim was made under.
--
-- `perk_terms_versions` holds one row per version of a listing's terms. A NULL term is "Not recorded": nobody has
-- said. An empty JSON array in `exclusions_json` is an answer (there are none); an empty `regions_json`,
-- `plans_json` or `stages_json` is not one and is refused by the Worker. Money is integer cents.
-- At most one version of a listing is verified; verifying a newer one supersedes it. A version's terms are never
-- edited: a correction is a new version, so a claim can keep the one it was made under.
--
-- `perk_claims` gains the venture, the terms version and the last day of the usage window. All three stay NULL on the
-- claims made before this, and on a listing with no verified terms: nothing is backfilled or guessed.
-- It also keeps the listing's stated value as it was at the claim, so editing the listing changes no claim already made.
-- `claimed_value_kept` = 1 says it was kept (NULL is then "no value was stated"); 0 is a claim made before this.
--
-- No BEGIN/COMMIT: D1 applies a migration file as one batch.

CREATE TABLE IF NOT EXISTS perk_terms_versions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uid                 TEXT UNIQUE NOT NULL,
    perk_id             INTEGER NOT NULL REFERENCES perks(id) ON DELETE CASCADE,
    version             INTEGER NOT NULL CHECK (version >= 1),
    regions_json        TEXT,
    plans_json          TEXT,
    stages_json         TEXT,
    exclusions_json     TEXT,
    usage_window_days   INTEGER CHECK (usage_window_days IS NULL OR usage_window_days >= 1),
    cap_cents           INTEGER CHECK (cap_cents IS NULL OR cap_cents >= 0),
    source_url          TEXT,
    source_checked_on   TEXT CHECK (source_checked_on IS NULL OR source_checked_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    valid_until         TEXT CHECK (valid_until IS NULL OR valid_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'superseded')),
    revision            INTEGER NOT NULL DEFAULT 1,
    created_by_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    verified_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    verified_at         TEXT,
    superseded_at       TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_perk_terms_version ON perk_terms_versions(perk_id, version);
CREATE UNIQUE INDEX IF NOT EXISTS idx_perk_terms_one_verified ON perk_terms_versions(perk_id) WHERE status = 'verified';

ALTER TABLE perk_claims ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;

ALTER TABLE perk_claims ADD COLUMN terms_version_id INTEGER REFERENCES perk_terms_versions(id) ON DELETE SET NULL;

ALTER TABLE perk_claims ADD COLUMN usage_ends_on TEXT;

ALTER TABLE perk_claims ADD COLUMN claimed_value_cents INTEGER;

ALTER TABLE perk_claims ADD COLUMN claimed_value_kept INTEGER NOT NULL DEFAULT 0 CHECK (claimed_value_kept IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_perk_claims_venture ON perk_claims(perk_id, project_id);
