-- D10083 (#10083, part of #8732) — what a founder prepares for one booked
-- advisor session: the questions they want answered, and links to material they
-- choose to share with that advisor for that session.
--
-- One row per booking, at most. `advisor_bookings` keeps the `topic` and
-- `notes` given at booking time; this is what the founder adds or edits after,
-- so a specialist can read the permitted preparation context before the session.
--
--   booking_id      the booking. The founder who wrote it and the advisor who may
--                   read it are that booking's own `founder_user_id` and
--                   `advisor_id`; neither is copied here, so a row can never name
--                   a party the booking does not.
--   questions       the founder's text, or NULL when they gave none.
--   materials_json  a JSON array of `{ "label", "url" }` links (https only,
--                   checked by the route), `[]` when none. Links to material the
--                   founder already holds elsewhere: nothing is uploaded here.
--   revision        starts at 1 and goes up by one on every save. A save names
--                   the revision it read, so two tabs cannot silently overwrite
--                   each other.
--
-- A row whose `questions` is NULL and whose `materials_json` is `[]` records
-- nothing, and the read answers "not recorded" for it as for no row at all.
-- Deleting the booking deletes its preparation.
CREATE TABLE IF NOT EXISTS advisor_booking_preparations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL UNIQUE REFERENCES advisor_bookings(id) ON DELETE CASCADE,
  questions TEXT,
  materials_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(materials_json) AND json_type(materials_json) = 'array'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
