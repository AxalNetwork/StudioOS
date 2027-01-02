-- D11238 (#11238) — how many times this listing was moved to work waiting for
-- its channel. Every trigger that moves the row adds one, and the queue key is
-- `uid:action:moves`, so a listing posted, withdrawn and ticked again with the
-- event unchanged runs its second post. Before this the key was the content
-- hash, and the queue dropped the second one as already done.

ALTER TABLE event_syndications ADD COLUMN moves INTEGER NOT NULL DEFAULT 0;
