-- D10642 part 2 (#10642): what a Grow campaign claims, its exact wording by revision, the Library document behind it,
-- each placement's own wording, its withdrawal, and the public copies a person still has to correct by hand.
-- Nothing here publishes, sends or approves. Whether evidence can still be read is asked on every read, never stored.
--
-- Grep first (D689 D-t): no `grow_campaign_claim%` or `grow_campaign_placement%` object exists in schema_baseline.sql
-- or any migration. Additive and idempotent. No rows.

CREATE TABLE IF NOT EXISTS grow_campaign_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  campaign_id INTEGER NOT NULL REFERENCES grow_campaigns(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 120),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  withdrawn_at TEXT,
  withdrawn_by INTEGER REFERENCES users(id),
  withdraw_reason TEXT CHECK (withdraw_reason IS NULL OR length(trim(withdraw_reason)) BETWEEN 1 AND 1000),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL) AND (withdrawn_at IS NULL) = (withdraw_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_grow_campaign_claims_campaign ON grow_campaign_claims(campaign_id, id);

-- A withdrawal keeps its first reason, person and time.
CREATE TRIGGER IF NOT EXISTS grow_campaign_claims_withdrawn_once
BEFORE UPDATE OF withdrawn_at, withdrawn_by, withdraw_reason ON grow_campaign_claims
WHEN OLD.withdrawn_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'grow_campaign_claims: a recorded withdrawal is never changed');
END;

-- One row per saved wording. NULL in a limit or an action means nobody recorded it.
CREATE TABLE IF NOT EXISTS grow_campaign_claim_revisions (
  claim_id INTEGER NOT NULL REFERENCES grow_campaign_claims(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  wording TEXT NOT NULL CHECK (length(trim(wording)) >= 1),
  wording_sha256 TEXT NOT NULL CHECK (length(wording_sha256) = 64),
  channels_json TEXT CHECK (channels_json IS NULL OR json_valid(channels_json)),
  audience TEXT,
  caveat TEXT,
  call_to_action TEXT,
  next_action TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (claim_id, revision_no)
);
CREATE TRIGGER IF NOT EXISTS grow_campaign_claim_revisions_no_update
BEFORE UPDATE ON grow_campaign_claim_revisions
BEGIN
  SELECT RAISE(ABORT, 'grow_campaign_claim_revisions: a saved revision is never changed');
END;

-- The link from a claim to its evidence: a pointer to the attacher's own Library document, never its words. The newest
-- row is the claim's evidence; older rows are its history. A synthetic demonstration may have no document.
CREATE TABLE IF NOT EXISTS grow_campaign_claim_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  claim_id INTEGER NOT NULL REFERENCES grow_campaign_claims(id) ON DELETE CASCADE,
  evidence_class TEXT NOT NULL CHECK (evidence_class IN ('measured','customer_quote_consented','third_party_report','synthetic_demonstration')),
  document_uid TEXT,                            -- research_documents.uid, owned by attached_by; no FK, a deleted one reads as missing
  document_version INTEGER CHECK (document_version IS NULL OR document_version >= 1),  -- NULL = Not recorded
  valid_until TEXT,                             -- YYYY-MM-DD, the last day it holds; NULL = Not recorded
  attached_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (document_uid IS NOT NULL OR (evidence_class = 'synthetic_demonstration' AND document_version IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_grow_campaign_claim_evidence_claim ON grow_campaign_claim_evidence(claim_id, id);
CREATE TRIGGER IF NOT EXISTS grow_campaign_claim_evidence_no_update
BEFORE UPDATE ON grow_campaign_claim_evidence
BEGIN
  SELECT RAISE(ABORT, 'grow_campaign_claim_evidence: an evidence link is never changed; attach another');
END;

CREATE TABLE IF NOT EXISTS grow_campaign_claim_placements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  claim_id INTEGER NOT NULL REFERENCES grow_campaign_claims(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('homepage','landing_page','email','linkedin','other_social')),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 120),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_grow_campaign_claim_placements_claim ON grow_campaign_claim_placements(claim_id, id);

-- A placement's own wording, by revision, and the claim revision it was written from.
CREATE TABLE IF NOT EXISTS grow_campaign_placement_revisions (
  placement_id INTEGER NOT NULL REFERENCES grow_campaign_claim_placements(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  claim_revision_no INTEGER NOT NULL CHECK (claim_revision_no >= 1),
  subject TEXT,                                 -- email only
  wording TEXT NOT NULL CHECK (length(trim(wording)) >= 1),
  wording_sha256 TEXT NOT NULL CHECK (length(wording_sha256) = 64),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (placement_id, revision_no)
);
CREATE TRIGGER IF NOT EXISTS grow_campaign_placement_revisions_no_update
BEFORE UPDATE ON grow_campaign_placement_revisions
BEGIN
  SELECT RAISE(ABORT, 'grow_campaign_placement_revisions: a saved revision is never changed');
END;

-- Copies outside StudioOS that a person corrects by hand. Kept apart from placements: withdrawing a claim adds none.
CREATE TABLE IF NOT EXISTS grow_campaign_claim_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  claim_id INTEGER NOT NULL REFERENCES grow_campaign_claims(id) ON DELETE CASCADE,
  place TEXT NOT NULL CHECK (length(trim(place)) BETWEEN 1 AND 300),
  correction TEXT NOT NULL CHECK (length(trim(correction)) BETWEEN 1 AND 1000),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  done_at TEXT,
  done_by INTEGER REFERENCES users(id),
  CHECK ((done_at IS NULL) = (done_by IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_grow_campaign_claim_corrections_claim ON grow_campaign_claim_corrections(claim_id, id);
CREATE TRIGGER IF NOT EXISTS grow_campaign_claim_corrections_done_once
BEFORE UPDATE OF done_at, done_by ON grow_campaign_claim_corrections
WHEN OLD.done_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'grow_campaign_claim_corrections: a finished correction is never changed');
END;
