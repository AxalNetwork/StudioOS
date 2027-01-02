-- #11250 (D11250): a session that was held, or that the client missed, was accepted by the advisor.
--
-- Completing or marking no-show used to be possible on a request still waiting, and recorded no answer, so those
-- sessions dropped out of the advisor's acceptance rate. The Worker now records the answer with the transition. This
-- repeats the backfill of 202611071558 for the rows written since, by the same rule.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202701010659_11250_advisor_held_session_decision.fix.sql
--
-- `advisor_decided_at` stays NULL on these rows: when the advisor answered was not recorded, and is not guessed.
UPDATE advisor_bookings SET advisor_decision = 'accepted' WHERE status IN ('confirmed', 'completed', 'no_show') AND advisor_decision IS NULL;
