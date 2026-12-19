### Private deal preparation drafts, ADP-02 (#5456, D5456, D5456-p2)

No new page or canvas. The Studio lens's Draft Deal dialog (`/deals`, admins) saves through `POST /` and `PATCH /:uid` (D5456-p2). Platform admins only (`requireAdmin`, then D5454's `preparationCapabilities`
on this deployment). Mounted at `/api/admin/deals` by `cloudflare-worker/src/routes/admin_deal_preparations.ts`; the
client is `frontend/src/lib/api/adminDealPreparations.js`.

| Route | Purpose |
| --- | --- |
| `GET /` | This deployment's preparation queue: metadata only, keyset-paged, filtered by preparation state |
| `GET /:uid` | One draft's authoring view: working revision, revision token, readiness warnings, issuer company and project |
| `GET /:uid/revisions` | Revision metadata, newest first, no content |
| `POST /` | Create a private draft for a company-backed project (operation key) |
| `PATCH /:uid` | Save a new working revision from `expected_revision` (operation key); a stale revision is 409 `revision_conflict` |
| `GET /pickers/investors` | #10167 (D10167): active investors an invited audience can name, id and name only, keyset-paged, `q` on the name; 503 `picker_unavailable` on a failed read; decides no eligibility. `ids` (1 to 25, D10167-p2) answers which saved recipients it would list; 400 `invalid_ids` |
| `GET /queue/readiness` | D5457-p3 (`admin_deal_package.ts`): the queue's release checks for up to 25 listed preparations, each the same evaluator's answer as `GET /:uid/readiness`; one row's failed read is that row's `unreadable` |

A draft owns no `deals` row and cannot go live until ADP-04's release (#5458). Nothing here publishes, invites or changes a legacy deal route.
