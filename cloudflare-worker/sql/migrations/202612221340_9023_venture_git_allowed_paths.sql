-- D9023 (#9023, part of #5569, owner answer A of 2026-11-27): the paths an agent's pull request may change in this
-- repository, approved with the installation. A JSON array of exact paths, or folders ending in `/`. Existing rows read
-- as an empty list, which allows nothing. The Worker checks each entry when it reads the row
-- (`services/agents/ventureGitInstallation.ts`).
ALTER TABLE venture_git_installations ADD COLUMN allowed_paths_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(allowed_paths_json) AND json_type(allowed_paths_json) = 'array');
