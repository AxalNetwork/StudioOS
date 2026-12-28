### Performance claims on a deal preparation (#10651, D10651-p2)

No page yet. Boards PCR-01 to PCR-11 (`design/incoming/deal-performance-claims/`) read these in a later part. Platform admins of the deployment only
(`requireAdmin`, then D5454's `preparationCapabilities`). Mounted at `/api/admin/deals` by `cloudflare-worker/src/routes/admin_deal_performance_claims.ts`.
There is no client module yet.

| Route | Purpose |
| --- | --- |
| `GET /:uid/claims` | Every claim with its state, blockers, two reviews and placements; `as_of` answers as it stood then |
| `GET /:uid/claims/preview` | What one `audience` would read: approved claims only, nothing private, no count of the rest |
| `GET /:uid/claims/:claim` | One claim and its events; `at` rebuilds it after that event |
| `POST /:uid/claims` | A new claim of one of the five kinds |
| `PATCH /:uid/claims/:claim` | A new version of the wording or its facts; both reviews start again |
| `POST /:uid/claims/:claim/validation` | One source reading; the server decides the outcome |
| `POST /:uid/claims/:claim/reviewer` | Names who signs off, with their qualification, or who resolves a conflict |
| `POST /:uid/claims/:claim/signoff` | The named, qualified and independent reviewer signs off this wording |
| `POST /:uid/claims/:claim/resolution` | The named independent reviewer records which source stands, and why |
| `POST /:uid/claims/:claim/recalculation` | A source restated its figure; only quoting placements go back for review |
| `POST /:uid/claims/:claim/placements`, `…/placements/remove` | Where the claim is used, for which audience, quoting its figure or only linking |
| `POST /:uid/claims/:claim/notes` | A private diligence note |
