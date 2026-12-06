-- D5458 part 3 (#5458, ADP-04 of #5453): the review record, the release, the
-- release operation ledger and the notice delivery intents for a private deal
-- preparation (D5454) and its revisions (D5456).
--
-- Four new tables, additive and re-runnable; nothing is backfilled and no
-- existing row changes.
--
--   deal_preparation_reviews        the ONE review record: every submit,
--                                   change request, approval and reopen, bound
--                                   to the exact revision, its content and
--                                   manifest digests, its audience and the
--                                   policy version. Append-only. The Approvals
--                                   inbox reads it; nothing else decides.
--   deal_preparation_releases       one row per released revision: what was
--                                   published, under which approval, by whom.
--                                   Its identity never changes; only its
--                                   lifecycle (published -> superseded,
--                                   withdrawn or archived) moves, forward only.
--   deal_release_operations         the operation-key ledger for these actions,
--                                   so a retry after a timeout answers from
--                                   the committed outcome instead of acting
--                                   twice.
--   deal_release_notice_intents     one durable intent per logical notice (the
--                                   owner: publishing notifies nobody; an admin
--                                   presses a separate notice). Each recipient
--                                   keeps its own delivery state, which only
--                                   says "accepted" on the provider's answer.
--
-- No transaction statements, no PRAGMA (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS deal_preparation_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preparation_id INTEGER NOT NULL REFERENCES deal_preparations(id),
  revision_id INTEGER NOT NULL REFERENCES deal_preparation_revisions(id),
  action TEXT NOT NULL CHECK (action IN ('submit', 'request_changes', 'approve', 'reopen')),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  author_user_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 2000),
  content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
  manifest_digest TEXT NOT NULL CHECK (length(manifest_digest) = 64),
  audience TEXT,
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- A change request and a reopen say why.
  CONSTRAINT dpr_reason_required CHECK (action NOT IN ('request_changes', 'reopen') OR (reason IS NOT NULL AND length(trim(reason)) > 0)),
  -- Nobody approves their own revision (the owner, 2026-11-16 and 2026-12-04).
  CONSTRAINT dpr_no_self_approval CHECK (action <> 'approve' OR actor_user_id <> author_user_id)
);

CREATE INDEX IF NOT EXISTS idx_deal_preparation_reviews_prep
  ON deal_preparation_reviews(preparation_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_deal_preparation_reviews_open
  ON deal_preparation_reviews(action, created_at);

CREATE TRIGGER IF NOT EXISTS deal_preparation_reviews_no_update
BEFORE UPDATE ON deal_preparation_reviews
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_reviews are append-only');
END;

CREATE TRIGGER IF NOT EXISTS deal_preparation_reviews_no_delete
BEFORE DELETE ON deal_preparation_reviews
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_reviews are append-only');
END;

CREATE TABLE IF NOT EXISTS deal_preparation_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  preparation_id INTEGER NOT NULL REFERENCES deal_preparations(id),
  revision_id INTEGER NOT NULL REFERENCES deal_preparation_revisions(id),
  deal_id INTEGER NOT NULL REFERENCES deals(id),
  approval_review_id INTEGER NOT NULL REFERENCES deal_preparation_reviews(id),
  published_by_user_id INTEGER NOT NULL REFERENCES users(id),
  content_digest TEXT NOT NULL CHECK (length(content_digest) = 64),
  manifest_digest TEXT NOT NULL CHECK (length(manifest_digest) = 64),
  audience TEXT NOT NULL CHECK (audience IN ('invited', 'invited_nda', 'marketplace_teaser')),
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  state TEXT NOT NULL DEFAULT 'published' CHECK (state IN ('published', 'superseded', 'withdrawn', 'archived')),
  published_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  ended_by_user_id INTEGER REFERENCES users(id),
  end_reason TEXT CHECK (end_reason IS NULL OR length(end_reason) <= 2000),
  -- A revision is released at most once: a second publish of it is the same release.
  UNIQUE (preparation_id, revision_id),
  CONSTRAINT dprl_end_recorded CHECK (state = 'published' OR ended_at IS NOT NULL),
  CONSTRAINT dprl_end_reason CHECK (state NOT IN ('withdrawn', 'archived') OR (end_reason IS NOT NULL AND length(trim(end_reason)) > 0))
);

-- One live release per preparation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_preparation_releases_live
  ON deal_preparation_releases(preparation_id) WHERE state = 'published';
CREATE INDEX IF NOT EXISTS idx_deal_preparation_releases_deal
  ON deal_preparation_releases(deal_id, id DESC);

-- What was released is evidence: its identity never changes.
CREATE TRIGGER IF NOT EXISTS deal_preparation_releases_identity
BEFORE UPDATE OF uid, preparation_id, revision_id, deal_id, approval_review_id, published_by_user_id,
  content_digest, manifest_digest, audience, policy_version, published_at ON deal_preparation_releases
BEGIN
  SELECT RAISE(ABORT, 'a deal release identity is immutable');
END;

-- The lifecycle moves forward only: an ended release is never reopened.
CREATE TRIGGER IF NOT EXISTS deal_preparation_releases_forward_only
BEFORE UPDATE OF state ON deal_preparation_releases
WHEN OLD.state <> 'published' AND NEW.state <> OLD.state
BEGIN
  SELECT RAISE(ABORT, 'an ended deal release cannot change state');
END;

CREATE TRIGGER IF NOT EXISTS deal_preparation_releases_no_delete
BEFORE DELETE ON deal_preparation_releases
BEGIN
  SELECT RAISE(ABORT, 'deal releases are kept');
END;

CREATE TABLE IF NOT EXISTS deal_release_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_code TEXT NOT NULL CHECK (length(scope_code) BETWEEN 2 AND 16),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('submit', 'request_changes', 'approve', 'reopen', 'publish', 'withdraw', 'archive', 'notice')),
  target_uid TEXT NOT NULL CHECK (length(target_uid) <= 64),
  op_key TEXT NOT NULL CHECK (length(op_key) BETWEEN 8 AND 128),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  outcome_json TEXT NOT NULL CHECK (json_valid(outcome_json) AND length(outcome_json) <= 4096),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scope_code, actor_user_id, action, target_uid, op_key)
);

CREATE TRIGGER IF NOT EXISTS deal_release_operations_no_update
BEFORE UPDATE ON deal_release_operations
BEGIN
  SELECT RAISE(ABORT, 'deal_release_operations are append-only');
END;

CREATE TRIGGER IF NOT EXISTS deal_release_operations_no_delete
BEFORE DELETE ON deal_release_operations
BEGIN
  SELECT RAISE(ABORT, 'deal_release_operations are append-only');
END;

CREATE TABLE IF NOT EXISTS deal_release_notice_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- `deal-notice:r<revision>:<operation key>` (dealReleasePolicy.noticeIntentKey) plus the recipient.
  intent_key TEXT NOT NULL CHECK (length(intent_key) <= 128),
  release_id INTEGER NOT NULL REFERENCES deal_preparation_releases(id),
  recipient_user_id INTEGER NOT NULL REFERENCES users(id),
  pressed_by_user_id INTEGER NOT NULL REFERENCES users(id),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'accepted', 'failed', 'unknown', 'skipped')),
  -- Why a recipient was skipped at dispatch: eligibility is checked again then.
  skip_reason TEXT,
  provider_ref TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (intent_key, recipient_user_id),
  -- "Accepted" only with the provider's answer.
  CONSTRAINT drni_accepted_has_ref CHECK (state <> 'accepted' OR provider_ref IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_deal_release_notice_intents_release
  ON deal_release_notice_intents(release_id, state);

CREATE TRIGGER IF NOT EXISTS deal_release_notice_intents_no_delete
BEFORE DELETE ON deal_release_notice_intents
BEGIN
  SELECT RAISE(ABORT, 'deal notice intents are kept');
END;

-- A settled delivery stays settled: only queued, failed or unknown move.
CREATE TRIGGER IF NOT EXISTS deal_release_notice_intents_settled
BEFORE UPDATE OF state ON deal_release_notice_intents
WHEN OLD.state IN ('accepted', 'skipped') AND NEW.state <> OLD.state
BEGIN
  SELECT RAISE(ABORT, 'a settled deal notice cannot change state');
END;
