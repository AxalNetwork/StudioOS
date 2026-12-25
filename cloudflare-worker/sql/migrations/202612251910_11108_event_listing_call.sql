-- #11108 part 5 (D11108-p5): the call an event listing has out on its channel.
--
-- post_state: NULL while nothing is out; 'creating' from before the create call until its answer is stored;
--   'created' once the channel's id is stored and the listing is still a draft there; 'publishing' from the first
--   publish call (or from the create itself, on a channel whose create puts the listing on sale); 'unknown' when a create was sent and no answer says whether the listing exists.
-- post_run: the run whose create is out. Only that run may store its answer.
-- post_started_at: when that create was sent.
--
-- Additive only. A row that exists today reads NULL: no call out.
ALTER TABLE event_syndications ADD COLUMN post_state TEXT CHECK (post_state IS NULL OR post_state IN ('creating','created','publishing','unknown'));
ALTER TABLE event_syndications ADD COLUMN post_run TEXT;
ALTER TABLE event_syndications ADD COLUMN post_started_at TEXT;
