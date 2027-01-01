### Who can act: an assistant's identity card (#10631)

No page yet. The `eadwyn-who-can-act` canvas (EID-01, EID-05) reads it in a later part. See D10631 part 2.

| Route | Purpose |
| --- | --- |
| `GET /api/teams/agents/:uid/identity` | One team agent: who it acts for, its tools, who can step in and its state, for anyone who can open its team (`routes/team_agent_identity.ts`) |
| `GET /api/teams/:scope/:id/identity` | The same card for Eadwyn in the caller's own chat on a company or project (`routes/team_agent_identity.ts`) |
