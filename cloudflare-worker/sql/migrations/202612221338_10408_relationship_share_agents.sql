-- D10408 (#10408): when a member turned sharing on from a card that says a venture team includes its AI agents.
-- NULL for every share made before that sentence existed: agents do not read those (the owner's answer).
-- Turning sharing off, or on from a page that does not say it, clears it.
ALTER TABLE relationship_shares ADD COLUMN agents_from TEXT;
