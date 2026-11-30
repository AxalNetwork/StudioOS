-- D9279 (#9279) — a recorded session that is not a customer interview: a team meeting, founder notes or a call.
-- Additive: ADD COLUMN only, each with a constant default, so every existing row reads as what it is today.
--
-- The owner's answer A (2026-11-29): a conversation session keeps the `discovery_interviews` row a session needs
-- (interview_id is NOT NULL, and twelve tables cascade from interview_sessions), marked `kind = 'conversation'`.
-- Capture, transcription, structuring and placements are reused unchanged. Every Customer research reader leaves a
-- conversation row out (`kind = 'interview'`); `scripts/check-interview-kind.mjs` fails a read that does not say.
--
--   discovery_interviews.kind              'interview' (every row today) or 'conversation'.
--   interview_sessions.kind                the same, on the session, so a session read needs no join.
--   interview_sessions.conversation_title  what the founder called the conversation (a conversation only).
--   interview_sessions.conversation_purpose  team_meeting | founder_notes | call (a conversation only).
--   interview_sessions.origin_thread_uid   the Eadwyn conversation it was started from, if any (#9280 posts there).

ALTER TABLE discovery_interviews ADD COLUMN kind TEXT NOT NULL DEFAULT 'interview'
  CHECK (kind IN ('interview', 'conversation'));
ALTER TABLE interview_sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'interview'
  CHECK (kind IN ('interview', 'conversation'));
ALTER TABLE interview_sessions ADD COLUMN conversation_title TEXT
  CHECK (conversation_title IS NULL OR length(conversation_title) <= 120);
ALTER TABLE interview_sessions ADD COLUMN conversation_purpose TEXT
  CHECK (conversation_purpose IS NULL OR conversation_purpose IN ('team_meeting', 'founder_notes', 'call'));
ALTER TABLE interview_sessions ADD COLUMN origin_thread_uid TEXT;
CREATE INDEX IF NOT EXISTS idx_discovery_interviews_project_kind ON discovery_interviews (project_id, kind);
