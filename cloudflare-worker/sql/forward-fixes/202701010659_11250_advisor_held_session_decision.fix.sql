-- Forward fix for 202701010659_11250_advisor_held_session_decision.sql (D11250, #11250).
--
-- A rolled-back Worker needs nothing: it reads the filled answers as it reads any other. But it completes an
-- unanswered session without recording the answer, as it did before, so rows written while it ran are empty again.
-- This repeats the fill for them, by the migration's own rule. Run it once the forward deploy is back.
--
-- Safe to run twice: it touches only rows with no answer, and deletes nothing.
UPDATE advisor_bookings SET advisor_decision = 'accepted'
 WHERE status IN ('confirmed', 'completed', 'no_show') AND advisor_decision IS NULL;
