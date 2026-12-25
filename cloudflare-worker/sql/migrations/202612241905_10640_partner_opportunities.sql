-- D10640 part 10 (#10640): an operating partner's opportunity record, its hand-off to Delivery, and a client's dispute.
--
-- One firm and one founder need make one opportunity, the same pair `quotes` is unique on, so a need matched again stays
-- one row. Proposal, invoice and retainer state is read from quotes, engagement_invoices and partner_retainers, never copied.
-- `need_id` has no foreign key, as in quotes and engagements: a client who deletes their need must not take the firm's record
-- of signed work with it. A need's id is never used again (AUTOINCREMENT).
-- Grep first (D689 D-t): neither table, and neither column, exists in schema_baseline.sql or any migration. Additive.
CREATE TABLE IF NOT EXISTS partner_opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  need_id INTEGER NOT NULL,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  buyer_criterion TEXT CHECK (buyer_criterion IS NULL OR length(buyer_criterion) BETWEEN 1 AND 500),
  next_action TEXT CHECK (next_action IS NULL OR length(next_action) BETWEEN 1 AND 300),
  next_action_on TEXT,
  qualified_on TEXT,
  handoff_uid TEXT UNIQUE,
  handed_off_at TEXT,
  handed_off_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  delivery_starts_on TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (partner_id, need_id),
  CHECK ((handoff_uid IS NULL) = (handed_off_at IS NULL))
);

-- When a deliverable is due and who in the firm delivers it. Both are the firm's own notes.
ALTER TABLE engagement_deliverables ADD COLUMN due_on TEXT;
ALTER TABLE engagement_deliverables ADD COLUMN delivers_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- What a client disputed about a sent deliverable, as the firm was told it, and the firm's answer. An answer never makes
-- the deliverable accepted: `signed_off_at` stays the client's to set (migration 208).
CREATE TABLE IF NOT EXISTS engagement_deliverable_disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  deliverable_id INTEGER NOT NULL REFERENCES engagement_deliverables(id),
  deliverable_version TEXT,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  disputed_on TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  answer TEXT CHECK (answer IS NULL OR length(answer) BETWEEN 1 AND 1000),
  answered_on TEXT,
  answered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  answered_at TEXT,
  CHECK ((answer IS NULL) = (answered_on IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_deliverable_disputes_open ON engagement_deliverable_disputes(deliverable_id) WHERE answered_on IS NULL;
CREATE INDEX IF NOT EXISTS idx_deliverable_disputes_deliverable ON engagement_deliverable_disputes(deliverable_id, id);

-- The client's reason and a recorded answer are kept as written. (A person's account may still be removed from a row.)
CREATE TRIGGER IF NOT EXISTS trg_deliverable_dispute_kept
BEFORE UPDATE OF deliverable_id, deliverable_version, reason, disputed_on, recorded_at, answer, answered_on, answered_at
ON engagement_deliverable_disputes
WHEN OLD.answered_on IS NOT NULL OR NEW.reason IS NOT OLD.reason OR NEW.disputed_on IS NOT OLD.disputed_on
  OR NEW.deliverable_id IS NOT OLD.deliverable_id OR NEW.deliverable_version IS NOT OLD.deliverable_version OR NEW.recorded_at IS NOT OLD.recorded_at
BEGIN
  SELECT RAISE(ABORT, 'deliverable_dispute_kept');
END;
CREATE TRIGGER IF NOT EXISTS trg_deliverable_dispute_not_deleted
BEFORE DELETE ON engagement_deliverable_disputes
BEGIN
  SELECT RAISE(ABORT, 'deliverable_dispute_kept');
END;
