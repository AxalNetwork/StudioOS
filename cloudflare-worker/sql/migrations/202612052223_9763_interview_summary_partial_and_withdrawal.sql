-- D9763 (#9763) — two facts about an interview session's summary, owner
-- decisions 2A and 3A on #9400.
--
--   summary_partial_json   set by the summary run in the same UPDATE as the
--                          summary, NULL when the interview was complete:
--                          {"reasons": ["missing_part" | "questions_not_reached", …],
--                           "missing_parts": [3], "asked": 2, "planned": 3}.
--                          `missing_parts` are 1-based part numbers of the
--                          recording that never arrived; `asked`/`planned` count
--                          the session's talking points ticked and planned.
--                          Cleared with the summary on a consent withdrawal.
--   consent_withdrawn_at   when the interviewee withdrew consent after the
--                          recording: the withdrawal deleted the answers and the
--                          transcript, and the founder's read says so instead of
--                          "Not recorded". NULL for consent declined at setup.
ALTER TABLE interview_sessions ADD COLUMN summary_partial_json TEXT;
ALTER TABLE interview_sessions ADD COLUMN consent_withdrawn_at TEXT;
