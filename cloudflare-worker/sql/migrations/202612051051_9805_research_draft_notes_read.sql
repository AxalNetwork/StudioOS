-- D9805 (#9805, D7039-p3 § Backend required): which brief notes a Client prep draft read.
--
-- `POST /api/research/drafts` for the `research/client-prep` surface reads up to 60 of the caller's brief notes on
-- the client, oldest first (`routes/research.ts`, the surface's `gather`). This records exactly those notes, as they
-- were read, in the order they were read, beside the draft. `GET /api/research/drafts/:uid/notes` returns them,
-- behind a live grant over the client.
--
-- A SNAPSHOT, NOT A LINK. A note edited or removed after the draft still reads as the draft read it; the read
-- compares the uid with today's note to say "edited" or "removed". The rows go with their draft (ON DELETE CASCADE).
--
-- NULL IS NOT RECORDED. `research_zone_drafts.notes_read` is the count recorded with a Client prep draft (0 when
-- the draft read no note, only the client's side). It is NULL for every other surface and for every Client prep
-- draft written before this migration, whose notes nobody recorded; the read says so instead of an empty list.
ALTER TABLE research_zone_drafts ADD COLUMN notes_read INTEGER;

CREATE TABLE IF NOT EXISTS research_zone_draft_notes (
  draft_id   INTEGER NOT NULL REFERENCES research_zone_drafts(id) ON DELETE CASCADE,
  -- 1-based, in the order the draft read them (the notes' id order).
  position   INTEGER NOT NULL CHECK (position >= 1),
  note_uid   TEXT NOT NULL,
  section    TEXT NOT NULL,
  body       TEXT NOT NULL,
  open       INTEGER NOT NULL CHECK (open IN (0, 1)),
  PRIMARY KEY (draft_id, position)
);
