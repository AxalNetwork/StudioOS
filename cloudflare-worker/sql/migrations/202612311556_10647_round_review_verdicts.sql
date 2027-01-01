-- D10647 part 5 (#10647): who a round revision was sent to for review and exactly what they were shown, what they
-- decided, and which accepted revision is the investor view. New tables only.
--
--   raise_round_reviews    one row beside each `in_review` event that names a reviewer. `packet_json` is what the revision
--                          added up to when it was sent, so a decision is about that and nothing later. Never updated.
--                          A withdrawn request keeps its row; the event after it says it was withdrawn.
--   raise_round_verdicts   the reviewer's one decision on a request. A second one is refused. Never updated.
--   raise_round_issued     the revisions made the investor view, in order; the last one is current. A row exists only for a
--                          revision its reviewer accepted, which the trigger holds as well as the Worker.
CREATE TABLE IF NOT EXISTS raise_round_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL UNIQUE REFERENCES raise_round_revision_events(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id),
  asked_by_user_id INTEGER NOT NULL REFERENCES users(id),
  packet_json TEXT NOT NULL CHECK (json_valid(packet_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (reviewer_user_id <> asked_by_user_id)
);
CREATE INDEX IF NOT EXISTS idx_raise_round_reviews_revision ON raise_round_reviews(revision_id);
CREATE INDEX IF NOT EXISTS idx_raise_round_reviews_project ON raise_round_reviews(project_id);

CREATE TABLE IF NOT EXISTS raise_round_verdicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  review_id INTEGER NOT NULL UNIQUE REFERENCES raise_round_reviews(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK (verdict IN ('accepted', 'returned', 'declined')),
  reason TEXT CHECK (reason IS NULL OR length(trim(reason)) BETWEEN 1 AND 1000),
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id),
  -- One request makes one decision, however often it is sent.
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, request_key),
  CHECK (verdict = 'accepted' OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS raise_round_issued (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  round_id INTEGER NOT NULL REFERENCES raise_rounds(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  revision_id INTEGER NOT NULL UNIQUE REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  review_id INTEGER NOT NULL UNIQUE REFERENCES raise_round_reviews(id) ON DELETE CASCADE,
  issued_by_user_id INTEGER NOT NULL REFERENCES users(id),
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (round_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_raise_round_issued_project ON raise_round_issued(project_id);

CREATE TRIGGER IF NOT EXISTS trg_raise_round_verdict_reviewer BEFORE INSERT ON raise_round_verdicts
WHEN NOT EXISTS (SELECT 1 FROM raise_round_reviews q WHERE q.id = NEW.review_id AND q.project_id = NEW.project_id AND q.reviewer_user_id = NEW.reviewer_user_id)
BEGIN SELECT RAISE(ABORT, 'raise_round_verdict_not_the_reviewer'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_issued_accepted BEFORE INSERT ON raise_round_issued
WHEN NOT EXISTS (SELECT 1 FROM raise_round_reviews q JOIN raise_round_verdicts v ON v.review_id = q.id AND v.verdict = 'accepted'
  JOIN raise_round_revisions r ON r.id = q.revision_id
  WHERE q.id = NEW.review_id AND q.revision_id = NEW.revision_id AND r.round_id = NEW.round_id AND r.project_id = NEW.project_id)
BEGIN SELECT RAISE(ABORT, 'raise_round_issued_not_accepted'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_review_immutable BEFORE UPDATE ON raise_round_reviews
BEGIN SELECT RAISE(ABORT, 'raise_round_review_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_verdict_immutable BEFORE UPDATE ON raise_round_verdicts
BEGIN SELECT RAISE(ABORT, 'raise_round_verdict_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_issued_immutable BEFORE UPDATE ON raise_round_issued
BEGIN SELECT RAISE(ABORT, 'raise_round_issued_immutable'); END;
