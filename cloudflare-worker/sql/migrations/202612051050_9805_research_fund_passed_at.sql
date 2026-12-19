-- D9805 (#9805, D7033-p3 § Backend required): when a My funds entry became Passed.
--
-- `passed_at` is set when an entry's status moves to 'passed' and cleared when it moves away, so Eadwyn can say
-- "passed for 90 days" instead of "last edited". Every writer of `research_funds.status` is covered by the triggers
-- below and none of them has to remember it: `POST /funds` and `PATCH /funds/:uid` (`routes/research.ts`), the
-- sheet import (`services/fundSheets.ts`) and the shortlist add (`services/researchMyFunds.ts`).
--
-- SET ONCE PER MOVE. `PATCH /funds/:uid` writes `status` on every save, even unchanged; a save of an entry that
-- is already Passed keeps its time. Leaving Passed clears it, and passing again stamps the new move.
--
-- NULL IS NOT RECORDED. An entry already Passed before this migration has no time: nobody recorded when it moved,
-- and the read says so rather than inventing one. The time is ISO 8601 UTC with milliseconds, the shape `nowIso()`
-- writes `updated_at` in.
--
-- The column is additive. A rolled-back Worker never names it; these triggers keep stamping it. The forward fix
-- puts the three triggers back if a hand recovery dropped them.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612051050_9805_research_fund_passed_at.fix.sql
ALTER TABLE research_funds ADD COLUMN passed_at TEXT;

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_insert
AFTER INSERT ON research_funds
WHEN NEW.status = 'passed' AND NEW.passed_at IS NULL
BEGIN
  UPDATE research_funds SET passed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_enter
AFTER UPDATE OF status ON research_funds
WHEN NEW.status = 'passed' AND OLD.status IS NOT 'passed'
BEGIN
  UPDATE research_funds SET passed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_leave
AFTER UPDATE OF status ON research_funds
WHEN NEW.status IS NOT 'passed' AND NEW.passed_at IS NOT NULL
BEGIN
  UPDATE research_funds SET passed_at = NULL WHERE id = NEW.id;
END;
