### Eadwyn proposals on a private deal draft, ADP-06 Worker slice (#5461, D5461, D5461-p2)

No new page or canvas: the UI is #5460 and the shared rail #5130, both deferred. Platform admins only (`requireAdmin`, then D5454's `preparationCapabilities` on this deployment). Mounted beside D5456's router at `/api/admin/deals` by `cloudflare-worker/src/routes/admin_deal_preparation_assist.ts`; no client module yet.

| Route | Purpose |
| --- | --- |
| `POST /:uid/assist` | One explicit request (task, fields, selected sources, `expected_revision`, operation key): a proposal bound to that revision and those source versions, stored as a rail proposal; never an edit. `task: compare_revisions` with `compare_revision` (an earlier revision of this draft) compares the two, server-listed changes only, and is stored as a note (D5461-p2) |
| `GET /:uid/assist` | The caller's own proposals on this draft, newest first |
| `POST /:uid/assist/:proposal/accept` | Keep chosen sections through D5456's revision-checked save after the source and model-use rechecks; a newer revision is 409 `revision_conflict`. Keeping a comparison writes nothing to the draft and returns `saved: null` |
| `POST /:uid/assist/:proposal/discard` | Discard the caller's own open proposal |

No provider is active: outside a preview Worker with D4594's stub switch on, every request answers 503 `assist_unavailable`. Nothing here publishes, writes a term, a score or a deal row.
