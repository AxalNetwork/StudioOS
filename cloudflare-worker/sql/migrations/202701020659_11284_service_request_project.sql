-- The venture a catalogue request is for (#11284). The booking form asks for it and the row never kept it.
-- NULL is a request made before this column, one made with no venture, or one whose venture was deleted.
ALTER TABLE service_engagements ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
