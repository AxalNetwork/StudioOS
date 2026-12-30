-- D10640 part 6 (#10640): the Grow > Feedback item opened from an opportunity's dispute or loss.
--
-- The feedback item holds only permitted words (services/growOpportunityReviews.ts writes them) and names no customer, so
-- the link back is kept here. `reason_key` is the dispute or loss it is about: each is reviewed once. Removing the
-- feedback item removes the link, and the review can then be opened again.
-- Grep first (D689 D-t): no grow_opportunity_reviews table exists in schema_baseline.sql or any migration. Additive.
CREATE TABLE IF NOT EXISTS grow_opportunity_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  feedback_id INTEGER NOT NULL UNIQUE REFERENCES product_feedback(id) ON DELETE CASCADE,
  deliverable_id INTEGER REFERENCES grow_opportunity_deliverables(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('dispute', 'lost')),
  reason_key TEXT NOT NULL CHECK (length(reason_key) BETWEEN 1 AND 80),
  opened_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (opportunity_id, reason_key),
  CHECK ((kind = 'dispute') = (deliverable_id IS NOT NULL))
);
