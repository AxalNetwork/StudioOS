-- D9819 (#9819): who last changed a firm's negotiation lane limit, and when.
--
-- One row per (firm, lane): the latest set or clear. It is written in the same D1 batch as the limit itself
-- (`partner_negotiation_wip_limits`, D5944), so the limit and its attribution never disagree. A clear deletes the
-- limit row and keeps this one, so "cleared by" survives. A limit set before this migration has no row here and
-- reads as unknown attribution. The editor's account may be erased later: the id goes NULL and the time stays.
CREATE TABLE IF NOT EXISTS partner_negotiation_wip_limit_changes (
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('scoping', 'terms', 'legal', 'ready_to_sign')),
  set_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (partner_id, stage)
);
