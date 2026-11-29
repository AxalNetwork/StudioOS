-- D9279 (#9279): a recording that is not a customer interview. The owner chose way A on #9279 (2026-11-29): one parent
-- row, marked by kind, so the whole capture, transcribe and structure pipeline (interview_sessions and its children,
-- all keyed on discovery_interviews.id) is reused unchanged and nothing is rebuilt.
--
-- discovery_interviews.kind                   'customer' (every existing row, and every row a Worker from before this
--                                             writes) or 'conversation' (a recording opened from Eadwyn: a team
--                                             meeting, founder notes or a call). Customer research, the free tier's
--                                             interview cap, Validate's figures and the cycle readers read 'customer'
--                                             rows only.
-- discovery_interviews.conversation_purpose   team_meeting | founder_notes | call; set only on a conversation row. The
--                                             conversation's title is its interviewee_name, the row's display name.
-- discovery_interviews.origin_thread_uid      the Eadwyn conversation (eadwyn_conversations.uid) it was started from,
--                                             so #9280 can post its card there; NULL when it was not started from one.
--
-- Additive: ADD COLUMN only (kind NOT NULL with a DEFAULT, so every existing row reads 'customer'), and one
-- CREATE INDEX IF NOT EXISTS for the monthly allowance count. No backfill, no trigger, no BEGIN/COMMIT.
ALTER TABLE discovery_interviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'customer' CHECK (kind IN ('customer', 'conversation'));
ALTER TABLE discovery_interviews ADD COLUMN conversation_purpose TEXT
  CHECK (conversation_purpose IS NULL OR conversation_purpose IN ('team_meeting', 'founder_notes', 'call'));
ALTER TABLE discovery_interviews ADD COLUMN origin_thread_uid TEXT
  CHECK (origin_thread_uid IS NULL OR length(origin_thread_uid) BETWEEN 1 AND 64);

CREATE INDEX IF NOT EXISTS idx_discovery_interviews_project_kind ON discovery_interviews(project_id, kind, created_at);
