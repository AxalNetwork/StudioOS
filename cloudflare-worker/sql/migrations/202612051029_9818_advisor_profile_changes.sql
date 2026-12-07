-- D9818: which surface wrote each version of an advisor's public profile, so a
-- stale draft can say what replaced the profile it was based on. One row per
-- `advisors.updated_at` a direct write set; the draft publish trigger
-- (`advisor_profile_drafts_publish`, D5315) is unchanged and writes none, since
-- a publish removes the advisor's only draft and so leaves no draft stale.
CREATE TABLE IF NOT EXISTS advisor_profile_changes (
  advisor_id INTEGER NOT NULL REFERENCES advisors(id) ON DELETE CASCADE,
  changed_at TEXT NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('profile_editor', 'mentor_profile', 'admin_support', 'eadwyn')),
  PRIMARY KEY (advisor_id, changed_at)
);
